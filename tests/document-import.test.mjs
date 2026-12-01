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
    ).replace('from "fflate"', `from ${JSON.stringify(fflatePath)}`);
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });

    await writeFile(join(tempDir, "documentImport.cjs"), result.outputText);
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
