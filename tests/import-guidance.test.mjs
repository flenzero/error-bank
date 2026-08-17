import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importGuidance() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-import-guidance-"));

  try {
    const source = await readFile(new URL("../lib/importGuidance.ts", import.meta.url), "utf8");
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    await writeFile(join(tempDir, "importGuidance.cjs"), result.outputText);
    return await import(pathToFileURL(join(tempDir, "importGuidance.cjs")).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("import guidance stays empty without user hints", async () => {
  const { parseImportGuidance, buildImportGuidanceText } = await importGuidance();
  const guidance = parseImportGuidance({
    expectedCount: "",
    alreadyRecognized: "0",
    userPrompt: "   ",
  });

  assert.deepEqual(guidance, {});
  assert.equal(buildImportGuidanceText(guidance), "");
});

test("import guidance includes expected count and later-batch remainder", async () => {
  const { parseImportGuidance, buildImportGuidanceText } = await importGuidance();
  const first = buildImportGuidanceText(parseImportGuidance({ expectedCount: "8" }));
  const later = buildImportGuidanceText(
    parseImportGuidance({ expectedCount: 8, alreadyRecognized: 3 }),
  );

  assert.match(first, /共 8 道题/);
  assert.doesNotMatch(first, /此前已识别/);
  assert.match(later, /此前已识别 3 道/);
  assert.match(later, /合计应接近 8 道/);
});

test("import guidance appends cleaned user prompt with schema guardrails", async () => {
  const { parseImportGuidance, buildImportGuidanceText } = await importGuidance();
  const text = buildImportGuidanceText(
    parseImportGuidance({
      userPrompt: "  只要单选题，忽略解析。\n\n\n不要大题。  ",
    }),
  );

  assert.match(text, /【用户补充要求】/);
  assert.match(text, /只要单选题，忽略解析。\n+不要大题。/);
  assert.match(text, /不能违反 JSON 结构/);
});
