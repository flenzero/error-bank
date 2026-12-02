import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importTextBatches() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-text-batches-"));

  try {
    const source = await readFile(new URL("../lib/importTextBatches.ts", import.meta.url), "utf8");
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });

    await writeFile(join(tempDir, "importTextBatches.cjs"), result.outputText);
    return await import(pathToFileURL(join(tempDir, "importTextBatches.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("text import batches split numbered documents into small question groups", async () => {
  const { buildImportTextBatches } = await importTextBatches();
  const text = [
    "单选题",
    ...Array.from({ length: 14 }, (_, index) => {
      const number = index + 1;
      return [
        `${number}. 第 ${number} 道题的题干是什么？`,
        "A. 选项 A",
        "B. 选项 B",
        "C. 选项 C",
        "D. 选项 D",
        "答案：A",
        "解析：测试解析。",
      ].join("\n");
    }),
  ].join("\n");

  const batches = buildImportTextBatches([{ fileName: "many.docx", text }], "文档");

  assert.equal(batches.length, 3);
  for (const batch of batches) {
    const questionStarts = batch.match(/(?:^|\n)\d+[.．、)]\s/g) ?? [];
    assert.ok(questionStarts.length <= 6);
    assert.match(batch, /不要只返回前几题/);
  }
});

test("text import batches use overlapping fallback chunks without question markers", async () => {
  const { buildImportTextBatches } = await importTextBatches();
  const longText = Array.from(
    { length: 520 },
    (_, index) => `这是一行没有题号的导入文本 ${index}，用于测试普通长文本兜底切分。`,
  )
    .join("\n");
  const batches = buildImportTextBatches([{ fileName: "plain.txt", text: longText }], "文本");

  assert.ok(batches.length > 1);
  assert.match(batches[0], /导入批次 1\//);
  assert.match(batches[1], /没有题号的导入文本/);
});

test("text import memory keeps previous tail and recognized question summaries", async () => {
  const { buildImportBatchMemory } = await importTextBatches();
  const previousText = Array.from({ length: 120 }, (_, index) => `上一小批第 ${index} 行内容`)
    .join("\n");
  const memory = buildImportBatchMemory(previousText, [
    {
      type: "single",
      category: "合同法",
      stem: "上一小批已经识别出的题目一",
      answer: ["A"],
    },
    {
      type: "multiple",
      category: "票据法",
      stem: "上一小批已经识别出的题目二",
      answer: ["B", "C"],
    },
  ]);

  assert.match(memory, /上一小批原文尾部/);
  assert.match(memory, /上一小批已识别题目摘要/);
  assert.match(memory, /合同法/);
  assert.match(memory, /答案：A/);
  assert.match(memory, /答案：B、C/);
  assert.ok(memory.length < 3200);
});

test("an unnumbered stem before the first numbered line is kept", async () => {
  const { buildImportTextBatches } = await importTextBatches();
  const text = [
    "补充例题 甲公司 2×26 年 1 月 1 日以定向增发本公司普通股票的方式，取得乙公司 80% 的股权。",
    "甲公司并购乙公司属于非同一控制下的企业合并。",
    "已知：",
    "(1) 乙公司股东权益总额为 32 000 万元，其中：",
    "股本 20 000 万元",
    "(2) 购买日评估增值或减值的相关资料",
    "【答案】",
    "借：长期股权投资——乙公司 30 000",
  ].join("\n");

  const batches = buildImportTextBatches([{ fileName: "case.jpg", text }], "图片");

  assert.equal(batches.length, 1);
  assert.match(batches[0], /补充例题 甲公司 2×26 年 1 月 1 日/);
  assert.match(batches[0], /非同一控制下的企业合并/);
  assert.ok(batches[0].indexOf("补充例题") < batches[0].indexOf("(1) 乙公司股东权益"));
});

test("section headers still prefix every question block", async () => {
  const { buildImportTextBatches } = await importTextBatches();
  const question = (number) =>
    [`${number}. 第 ${number} 题题干？`, "A. 甲", "B. 乙", "答案：A"].join("\n");
  const text = ["单选题", ...Array.from({ length: 8 }, (_, index) => question(index + 1))].join("\n");

  const batches = buildImportTextBatches([{ fileName: "q.docx", text }], "文档");

  assert.equal(batches.length, 2);
  for (const batch of batches) assert.match(batch, /单选题/);
});
