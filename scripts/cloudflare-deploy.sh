#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

WORKER_NAME="${WORKER_NAME:-error-bank}"
APP_DOMAIN="${APP_DOMAIN:-error-bank.18181788.xyz}"
DB_NAME="${DB_NAME:-error-bank-prod}"
ENV_FILE="${ENV_FILE:-.env.production.local}"
PLACEHOLDER_DB_ID="00000000-0000-4000-8000-000000000000"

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

find_existing_db_id() {
  local db_name="$1"
  local list_json

  if ! list_json="$(npx wrangler d1 list --json 2>/dev/null)"; then
    return
  fi

  printf "%s" "$list_json" | node -e '
const dbName = process.argv[1];
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const data = JSON.parse(input);
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(data.result)
      ? data.result
      : Array.isArray(data.databases)
        ? data.databases
        : [];
  const db = rows.find((item) => item.name === dbName || item.database_name === dbName);
  if (db) process.stdout.write(db.uuid || db.id || db.database_id || "");
});
' "$db_name"
}

create_db() {
  local db_name="$1"
  local create_output

  create_output="$(npx wrangler d1 create "$db_name")"
  printf "%s\n" "$create_output" >&2

  printf "%s" "$create_output" | node -e '
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const match = input.match(/["'"'"']?database_id["'"'"']?\s*[:=]\s*["'"'"']([^"'"'"']+)["'"'"']/);
  if (match) process.stdout.write(match[1]);
});
'
}

write_env_file() {
  local db_id="$1"

  {
    printf "CLOUDFLARE_D1_DATABASE_NAME=%s\n" "$DB_NAME"
    printf "CLOUDFLARE_D1_DATABASE_ID=%s\n" "$db_id"
    printf "CLOUDFLARE_WORKER_CUSTOM_DOMAIN=%s\n" "$APP_DOMAIN"
    printf "AI_TEXT_PROVIDER=%s\n" "${AI_TEXT_PROVIDER:-deepseek}"
    printf "AI_IMAGE_PROVIDER=%s\n" "${AI_IMAGE_PROVIDER:-deepseek}"
    printf "DEEPSEEK_BASE_URL=%s\n" "${DEEPSEEK_BASE_URL:-https://api.deepseek.com}"
    printf "DEEPSEEK_MODEL=%s\n" "${DEEPSEEK_MODEL:-deepseek-v4-flash}"
    printf "OPENAI_MODEL=%s\n" "${OPENAI_MODEL:-gpt-5-mini}"
    if [[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]]; then
      printf "CLOUDFLARE_ACCOUNT_ID=%s\n" "$CLOUDFLARE_ACCOUNT_ID"
    fi
  } > "$ENV_FILE"
}

upload_secret_from_env() {
  local key="$1"
  local value="${!key:-}"

  if [[ -z "$value" ]]; then
    return 1
  fi

  log "上传 Worker Secret: $key"
  printf "%s" "$value" | npx wrangler secret put "$key" --name "$WORKER_NAME"
}

load_env_file
ensure_wrangler_login

db_id="${CLOUDFLARE_D1_DATABASE_ID:-}"
if [[ "$db_id" == "$PLACEHOLDER_DB_ID" ]]; then
  db_id=""
fi

if [[ -z "$db_id" ]]; then
  log "查找 Cloudflare D1 数据库: $DB_NAME"
  db_id="$(find_existing_db_id "$DB_NAME")"
fi

if [[ -z "$db_id" ]]; then
  log "没有找到现有数据库，创建 D1 数据库: $DB_NAME"
  db_id="$(create_db "$DB_NAME")"
fi

if [[ -z "$db_id" ]]; then
  die "无法获得 D1 database_id，请检查 Wrangler 输出后重试。"
fi

write_env_file "$db_id"
log "已写入 ${ENV_FILE}，域名固定为 https://${APP_DOMAIN}"

export CLOUDFLARE_D1_DATABASE_NAME="$DB_NAME"
export CLOUDFLARE_D1_DATABASE_ID="$db_id"
export CLOUDFLARE_WORKER_CUSTOM_DOMAIN="$APP_DOMAIN"

log "首次部署 Worker"
BACKUP_BEFORE_UPDATE=0 bash scripts/cloudflare-update.sh

uploaded_secret=0
upload_secret_from_env DEEPSEEK_API_KEY && uploaded_secret=1 || true

if [[ "$uploaded_secret" == "0" ]]; then
  printf "\nAI Secret 未从当前环境变量自动上传。需要 AI 功能时执行：\n"
  printf "npx wrangler secret put DEEPSEEK_API_KEY --name %s\n" "$WORKER_NAME"
else
  printf "\n已上传当前环境变量中的 DeepSeek Secret。\n"
fi

printf "\n首次部署完成： https://%s\n" "$APP_DOMAIN"
