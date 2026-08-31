import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importEssay() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-essay-"));

  try {
    const textSource = stripImports(
      await readFile(new URL("../lib/text.ts", import.meta.url), "utf8"),
    );
    const essaySource = stripImports(
      await readFile(new URL("../lib/essay.ts", import.meta.url), "utf8"),
    );
    const result = ts.transpileModule(`${textSource}\n${essaySource}`, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    const outputPath = join(tempDir, "essay.cjs");
    await writeFile(outputPath, result.outputText);
    return await import(pathToFileURL(outputPath).href);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function stripImports(source) {
  return source.replace(/^import[\s\S]*?from\s+["'][^"']+["'];\n/gm, "");
}

test("continuation stems parse into a sub-question without keeping the case marker", async () => {
  const { parseEssayQuestion } = await importEssay();
  const parsed = parseEssayQuestion({
    stem: "（续上题案情）（1-4）甲企业是否可以代张某行使其在乙合伙企业中的权利？并说明理由。",
    answer: ["不可以"],
  });

  assert.equal(parsed.continuation, true);
  assert.equal(parsed.passage, "");
  assert.equal(parsed.parts.length, 1);
  assert.equal(parsed.parts[0].label, "（1-4）");
  assert.match(parsed.parts[0].prompt, /甲企业是否可以代张某/);
  assert.equal(parsed.parts[0].answer, "不可以");
});

test("same essay passage with a new sub-question is an append, not a skip", async () => {
  const { findImportDuplicate } = await importEssay();
  const existing = {
    id: "essay-1",
    type: "essay",
    stem: "【案情背景】2023年12月，张某到期无法向甲公司支付货款。\n\n（1）孙某的抗辩是否成立？",
    answer: ["（1）不成立"],
    explanation: "",
    options: [],
    fingerprint: "",
  };
  const incoming = {
    type: "essay",
    stem: "【案情背景】2023年12月，张某到期无法向甲公司支付货款。\n\n（1-4）甲企业是否可以代张某行使其在乙合伙企业中的权利？并说明理由。",
    answer: ["不可以"],
    explanation: "",
    options: [],
  };

  const match = findImportDuplicate(incoming, [existing]);
  assert.ok(match);
  assert.equal(match.questionId, "essay-1");
  assert.equal(match.appendParts.length, 1);
  assert.match(match.appendParts[0].prompt, /甲企业是否可以代张某/);
});

test("same essay passage and same sub-question is a skip", async () => {
  const { findImportDuplicate } = await importEssay();
  const existing = {
    id: "essay-1",
    type: "essay",
    stem: "【案情背景】2023年12月，张某到期无法向甲公司支付货款。\n\n（1-4）甲企业是否可以代张某行使其在乙合伙企业中的权利？并说明理由。",
    answer: ["不可以"],
    options: [],
    fingerprint: "",
  };
  const incoming = {
    type: "essay",
    stem: existing.stem,
    answer: ["不可以"],
    options: [],
  };

  const match = findImportDuplicate(incoming, [existing]);
  assert.ok(match);
  assert.equal(match.appendParts.length, 0);
});

test("continuation appends to the current batch essay rather than an older bank essay", async () => {
  const { findImportDuplicate, mergeEssayInput } = await importEssay();
  const older = {
    id: "old",
    type: "essay",
    stem: "【案情背景】另一则完全不同的案情。",
    answer: ["见解析"],
    options: [],
    fingerprint: "",
  };
  const current = {
    id: "current",
    type: "essay",
    stem: "【案情背景】2023年12月，张某到期无法向甲公司支付货款。",
    answer: ["符合法律规定"],
    options: [],
    fingerprint: "",
  };
  const incoming = {
    type: "essay",
    stem: "（续上题案情）（1-4）甲企业是否可以代张某行使其在乙合伙企业中的权利？并说明理由。",
    answer: ["不可以"],
    options: [],
  };

  const match = findImportDuplicate(incoming, [older, current], {
    continuationParents: [current],
  });
  assert.ok(match);
  assert.equal(match.questionId, "current");
  assert.equal(match.appendParts.length, 1);

  const merged = mergeEssayInput(current, incoming);
  assert.match(merged.stem, /张某到期无法向甲公司支付货款/);
  assert.match(merged.stem, /甲企业是否可以代张某/);
  assert.match(merged.answer[0], /符合法律规定/);
  assert.match(merged.answer[0], /不可以/);
});
