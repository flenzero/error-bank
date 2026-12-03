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

// A shortened copy of a real import: one case with two sub-questions whose
// requirements the AI wrote from the answers ("要求（根据答案整理）").
const CASE_HEAD =
  "补充例题 甲公司2×26年1月1日以定向增发本公司普通股股票的方式，取得乙公司80%的股权。甲公司定向增发普通股股票10000万股，市场价格每股为3元。";
const CASE_LINES = [
  "甲公司并购乙公司属于非同一控制下的企业合并，假定不考虑所得税、不考虑甲公司增发该普通股股票所发生的审计评估以及发行等相关的费用。",
  "已知：",
  "①乙公司股东权益总额为32 000万元，其中：",
  "| 股本 | 20 000 万元 |",
  "| --- | --- |",
  "| 资本公积 | 8 000 万元 |",
  "| 盈余公积 | 1 200 万元 |",
  "| 未分配利润 | 2 800 万元 |",
  "②购买日评估增值或减值的相关资料：应收账款账面价值3 920万元，公允价值3 820万元；存货账面价值20 000万元，公允价值21 100万元。",
  "资料一：乙公司2×26年12月31日股东权益总额为38 000万元。",
  "资料二：乙公司2×26年全年实现净利润10 500万元，当年提取盈余公积2 000万元、向股东分配现金股利4 500万元。",
  "资料三：截至2×26年12月31日，应收账款按购买日评估确认的金额收回；购买日发生评估增值的存货，当年已全部实现对外销售。",
];
const CASE_ANSWER_1 = [
  "母公司:个别财务报表",
  "借:长期股权投资——乙公司 30 000(3×10 000)",
  "贷:股本 10 000(面值)",
  "资本公积——股本溢价 20 000(倒挤)",
  "其中:合并商誉",
];
const CASE_ANSWER_1_TAIL = ["=30 000-33 000×80%", "=3 600(万元)"];
const CASE_ANSWER_2 = [
  "第一步:调整子公司的评估增值或评估减值",
  "借:存货 1 100",
  "贷:应收账款 100",
  "资本公积 1 000(倒挤)",
  "第二步:后续变动",
  "借:营业成本 1 100",
  "贷:存货 1 100",
];

function numberedCase({ head = false, tail = false, prompts = ["编制购买日合并财务报表相关的调整和抵销分录。", "编制2×26年12月31日合并财务报表相关的后续调整和抵销分录。"], answer2 = CASE_ANSWER_2 } = {}) {
  const passage = [...(head ? [CASE_HEAD] : []), ...CASE_LINES, "要求（根据答案整理）："].join("\n");
  const answer1 = [...CASE_ANSWER_1, ...(tail ? CASE_ANSWER_1_TAIL : [])].join("\n");
  return {
    type: "essay",
    stem: `${passage}\n\n（1）${prompts[0]}\n\n（2）${prompts[1]}`,
    answer: [`（1）${answer1}\n\n（2）${answer2.join("\n")}`],
    explanation: "",
    options: [],
  };
}

const inBank = (question, id = "essay-1") => ({ ...question, id, fingerprint: "" });
const count = (text, part) => text.split(part).length - 1;

test("an unnumbered essay re-imported with numbered parts is reorganized, not appended to", async () => {
  const { findImportDuplicate, hasAppendableEssayParts, mergeEssayInput, parseEssayQuestion } =
    await importEssay();
  // The bank copy has no sub-question labels: background, requirement and
  // the whole answer are one block.
  const block = {
    type: "essay",
    stem: [...CASE_LINES, "要求（根据答案整理）：编制购买日及2×26年合并财务报表相关调整、抵销分录。"].join("\n"),
    answer: [[...CASE_ANSWER_1, "", ...CASE_ANSWER_2].join("\n")],
    explanation: "",
    options: [],
  };
  const numbered = numberedCase();

  const match = findImportDuplicate(numbered, [inBank(block)]);
  assert.equal(match?.questionId, "essay-1");
  assert.equal(hasAppendableEssayParts(match), true);
  assert.equal(match.merge.restructured, true);
  assert.equal(match.merge.added, 0);

  const merged = mergeEssayInput(block, numbered);
  assert.equal(count(merged.stem, "甲公司并购乙公司属于"), 1);
  assert.equal(count(merged.answer[0], "母公司:个别财务报表"), 1);
  assert.deepEqual(parseEssayQuestion(merged).parts.map((part) => part.label), ["（1）", "（2）"]);
  // No explanation anywhere: no bare "（1）\n\n（2）" either.
  assert.equal(merged.explanation, "");
});

test("a cropped copy gives way to the complete one, and never the other way round", async () => {
  const { findImportDuplicate, hasAppendableEssayParts, mergeEssayInput } = await importEssay();
  const cropped = numberedCase();
  const complete = numberedCase({ head: true, tail: true });

  const upgrade = findImportDuplicate(complete, [inBank(cropped)]);
  assert.equal(hasAppendableEssayParts(upgrade), true);
  assert.equal(upgrade.merge.passage, true);
  assert.equal(upgrade.merge.updated, 1);
  assert.equal(upgrade.merge.added, 0);

  const merged = mergeEssayInput(cropped, complete);
  assert.match(merged.stem, /^补充例题 甲公司/);
  assert.equal(count(merged.stem, "甲公司并购乙公司属于"), 1);
  assert.equal(count(merged.answer[0], "=3 600(万元)"), 1);
  assert.equal(count(merged.answer[0], "母公司:个别财务报表"), 1);

  const downgrade = findImportDuplicate(cropped, [inBank(complete)]);
  assert.equal(downgrade?.questionId, "essay-1");
  assert.equal(hasAppendableEssayParts(downgrade), false);
});

test("re-imports that bring nothing new are duplicates", async () => {
  const { findImportDuplicate, hasAppendableEssayParts } = await importEssay();
  const bank = [inBank(numberedCase())];

  // The AI worded the requirements differently this time.
  const reworded = numberedCase({
    prompts: ["写出购买日母公司个别报表及合并报表的会计分录。", "写出2×26年末合并报表中的调整抵销处理。"],
  });
  // OCR slipped on one line: neither copy is fuller, so the bank's stays.
  const slipped = numberedCase({
    answer2: CASE_ANSWER_2.map((line) => line.replace("借:营业成本 1 100", "借:营业成木 1 100")),
  });

  for (const incoming of [numberedCase(), reworded, slipped]) {
    const match = findImportDuplicate(incoming, bank);
    assert.equal(match?.questionId, "essay-1");
    assert.equal(hasAppendableEssayParts(match), false);
  }
});

test("only a sub-question with new content is added, once", async () => {
  const { findImportDuplicate, describeEssayMerge, mergeEssayInput, parseEssayQuestion } =
    await importEssay();
  const existing = numberedCase();
  const incoming = {
    ...existing,
    stem: `${existing.stem}\n\n（3）计算2×26年12月31日合并资产负债表中少数股东权益的金额。`,
    answer: [`${existing.answer[0]}\n\n（3）少数股东权益=38 000×20%=7 600（万元），与抵销分录中确认的金额一致，在合并资产负债表中单独列示。`],
  };

  const match = findImportDuplicate(incoming, [inBank(existing)]);
  assert.deepEqual(match.merge, { added: 1, updated: 0, passage: false, restructured: false });
  assert.deepEqual(match.appendParts.map((part) => part.label), ["（3）"]);
  assert.match(describeEssayMerge(match), /新增 1 个小问/);

  const merged = mergeEssayInput(existing, incoming);
  assert.deepEqual(parseEssayQuestion(merged).parts.map((part) => part.label), ["（1）", "（2）", "（3）"]);
  assert.equal(count(merged.stem, "甲公司并购乙公司属于"), 1);
  assert.equal(count(merged.answer[0], "第一步:调整子公司"), 1);
});

test("a whole-passage answer completes the bank copy and is never appended", async () => {
  const { findImportDuplicate, hasAppendableEssayParts, mergeEssayInput } = await importEssay();
  // Labels inside the line are not split out: the case text is the passage
  // and the answer belongs to it as a whole.
  const lawCase =
    "【案情背景】2023年12月，张某到期无法向甲公司支付货款，甲公司遂行使其担保权，要求孙某承担连带保证责任。孙某辩称，甲公司应先就张某提供的小汽车优先受偿，不足部分由自己承担保证责任。";
  const partial = {
    type: "essay",
    stem: `${lawCase}（1-3）孙某的抗辩是否符合法律规定？`,
    answer: ["符合法律规定"],
    explanation: "",
    options: [],
  };
  const full = {
    type: "essay",
    stem: `${lawCase}（1-3）孙某的抗辩是否符合法律规定？（1-4）甲企业是否可以代张某行使其在乙合伙企业中的权利？`,
    answer: [
      "(1-3)符合法律规定。根据规定，债务人自己提供物的担保的，债权人应当先就该物的担保实现债权。(1-4)不可以。合伙人发生与合伙企业无关的债务，相关债权人不得代位行使合伙人在合伙企业中的权利。",
    ],
    explanation: "",
    options: [],
  };

  // The same text wins over a copy that merely contains it.
  const self = findImportDuplicate(partial, [inBank(full, "full"), inBank(partial, "partial")]);
  assert.equal(self?.questionId, "partial");
  assert.equal(hasAppendableEssayParts(self), false);

  const contained = findImportDuplicate(partial, [inBank(full, "full")]);
  assert.equal(contained?.questionId, "full");
  assert.equal(hasAppendableEssayParts(contained), false);

  const upgrade = findImportDuplicate(full, [inBank(partial, "partial")]);
  assert.equal(hasAppendableEssayParts(upgrade), true);
  assert.equal(upgrade.merge.added, 0);
  const merged = mergeEssayInput(partial, full);
  assert.equal(merged.stem, full.stem);
  assert.deepEqual(merged.answer, full.answer);
});

// The real case again, as two imports wrote it. Old page code cropped the
// screenshots and the AI left it unnumbered, labeling the data "已知①"; the
// complete import moved that data into its sub-questions as "（1）资料：".
const DATA_1 = ["乙公司股东权益总额为32 000万元，其中：", "| 股本 | 20 000 万元 |", "| --- | --- |", "| 未分配利润 | 2 800 万元 |"];
const DATA_2 = ["资料一：乙公司2×26年12月31日股东权益总额为38 000万元。", "资料二：乙公司2×26年全年实现净利润10 500万元，当年提取盈余公积2 000万元、向股东分配现金股利4 500万元。"];
const SPLIT_ANSWER_2 = [...CASE_ANSWER_2, "贷:长期股权投资——乙公司 34 000(调整后)"];
const SPLIT_TAIL_2 = ["少数股东权益 7 600(38 000×20%)", "其中:商誉=30 000-33 000×80%"];

function unnumberedCopy({ head = false, tail = false } = {}) {
  return {
    type: "essay",
    stem: [...(head ? [CASE_HEAD] : []), CASE_LINES[0], `已知①${DATA_1[0]}`, ...DATA_1.slice(1), ...DATA_2].join("\n"),
    answer: [[...CASE_ANSWER_1, ...(tail ? CASE_ANSWER_1_TAIL : []), "", ...SPLIT_ANSWER_2, ...(tail ? SPLIT_TAIL_2 : [])].join("\n")],
    explanation: "",
    options: [],
  };
}

function splitCopy({ head = true, tail = true, extra2 = [] } = {}) {
  return {
    type: "essay",
    stem: [
      [...(head ? [CASE_HEAD] : []), CASE_LINES[0]].join(""),
      `（1）资料：${DATA_1[0]}\n${DATA_1.slice(1).join("\n")}\n要求（根据答案整理）：编制购买日相关分录。`,
      `（2）补充例题接上例，已知下列资料：${DATA_2.join("\n")}\n要求（根据答案整理）：编制2×26年相关分录。`,
    ].join("\n"),
    answer: [
      `(1)${[...CASE_ANSWER_1, ...(tail ? CASE_ANSWER_1_TAIL : [])].join("\n")}\n\n(2)${[...SPLIT_ANSWER_2, ...(tail ? SPLIT_TAIL_2 : []), ...extra2].join("\n")}`,
    ],
    explanation: "",
    options: [],
  };
}

test("an unnumbered copy is the same question as a numbered one that moved its data into the sub-questions", async () => {
  const { findImportDuplicate, hasAppendableEssayParts, mergeEssayInput, parseEssayQuestion } =
    await importEssay();
  const cropped = unnumberedCopy();
  const complete = splitCopy();

  const match = findImportDuplicate(complete, [inBank(cropped)]);
  assert.equal(match?.questionId, "essay-1");
  assert.equal(match.merge.restructured, true);

  const merged = mergeEssayInput(cropped, complete);
  assert.match(merged.stem, /^补充例题 甲公司/);
  assert.deepEqual(parseEssayQuestion(merged).parts.map((part) => part.label), ["（1）", "（2）"]);
  assert.equal(count(merged.stem, "甲公司并购乙公司属于"), 1);
  assert.equal(count(merged.stem, "乙公司股东权益总额为32 000万元"), 1);
  assert.equal(count(merged.answer[0], "母公司:个别财务报表"), 1);
  assert.equal(count(merged.answer[0], "少数股东权益 7 600"), 1);

  // The old unnumbered copy coming in again adds nothing to the numbered one.
  const again = findImportDuplicate(cropped, [inBank(complete)]);
  assert.equal(again?.questionId, "essay-1");
  assert.equal(hasAppendableEssayParts(again), false);
});

test("a numbered copy never writes the unnumbered block's data twice", async () => {
  const { findImportDuplicate, mergeEssayInput, parseEssayQuestion } = await importEssay();
  // Each copy has lines the other lacks: the bank's block kept the first
  // lines, the numbered import answers (2) with two lines more.
  const block = unnumberedCopy({ head: true, tail: true });
  const incoming = splitCopy({
    head: false,
    extra2: ["⑧调整后的少数股东权益=38 000×20%=7 600(万元)", "⑨合并报表中商誉不随子公司净资产变动而调整，仍为3 600万元"],
  });

  // Neither holds the other, so the import keeps it as a question of its own.
  assert.equal(findImportDuplicate(incoming, [inBank(block)]), null);
  // Merged anyway (saving merges any match, by stem similarity too), the
  // block stays as it is rather than gaining parts that restate it.
  const merged = mergeEssayInput(block, incoming);
  assert.equal(parseEssayQuestion(merged).parts.length, 1);
  assert.equal(count(merged.stem, "乙公司股东权益总额为32 000万元"), 1);
  assert.equal(count(merged.stem, "资料一：乙公司2×26年12月31日"), 1);
});

test("new sub-questions on an unnumbered question's background are still added", async () => {
  const { findImportDuplicate, mergeEssayInput, parseEssayQuestion } = await importEssay();
  const background = CASE_LINES.join("\n");
  const block = {
    type: "essay",
    stem: `${background}\n要求：编制购买日合并财务报表相关的调整和抵销分录。`,
    answer: [CASE_ANSWER_1.join("\n")],
    explanation: "",
    options: [],
  };
  const incoming = {
    type: "essay",
    stem: `${background}\n\n（1）计算2×26年乙公司调整后的净利润。\n\n（2）计算2×26年末少数股东权益。`,
    answer: [
      "（1）调整后的净利润=10 500+100-1 100=9 500（万元），按购买日公允价值调整。\n\n（2）少数股东权益=38 000×20%=7 600（万元），在合并资产负债表中单独列示。",
    ],
    explanation: "",
    options: [],
  };

  const match = findImportDuplicate(incoming, [inBank(block)]);
  assert.equal(match?.questionId, "essay-1");
  assert.equal(match.merge.added, 2);
  const merged = mergeEssayInput(block, incoming);
  assert.equal(parseEssayQuestion(merged).parts.length, 3);
  assert.equal(count(merged.stem, "甲公司并购乙公司属于"), 1);
});

test("a different question on the same company data is not taken for a copy", async () => {
  const { findImportDuplicate } = await importEssay();
  const block = unnumberedCopy({ head: true, tail: true });
  const other = {
    type: "essay",
    stem: [
      CASE_HEAD,
      `（1）资料：${DATA_1[0]}\n${DATA_1.slice(1).join("\n")}\n要求：计算甲公司2×27年应确认的投资收益。`,
      "（2）要求：编制甲公司2×27年处置乙公司10%股权的会计分录。",
    ].join("\n"),
    answer: [
      "（1）投资收益=（12 000-2 000）×80%=8 000（万元），按权益法调整后确认。\n（2）借：银行存款 4 500\n贷：长期股权投资 4 250\n投资收益 250",
    ],
    explanation: "",
    options: [],
  };

  assert.equal(findImportDuplicate(other, [inBank(block)]), null);
});
