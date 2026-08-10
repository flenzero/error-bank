#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE="${ENV_FILE:-.env.production.local}"
DB_NAME="${DB_NAME:-error-bank-prod}"
OUTPUT="${1:-}"

log() {
  printf "\n==> %s\n" "$*"
}

die() {
  printf "错误: %s\n" "$*" >&2
  exit 1
}

load_env_file() {
  if [[ -f "$ENV_FILE" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$ENV_FILE"
    set +a
  fi
}

ensure_wrangler_login() {
  if npx wrangler whoami >/dev/null 2>&1; then
    return
  fi

  log "Wrangler 尚未登录，开始登录 Cloudflare"
  npx wrangler login
}

load_env_file

: "${CLOUDFLARE_D1_DATABASE_NAME:=${DB_NAME}}"

if [[ -z "$OUTPUT" ]]; then
  mkdir -p backups
  OUTPUT="backups/${CLOUDFLARE_D1_DATABASE_NAME}-$(date +%Y%m%d-%H%M%S).sql"
else
  mkdir -p "$(dirname "$OUTPUT")"
fi

ensure_wrangler_login

log "导出 D1 数据库: $CLOUDFLARE_D1_DATABASE_NAME"
npx wrangler d1 export "$CLOUDFLARE_D1_DATABASE_NAME" --remote --skip-confirmation --output="$OUTPUT"

printf "\n数据库已导出：%s\n" "$OUTPUT"
