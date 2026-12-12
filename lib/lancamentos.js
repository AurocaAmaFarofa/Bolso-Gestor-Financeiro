// Validação e gravação de lançamentos, compartilhadas pelas rotas.

const pool = require('../db/connections')
const { ehTransferencia } = require('./categorias')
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

// Grava um lançamento já validado e devolve no mesmo formato do GET /lancamentos.
// O mês é sempre calculado pela data, nunca recebido do navegador.
async function inserirLancamento(conexao, usuarioId, dados) {
  const { tipo, valor, categoria, descricao, forma, data, bancoId } = dados
  const cartaoId = dados.cartaoId ?? null
  const grupoId = dados.grupoId ?? null
  const reservaId = dados.reservaId ?? null
  const foraReservaFatura = dados.foraReservaFatura === true
  const mesAno = dataDoLancamento(data).slice(0, 7)

  const [resultado] = await conexao.query(
    `INSERT INTO lancamentos
     (tipo, valor, categoria_id, descricao, forma, data, mesAno, bancoId, usuarioId, cartaoId, grupoId,
      reservaId, fora_reserva_fatura)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tipo, valor, categoria.id, descricao, forma, data, mesAno, String(bancoId), usuarioId, cartaoId, grupoId,
      reservaId, foraReservaFatura ? 1 : 0,
    ],
  )

  return {
    id: resultado.insertId,
    tipo,
    valor,
    descricao,
    forma,
    data,
    mesAno,
    bancoId: String(bancoId),
    categoria_id: categoria.id,
    categoria: categoria.nome,
    cartaoId,
    grupoId,
    reservaId,
    fora_reserva_fatura: foraReservaFatura ? 1 : 0,
    ehTransferencia: ehTransferencia(categoria.nome),
  }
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
  inserirLancamento,
  devolverParaReservas,
}
