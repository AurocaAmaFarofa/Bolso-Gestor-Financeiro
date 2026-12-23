// Validação e gravação de lançamentos, compartilhadas pelas rotas.

const crypto = require('crypto')
const pool = require('../db/connections')
const { CATEGORIA_TRANSFERENCIA, ehTransferencia, garantirCategoria } = require('./categorias')
const { dataDoLancamento } = require('./mesLancamento')
const { garantirEsquemaCartoes } = require('./esquemaCartoes')

const TIPOS = ['despesa', 'ganho']
const FORMAS = ['pix', 'debito', 'credito', 'dinheiro', 'transferencia']

const MAIOR_VALOR_EM_CENTAVOS = 9999999999 // DECIMAL(10,2)
const MENOR_DATA = Date.UTC(2000, 0, 1)
const MAIOR_DATA = Date.UTC(2101, 0, 1)

// Garante a coluna `grupoId`, que liga lançamentos criados juntos (as duas
// pontas de uma transferência ou as duas partes de um gasto dividido).
let esquemaPronto = null

async function colunaExiste(coluna) {
  const [linhas] = await pool.query(
    `SELECT COUNT(*) AS total FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lancamentos' AND COLUMN_NAME = ?`,
    [coluna],
  )
  return Number(linhas[0].total) > 0
}

function garantirEsquemaLancamentos() {
  if (!esquemaPronto) {
    esquemaPronto = (async () => {
      await garantirEsquemaCartoes()
      const [colunas] = await pool.query(
        `SELECT COUNT(*) AS total FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lancamentos' AND COLUMN_NAME = 'grupoId'`,
      )
      if (Number(colunas[0].total) === 0) {
        await pool.query(
          `ALTER TABLE lancamentos
           ADD COLUMN grupoId CHAR(36) DEFAULT NULL,
           ADD KEY idx_lancamentos_grupo (grupoId)`,
        )
      }
      // De qual reserva o dinheiro do gasto saiu (volta para ela se o gasto for excluído).
      if (!(await colunaExiste('reservaId'))) {
        await pool.query('ALTER TABLE lancamentos ADD COLUMN reservaId INT DEFAULT NULL')
      }
      // Compra no crédito que não entra na reserva da fatura (ex.: outra pessoa vai pagar).
      if (!(await colunaExiste('fora_reserva_fatura'))) {
        await pool.query(
          'ALTER TABLE lancamentos ADD COLUMN fora_reserva_fatura TINYINT(1) NOT NULL DEFAULT 0',
        )
      }
    })().catch((erro) => {
      esquemaPronto = null
      throw erro
    })
  }
  return esquemaPronto
}

// As funções de leitura devolvem null quando o valor é inválido.

function lerId(valor) {
  if (typeof valor !== 'number' && typeof valor !== 'string') return null
  if (!/^[1-9]\d{0,9}$/.test(String(valor))) return null
  return Number(valor)
}

function lerValor(valor) {
  if (typeof valor !== 'number' && typeof valor !== 'string') return null
  const centavos = Math.round(Number(valor) * 100)
  if (!(centavos > 0 && centavos <= MAIOR_VALOR_EM_CENTAVOS)) return null
  return centavos / 100
}

// Timestamp em milissegundos.
function lerData(valor) {
  if (typeof valor !== 'number' && typeof valor !== 'string') return null
  if (!/^\d+$/.test(String(valor))) return null
  const data = Number(valor)
  return data >= MENOR_DATA && data < MAIOR_DATA ? data : null
}

function lerDescricao(valor) {
  if (valor === undefined || valor === null) return ''
  if (typeof valor !== 'string' || valor.trim().length > 255) return null
  return valor.trim()
}

async function emTransacao(trabalho) {
  const conexao = await pool.getConnection()
  try {
    await conexao.beginTransaction()
    const resultado = await trabalho(conexao)
    await conexao.commit()
    return resultado
  } catch (erro) {
    await conexao.rollback()
    throw erro
  } finally {
    conexao.release()
  }
}

// Lançamentos que vão ser apagados: o que saiu de uma reserva volta para ela.
// `linhas` precisa ter `valor` e `reservaId` (as duas partes de um gasto
// dividido guardam a reserva, então a soma é o valor que saiu dela).
async function devolverParaReservas(conexao, usuarioId, linhas) {
  const porReserva = new Map()
  for (const linha of linhas) {
    if (!linha.reservaId) continue
    const centavos = Math.round(Number(linha.valor) * 100)
    porReserva.set(linha.reservaId, (porReserva.get(linha.reservaId) || 0) + centavos)
  }
  for (const [reservaId, centavos] of porReserva) {
    await conexao.query('UPDATE reservas SET valor = valor + ? WHERE id = ? AND usuarioId = ?', [
      centavos / 100,
      reservaId,
      usuarioId,
    ])
  }
  return porReserva.size > 0
}

// Lê e valida o formulário de um gasto ou recebimento (criação e edição).
// Devolve { erro } ou { dados }.
function lerFormularioLancamento(corpo) {
  const { tipo, forma } = corpo
  const valor = lerValor(corpo.valor)
  const data = lerData(corpo.data)
  const descricao = lerDescricao(corpo.descricao)
  const categoriaId = lerId(corpo.categoriaId)
  const bancoId = lerId(corpo.bancoId)
  const foraReservaFatura = corpo.foraReservaFatura === true
  const informado = (campo) =>
    corpo[campo] !== undefined && corpo[campo] !== null && corpo[campo] !== ''
  let cartaoId = null
  let valorRepasse = null
  let reservaId = null

  if (!TIPOS.includes(tipo)) return { erro: 'Tipo inválido.' }
  if (valor === null) return { erro: 'Informe um valor maior que zero.' }
  if (data === null) return { erro: 'Data inválida.' }
  if (!FORMAS.includes(forma)) return { erro: 'Forma de pagamento inválida.' }
  if (descricao === null) return { erro: 'Descrição muito longa.' }
  if (!categoriaId) return { erro: 'Categoria inválida.' }

  // Parte de um gasto que é de outra pessoa: vira um repasse à parte.
  if (informado('valorRepasse')) {
    valorRepasse = lerValor(corpo.valorRepasse)
    if (tipo !== 'despesa') return { erro: 'Só um gasto pode ser dividido com outra pessoa.' }
    if (valorRepasse === null || valorRepasse >= valor) {
      return {
        erro: 'A parte da outra pessoa precisa ser menor que o total. Se o valor todo for dela, use a categoria Transferência.',
      }
    }
  }

  if (informado('cartaoId')) {
    cartaoId = lerId(corpo.cartaoId)
    if (!cartaoId) return { erro: 'Cartão inválido.' }
    if (tipo !== 'despesa' || !['credito', 'debito'].includes(forma)) {
      return { erro: 'Cartão só vale para gastos no crédito ou débito.' }
    }
  }

  // O valor do gasto sai também de uma reserva (a reserva é só uma separação do saldo).
  if (informado('reservaId')) {
    reservaId = lerId(corpo.reservaId)
    if (!reservaId) return { erro: 'Reserva inválida.' }
    if (tipo !== 'despesa') return { erro: 'Só um gasto pode sair de uma reserva.' }
  }

  if (foraReservaFatura && !(cartaoId && forma === 'credito')) {
    return { erro: 'Só compras no crédito com cartão ficam fora da reserva da fatura.' }
  }

  return {
    dados: {
      tipo, forma, valor, data, descricao, categoriaId, bancoId,
      cartaoId, valorRepasse, reservaId, foraReservaFatura,
    },
  }
}

// Confere se conta, cartão e categoria são do usuário e monta as linhas a
// gravar: uma, ou duas quando parte do gasto é de outra pessoa.
// Devolve { erro } ou { partes }. Use fora de transações.
async function montarPartes(usuarioId, dados) {
  const { tipo, forma, valor, data, descricao, categoriaId, cartaoId, valorRepasse, reservaId, foraReservaFatura } =
    dados
  let { bancoId } = dados

  if (cartaoId) {
    const [cartoes] = await pool.query('SELECT bancoId FROM cartoes WHERE id = ? AND usuarioId = ?', [
      cartaoId,
      usuarioId,
    ])
    if (cartoes.length === 0) return { erro: 'Cartão não encontrado.' }
    // A compra fica na conta que paga o cartão (no crédito, ela só sai da conta quando a fatura é paga).
    bancoId = cartoes[0].bancoId
  }

  const [contas] = await pool.query('SELECT id FROM bancos WHERE id = ? AND usuarioId = ?', [bancoId, usuarioId])
  if (contas.length === 0) return { erro: 'Conta não encontrada.' }

  const [categorias] = await pool.query(
    'SELECT id, nome FROM categorias_gasto WHERE id = ? AND usuario_id = ?',
    [categoriaId, usuarioId],
  )
  if (categorias.length === 0) return { erro: 'Categoria inválida.' }

  const categoria = categorias[0]
  const comum = { tipo, forma, data, bancoId, cartaoId, foraReservaFatura, reservaId }
  if (valorRepasse === null) return { partes: [{ ...comum, valor, categoria, descricao }] }

  if (ehTransferencia(categoria.nome)) return { erro: 'Escolha a categoria da sua parte do gasto.' }

  const grupoId = crypto.randomUUID()
  const sufixo = ' (parte de outra pessoa)'
  return {
    partes: [
      {
        ...comum,
        grupoId,
        categoria,
        descricao,
        valor: Math.round((valor - valorRepasse) * 100) / 100,
      },
      {
        ...comum,
        grupoId,
        categoria: await garantirCategoria(pool, usuarioId, CATEGORIA_TRANSFERENCIA),
        descricao: `${(descricao || 'Repasse').slice(0, 255 - sufixo.length)}${sufixo}`,
        valor: valorRepasse,
      },
    ],
  }
}

// Erro com uma mensagem que pode ser mostrada ao usuário.
function erroDeUso(status, mensagem) {
  return Object.assign(new Error(mensagem), { status })
}

// Tira da reserva o valor total do gasto, que é o que sai da conta.
async function tirarDaReserva(conexao, usuarioId, reservaId, valor) {
  const [atualizada] = await conexao.query(
    'UPDATE reservas SET valor = valor - ? WHERE id = ? AND usuarioId = ? AND valor >= ?',
    [valor, reservaId, usuarioId, valor],
  )
  if (atualizada.affectedRows === 0) {
    throw erroDeUso(422, 'Saldo insuficiente na reserva ou reserva não encontrada.')
  }
}

// Ids dos lançamentos criados por um aporte ou resgate. Eles não podem ser
// editados: a conta ficaria diferente da caixinha.
async function idsDeInvestimento(conexao, usuarioId) {
  try {
    const [linhas] = await conexao.query(
      'SELECT lancamento_id FROM investimento_movimentos WHERE usuarioId = ? AND lancamento_id IS NOT NULL',
      [usuarioId],
    )
    return new Set(linhas.map((linha) => Number(linha.lancamento_id)))
  } catch (erro) {
    // A tabela só é criada no primeiro acesso a Investimentos.
    if (erro.code === 'ER_NO_SUCH_TABLE') return new Set()
    throw erro
  }
}

// Trava e devolve o lançamento e os que foram criados junto com ele, em ordem.
async function buscarGrupo(conexao, usuarioId, id) {
  const sql = `SELECT l.id, l.tipo, l.valor, l.grupoId, l.reservaId, l.bancoId, c.nome AS categoria
     FROM lancamentos l JOIN categorias_gasto c ON c.id = l.categoria_id`
  const [encontrados] = await conexao.query(`${sql} WHERE l.id = ? AND l.usuarioId = ? FOR UPDATE`, [id, usuarioId])
  if (encontrados.length === 0) throw erroDeUso(404, 'Lançamento não encontrado.')
  if (!encontrados[0].grupoId) return encontrados

  const [grupo] = await conexao.query(
    `${sql} WHERE l.grupoId = ? AND l.usuarioId = ? ORDER BY l.id FOR UPDATE`,
    [encontrados[0].grupoId, usuarioId],
  )
  return grupo
}

// As duas pontas de uma transferência entre contas, ou null se não for uma.
function pontasDaTransferencia(linhas) {
  const saida = linhas.find((linha) => linha.tipo === 'despesa')
  const entrada = linhas.find((linha) => linha.tipo === 'ganho')
  return linhas.length === 2 && saida && entrada ? { saida, entrada } : null
}

// Troca o conteúdo de um gasto ou recebimento pelas `partes` já validadas.
// Mantém os ids; cria ou apaga a segunda parte se a divisão mudou.
async function editarLancamento(conexao, usuarioId, id, partes) {
  const linhas = await buscarGrupo(conexao, usuarioId, id)
  if (pontasDaTransferencia(linhas)) {
    throw erroDeUso(400, 'Uma transferência entre contas não pode virar outro tipo de lançamento. Exclua e crie de novo.')
  }
  const investimentos = await idsDeInvestimento(conexao, usuarioId)
  if (linhas.some((linha) => investimentos.has(linha.id))) {
    throw erroDeUso(409, 'Este lançamento veio de um investimento e não pode ser editado aqui.')
  }

  // A reserva recebe o valor antigo de volta e depois perde o novo.
  await devolverParaReservas(conexao, usuarioId, linhas)
  const reservaId = partes[0].reservaId
  if (reservaId) {
    const total = partes.reduce((soma, parte) => soma + Math.round(parte.valor * 100), 0) / 100
    // Se a reserva original já foi excluída, não há saldo para acertar.
    const [reservas] = await conexao.query('SELECT id FROM reservas WHERE id = ? AND usuarioId = ?', [
      reservaId,
      usuarioId,
    ])
    const original = linhas.some((linha) => linha.reservaId === reservaId)
    if (reservas.length || !original) await tirarDaReserva(conexao, usuarioId, reservaId, total)
  }

  // A primeira linha é a parte do próprio usuário; a outra é o repasse.
  const propria = linhas.find((linha) => !ehTransferencia(linha.categoria)) || linhas[0]
  const antigas = [propria, ...linhas.filter((linha) => linha !== propria)]

  const salvos = []
  for (const [indice, parte] of partes.entries()) {
    salvos.push(
      antigas[indice]
        ? await atualizarLancamento(conexao, usuarioId, antigas[indice].id, parte)
        : await inserirLancamento(conexao, usuarioId, parte),
    )
  }

  const sobras = antigas.slice(partes.length).map((linha) => linha.id)
  if (sobras.length) {
    await conexao.query('DELETE FROM lancamentos WHERE id IN (?) AND usuarioId = ?', [sobras, usuarioId])
  }
  return { lancamentos: salvos, removidos: sobras }
}

// Colunas gravadas a partir de um lançamento já validado.
// O mês é sempre calculado pela data, nunca recebido do navegador.
function colunasDoLancamento(dados) {
  return {
    tipo: dados.tipo,
    valor: dados.valor,
    categoria_id: dados.categoria.id,
    descricao: dados.descricao,
    forma: dados.forma,
    data: dados.data,
    mesAno: dataDoLancamento(dados.data).slice(0, 7),
    bancoId: String(dados.bancoId),
    cartaoId: dados.cartaoId ?? null,
    grupoId: dados.grupoId ?? null,
    reservaId: dados.reservaId ?? null,
    fora_reserva_fatura: dados.foraReservaFatura === true ? 1 : 0,
  }
}

// Mesmo formato do GET /lancamentos.
function lancamentoParaResposta(id, colunas, categoria) {
  return {
    id,
    ...colunas,
    categoria: categoria.nome,
    ehTransferencia: ehTransferencia(categoria.nome),
    deInvestimento: false,
  }
}

async function inserirLancamento(conexao, usuarioId, dados) {
  const colunas = colunasDoLancamento(dados)
  const [resultado] = await conexao.query('INSERT INTO lancamentos SET ?', [{ ...colunas, usuarioId }])
  return lancamentoParaResposta(resultado.insertId, colunas, dados.categoria)
}

async function atualizarLancamento(conexao, usuarioId, id, dados) {
  const colunas = colunasDoLancamento(dados)
  await conexao.query('UPDATE lancamentos SET ? WHERE id = ? AND usuarioId = ?', [colunas, id, usuarioId])
  return lancamentoParaResposta(id, colunas, dados.categoria)
}

module.exports = {
  TIPOS,
  FORMAS,
  garantirEsquemaLancamentos,
  lerId,
  lerValor,
  lerData,
  lerDescricao,
  emTransacao,
  lerFormularioLancamento,
  montarPartes,
  erroDeUso,
  tirarDaReserva,
  idsDeInvestimento,
  buscarGrupo,
  pontasDaTransferencia,
  editarLancamento,
  inserirLancamento,
  atualizarLancamento,
  devolverParaReservas,
}
