# 花笺错题

内部使用的移动端错题库网页应用。第一版不做账号体系，题库和题目保存在服务端 SQL 数据库中，文本类 AI 能力默认按 DeepSeek API 配置。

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

本地可直接编辑：

```bash
config/ai.config.json
```

默认配置：

```json
{
  "textProvider": "deepseek",
  "imageProvider": "deepseek",
  "deepseek": {
    "apiKey": "",
    "baseUrl": "https://api.deepseek.com",
    "model": "deepseek-v4-flash"
  },
  "prompts": {
    "imageImport": ["上传图片导入错题时使用的结构化提示词"]
  }
}
```

也可以用环境变量覆盖：

```bash
DEEPSEEK_API_KEY=your_key
DEEPSEEK_MODEL=deepseek-v4-flash
```

上传图片导入错题的提示词在 `prompts.imageImport`。它要求 AI 只输出可入库的 JSON：题型只能是 `single`、`multiple`、`judge`、`essay`，判断题答案统一为“正确/错误”，选择题答案必须匹配选项 id。

图片导入可以一次选择多张。浏览器会在上传前把图片缩到最长边 1400px，并压缩到单张约 640KB 以内。当前 `imageProvider` 为 DeepSeek 时，应用会先在浏览器用 Tesseract.js OCR 出中文/英文文字，再把 OCR 文本交给 DeepSeek 结构化成错题；如果改成 OpenAI 图片识别，则会按单批最多 8 张、单批约 640KB 分批请求 AI。

DeepSeek V4 API 是文本模型，不能直接读取图片。如果要继续使用“直接上传图片识别”，请把 `imageProvider` 改为 `openai`，并配置：

```bash
OPENAI_API_KEY=your_key
```

没有配置图片识别 provider 时，其他题库功能仍可使用，图片导入接口会返回配置提示。

## 网页批量导入

题库页面右上角进入“批量导入”，可以选择：

- 图片：支持多张图片；DeepSeek 配置下会先在浏览器 OCR，再用 DeepSeek 结构化错题。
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

脚本会自动创建或复用同名题库，并使用应用里的 90% 相似度规则跳过重复题。

## 数据

`.openai/hosting.json` 声明了 `DB` 数据库绑定；本地开发由 Wrangler/Miniflare 提供本地 D1 数据库。表结构入口在 `db/schema.ts`，运行接口时会自动建表。

## 验证

```bash
npm run lint
npm test
```
