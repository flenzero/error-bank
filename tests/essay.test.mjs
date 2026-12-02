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

test("sub-question answers split even when the answer writes labels with other bracket widths", async () => {
  const { parseEssayQuestion } = await importEssay();
  const parsed = parseEssayQuestion({
    stem: [
      "甲公司取得乙公司 80% 的股权。",
      "（1）购买日资料：①乙公司股东权益总额为 32 000 万元。",
      "要求（根据答案整理）：编制购买日的相关分录。",
      "（2）接上例，资料一：乙公司 2×26 年实现净利润 10 500 万元。",
    ].join("\n"),
    answer: [
      [
        "(1)",
        "| 母公司:个别财务报表 | 合并财务报表(购买日) |",
        "| --- | --- |",
        "| 借:长期股权投资 30 000 | 借:存货 1 100 |",
        "",
        "(2)",
        "第一步:调整子公司的评估增值或评估减值",
        "借:存货 1 100",
      ].join("\n"),
    ],
  });

  assert.equal(parsed.parts.length, 2);
  assert.match(parsed.parts[0].answer, /^\| 母公司:个别财务报表/);
  assert.doesNotMatch(parsed.parts[0].answer, /第一步/);
  assert.match(parsed.parts[1].answer, /^第一步/);
});

test("a label at the start of a line wins over the same label inside a sentence", async () => {
  const { parseEssayQuestion } = await importEssay();
  const parsed = parseEssayQuestion({
    stem: "案情：甲公司与乙公司签订合同。\n（1）合同是否成立？\n（2）乙公司能否解除合同？",
    answer: ["（1）成立。理由同第（2）问所述的要约规则。\n（2）可以解除。"],
  });

  assert.equal(parsed.parts[0].answer, "成立。理由同第（2）问所述的要约规则。");
  assert.equal(parsed.parts[1].answer, "可以解除。");
});

test("answers are shown per sub-question only when the split hides nothing", async () => {
  const { splitEssayAnswerForDisplay } = await importEssay();
  const stem = "案情：甲公司与乙公司签订合同。\n（1）合同是否成立？\n（2）乙公司能否解除合同？";

  assert.deepEqual(
    splitEssayAnswerForDisplay({ stem, answer: ["(1) 成立。\n\n(2) 可以解除。"] }),
    [
      { label: "（1）", answer: "成立。" },
      { label: "（2）", answer: "可以解除。" },
    ],
  );
  // Text before the first label would disappear in the split view.
  assert.equal(splitEssayAnswerForDisplay({ stem, answer: ["参考答案如下：\n（1）成立。\n（2）可以解除。"] }), null);
  // A sub-question whose label is missing from the answer.
  assert.equal(splitEssayAnswerForDisplay({ stem, answer: ["（1）成立，乙公司可以解除。"] }), null);
  // One sub-question, or none: shown whole as before.
  assert.equal(splitEssayAnswerForDisplay({ stem: "（1）合同是否成立？", answer: ["（1）成立。"] }), null);
  assert.equal(splitEssayAnswerForDisplay({ stem: "简述合同成立的要件。", answer: ["要约和承诺。"] }), null);
});

test("“接上例” stems, with or without a “补充例题” tag, are continuations", async () => {
  const { isEssayContinuationStem, parseEssayQuestion } = await importEssay();

  assert.equal(isEssayContinuationStem("补充例题 接上例，已知下列资料："), true);
  assert.equal(isEssayContinuationStem("【补充例题】接上例：资料一"), true);
  assert.equal(isEssayContinuationStem("承上题（2）计算商誉。"), true);
  assert.equal(isEssayContinuationStem("补充例题 甲公司2×26年1月1日取得乙公司80%的股权。"), false);
  assert.equal(isEssayContinuationStem("甲公司接上例中的乙公司"), false);

  const parsed = parseEssayQuestion({
    stem: "补充例题 接上例，已知下列资料：\n资料一：乙公司股东权益总额为38 000万元。",
    answer: ["第一步：调整"],
  });
  assert.equal(parsed.parts.length, 1);
  assert.match(parsed.parts[0].prompt, /^已知下列资料：/);

  // A label right after the marker and its colon is still the sub-question label.
  const labeled = parseEssayQuestion({ stem: "续上题：（2）计算商誉。", answer: ["3 600"] });
  assert.equal(labeled.parts[0].label, "（2）");
});

test("an unlabeled “接上例” question merges into the previous essay as numbered parts", async () => {
  const { annotateImportDuplicates, mergeEssayInput, splitEssayAnswerForDisplay } = await importEssay();

  const first = {
    type: "essay",
    stem: "补充例题 甲公司取得乙公司80%的股权。\n已知：\n①乙公司股东权益总额为32 000万元。",
    answer: ["| 母公司:个别财务报表 | 合并财务报表(购买日) |\n| --- | --- |\n| 借:长期股权投资 30 000 | ①调整为公允价值 |"],
    options: [],
  };
  const second = {
    type: "essay",
    stem: "补充例题 接上例，已知下列资料：\n资料一：乙公司股东权益总额为38 000万元。",
    answer: ["第一步:调整子公司的评估增值\n借:存货 1 100"],
    options: [],
  };

  const [firstResult, secondResult] = annotateImportDuplicates([first, second], []);
  assert.equal(firstResult.duplicate, null);
  assert.equal(secondResult.duplicate?.questionId, "preview-0");
  assert.equal(secondResult.duplicate?.appendParts.length, 1);

  const merged = mergeEssayInput(first, second);
  assert.match(merged.stem, /^（1） 补充例题 甲公司/);
  assert.match(merged.stem, /\n（2） 已知下列资料：/);
  // The label goes on its own line so the answer table keeps its header row.
  assert.match(merged.answer[0], /^（1）\n\| 母公司:个别财务报表 \|/);

  const parts = splitEssayAnswerForDisplay({ ...merged, type: "essay" });
  assert.deepEqual(parts?.map((part) => part.label), ["（1）", "（2）"]);
  assert.match(parts[0].answer, /^\| 母公司/);
  assert.match(parts[1].answer, /^第一步/);
});

test("merged parts keep their numbers and only new or clashing parts are renumbered", async () => {
  const { mergeEssayInput } = await importEssay();

  const parent = {
    stem: "案情：甲公司。\n（1）计算A。\n（2）计算B。",
    answer: ["（1）A=1\n（2）B=2"],
  };

  const unlabeled = mergeEssayInput(parent, { stem: "接上例，计算C。", answer: ["C=3"] });
  assert.match(unlabeled.stem, /（1） 计算A。\n\n（2） 计算B。\n\n（3） 计算C。/);
  assert.match(unlabeled.answer[0], /（3） C=3$/);

  const clashing = mergeEssayInput(parent, { stem: "接上例（1）计算D。", answer: ["（1）D=4"] });
  assert.match(clashing.stem, /（3） 计算D。$/);
  assert.match(clashing.answer[0], /（3） D=4$/);
});
