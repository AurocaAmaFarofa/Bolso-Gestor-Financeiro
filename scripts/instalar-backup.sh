#!/bin/bash
# Instala o backup diário das 20h neste Mac. Rode de novo se a senha do banco
# ou o scripts/backup.sh mudar.
#
# O script e a credencial são copiados para ~/BolsoBackups porque o macOS pode
# impedir tarefas agendadas de lerem a pasta Documentos.

set -euo pipefail
umask 077

PROJETO="$(cd "$(dirname "$0")/.." && pwd)"
PASTA="${BOLSO_BACKUP_DIR:-$HOME/BolsoBackups}"
NOME='com.bolso.backup'
PLIST="$HOME/Library/LaunchAgents/$NOME.plist"
CAMINHO='/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'

command -v node >/dev/null && command -v npm >/dev/null || { echo 'Instale o Node.js primeiro.'; exit 1; }

mkdir -p "$PASTA/.config"
chmod 700 "$PASTA" "$PASTA/.config"
cp "$PROJETO/scripts/backup.sh" "$PASTA/backup.sh"
cp "$PROJETO/scripts/copiar-banco.js" "$PASTA/.config/copiar-banco.js"
chmod 700 "$PASTA/backup.sh"

# O mesmo driver do app, na mesma versão.
versao="$(node -p 'require(process.argv[1]).packages["node_modules/mysql2"].version' "$PROJETO/package-lock.json")"
npm install --prefix "$PASTA/.config" --no-audit --no-fund --ignore-scripts --loglevel=error "mysql2@$versao" >/dev/null

# Lê o .env sem mostrar nenhum valor.
node - "$PROJETO/.env" "$PASTA/.config" <<'JS'
const fs = require('fs')
const { parseEnv } = require('util')
const [, , env, destino] = process.argv
const v = parseEnv(fs.readFileSync(env, 'utf8'))
for (const nome of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
  if (!v[nome]) {
    console.error(`Falta ${nome} no .env`)
    process.exit(1)
  }
}
const ca = v.DB_SSL_CA && fs.existsSync(v.DB_SSL_CA) ? { ca: v.DB_SSL_CA } : {}
const config = {
  host: v.DB_HOST,
  port: Number(v.DB_PORT || 3306),
  user: v.DB_USER,
  password: v.DB_PASSWORD,
  database: v.DB_NAME,
  // Fora deste Mac, a conexão é sempre criptografada, diga o .env o que disser.
  ...((v.DB_SSL === 'true' || !['localhost', '127.0.0.1'].includes(v.DB_HOST)) && { ssl: ca }),
}
const arquivo = `${destino}/banco.json`
fs.writeFileSync(arquivo, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
fs.chmodSync(arquivo, 0o600)
JS

if [ "${1:-}" = '--sem-agendar' ]; then
  echo "Arquivos instalados em $PASTA (sem agendamento)."
  exit 0
fi

# 21h e 22h são novas chances: se o backup das 20h deu certo, não fazem nada.
# RunAtLoad cobre o caso de o Mac estar desligado às 20h.
mkdir -p "$(dirname "$PLIST")"
cat >"$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$NOME</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$PASTA/backup.sh</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$CAMINHO</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>20</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>21</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>22</integer><key>Minute</key><integer>0</integer></dict>
  </array>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>$PASTA/launchd.log</string>
</dict>
</plist>
XML
plutil -lint -s "$PLIST"
launchctl bootout "gui/$(id -u)/$NOME" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Backup agendado para as 20h. Arquivos em $PASTA"
