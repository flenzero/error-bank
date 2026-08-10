import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importOptionStripDetect() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-option-strip-"));

  try {
    const source = await readFile(new URL("../lib/optionStripDetect.ts", import.meta.url), "utf8");
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    await writeFile(join(tempDir, "optionStripDetect.cjs"), result.outputText);
    return await import(pathToFileURL(join(tempDir, "optionStripDetect.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("option strip merge injects A/B/C/D before analysis section", async () => {
  const { mergeOptionStripTexts } = await importOptionStripDetect();
  const merged = mergeOptionStripTexts(
    [
      "12. 企业财务评价的内容应当包括（ ）。",
      "8 乱码",
      "解析",
      "参考答案：ABD",
      "答案解析",
      "首先是盈利能力，其次是偿债能力，最后是成长能力。",
    ].join("\n"),
    ["盈利能力", "偿债能力", "营运能力", "成长能力"],
  );

  assert.match(merged, /A\.\s*盈利能力/);
  assert.match(merged, /B\.\s*偿债能力/);
  assert.match(merged, /C\.\s*营运能力/);
  assert.match(merged, /D\.\s*成长能力/);
  assert.match(merged, /参考答案：ABD/);
});
