#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

SERVER="${SERVER:-https://error-bank.18181788.xyz}"

DOC_FINANCE="${DOC_FINANCE:-/Users/TJ/Desktop/财务错题库/财务管理错题整合0724.docx}"
DOC_ECONOMIC_LAW="${DOC_ECONOMIC_LAW:-/Users/TJ/Desktop/财务错题库/中级经济法错题整理0724(1).docx}"

log() {
  printf "\n==> %s\n" "$*"
}

log "导入财务管理错题库到 ${SERVER}"
python3 scripts/import-docx.py "$DOC_FINANCE" \
  --server "$SERVER" \
  --bank-name "财务管理错题整合0724"

log "导入中级经济法错题库到 ${SERVER}"
python3 scripts/import-docx.py "$DOC_ECONOMIC_LAW" \
  --server "$SERVER" \
  --bank-name "中级经济法错题整理0724"

printf "\n两个错题库导入完成。\n"
