-- Gasto pago com dinheiro de uma reserva + compras fora da reserva da fatura.
-- O servidor também cria essas colunas sozinho se elas não existirem: se o app
-- já rodou com esta versão, o MySQL avisa "Duplicate column name" (erro 1060),
-- o que só quer dizer que a coluna já está lá.
-- No DBeaver, rode com Alt+X (executar script).

-- De qual reserva saiu o dinheiro do gasto (volta para ela se o gasto for excluído).
ALTER TABLE lancamentos ADD COLUMN reservaId INT DEFAULT NULL;

-- 1 = compra no crédito que não entra na reserva da fatura (ex.: outra pessoa vai pagar).
ALTER TABLE lancamentos ADD COLUMN fora_reserva_fatura TINYINT(1) NOT NULL DEFAULT 0;
