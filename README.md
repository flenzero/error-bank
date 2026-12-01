# 花笺错题

内部使用的移动端错题库网页应用。不做账号体系，线上用一个共享访问口令（`APP_PASSCODE`）保护接口；题库和题目保存在服务端 SQL 数据库中，文本类 AI 能力默认按 DeepSeek API 配置。

## 功能

- 错题库列表、新建、删除、改名
- 按单选、多选、判断、大题管理错题
- 按题型和知识点分类筛选，支持题干/解析搜索
- 手动添加错题
- 多图片导入，AI 识别后预览，勾选确认再入库
- DOCX/TXT/MD 文档导入，自动读取长文本并交给 AI 规整成多题预览
- 粘贴大段文字导入，自动分段解析后批量选择入库
- 题目相似度达到 90% 时按重复题跳过
- 顺序测试，答题后立即显示正确/错误和解析
- 随机考试、全量考试，交卷后查看总结和逐题回顾

## 本地运行

```bash
npm install
npm run dev
```

打开 `http://localhost:3000/`。

## AI 配置

**API Key 只从环境变量读取，不写进任何文件。** `lib/aiConfig.ts` 会被打包进服务端 Worker，它 import 的文件内容会原样编进 `dist/server`，所以密钥绝不能放在 `config/` 里。

线上（Cloudflare Worker Secret）：

```bash
npx wrangler secret put DEEPSEEK_API_KEY --name error-bank
# 可选
npx wrangler secret put GEMINI_API_KEY --name error-bank
npx wrangler secret put OPENAI_API_KEY --name error-bank
```

本地开发：复制 `.dev.vars.example` 为 `.dev.vars`（已 gitignore），填入 `DEEPSEEK_API_KEY=...`，再 `npm run dev`。

非敏感配置（provider、模型名、提示词）在已提交的 `config/ai.settings.json`，也可以用环境变量覆盖：

```bash
AI_TEXT_PROVIDER=deepseek
DEEPSEEK_MODEL=deepseek-v4-flash
```

旧的 `config/ai.config.json` 已不再被读取（仍在 `.gitignore` 里）。把其中的 key 挪到 `.dev.vars` / Worker Secret 后可以删掉它；如果这个 key 曾经被构建进 `dist/` 并部署过，建议在 DeepSeek 控制台轮换（作废并重建）。

上传图片导入错题的提示词在 `prompts.imageImport`。它要求 AI 只输出可入库的 JSON：题型只能是 `single`、`multiple`、`judge`、`essay`，判断题答案统一为“正确/错误”，选择题答案必须匹配选项 id。

图片导入可以一次选择多张。浏览器会在上传前把图片缩到最长边 1400px，并压缩到单张约 640KB 以内。

DeepSeek V4 API 是文本模型，不能直接读图。默认不需要额外 API：

1. Cloudflare Workers AI 视觉 OCR → DeepSeek（部署后默认，免费额度内可用）。
2. 失败时回退：浏览器选项色块裁剪 OCR → DeepSeek。
3. 可选：配置 `OPENAI_API_KEY` / `AI_IMAGE_PROVIDER=openai` 作为增强，不是必需。

没有视觉能力时，其他题库功能仍可使用。

## 访问口令（APP_PASSCODE）

应用部署在公网域名上。设置 Worker Secret 后，所有 `/api/*` 请求都需要先在页面输入口令：

```bash
openssl rand -base64 24   # 生成一个足够长的随机口令
npx wrangler secret put APP_PASSCODE --name error-bank
```

- 登录后浏览器保存 30 天有效的 `HttpOnly; Secure; SameSite=Strict` cookie（内容是用口令签名的过期时间，不含口令本身）。修改 `APP_PASSCODE` 会让所有已登录设备失效。
- 未设置 `APP_PASSCODE` 时（本地开发默认）不需要登录。要在本地试登录页，可在 `.dev.vars` 里设置。
- 脚本可以用 `Authorization: Bearer <口令>` 访问 API；`scripts/import-docx.py` 会自动读取环境变量 `APP_PASSCODE`。
- 不想维护口令时，可以改用 Cloudflare Access（Zero Trust → Access → Applications 给域名加一层邮箱登录），无需改代码。

服务端还会拒绝过大的请求：JSON 接口必须是 `Content-Type: application/json`；单批导入文字不超过 12000 字；单次提交不超过 100 道题；题干/解析/参考答案每项不超过 20000 字；DOCX 中正文 XML 解压后超过 16MB（合计 24MB）会被拒绝。

## 网页批量导入

题库页面右上角进入“批量导入”，可以选择：

- 图片：支持多张图片；优先视觉模型识图，再用 DeepSeek 结构化错题（无视觉能力时才回退浏览器 OCR）。
- 文档：支持 `.docx`、`.txt`、`.md`；应用会读取文档文字，再分段交给 DeepSeek 规整。
- 文本：直接粘贴大段题目文字，自动分段解析。

AI 识别后会先出现多题预览。疑似重复题默认不勾选，“只选未重复”也会保持重复题未选；最终只有勾选的题目会提交入库，服务端仍会再次按 90% 相似度跳过重复题。

## 命令行导入 Word 错题文档

```bash
python3 scripts/import-docx.py "/path/to/错题整理.docx" --bank-name "中级经济法错题整理0724"
```

导入会走应用 API，所以需要先启动：

```bash
npm run dev
```

脚本会自动创建或复用同名题库，并使用应用里的 90% 相似度规则跳过重复题。导入到已设置口令的线上环境时：

```bash
APP_PASSCODE='你的口令' python3 scripts/import-docx.py "/path/to/错题整理.docx" --server https://error-bank.18181788.xyz
```

## 数据

`.openai/hosting.json` 声明了 `DB` 数据库绑定；本地开发由 Wrangler/Miniflare 提供本地 D1 数据库。表结构入口在 `db/schema.ts`，运行接口时会自动建表。

## 验证

```bash
npm run lint
npm test
```
