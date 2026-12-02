import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importMarkdownTable() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-markdown-table-"));

  try {
    const source = await readFile(new URL("../lib/markdownTable.ts", import.meta.url), "utf8");
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    await writeFile(join(tempDir, "markdownTable.cjs"), result.outputText);
    return await import(pathToFileURL(join(tempDir, "markdownTable.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

const tableShapes = (blocks) =>
  blocks.map((block) =>
    block.kind === "table" ? { header: block.header, rows: block.rows.length } : block.kind,
  );

test("one table stays one table", async () => {
  const { parseRichText } = await importMarkdownTable();

  const blocks = parseRichText(
    ["| 项目 | 金额 |", "| --- | --- |", "| 存货 | 1 100 |", "| 应收账款 | 100 |"].join("\n"),
  );
  assert.deepEqual(tableShapes(blocks), [{ header: ["项目", "金额"], rows: 2 }]);
});

test("back-to-back tables split where a header and separator start again", async () => {
  const { parseRichText } = await importMarkdownTable();

  // Vision OCR writes the three answer tables of one screenshot without blank lines.
  const blocks = parseRichText(
    [
      "| 母公司 | 合并报表 |",
      "| --- | --- |",
      "| 借:长期股权投资 | ①调整为公允价值 |",
      "| 母公司 | 合并报表 |",
      "| --- | --- |",
      "|  | ②抵权益 |",
      "| 母公司 | 合并报表 |",
      "| --- | --- |",
      "|  | 其中:合并商誉 |",
    ].join("\n"),
  );
  assert.deepEqual(tableShapes(blocks), [
    { header: ["母公司", "合并报表"], rows: 1 },
    { header: ["母公司", "合并报表"], rows: 1 },
    { header: ["母公司", "合并报表"], rows: 1 },
  ]);
});

test("a body row that repeats the header starts a new table", async () => {
  const { parseRichText } = await importMarkdownTable();

  const blocks = parseRichText(
    [
      "| 母公司 | 合并报表 |",
      "| --- | --- |",
      "| 借:长期股权投资 | ①调整为公允价值 |",
      "| 母公司 | 合并报表 |",
      "|  | ②抵权益 |",
      "| 母公司 | 合并报表 |",
      "|  | 其中:合并商誉 |",
    ].join("\n"),
  );
  assert.deepEqual(tableShapes(blocks), [
    { header: ["母公司", "合并报表"], rows: 1 },
    { header: ["母公司", "合并报表"], rows: 1 },
    { header: ["母公司", "合并报表"], rows: 1 },
  ]);
});

test("split tables survive the protect and restore round trip", async () => {
  const { parseRichText, protectTables, restoreTables } = await importMarkdownTable();

  const text = [
    "答案如下：",
    "| 甲 | 乙 |",
    "| --- | --- |",
    "| 1 | 2 |",
    "| 甲 | 乙 |",
    "| 3 | 4 |",
  ].join("\n");
  const { text: masked, tables } = protectTables(text);
  assert.equal(tables.length, 2);
  assert.deepEqual(tableShapes(parseRichText(restoreTables(masked, tables))), [
    "text",
    { header: ["甲", "乙"], rows: 1 },
    { header: ["甲", "乙"], rows: 1 },
  ]);
});
