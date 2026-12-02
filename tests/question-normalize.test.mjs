import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importQuestionNormalize() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-question-normalize-"));

  try {
    await transpileLibModule("types", tempDir);
    await transpileLibModule("text", tempDir);
    await transpileLibModule("questionNormalize", tempDir, (source) =>
      source
        .replace('from "./types"', 'from "./types.cjs"')
        .replace('from "./text"', 'from "./text.cjs"'),
    );

    return await import(pathToFileURL(join(tempDir, "questionNormalize.cjs")).href);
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

test("single choice import tolerates punctuated option ids and answer prefixes", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();
  const question = normalizeQuestionInput({
    type: "single",
    category: "",
    stem: "下列关于合同成立的说法正确的是？",
    options: [
      { id: "A.", text: "A. 承诺生效时合同成立" },
      { id: "（B）", text: "（B）要约发出时合同成立" },
      { id: "C、", text: "C、合同永远不成立" },
    ],
    answer: ["答案：A"],
    explanation: "解析",
    source: "ai",
  });

  assert.equal(question.type, "single");
  assert.deepEqual(question.options, [
    { id: "A", text: "承诺生效时合同成立" },
    { id: "B", text: "要约发出时合同成立" },
    { id: "C", text: "合同永远不成立" },
  ]);
  assert.deepEqual(question.answer, ["A"]);
});

test("multiple choice import splits combined answers", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();
  const question = normalizeQuestionInput({
    type: "multiple",
    category: "民法",
    stem: "下列哪些属于民事法律事实？",
    options: [
      { id: "A", text: "出生" },
      { id: "B", text: "纯粹心理活动" },
      { id: "C", text: "死亡" },
      { id: "D", text: "尚未表达的意思" },
    ],
    answer: ["正确答案：A、C"],
    explanation: "",
    source: "ai",
  });

  assert.equal(question.type, "multiple");
  assert.deepEqual(question.answer, ["A", "C"]);
});

test("multiple choice import accepts compact answer strings", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();
  const question = normalizeQuestionInput({
    type: "multiple",
    category: "民法",
    stem: "下列哪些情形可能导致合同无效？",
    options: [
      { id: "A.", text: "A. 违反法律强制性规定" },
      { id: "B.", text: "B. 双方真实意思表示" },
      { id: "C.", text: "C. 恶意串通损害他人合法权益" },
      { id: "D.", text: "D. 标的合法" },
    ],
    answer: ["AC"],
    explanation: "",
    source: "ai",
  });

  assert.deepEqual(question.answer, ["A", "C"]);
});

test("choice import extracts inline options when AI leaves them in the stem", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();
  const question = normalizeQuestionInput({
    type: "single",
    category: "民法",
    stem: [
      "下列关于诉讼时效的说法正确的是？",
      "A. 可以由当事人约定延长",
      "B. 人民法院不得主动适用",
      "C. 永远不会中止",
      "D. 只能适用于物权请求权",
      "答案：B",
    ].join(" "),
    options: [],
    answer: ["B"],
    explanation: "",
    source: "ai",
  });

  assert.equal(question.stem, "下列关于诉讼时效的说法正确的是？");
  assert.deepEqual(question.options, [
    { id: "A", text: "可以由当事人约定延长" },
    { id: "B", text: "人民法院不得主动适用" },
    { id: "C", text: "永远不会中止" },
    { id: "D", text: "只能适用于物权请求权" },
  ]);
});

test("choice import extracts checkmark style options from stem", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();
  const question = normalizeQuestionInput({
    type: "multiple",
    category: "财管",
    stem: [
      "企业财务评价的内容应当包括（ ）。",
      "√ 盈利能力",
      "√ 偿债能力",
      "× 营运能力",
      "√ 成长能力",
    ].join("\n"),
    options: [],
    answer: ["参考答案：ABD 我的答案：ABCD"],
    explanation: "选项ABD当选。",
    source: "ai",
  });

  assert.equal(question.stem.normalize("NFKC"), "企业财务评价的内容应当包括( )。");
  assert.deepEqual(question.options, [
    { id: "A", text: "盈利能力" },
    { id: "B", text: "偿债能力" },
    { id: "C", text: "营运能力" },
    { id: "D", text: "成长能力" },
  ]);
  assert.deepEqual(question.answer, ["A", "B", "D"]);
});

test("judge import keeps yes and no style answers", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();
  const correct = normalizeQuestionInput({
    type: "judge",
    category: "民法",
    stem: "民事主体从事民事活动应当遵循诚信原则。",
    options: [],
    answer: ["答案：是"],
    explanation: "",
    source: "ai",
  });
  const wrong = normalizeQuestionInput({
    type: "judge",
    category: "民法",
    stem: "所有合同均自成立时立即生效。",
    options: [],
    answer: ["不是"],
    explanation: "",
    source: "ai",
  });

  assert.deepEqual(correct.answer, ["正确"]);
  assert.deepEqual(wrong.answer, ["错误"]);
});

test("table cells that start with option letters stay in the stem", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();
  const stem = [
    "根据下表，应选择的方案是（ ）。",
    "| 方案 | 净现值 |",
    "| --- | --- |",
    "| A. 甲方案 | 120 |",
    "| B. 乙方案 | 90 |",
  ].join("\n");
  const question = normalizeQuestionInput({
    type: "single",
    stem,
    options: [
      { id: "A", text: "甲方案" },
      { id: "B", text: "乙方案" },
    ],
    answer: ["A"],
    source: "ai",
  });

  assert.equal(question.stem, stem);
  assert.deepEqual(question.options, [
    { id: "A", text: "甲方案" },
    { id: "B", text: "乙方案" },
  ]);
});

test("essay answers keep circled step numbers while widths are normalized", async () => {
  const { normalizeQuestionInput } = await importQuestionNormalize();

  const question = normalizeQuestionInput({
    type: "essay",
    stem: "（1）编制购买日的抵销分录。",
    answer: ["①将子公司的评估增值调整为公允价值\n借：存货 1 100\n②抵权益：\n未分配利润 2 800（合计 33 000）"],
    source: "ai",
  });

  assert.deepEqual(question.answer, [
    "①将子公司的评估增值调整为公允价值\n借:存货 1 100\n②抵权益:\n未分配利润 2 800(合计 33 000)",
  ]);
});
