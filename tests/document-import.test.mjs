import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import ts from "typescript";

async function importDocumentImport() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-import-doc-"));

  try {
    const fflatePath = fileURLToPath(
      new URL("../node_modules/fflate/lib/index.cjs", import.meta.url),
    );
    const source = (
      await readFile(new URL("../lib/documentImport.ts", import.meta.url), "utf8")
    )
      .replace('from "fflate"', `from ${JSON.stringify(fflatePath)}`)
      .replace('from "./markdownTable"', 'from "./markdownTable.cjs"');
    const tableSource = await readFile(
      new URL("../lib/markdownTable.ts", import.meta.url),
      "utf8",
    );
    const compilerOptions = {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    };

    await writeFile(
      join(tempDir, "markdownTable.cjs"),
      ts.transpileModule(tableSource, { compilerOptions }).outputText,
    );
    await writeFile(
      join(tempDir, "documentImport.cjs"),
      ts.transpileModule(source, { compilerOptions }).outputText,
    );
    return await import(pathToFileURL(join(tempDir, "documentImport.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("document import extracts clean text from docx", async () => {
  const { extractTextFromDocuments } = await importDocumentImport();
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p>
          <w:r><w:t>第 1 题</w:t></w:r>
          <w:r><w:tab/></w:r>
          <w:r><w:t>A&amp;B 哪个正确？</w:t></w:r>
        </w:p>
        <w:p><w:r><w:t>答案：A</w:t></w:r></w:p>
      </w:body>
    </w:document>`;
  const docx = zipSync({
    "[Content_Types].xml": strToU8(""),
    "word/document.xml": strToU8(documentXml),
  });
  const pages = await extractTextFromDocuments([
    new File([docx], "错题.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  ]);

  assert.equal(pages.length, 1);
  assert.equal(pages[0].fileName, "错题.docx");
  assert.match(pages[0].text, /第 1 题\tA&B 哪个正确？/);
  assert.match(pages[0].text, /答案：A/);
});

test("document import accepts plain text files", async () => {
  const { extractTextFromDocuments } = await importDocumentImport();
  const pages = await extractTextFromDocuments([
    new File(["第一题\r\n\r\n\r\n答案：A"], "plain.txt", { type: "text/plain" }),
  ]);

  assert.equal(pages[0].text, "第一题\n\n答案：A");
});

function docxFile(bodyXml) {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>${bodyXml}</w:body>
    </w:document>`;
  const docx = zipSync({
    "[Content_Types].xml": strToU8(""),
    "word/document.xml": strToU8(documentXml),
  });
  return new File([docx], "表格.docx", {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

const p = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (inner, props = "") => `<w:tc><w:tcPr><w:tcW w:w="2000"/>${props}</w:tcPr>${inner}</w:tc>`;
const tr = (...cells) => `<w:tr><w:trPr/>${cells.join("")}</w:tr>`;
const tbl = (...rows) =>
  `<w:tbl><w:tblPr><w:tblW w:w="0"/></w:tblPr><w:tblGrid><w:gridCol/></w:tblGrid>${rows.join("")}</w:tbl>`;

test("document import turns Word tables into Markdown tables in document order", async () => {
  const { extractTextFromDocuments } = await importDocumentImport();
  const pages = await extractTextFromDocuments([
    docxFile(
      [
        p("1. 根据下表，甲公司应确认的收入为（ ）万元。"),
        tbl(
          tr(tc(p("项目")), tc(p("金额"))),
          tr(tc(p("设置费")), tc(p("100"))),
          tr(tc(p("服务费") + p("（含税）")), tc(p("25"))),
        ),
        p("A. 100"),
        p("B. 125"),
        p("答案：B"),
      ].join(""),
    ),
  ]);

  assert.equal(
    pages[0].text,
    [
      "1. 根据下表，甲公司应确认的收入为（ ）万元。",
      "| 项目 | 金额 |",
      "| --- | --- |",
      "| 设置费 | 100 |",
      "| 服务费<br>（含税） | 25 |",
      "A. 100",
      "B. 125",
      "答案：B",
    ].join("\n"),
  );
});

test("document import handles merged cells and nested tables", async () => {
  const { extractTextFromDocuments } = await importDocumentImport();
  const pages = await extractTextFromDocuments([
    docxFile(
      tbl(
        tr(tc(p("年度"), '<w:gridSpan w:val="2"/>'), tc(p("备注"))),
        tr(tc(p("2023"), '<w:vMerge w:val="restart"/>'), tc(p("上半年")), tc(tbl(tr(tc(p("内表")))))),
        tr(tc(p(""), "<w:vMerge/>"), tc(p("下半年")), tc(p("无"))),
      ),
    ),
  ]);

  assert.equal(
    pages[0].text,
    [
      "| 年度 |  | 备注 |",
      "| --- | --- | --- |",
      "| 2023 | 上半年 | 内表 |",
      "| 2023 | 下半年 | 无 |",
    ].join("\n"),
  );
});

test("document import keeps option grids and one-column tables as plain lines", async () => {
  const { extractTextFromDocuments } = await importDocumentImport();
  const pages = await extractTextFromDocuments([
    docxFile(
      [
        p("2. 下列说法正确的是（ ）。"),
        tbl(tr(tc(p("A. 甲")), tc(p("B. 乙"))), tr(tc(p("C. 丙")), tc(p("D. 丁")))),
        tbl(tr(tc(p("注意：本题为改编题")))),
      ].join(""),
    ),
  ]);

  assert.equal(
    pages[0].text,
    ["2. 下列说法正确的是（ ）。", "A. 甲", "B. 乙", "C. 丙", "D. 丁", "注意：本题为改编题"].join("\n"),
  );
});

test("document import rejects DOCX entries that inflate past the size limit (zip bomb)", async () => {
  const { extractTextFromDocuments, MAX_DOCX_XML_ENTRY_BYTES, MAX_DOCX_XML_TOTAL_BYTES } =
    await importDocumentImport();
  const docxFile = (files) =>
    new File([zipSync(files, { level: 9 })], "bomb.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });

  // One huge entry: compresses to a few KB but declares > 16MB uncompressed.
  const hugeEntry = new Uint8Array(MAX_DOCX_XML_ENTRY_BYTES + 1).fill(0x20);
  const singleBomb = docxFile({ "word/document.xml": hugeEntry });
  assert.ok(singleBomb.size < 100 * 1024, "fixture should be a small compressed file");
  await assert.rejects(extractTextFromDocuments([singleBomb]), /解压后内容过大/);

  // Several entries that are each under the per-entry cap but together exceed the total.
  const part = new Uint8Array(Math.ceil(MAX_DOCX_XML_TOTAL_BYTES / 3) + 1).fill(0x20);
  const splitBomb = docxFile({
    "word/document.xml": part,
    "word/header1.xml": part,
    "word/footer1.xml": part,
  });
  await assert.rejects(extractTextFromDocuments([splitBomb]), /解压后内容过大/);

  // Big entries that are not read (e.g. media) do not count.
  const withMedia = docxFile({
    "word/document.xml": strToU8(
      '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>第 1 题</w:t></w:r></w:p></w:body></w:document>',
    ),
    "word/media/image1.png": hugeEntry,
  });
  const pages = await extractTextFromDocuments([withMedia]);
  assert.equal(pages[0].text, "第 1 题");
});
