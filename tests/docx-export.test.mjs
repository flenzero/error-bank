import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importDocxExport() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-docx-"));

  try {
    await transpileLibModule("types", tempDir);
    await transpileLibModule("markdownTable", tempDir);
    await transpileLibModule("docxExport", tempDir, (source) =>
      source
        .replace('from "./types"', 'from "./types.cjs"')
        .replace('from "./markdownTable"', 'from "./markdownTable.cjs"'),
    );

    return await import(pathToFileURL(join(tempDir, "docxExport.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function transpileLibModule(name, tempDir, transform = (source) => source) {
  const source = transform(
    await readFile(new URL(`../lib/${name}.ts`, import.meta.url), "utf8"),
  );
  const result = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });

  await writeFile(join(tempDir, `${name}.cjs`), result.outputText);
}

test("Word export places AI analysis after the original explanation", async () => {
  const { buildBankExportDocx } = await importDocxExport();
  const docx = buildBankExportDocx(
    {
      id: "bank-1",
      name: "测试题库",
      createdAt: "2026-07-24T00:00:00.000Z",
      updatedAt: "2026-07-24T00:00:00.000Z",
      total: 1,
      counts: { single: 1, multiple: 0, judge: 0, essay: 0 },
    },
    [
      {
        id: "question-1",
        bankId: "bank-1",
        type: "single",
        category: "导出",
        stem: "这道题需要导出哪些解析？",
        options: [
          { id: "A", text: "只导出原解析" },
          { id: "B", text: "同时导出 AI 解析" },
        ],
        answer: ["B"],
        explanation: "题库原解析。",
        note: "这道题复习时要注意 AI 解析和原解析的区别。",
        aiExplanation: "AI 给出的分层解析。",
        aiEvidence: "依据题干与既定答案。",
        source: "manual",
        fingerprint: "question-1",
        createdAt: "2026-07-24T00:00:00.000Z",
        updatedAt: "2026-07-24T00:00:00.000Z",
      },
    ],
  );

  const documentText = new TextDecoder().decode(docx);
  const originalIndex = documentText.indexOf("📖 原解析");
  const noteIndex = documentText.indexOf("🗒️ 自定义注释");
  const aiIndex = documentText.indexOf("🤖 AI解析");
  const evidenceIndex = documentText.indexOf("🔎 依据来源");

  assert.notEqual(originalIndex, -1);
  assert.notEqual(noteIndex, -1);
  assert.notEqual(aiIndex, -1);
  assert.notEqual(evidenceIndex, -1);
  assert.ok(originalIndex < noteIndex);
  assert.ok(noteIndex < aiIndex);
  assert.ok(aiIndex < evidenceIndex);
  assert.match(documentText, /题库原解析。/);
  assert.match(documentText, /这道题复习时要注意 AI 解析和原解析的区别。/);
  assert.match(documentText, /AI 给出的分层解析。/);
  assert.match(documentText, /依据题干与既定答案。/);
});

test("Word export writes Markdown tables as real Word tables", async () => {
  const { buildBankExportDocx } = await importDocxExport();
  const docx = buildBankExportDocx(
    {
      id: "bank-1",
      name: "表格题库",
      createdAt: "2026-07-24T00:00:00.000Z",
      updatedAt: "2026-07-24T00:00:00.000Z",
      total: 1,
      counts: { single: 1, multiple: 0, judge: 0, essay: 0 },
    },
    [
      {
        id: "question-1",
        bankId: "bank-1",
        type: "single",
        category: "表格",
        stem: [
          "根据下表，营业利润为（ ）万元。",
          "| 项目 | 金额 |",
          "| --- | --- |",
          "| 收入 | 500 |",
          "| 成本<br>（含税） | 300 |",
        ].join("\n"),
        options: [
          { id: "A", text: "200" },
          { id: "B", text: "800" },
        ],
        answer: ["A"],
        explanation: "收入减成本。",
        note: "",
        aiExplanation: "",
        aiEvidence: "",
        source: "ai",
        fingerprint: "question-1",
        createdAt: "2026-07-24T00:00:00.000Z",
        updatedAt: "2026-07-24T00:00:00.000Z",
      },
    ],
  );

  const documentText = new TextDecoder().decode(docx);
  assert.equal((documentText.match(/<w:tbl>/g) ?? []).length, 1);
  assert.equal((documentText.match(/<w:tr>/g) ?? []).length, 3);
  assert.match(documentText, /<w:tblHeader\/>/);
  assert.match(documentText, />项目<\/w:t>/);
  assert.match(documentText, />成本<\/w:t>[\s\S]*?>（含税）<\/w:t>/);
  assert.doesNotMatch(documentText, /\| 项目 \|/);
  assert.ok(documentText.indexOf("根据下表") < documentText.indexOf("<w:tbl>"));
});
