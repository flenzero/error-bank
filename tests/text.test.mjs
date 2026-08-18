import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importText() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-text-"));

  try {
    const source = await readFile(new URL("../lib/text.ts", import.meta.url), "utf8");
    const result = ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    const outputPath = join(tempDir, "text.cjs");
    await writeFile(outputPath, result.outputText);
    return await import(pathToFileURL(outputPath).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function question(id, stem, options, fingerprint = "") {
  return {
    id,
    stem,
    options,
    fingerprint,
  };
}

test("similar exam stems are duplicates at 90% but not exact matches", async () => {
  const { findDuplicateQuestion, questionComparisonText } = await importText();
  const left = {
    stem: "根据票据法律制度的规定，下列关于支票记载事项的表述中，错误的是（  ）。",
    options: [
      { id: "A", text: "支票金额可以授权补记" },
      { id: "B", text: "支票收款人名称可以授权补记" },
      { id: "C", text: "支票出票日期可以授权补记" },
      { id: "D", text: "支票付款人名称不得授权补记" },
    ],
  };
  const right = question(
    "other",
    "根据票据法律制度的规定，下列关于汇票记载事项的表述中，错误的是（  ）。",
    [
      { id: "A", text: "汇票金额可以授权补记" },
      { id: "B", text: "汇票收款人名称可以授权补记" },
      { id: "C", text: "汇票出票日期可以授权补记" },
      { id: "D", text: "汇票付款人名称不得授权补记" },
    ],
  );
  right.fingerprint = questionComparisonText(right);

  const similar = findDuplicateQuestion(left, [right]);
  const exact = findDuplicateQuestion(left, [right], 1);

  assert.ok(similar);
  assert.equal(similar.questionId, "other");
  assert.ok(similar.similarity >= 0.9);
  assert.equal(exact, null);
});

test("identical fingerprints still count as exact duplicates", async () => {
  const { findDuplicateQuestion, questionComparisonText } = await importText();
  const input = {
    stem: "根据物权法律制度的规定，不动产抵押权自登记时设立。",
    options: [
      { id: "正确", text: "正确" },
      { id: "错误", text: "错误" },
    ],
  };
  const existing = question("other", input.stem, input.options);
  existing.fingerprint = questionComparisonText(input);
  existing.explanation = "原解析";

  const exact = findDuplicateQuestion(input, [existing], 1);
  assert.ok(exact);
  assert.equal(exact.questionId, "other");
  assert.equal(exact.similarity, 1);
  assert.equal(exact.explanation, "原解析");
});

test("explanationDiffers ignores empty incoming text and surrounding whitespace", async () => {
  const { explanationDiffers } = await importText();
  assert.equal(explanationDiffers("原解析", "原解析"), false);
  assert.equal(explanationDiffers("原解析", "  原解析  "), false);
  assert.equal(explanationDiffers("原解析", "新解析"), true);
  assert.equal(explanationDiffers("", "新解析"), true);
  assert.equal(explanationDiffers("原解析", ""), false);
  assert.equal(explanationDiffers("原解析", "   "), false);
});
