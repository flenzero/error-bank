import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importStructuredEssayImport() {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-structured-essay-"));

  try {
    await transpileLibModule("types", tempDir);
    await transpileLibModule("importTextBatches", tempDir);
    await transpileLibModule("structuredEssayImport", tempDir, (source) =>
      source
        .replace('from "./types"', 'from "./types.cjs"')
        .replace('from "./importTextBatches"', 'from "./importTextBatches.cjs"'),
    );

    return await import(pathToFileURL(join(tempDir, "structuredEssayImport.cjs")).href);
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

test("structured essay import parses top-level essay questions with sub answers", async () => {
  const { recognizeStructuredEssayQuestions } = await importStructuredEssayImport();
  const text = [
    "【导入批次 1/1】",
    "本批已尽量按题目边界切分；请逐题抽取本批所有完整题目，不要只返回前几题。",
    "【文档 1：mock.docx | 题目 1】",
    "四、简答题（共2题）",
    "第1题（简答题）",
    "甲公司将货车抵押给丙银行，后又出租给丁公司。",
    "根据上述资料和物权法律制度的规定，回答下列问题：",
    "要求：",
    "1-1.丙银行主张终止租赁关系是否符合法律规定？并说明理由。",
    "【参考答案】丙银行主张终止租赁关系符合法律规定。抵押权在先登记的，租赁权不得对抗抵押权。",
    "1-2.乙银行要求就保险金优先受偿是否符合法律规定？并说明理由。",
    "【参考答案】乙银行的主张符合法律规定。抵押财产毁损灭失的，抵押权人可以就保险金优先受偿。",
    "",
    "第2题（简答题）",
    "刘某将已出租房屋出售给张某并办理登记。",
    "要求：",
    "2-1.王某主张房屋买卖合同无效，是否符合法律规定？简要说明理由。",
    "【参考答案】不符合法律规定。出租人侵害承租人优先购买权的，承租人可以请求赔偿，但买卖合同效力不受影响。",
  ].join("\n");

  const questions = recognizeStructuredEssayQuestions(text);

  assert.equal(questions.length, 2);
  assert.equal(questions[0].type, "essay");
  assert.equal(questions[0].category, "简答题");
  assert.deepEqual(questions[0].options, []);
  assert.match(questions[0].stem, /1-1\.丙银行主张终止租赁关系/);
  assert.match(questions[0].stem, /1-2\.乙银行要求就保险金优先受偿/);
  assert.doesNotMatch(questions[0].stem, /参考答案/);
  assert.deepEqual(questions[0].answer, [
    [
      "1-1. 丙银行主张终止租赁关系符合法律规定。抵押权在先登记的，租赁权不得对抗抵押权。",
      "1-2. 乙银行的主张符合法律规定。抵押财产毁损灭失的，抵押权人可以就保险金优先受偿。",
    ].join("\n\n"),
  ]);
  assert.match(questions[1].stem, /2-1\.王某主张房屋买卖合同无效/);
  assert.match(questions[1].answer[0], /买卖合同效力不受影响/);
});
