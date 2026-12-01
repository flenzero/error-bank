import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function importLibModules(...names) {
  const tempDir = await mkdtemp(join(tmpdir(), "error-bank-request-guards-"));

  try {
    const modules = {};
    for (const name of names) {
      await transpileLibModule(name, tempDir);
      modules[name] = await import(pathToFileURL(join(tempDir, `${name}.cjs`)).href);
    }
    return modules;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function importGuards() {
  return (await importLibModules("requestGuards")).requestGuards;
}

async function transpileLibModule(name, tempDir) {
  const source = await readFile(new URL(`../lib/${name}.ts`, import.meta.url), "utf8");
  const result = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  await writeFile(join(tempDir, `${name}.cjs`), result.outputText);
}

function jsonRequest(body, headers = { "Content-Type": "application/json" }) {
  return new Request("https://bank.example.test/api/banks", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function streamedRequest(text) {
  const bytes = new TextEncoder().encode(text);
  return new Request("https://bank.example.test/api/banks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: new ReadableStream({
      start(controller) {
        for (let index = 0; index < bytes.length; index += 1024) {
          controller.enqueue(bytes.slice(index, index + 1024));
        }
        controller.close();
      },
    }),
    duplex: "half",
  });
}

async function assertHttpError(promiseOrFn, status, messagePattern) {
  const run = typeof promiseOrFn === "function" ? promiseOrFn : () => promiseOrFn;
  await assert.rejects(
    async () => run(),
    (error) => {
      assert.equal(error.name, "HttpError");
      assert.equal(error.status, status);
      if (messagePattern) assert.match(error.message, messagePattern);
      return true;
    },
  );
}

function question(overrides = {}) {
  return {
    type: "single",
    category: "合同法",
    stem: "下列关于合同成立的说法，正确的是（ ）。",
    options: [
      { id: "A", text: "承诺生效时合同成立" },
      { id: "B", text: "要约发出时合同成立" },
    ],
    answer: ["A"],
    explanation: "承诺生效时合同成立。",
    ...overrides,
  };
}

test("JSON routes require Content-Type: application/json", async () => {
  const { readJsonBody, JSON_BODY_LIMITS } = await importGuards();

  await assertHttpError(
    readJsonBody(jsonRequest({ name: "x" }, { "Content-Type": "text/plain" }), JSON_BODY_LIMITS.small),
    415,
  );
  await assertHttpError(
    readJsonBody(
      jsonRequest("name=x", { "Content-Type": "application/x-www-form-urlencoded" }),
      JSON_BODY_LIMITS.small,
    ),
    415,
  );
  await assertHttpError(readJsonBody(jsonRequest({ name: "x" }, {}), JSON_BODY_LIMITS.small), 415);

  assert.deepEqual(
    await readJsonBody(
      jsonRequest({ name: "题库" }, { "Content-Type": "application/json; charset=utf-8" }),
      JSON_BODY_LIMITS.small,
    ),
    { name: "题库" },
  );
  await assertHttpError(readJsonBody(jsonRequest("{not json"), JSON_BODY_LIMITS.small), 400);
});

test("JSON bodies over the byte cap are rejected, with or without Content-Length", async () => {
  const { readJsonBody } = await importGuards();
  const big = JSON.stringify({ text: "题".repeat(2000) });

  await assertHttpError(readJsonBody(jsonRequest(big), 1024), 413);
  await assertHttpError(readJsonBody(streamedRequest(big), 1024), 413);
  assert.equal((await readJsonBody(streamedRequest(big), 64 * 1024)).text.length, 2000);
});

test("import-text caps text and memory length", async () => {
  const { parseImportTextBody, MAX_IMPORT_TEXT_CHARS, MAX_IMPORT_MEMORY_CHARS } =
    await importGuards();

  const ok = parseImportTextBody({
    text: "题".repeat(MAX_IMPORT_TEXT_CHARS),
    memory: "忆".repeat(MAX_IMPORT_MEMORY_CHARS),
    userPrompt: "只要单选题",
  });
  assert.equal(ok.text.length, MAX_IMPORT_TEXT_CHARS);
  assert.equal(ok.userPrompt, "只要单选题");

  await assertHttpError(
    () => parseImportTextBody({ text: "题".repeat(MAX_IMPORT_TEXT_CHARS + 1) }),
    413,
    /单批导入文字/,
  );
  await assertHttpError(
    () => parseImportTextBody({ text: "x", memory: "忆".repeat(MAX_IMPORT_MEMORY_CHARS + 1) }),
    413,
  );
  assert.deepEqual(parseImportTextBody(null).text, "");
});

test("client text-import batches always fit the server cap", async () => {
  const { requestGuards, importTextBatches } = await importLibModules(
    "requestGuards",
    "importTextBatches",
  );
  const { MAX_IMPORT_TEXT_CHARS, MAX_IMPORT_MEMORY_CHARS } = requestGuards;
  const { buildImportTextBatches, buildImportBatchMemory } = importTextBatches;

  const numbered = Array.from(
    { length: 80 },
    (_, index) =>
      `${index + 1}. 下列关于合同成立的说法，正确的是（ ）。${"条款内容".repeat(150)}\nA. 选项一\nB. 选项二\n答案：A`,
  ).join("\n\n");
  const unstructured = "没有题号的长段落".repeat(6000);
  const longLine = "超长单行".repeat(10000);

  for (const text of [numbered, unstructured, longLine]) {
    const batches = buildImportTextBatches(
      [{ fileName: "一个文件名比较长的错题整理文档.docx", text }],
      "文档",
    );
    assert.ok(batches.length > 1);
    for (const batch of batches) {
      assert.ok(batch.length <= MAX_IMPORT_TEXT_CHARS, `batch ${batch.length} chars`);
      const memory = buildImportBatchMemory(batch, [
        { type: "single", category: "合同法", stem: "题".repeat(500), answer: ["A"] },
        { type: "essay", category: "合同法", stem: "题".repeat(500), answer: ["答".repeat(2000)] },
        { type: "single", category: "合同法", stem: "题".repeat(500), answer: ["B"] },
        { type: "single", category: "合同法", stem: "题".repeat(500), answer: ["C"] },
      ]);
      assert.ok(memory.length <= MAX_IMPORT_MEMORY_CHARS, `memory ${memory.length} chars`);
    }
  }
});

test("question create caps array length and per-field sizes", async () => {
  const { parseQuestionInputs, MAX_QUESTIONS_PER_REQUEST, QUESTION_FIELD_LIMITS } =
    await importGuards();

  assert.equal(parseQuestionInputs(question()).length, 1);
  assert.equal(parseQuestionInputs({ questions: [question(), question()] }).length, 2);
  assert.equal(
    parseQuestionInputs({ questions: Array.from({ length: MAX_QUESTIONS_PER_REQUEST }, question) })
      .length,
    MAX_QUESTIONS_PER_REQUEST,
  );

  await assertHttpError(
    () =>
      parseQuestionInputs({
        questions: Array.from({ length: MAX_QUESTIONS_PER_REQUEST + 1 }, question),
      }),
    413,
  );
  await assertHttpError(
    () =>
      parseQuestionInputs({
        questions: [question(), question({ stem: "题".repeat(QUESTION_FIELD_LIMITS.stem + 1) })],
      }),
    413,
    /^第 2 题：题干/,
  );
  await assertHttpError(
    () =>
      parseQuestionInputs(
        question({ explanation: "解".repeat(QUESTION_FIELD_LIMITS.explanation + 1) }),
      ),
    413,
  );
  await assertHttpError(
    () => parseQuestionInputs(question({ note: "注".repeat(QUESTION_FIELD_LIMITS.note + 1) })),
    413,
  );
  await assertHttpError(
    () =>
      parseQuestionInputs(
        question({ category: "类".repeat(QUESTION_FIELD_LIMITS.category + 1) }),
      ),
    413,
  );
  await assertHttpError(
    () =>
      parseQuestionInputs(
        question({
          options: Array.from({ length: QUESTION_FIELD_LIMITS.options + 1 }, (_, index) => ({
            id: String(index),
            text: "选项",
          })),
        }),
      ),
    413,
  );
  await assertHttpError(
    () =>
      parseQuestionInputs(
        question({
          options: [{ id: "A", text: "选".repeat(QUESTION_FIELD_LIMITS.optionText + 1) }],
        }),
      ),
    413,
  );
  await assertHttpError(
    () =>
      parseQuestionInputs(
        question({ type: "essay", options: [], answer: ["答".repeat(QUESTION_FIELD_LIMITS.answerText + 1)] }),
      ),
    413,
  );
});

test("question create rejects malformed shapes with 400", async () => {
  const { parseQuestionInputs, parseQuestionInput } = await importGuards();

  await assertHttpError(() => parseQuestionInputs("hello"), 400);
  await assertHttpError(() => parseQuestionInput(question({ stem: 42 })), 400);
  await assertHttpError(() => parseQuestionInput(question({ options: "A,B" })), 400);
  await assertHttpError(() => parseQuestionInput(question({ options: [{ id: "A" }] })), 400);
  await assertHttpError(() => parseQuestionInput(question({ answer: [1] })), 400);
  await assertHttpError(() => parseQuestionInput(question({ category: { x: 1 } })), 400);
});

test("client and import script commit batches fit the question cap", async () => {
  const [{ requestGuards, imageImportLimits }, script] = await Promise.all([
    importLibModules("requestGuards", "imageImportLimits"),
    readFile(new URL("../scripts/import-docx.py", import.meta.url), "utf8"),
  ]);
  const scriptChunk = Number(/chunked\(questions,\s*(\d+)\)/.exec(script)?.[1]);

  assert.ok(imageImportLimits.QUESTION_COMMIT_BATCH_SIZE <= requestGuards.MAX_QUESTIONS_PER_REQUEST);
  assert.ok(scriptChunk > 0 && scriptChunk <= requestGuards.MAX_QUESTIONS_PER_REQUEST);
});

test("bank names are capped and jsonError honours HttpError status", async () => {
  const { parseBankName, parseOptionalBankName, jsonError, HttpError, MAX_BANK_NAME_CHARS } =
    await importGuards();

  assert.equal(parseBankName({ name: " 经济法 " }), " 经济法 ");
  assert.equal(parseBankName({}), "");
  assert.equal(parseOptionalBankName(undefined), undefined);
  await assertHttpError(() => parseBankName({ name: "名".repeat(MAX_BANK_NAME_CHARS + 1) }), 413);
  await assertHttpError(
    () => parseOptionalBankName("名".repeat(MAX_BANK_NAME_CHARS + 1)),
    413,
  );

  assert.equal(jsonError(new HttpError(413, "too big"), 400).status, 413);
  assert.equal(jsonError(new Error("plain"), 400).status, 400);
  assert.deepEqual(await jsonError(new Error("plain"), 400).json(), { error: "plain" });
});

test("JSON API routes read bodies through the guards", async () => {
  const routes = [
    "../app/api/banks/route.ts",
    "../app/api/banks/[bankId]/route.ts",
    "../app/api/banks/[bankId]/questions/route.ts",
    "../app/api/banks/[bankId]/import-text/route.ts",
    "../app/api/banks/compare/route.ts",
    "../app/api/banks/compare/apply/route.ts",
    "../app/api/questions/[questionId]/route.ts",
  ];

  for (const route of routes) {
    const source = await readFile(new URL(route, import.meta.url), "utf8");
    assert.doesNotMatch(source, /request\.json\(\)/, route);
    assert.match(source, /readJsonBody\(request, JSON_BODY_LIMITS\.\w+\)/, route);
  }
});
