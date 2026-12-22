const mysql = require('mysql2/promise')
const fs = require('fs')

const connection = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  // SSL obrigatório no TiDB Cloud. Se DB_SSL_CA apontar para um arquivo
  // existente, usa esse CA (Aiven); senão usa os CAs do sistema (TiDB).
  ...(process.env.DB_SSL === 'true' && {
    ssl: {
      ...(process.env.DB_SSL_CA &&
        fs.existsSync(process.env.DB_SSL_CA) && {
          ca: fs.readFileSync(process.env.DB_SSL_CA),
        }),
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
    },
  }),
})

module.exports = connection
