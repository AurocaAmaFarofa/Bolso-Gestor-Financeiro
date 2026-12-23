// Transferência entre contas do próprio usuário. Grava a saída e a entrada
// juntas (ou nenhuma), ligadas pelo mesmo grupoId. Para excluir, basta apagar
// uma das pontas em DELETE /lancamentos/:id.

const crypto = require('crypto')
const express = require('express')
const router = express.Router()

const pool = require('../db/connections')
const exigirLogin = require('../middleware/auth')
const { CATEGORIA_TRANSFERENCIA, garantirCategoria } = require('../lib/categorias')
const {
  garantirEsquemaLancamentos,
  lerId,
  lerValor,
  lerData,
  lerDescricao,
  emTransacao,
  erroDeUso,
  buscarGrupo,
  pontasDaTransferencia,
  inserirLancamento,
  atualizarLancamento,
} = require('../lib/lancamentos')

function lerFormularioTransferencia(corpo) {
  const origemId = lerId(corpo.bancoOrigemId)
  const destinoId = lerId(corpo.bancoDestinoId)
  const valor = lerValor(corpo.valor)
  const data = lerData(corpo.data)
  const descricao = lerDescricao(corpo.descricao)

  if (!origemId || !destinoId) return { erro: 'Escolha a conta de origem e a de destino.' }
  if (origemId === destinoId) return { erro: 'A conta de destino precisa ser diferente da de origem.' }
  if (valor === null) return { erro: 'Valor inválido.' }
  if (data === null) return { erro: 'Data inválida.' }
  if (descricao === null) return { erro: 'Descrição muito longa.' }
  return { dados: { origemId, destinoId, valor, data, descricao } }
}

// Confere as contas e monta a saída e a entrada. Devolve { erro } ou as pontas.
async function montarPontas(usuarioId, { origemId, destinoId, valor, data, descricao }, grupoId) {
  const [contas] = await pool.query('SELECT id, nome FROM bancos WHERE usuarioId = ? AND id IN (?, ?)', [
    usuarioId,
    origemId,
    destinoId,
  ])
  const origem = contas.find((conta) => conta.id === origemId)
  const destino = contas.find((conta) => conta.id === destinoId)
  if (!origem || !destino) return { erro: 'Conta não encontrada.' }

  const comum = {
    valor,
    categoria: await garantirCategoria(pool, usuarioId, CATEGORIA_TRANSFERENCIA),
    data,
    forma: 'transferencia',
    descricao: descricao || `Transferência de ${origem.nome} para ${destino.nome}`.slice(0, 255),
    grupoId,
  }
  return {
    saida: { ...comum, tipo: 'despesa', bancoId: origemId },
    entrada: { ...comum, tipo: 'ganho', bancoId: destinoId },
  }
}

router.post('/', exigirLogin, async (req, res) => {
  const { erro: invalido, dados } = lerFormularioTransferencia(req.body || {})
  if (invalido) return res.status(400).json({ erro: invalido })

  try {
    await garantirEsquemaLancamentos()
    const pontas = await montarPontas(req.usuarioId, dados, crypto.randomUUID())
    if (pontas.erro) return res.status(400).json({ erro: pontas.erro })

    const lancamentos = await emTransacao(async (conexao) => [
      await inserirLancamento(conexao, req.usuarioId, pontas.saida),
      await inserirLancamento(conexao, req.usuarioId, pontas.entrada),
    ])

    res.status(201).json({ mensagem: 'Transferência registrada', lancamentos })
  } catch (erro) {
    console.log('Erro ao registrar transferência:', erro)
    res.status(500).json({ erro: 'Erro ao registrar transferência.' })
  }
})

// Edita as duas pontas juntas. O id pode ser o de qualquer uma delas.
router.put('/:id', exigirLogin, async (req, res) => {
  const id = lerId(req.params.id)
  if (!id) return res.status(400).json({ erro: 'ID inválido.' })
  const { erro: invalido, dados } = lerFormularioTransferencia(req.body || {})
  if (invalido) return res.status(400).json({ erro: invalido })

  try {
    await garantirEsquemaLancamentos()
    const novas = await montarPontas(req.usuarioId, dados, null)
    if (novas.erro) return res.status(400).json({ erro: novas.erro })

    const lancamentos = await emTransacao(async (conexao) => {
      const linhas = await buscarGrupo(conexao, req.usuarioId, id)
      const atuais = pontasDaTransferencia(linhas)
      if (!atuais) throw erroDeUso(400, 'Este lançamento não é uma transferência entre contas.')

      const { grupoId } = atuais.saida
      return [
        await atualizarLancamento(conexao, req.usuarioId, atuais.saida.id, { ...novas.saida, grupoId }),
        await atualizarLancamento(conexao, req.usuarioId, atuais.entrada.id, { ...novas.entrada, grupoId }),
      ]
    })

    res.json({ mensagem: 'Transferência atualizada', lancamentos, removidos: [] })
  } catch (erro) {
    if (erro.status) return res.status(erro.status).json({ erro: erro.message })
    console.log('Erro ao atualizar transferência:', erro)
    res.status(500).json({ erro: 'Erro ao atualizar transferência.' })
  }
})

module.exports = router
