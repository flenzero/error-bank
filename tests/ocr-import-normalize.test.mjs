import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importOcrNormalize() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-ocr-normalize-"));

  try {
    await transpileLibModule("importTextBatches", tempDir);
    await transpileLibModule("markdownTable", tempDir);
    await transpileLibModule("text", tempDir);
    await transpileLibModule("ocrImportNormalize", tempDir, (source) =>
      source
        .replace('from "./importTextBatches"', 'from "./importTextBatches.cjs"')
        .replace('from "./markdownTable"', 'from "./markdownTable.cjs"')
        .replace('from "./text"', 'from "./text.cjs"'),
    );

    return await import(pathToFileURL(join(tempDir, "ocrImportNormalize.cjs")).href);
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

test("OCR normalize maps checkmark option rows to A/B/C/D", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    [
      "12. 企业财务评价的内容应当包括（ ）。",
      "√ 盈利能力",
      "√ 偿债能力",
      "× 营运能力",
      "√ 成长能力",
      "参考答案        我的答案",
      "ABD | ABCD",
      "解析",
      "选项ABD当选、选项C不当选。",
    ].join("\n"),
  );

  assert.match(text, /A\.\s*盈利能力/);
  assert.match(text, /B\.\s*偿债能力/);
  assert.match(text, /C\.\s*营运能力/);
  assert.match(text, /D\.\s*成长能力/);
  assert.match(text, /参考答案：ABD/);
  assert.doesNotMatch(text, /我的答案/);
});

test("OCR normalize rewrites common OCR mark artifacts and drops noise lines", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    [
      "多项选择题",
      "8 理利能力",
      "v 偿债能力",
      "x 营运能力",
      "v 成长能力",
      "v EEE",
      "v A",
      "| 解析",
      "本题考查沃尔评分法。",
    ].join("\n"),
  );

  assert.match(text, /A\.\s*理利能力/);
  assert.match(text, /B\.\s*偿债能力/);
  assert.match(text, /C\.\s*营运能力/);
  assert.match(text, /D\.\s*成长能力/);
  assert.doesNotMatch(text, /\bEEE\b/);
  assert.match(text, /^解析$/m);
});

test("OCR normalize rebuilds missing options from explanation phrases", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    [
      "20:58                   Hel 67",
      "斯尔免费题库",
      "(多项选择题 )            内标记 | 人@ 设置",
      "12,",
      "现代所使用的沃尔评分法相较于原来已经有了很大的",
      "变化,它认为企业财务评价的内容应当包括 (",
      ") 。",
      "8 理利能力",
      "解析",
      "",
      "参考答案：ABD答案解析",
      "",
      "本题考查沃尔评分法。现代社会与沃尔的时代相比,已有",
      "很大变化。一般认为企业财务评价的内容首先是盈利能",
      "力,其次是偿债能力,最后是成长能力,选项ABD当选、",
      "选项C不当选。",
    ].join("\n"),
  );

  assert.match(text, /A\.\s*盈利能力/);
  assert.match(text, /B\.\s*偿债能力/);
  assert.match(text, /C\.\s*(?:（OCR未识别）|营运能力)/);
  assert.match(text, /D\.\s*成长能力/);
  assert.match(text, /参考答案[:：]ABD/);
  assert.match(text, /答案解析/);
  assert.doesNotMatch(text, /斯尔免费题库/);
  assert.doesNotMatch(text, /Hel 67/);
  assert.doesNotMatch(text, /内标记/);
});

test("OCR normalize keeps Markdown tables intact", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    [
      "1. 根据下表，甲公司应确认的收入为（ ）万元。",
      "| 项目 | 金额 |",
      "|-|-|",
      "| 设置费 | 100 |",
      "| 服务费 | 25 |",
      "A. 100",
      "B. 125",
      "参考答案：B",
    ].join("\n"),
  );

  assert.match(
    text,
    /\| 项目 \| 金额 \|\n\| --- \| --- \|\n\| 设置费 \| 100 \|\n\| 服务费 \| 25 \|/,
  );
  assert.match(text, /A\. 100\nB\. 125/);
  assert.match(text, /参考答案:B/);
});

test("OCR normalize turns tab-separated rows into a table but keeps tab-aligned options", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    [
      "1. 根据下表计算利润（ ）。",
      "项目\t2023年\t2024年",
      "收入\t500\t650",
      "成本\t300\t420",
      "A. 100\tB. 200",
      "C. 230\tD. 300",
      "答案：C",
    ].join("\n"),
  );

  assert.match(
    text,
    /\| 项目 \| 2023年 \| 2024年 \|\n\| --- \| --- \| --- \|\n\| 收入 \| 500 \| 650 \|\n\| 成本 \| 300 \| 420 \|/,
  );
  assert.match(text, /A\. 100\tB\. 200\nC\. 230\tD\. 300/);
});

test("OCR normalize only drops toolbar lines, not text that mentions 设置", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    ["设置", "内标记  设置", "股权质押的设置", "设置费", "参考答案", "ABD"].join("\n"),
  );

  assert.deepEqual(text.split("\n"), ["股权质押的设置", "设置费", "参考答案", "ABD"]);
});

test("OCR normalize output is stable when run twice", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const once = normalizeOcrImportText(
    ["题干", "| a | b |", "| 1 | 2 |", "项目\t金额", "收入\t5"].join("\n"),
  );
  assert.equal(normalizeOcrImportText(once), once);
});

test("OCR normalize keeps tab-aligned journal entries as lines, not a table", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    [
      "(2) 抵销分录：",
      "借：股本\t20 000",
      "资本公积\t9 000",
      "盈余公积\t3 200",
      "未分配利润—年末\t5 800",
      "商誉\t3 600",
      "贷：长期股权投资—乙公司\t34 000",
      "少数股东权益\t7 600",
    ].join("\n"),
  );

  assert.doesNotMatch(text, /\|/);
  assert.match(text, /借[:：]股本\s+20 000/);
  assert.match(text, /贷[:：]长期股权投资—乙公司\s+34 000/);
});

test("OCR normalize keeps circled numbers while still folding full-width text", async () => {
  const { normalizeOcrImportText } = await importOcrNormalize();
  const text = normalizeOcrImportText(
    [
      "下列说法中，正确的有（ ）。",
      "①存货应按成本与可变现净值孰低计量",
      "②固定资产应计提折旧",
      "A．①②",
      "B．②③",
      "| 合并财务报表 |",
      "| --- |",
      "| ①将子公司的评估增值调整为公允价值<br>借：存货 1 100 |",
    ].join("\n"),
  );

  assert.match(text, /^①存货/m);
  assert.match(text, /^A\.\s*①②$/m);
  assert.match(text, /\| ①将子公司/);
  // Full-width punctuation is still folded.
  assert.match(text, /借:存货 1 100/);
});
