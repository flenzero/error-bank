import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importPhoneChrome() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-phone-chrome-"));

  try {
    const source = await readFile(new URL("../lib/ocrPhoneChrome.ts", import.meta.url), "utf8");
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    await writeFile(join(tempDir, "ocrPhoneChrome.cjs"), result.outputText);
    return await import(pathToFileURL(join(tempDir, "ocrPhoneChrome.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

// A 1000px-tall page: the top 7% ends at y=70, the bottom 5% starts at y=950.
const line = (y, ...texts) =>
  texts.map((text, index) => ({ text, box: { x: 20 + index * 200, y, width: 150, height: 24 } }));
const texts = (lines) => lines.map((items) => items.map((item) => item.text).join(" "));

test("status bar and navigation lines at the edges are dropped", async () => {
  const { dropPhoneChromeLines } = await importPhoneChrome();

  const kept = dropPhoneChromeLines(
    [
      line(8, "22:445G", "63"),
      line(30, "‹", "返回", "3/20"),
      line(120, "1.下列关于存货的说法正确的是（ ）。"),
      line(960, "上一题", "答题卡", "下一题"),
    ],
    1000,
  );
  assert.deepEqual(texts(kept), ["1.下列关于存货的说法正确的是（ ）。"]);
});

test("document text right at the edges is kept", async () => {
  const { dropPhoneChromeLines } = await importPhoneChrome();

  // Lecture-note screenshots put real lines at the very top and bottom.
  const lines = [
    line(10, "补充例题 甲公司2×26年1月1日以定向增发本公司普通股股票的方式"),
    line(40, "8.抵损益"),
    line(500, "借:存货 1 100"),
    line(940, "=30 000-33 000×80%"),
    line(965, "=3 600(万元)"),
    line(975, "1 100"),
    line(985, "30 000 (3×10 000)"),
  ];
  assert.deepEqual(texts(dropPhoneChromeLines(lines, 1000)), texts(lines));
});

test("chrome-looking text in the middle of the page is kept", async () => {
  const { dropPhoneChromeLines } = await importPhoneChrome();

  const lines = [line(400, "上一题", "下一题"), line(500, "22:44 5G")];
  assert.deepEqual(texts(dropPhoneChromeLines(lines, 1000)), texts(lines));
});
