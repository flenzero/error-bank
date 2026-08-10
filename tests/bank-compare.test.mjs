import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importBankCompare() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-compare-"));

  try {
    await transpileLibModule("text", tempDir);
    await transpileLibModule("bankCompare", tempDir, (source) =>
      source.replace('from "./text"', 'from "./text.cjs"'),
    );

    return await import(pathToFileURL(join(tempDir, "bankCompare.cjs")).href);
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

test("bank comparison separates duplicates and one-sided questions", async () => {
  const { compareQuestionSets } = await importBankCompare();
  const left = [
    question("left-1", "民法合同成立需要哪些条件？", "合同"),
    question("left-2", "行政处罚听证应当何时告知？", "行政法"),
  ];
  const right = [
    question("right-1", "民法合同成立需要哪些条件？", "合同"),
    question("right-2", "刑事诉讼中取保候审由谁执行？", "刑诉"),
  ];

  const result = compareQuestionSets(left, right);

  assert.equal(result.duplicatePairs.length, 1);
  assert.equal(result.duplicatePairs[0].left.id, "left-1");
  assert.equal(result.duplicatePairs[0].right.id, "right-1");
  assert.equal(result.leftOnly.length, 1);
  assert.equal(result.leftOnly[0].id, "left-2");
  assert.equal(result.rightOnly.length, 1);
  assert.equal(result.rightOnly[0].id, "right-2");
});

test("question copy input keeps content and drops bank-specific fields", async () => {
  const { questionToNewQuestionInput } = await importBankCompare();
  const input = questionToNewQuestionInput(
    question("left-1", "担保物权优先受偿的依据是什么？", "物权"),
  );

  assert.deepEqual(input, {
    type: "single",
    category: "物权",
    stem: "担保物权优先受偿的依据是什么？",
    options: [
      { id: "A", text: "法律规定" },
      { id: "B", text: "当事人心证" },
    ],
    answer: ["A"],
    explanation: "解析",
    note: "自定义注释",
    source: "manual",
  });
  assert.equal("id" in input, false);
  assert.equal("bankId" in input, false);
});

function question(id, stem, category) {
  return {
    id,
    bankId: "bank",
    type: "single",
    category,
    stem,
    options: [
      { id: "A", text: "法律规定" },
      { id: "B", text: "当事人心证" },
    ],
    answer: ["A"],
    explanation: "解析",
    note: "自定义注释",
    aiExplanation: "",
    aiEvidence: "",
    source: "manual",
    fingerprint: "",
    createdAt: "2026-07-30T00:00:00.000Z",
    updatedAt: "2026-07-30T00:00:00.000Z",
  };
}
