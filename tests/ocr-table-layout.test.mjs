import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importOcrTableLayout() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-ocr-table-"));

  try {
    await transpileLibModule("markdownTable", tempDir);
    await transpileLibModule("ocrTableLayout", tempDir, (source) =>
      source.replace('from "./markdownTable"', 'from "./markdownTable.cjs"'),
    );
    return await import(pathToFileURL(join(tempDir, "ocrTableLayout.cjs")).href);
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

/** One OCR box: text at (x, y), 24px tall, 14px per character. */
const box = (text, x, y) => ({
  text,
  box: { x, y, width: text.length * 14, height: 24 },
  confidence: 0.9,
});

test("aligned multi-box OCR lines become a Markdown table", async () => {
  const { ocrLinesToText } = await importOcrTableLayout();
  const text = ocrLinesToText([
    [box("1. 根据下表计算营业利润（ ）万元。", 20, 10)],
    [box("项目", 40, 60), box("2023年", 260, 60), box("2024年", 460, 60)],
    [box("营业收入", 40, 100), box("500", 270, 100), box("650", 470, 100)],
    [box("营业成本", 40, 140), box("300", 270, 140), box("420", 470, 140)],
    [box("A. 200", 20, 190)],
    [box("B. 230", 20, 230)],
  ]);

  assert.equal(
    text,
    [
      "1. 根据下表计算营业利润（ ）万元。",
      "| 项目 | 2023年 | 2024年 |",
      "| --- | --- | --- |",
      "| 营业收入 | 500 | 650 |",
      "| 营业成本 | 300 | 420 |",
      "A. 200",
      "B. 230",
    ].join("\n"),
  );
});

test("empty cells keep their column", async () => {
  const { ocrLinesToText } = await importOcrTableLayout();
  const text = ocrLinesToText([
    [box("项目", 40, 60), box("期初", 260, 60), box("期末", 460, 60)],
    [box("存货", 40, 100), box("80", 470, 100)],
    [box("应收账款", 40, 140), box("30", 270, 140), box("45", 470, 140)],
  ]);

  assert.match(text, /^\| 存货 \|  \| 80 \|$/m);
});

test("quiz screenshot rows are not mistaken for tables", async () => {
  const { ocrLinesToText } = await importOcrTableLayout();
  const checkmarkOptions = ocrLinesToText([
    [box("√", 30, 100), box("盈利能力", 90, 100)],
    [box("√", 30, 160), box("偿债能力", 90, 160)],
    [box("×", 30, 220), box("营运能力", 90, 220)],
  ]);
  assert.equal(checkmarkOptions, "√ 盈利能力\n√ 偿债能力\n× 营运能力");

  const optionGrid = ocrLinesToText([
    [box("A. 甲公司", 30, 100), box("B. 乙公司", 330, 100)],
    [box("C. 丙公司", 30, 140), box("D. 丁公司", 330, 140)],
    [box("E. 戊公司", 30, 180), box("F. 己公司", 330, 180)],
  ]);
  assert.doesNotMatch(optionGrid, /\|/);

  const answerStrip = ocrLinesToText([
    [box("参考答案", 30, 100), box("我的答案", 330, 100)],
    [box("ABD", 30, 140), box("ABCD", 330, 140)],
    [box("正确", 30, 180), box("错误", 330, 180)],
  ]);
  assert.doesNotMatch(answerStrip, /\|/);
});

test("wrapped paragraph lines with stray gaps stay plain text", async () => {
  const { ocrLinesToText } = await importOcrTableLayout();
  const text = ocrLinesToText([
    [box("本题考查沃尔评分法。现代社会", 20, 100), box("与沃尔的时代相比", 300, 100)],
    [box("很大变化。一般认为企业", 20, 140), box("财务评价的内容首先是盈利能力", 200, 140)],
  ]);

  assert.doesNotMatch(text, /\|/);
});

test("journal entries with aligned amounts stay plain text", async () => {
  const { ocrLinesToText } = await importOcrTableLayout();
  const text = ocrLinesToText([
    [box("借：股本", 40, 60), box("20 000", 460, 60)],
    [box("资本公积", 80, 100), box("9 000", 470, 100)],
    [box("盈余公积", 80, 140), box("3 200", 470, 140)],
    [box("贷：长期股权投资", 60, 180), box("34 000", 460, 180)],
  ]);

  assert.doesNotMatch(text, /\|/);
  assert.match(text, /^借：股本 20 000$/m);
});
