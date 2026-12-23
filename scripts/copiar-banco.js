// Escreve na saída padrão uma cópia completa do banco, em SQL. É usado pelo
// backup.sh no lugar do mysqldump: a versão atual dele não aceita mais o tipo
// de senha (mysql_native_password) do TiDB. Só lê; nunca altera o banco.

const fs = require('fs')
const path = require('path')
const mysql = require('mysql2/promise')

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'banco.json'), 'utf8'))

const nome = (texto) => mysql.escapeId(texto, true)

function literal(valor) {
  if (valor === null) return 'NULL'
  if (Buffer.isBuffer(valor)) return valor.length ? `0x${valor.toString('hex')}` : "''"
  if (typeof valor === 'object') return mysql.escape(JSON.stringify(valor))
  return mysql.escape(valor)
}

async function copiar() {
  const { ssl, ...acesso } = config
  const conexao = await mysql.createConnection({
    ...acesso,
    ...(ssl && {
      ssl: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        ...(ssl.ca && { ca: fs.readFileSync(ssl.ca) }),
      },
    }),
    charset: 'utf8mb4',
    connectTimeout: 20000,
    // Datas e números grandes como texto, exatamente como estão no banco.
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
  })

  const linhas = [
    '-- Backup do Bolso',
    'SET NAMES utf8mb4;',
    "SET TIME_ZONE = '+00:00';",
    "SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';",
    'SET FOREIGN_KEY_CHECKS = 0;',
  ]

  await conexao.query("SET time_zone = '+00:00'")
  // Todas as tabelas são lidas no mesmo instante do banco.
  await conexao.query('START TRANSACTION WITH CONSISTENT SNAPSHOT')
  const [tabelas] = await conexao.query({ sql: "SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'", rowsAsArray: true })

  for (const [tabela] of tabelas) {
    const [[[, criacao]]] = await conexao.query({ sql: `SHOW CREATE TABLE ${nome(tabela)}`, rowsAsArray: true })
    const [chave] = await conexao.query(`SHOW KEYS FROM ${nome(tabela)} WHERE Key_name = 'PRIMARY'`)
    const ordem = chave.length ? ` ORDER BY ${chave.map((coluna) => nome(coluna.Column_name)).join(', ')}` : ''
    const [registros] = await conexao.query({ sql: `SELECT * FROM ${nome(tabela)}${ordem}`, rowsAsArray: true })

    linhas.push('', `DROP TABLE IF EXISTS ${nome(tabela)};`, `${criacao};`)
    // Uma linha por registro, para dar para comparar dois backups.
    for (const registro of registros) {
      linhas.push(`INSERT INTO ${nome(tabela)} VALUES (${registro.map(literal).join(',')});`)
    }
  }

  await conexao.query('COMMIT')
  await conexao.end()
  linhas.push('', 'SET FOREIGN_KEY_CHECKS = 1;', '-- Backup completo')
  fs.writeFileSync(1, linhas.join('\n') + '\n')
}

copiar().catch((erro) => {
  console.error(`${erro.code || 'ERRO'}: ${erro.message.split('\n')[0]}`)
  process.exit(1)
})
