#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

WORKER_NAME="${WORKER_NAME:-error-bank}"
ENV_FILE="${ENV_FILE:-.env.production.local}"
BACKUP_BEFORE_UPDATE="${BACKUP_BEFORE_UPDATE:-1}"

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

: "${CLOUDFLARE_D1_DATABASE_NAME:=error-bank-prod}"
: "${CLOUDFLARE_WORKER_CUSTOM_DOMAIN:=error-bank.18181788.xyz}"

if [[ -z "${CLOUDFLARE_D1_DATABASE_ID:-}" ]]; then
  die "缺少 CLOUDFLARE_D1_DATABASE_ID。请先运行 npm run deploy 完成首次部署。"
fi

export CLOUDFLARE_D1_DATABASE_NAME
export CLOUDFLARE_D1_DATABASE_ID
export CLOUDFLARE_WORKER_CUSTOM_DOMAIN

ensure_wrangler_login

if [[ "$BACKUP_BEFORE_UPDATE" != "0" ]]; then
  mkdir -p backups
  backup_file="backups/error-bank-$(date +%Y%m%d-%H%M%S).sql"
  log "更新前导出 D1 备份: $backup_file"
  npx wrangler d1 export "$CLOUDFLARE_D1_DATABASE_NAME" --remote --skip-confirmation --output="$backup_file"
fi

log "运行 lint"
npm run lint

log "运行测试"
npm test

log "部署 Worker 到 https://$CLOUDFLARE_WORKER_CUSTOM_DOMAIN"
npm run deploy:cloudflare -- --name "$WORKER_NAME"

printf "\n更新完成： https://%s\n" "$CLOUDFLARE_WORKER_CUSTOM_DOMAIN"
