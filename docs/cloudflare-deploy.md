# Cloudflare 部署

本项目推荐部署到 Cloudflare Workers + D1，并用独立子域名访问：

```text
error-bank.18181788.xyz
```

这样不需要 VPS、Nginx、PM2 或数据库服务器，也不会影响原服务器上的其他项目。

## 1. 域名接入 Cloudflare

如果你的域名还不在 Cloudflare：

1. 登录 Cloudflare。
2. 添加主域名 `18181788.xyz`。
3. 按 Cloudflare 提示去域名注册商修改 Nameserver。
4. 等 Cloudflare 显示域名状态为 Active。

如果主域名已经在 Cloudflare，直接跳到下一步。

## 2. 登录 Wrangler

在项目根目录执行：

```bash
npx wrangler login
npx wrangler whoami
```

如果服务器或 CI 不能打开浏览器，可以改用 `CLOUDFLARE_API_TOKEN`。

## 3. 创建 D1 数据库

首次部署脚本会自动创建或复用 `error-bank-prod`，一般不需要手动创建。

脚本会把真实的 D1 `database_id` 写入 `.env.production.local`：

```env
CLOUDFLARE_D1_DATABASE_NAME=error-bank-prod
CLOUDFLARE_D1_DATABASE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
CLOUDFLARE_WORKER_CUSTOM_DOMAIN=error-bank.18181788.xyz
```

注意：本项目代码里数据库绑定名必须是 `DB`。

## 4. 配置部署环境变量

项目已经固定使用：

```bash
export CLOUDFLARE_D1_DATABASE_NAME="error-bank-prod"
export CLOUDFLARE_D1_DATABASE_ID="首次部署脚本自动写入"
export CLOUDFLARE_WORKER_CUSTOM_DOMAIN="error-bank.18181788.xyz"
```

也可以把这些非敏感配置保存到 `.env.production.local`，以后部署不用每次重新 export：

```env
CLOUDFLARE_D1_DATABASE_NAME=error-bank-prod
CLOUDFLARE_D1_DATABASE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
CLOUDFLARE_WORKER_CUSTOM_DOMAIN=error-bank.18181788.xyz
```

如果 Wrangler 提示需要账号 ID，再设置：

```bash
export CLOUDFLARE_ACCOUNT_ID="你的 Cloudflare account id"
```

Account ID 可以在 Cloudflare Dashboard 右侧栏或 `npx wrangler whoami` 输出里找到。

## 5. 配置 AI 密钥

文字模型使用 DeepSeek：

```bash
npx wrangler secret put DEEPSEEK_API_KEY --name error-bank
```

图片识别（无需额外付费 API）优先级：

1. **Cloudflare Workers AI 视觉 OCR（默认推荐）**  
   部署配置已绑定 `AI`。重新 `npm run update` 后会自动用 Workers AI（Llama 视觉 + Moondream 回退）识图，再交给 DeepSeek 结构化。只需要你现有的 DeepSeek Key。

2. **浏览器本地 OCR（自动回退）**  
   视觉识别失败时，会用浏览器端 PP-OCRv6 small（`ppu-paddle-ocr`）本地识别，并复用选项色块裁剪增强，再交给 DeepSeek。

3. **可选 OpenAI（有 Key 才用）**  
   只有额外配置了 `OPENAI_API_KEY` 且未绑定 Workers AI 时才会用到；不是必需。

模型和 provider 这类非敏感配置可以放在 `.env.production.local`：

```env
AI_TEXT_PROVIDER=deepseek
AI_IMAGE_PROVIDER=deepseek
DEEPSEEK_MODEL=deepseek-v4-flash
OPENAI_MODEL=gpt-5-mini
```

敏感信息不要写进 `config/` 目录或代码仓库：服务端只从 Worker Secret / 环境变量读取 API Key（本地开发用 `.dev.vars`，见 `.dev.vars.example`）。非敏感的模型名和提示词在 `config/ai.settings.json`。

### 访问口令

应用部署在公网域名上，部署前请设置共享访问口令，否则任何知道域名的人都能读取、导出、删除题库并消耗 AI 额度：

```bash
openssl rand -base64 24
npx wrangler secret put APP_PASSCODE --name error-bank
```

设置后打开网页会先显示口令输入页；`/api/*` 未登录时返回 401。也可以改用 Cloudflare Access 保护整个域名（无需改代码）。

## 6. 本地验证

```bash
npm run lint
npm test
```

## 7. 部署

```bash
npm run deploy
```

部署成功后，Cloudflare 会把 `error-bank.18181788.xyz` 作为 Worker 的 Custom Domain，并自动处理 DNS 记录和 HTTPS 证书。

## 8. 验证线上服务

打开：

```text
https://error-bank.18181788.xyz
```

再测试：

```text
https://error-bank.18181788.xyz/api/banks
```

正常情况下，第一次访问 API 会自动创建 D1 表结构。设置了 `APP_PASSCODE` 时，直接打开 `/api/banks` 会返回 401，需要先在首页输入口令，或用：

```bash
curl -H "Authorization: Bearer $APP_PASSCODE" https://error-bank.18181788.xyz/api/banks
```

## 后续更新

后续更新代码时，不要重新创建 D1 数据库。继续使用同一个：

```text
CLOUDFLARE_D1_DATABASE_NAME
CLOUDFLARE_D1_DATABASE_ID
```

然后直接重新部署：

```bash
npm run update
```

日常快速更新、不想每次导出 SQL 备份时：

```bash
npm run update:quick
# 或
bash scripts/cloudflare-update.sh --no-backup
```

需要备份时仍用 `npm run update`，或单独执行 `npm run db:export`。

只要 D1 的 `database_id` 不变，线上题库数据会继续保留。部署 Worker 只更新代码和静态资源，不会清空数据库。

会影响数据的操作包括：删除 D1 数据库、重新创建数据库后换了 `database_id`、手动执行 `DELETE`/`DROP` SQL、或未来引入破坏性数据库迁移。

## 查看数据库数据

方式一：Cloudflare Dashboard

1. 进入 Cloudflare Dashboard。
2. 打开 D1 SQL Database。
3. 选择 `error-bank-prod`。
4. 进入 Console 或 Query 页面执行 SQL。

方式二：Wrangler 命令行

查看表：

```bash
npx wrangler d1 execute error-bank-prod --remote --command="SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name;"
```

查看题库：

```bash
npx wrangler d1 execute error-bank-prod --remote --command="SELECT id, name, created_at, updated_at FROM banks ORDER BY updated_at DESC LIMIT 20;"
```

查看最近题目：

```bash
npx wrangler d1 execute error-bank-prod --remote --command="SELECT id, bank_id, type, category, substr(stem, 1, 80) AS stem, created_at FROM questions ORDER BY created_at DESC LIMIT 20;"
```

查看数量：

```bash
npx wrangler d1 execute error-bank-prod --remote --command="SELECT COUNT(*) AS bank_count FROM banks; SELECT COUNT(*) AS question_count FROM questions;"
```

导出备份：

```bash
npm run db:export
```

也可以指定导出文件：

```bash
npm run db:export -- backups/manual-export.sql
```

## 导入 Word 错题库到真实库

把桌面上的两个 Word 文档导入到 Cloudflare 真实 D1 数据库：

```bash
npm run db:import-docx
```

默认导入目标：

```text
https://error-bank.18181788.xyz
```

默认导入文件：

```text
/Users/TJ/Desktop/财务错题库/财务管理错题整合0724.docx
/Users/TJ/Desktop/财务错题库/中级经济法错题整理0724(1).docx
```

脚本会复用同名题库，并按应用里的重复题规则跳过已存在的重复题。因此中途网络中断后可以安全重跑。

## 常见问题

如果提示缺少 `DB`，说明 D1 绑定没有生效，检查 `CLOUDFLARE_D1_DATABASE_ID` 是否设置，以及部署输出里的 `d1_databases` 是否包含 `binding: "DB"`。

如果自定义域名失败，先确认这个子域名没有已有 DNS 记录。Cloudflare Custom Domain 不能建在已有 CNAME 的 hostname 上。

如果图片识别提示未配置 `OPENAI_API_KEY`，说明 Worker Secret 没设置成功，重新执行：

```bash
npx wrangler secret put OPENAI_API_KEY --name error-bank
npm run update
```
