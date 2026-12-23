#!/bin/bash
# Backup do banco do Bolso. Tudo fica em ~/BolsoBackups, fora do repositório:
# os arquivos têm dados pessoais e nunca devem ir para o Git.
#
#   backup.sh           faz o backup só se o das 20h mais recente ainda faltar
#   backup.sh --agora   faz um backup agora, de qualquer forma
#
# Quem agenda é o scripts/instalar-backup.sh.

set -uo pipefail
umask 077
export LC_ALL=C

PASTA="${BOLSO_BACKUP_DIR:-$HOME/BolsoBackups}"
CONFIG="$PASTA/.config"
MUDANCAS="$PASTA/mudancas.log"
REGISTRO="$PASTA/backup.log"
DRIVE="${BOLSO_DRIVE:-bolso-drive}"
DRIVE_PASTA='Bolso-Backups'
HORA=20
TENTATIVAS="${BOLSO_TENTATIVAS:-3}"
ESPERA="${BOLSO_ESPERA:-60}"

registrar() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$REGISTRO"
}

notificar() {
  [ -n "${BOLSO_SEM_AVISO:-}" ] && return 0
  osascript -e "display notification \"$1\" with title \"Backup do Bolso\"" >/dev/null 2>&1 || true
}

falhar() {
  registrar "ERRO: $1"
  notificar "$1"
  exit 1
}

mais_recente() {
  find "$PASTA" -maxdepth 1 -name 'bolso-*.sql.gz' | sort | tail -n 1
}

mkdir -p "$PASTA" || exit 1
[ -f "$CONFIG/banco.json" ] ||
  falhar 'Credencial não encontrada. Rode scripts/instalar-backup.sh.'

anterior="$(mais_recente)"

# O último horário previsto: 20h de hoje, ou de ontem se ainda não deu 20h.
if [ "${1:-}" != '--agora' ]; then
  previsto="$(date "+%Y-%m-%d_${HORA}0000")"
  if [ "$(date '+%Y-%m-%d_%H%M%S')" \< "$previsto" ]; then
    previsto="$(date -v-1d "+%Y-%m-%d_${HORA}0000")"
  fi
  if [ -n "$anterior" ]; then
    feito="$(basename "$anterior" .sql.gz)"
    [ "${feito#bolso-}" \< "$previsto" ] || exit 0
  fi
fi

# Sobras de um backup interrompido (ex.: Mac desligado no meio).
find "$PASTA" -maxdepth 1 -type d -name '.tmp.*' -mmin +60 -exec rm -rf {} +
temporaria="$(mktemp -d "$PASTA/.tmp.XXXXXX")" || falhar 'Não foi possível criar a pasta temporária.'
trap 'rm -rf "$temporaria"' EXIT
dump="$temporaria/dump.sql"

tentativa=1
until node "$CONFIG/copiar-banco.js" >"$dump" 2>"$temporaria/erro"; do
  registrar "Tentativa $tentativa falhou: $(tail -n 1 "$temporaria/erro")"
  [ "$tentativa" -ge "$TENTATIVAS" ] && falhar 'Não foi possível copiar o banco. Os backups anteriores continuam salvos.'
  tentativa=$((tentativa + 1))
  sleep "$ESPERA"
done

# Um dump cortado no meio não pode passar por backup bom.
tail -n 1 "$dump" | grep -q '^-- Backup completo$' || falhar 'O backup veio incompleto e foi descartado.'
grep -q '^CREATE TABLE `lancamentos`' "$dump" || falhar 'O backup veio sem os lançamentos e foi descartado.'

arquivo="bolso-$(date '+%Y-%m-%d_%H%M%S').sql.gz"
gzip -9 -n -c "$dump" >"$temporaria/$arquivo" && gzip -t "$temporaria/$arquivo" ||
  falhar 'Não foi possível compactar o backup.'
mv "$temporaria/$arquivo" "$PASTA/$arquivo" || falhar 'Não foi possível salvar o backup.'

# Registra o que mudou desde o backup anterior. Senhas, convites e códigos
# aparecem só com o id; as taxas do CDI são públicas e ficam de fora.
if [ -n "$anterior" ]; then
  gunzip -c "$anterior" | grep '^INSERT INTO ' >"$temporaria/antes"
  grep '^INSERT INTO ' "$dump" >"$temporaria/depois"
  awk '
    {
      split($0, partes, "`"); tabela = partes[2]
      inicio = index($0, " VALUES (") + 9
      valores = substr($0, inicio, length($0) - inicio - 1)
      id = valores; sub(/,.*/, "", id)
      chave = tabela " " id
      if (tabela == "cdi_diario") next
      if (tabela ~ /^(usuarios|convites|recuperar_senha|confirmacoes_exclusao)$/) oculto[chave] = 1
    }
    ANTES { antes[chave] = valores; next }
    {
      if (!(chave in antes)) print "  CRIADO   " chave (oculto[chave] ? "" : ": " valores)
      else if (antes[chave] != valores) {
        print "  ALTERADO " chave
        if (!oculto[chave]) { print "    antes:  " antes[chave]; print "    depois: " valores }
      }
      delete antes[chave]
    }
    END { for (chave in antes) print "  EXCLUIDO " chave (oculto[chave] ? "" : ": " antes[chave]) }
  ' ANTES=1 "$temporaria/antes" ANTES=0 "$temporaria/depois" >"$temporaria/mudancas"
  {
    echo "== $arquivo (comparado com $(basename "$anterior"))"
    if [ -s "$temporaria/mudancas" ]; then cat "$temporaria/mudancas"; else echo '  Nada mudou.'; fi
  } >>"$MUDANCAS"
fi

registrar "OK: $arquivo ($(($(stat -f %z "$PASTA/$arquivo") / 1024 + 1)) KB)"

# Google Drive (opcional): só os .sql.gz sobem; os logs ficam neste Mac.
# Copia tudo o que ainda faltar lá, então uma falha se resolve no dia seguinte.
if command -v rclone >/dev/null && rclone listremotes 2>/dev/null | grep -qx "$DRIVE:"; then
  if rclone copy "$PASTA" "$DRIVE:$DRIVE_PASTA" --max-depth 1 --include 'bolso-*.sql.gz' 2>"$temporaria/erro"; then
    registrar 'OK: cópia no Google Drive'
  else
    registrar "ERRO no Google Drive: $(tail -n 1 "$temporaria/erro")"
    notificar 'O backup foi salvo no Mac, mas não subiu para o Google Drive.'
  fi
fi
