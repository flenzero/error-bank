import { env } from "cloudflare:workers";
import { schemaStatements } from "../db/schema";
import {
  isQuestionType,
  QUESTION_TYPES,
  type Bank,
  type BankCompareResult,
  type NewQuestionInput,
  type OptionItem,
  type Question,
  type QuestionType,
} from "./types";
import { compareQuestionSets, questionToNewQuestionInput } from "./bankCompare";
import { normalizeQuestionInput } from "./questionNormalize";
import { findImportDuplicate, hasAppendableEssayParts, mergeEssayInput } from "./essay";
import { questionComparisonText } from "./text";

export { normalizeQuestionInput } from "./questionNormalize";

type BankRow = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  total: number | null;
  single_count: number | null;
  multiple_count: number | null;
  judge_count: number | null;
  essay_count: number | null;
};

type QuestionRow = {
  id: string;
  bank_id: string;
  type: QuestionType;
  category: string;
  stem: string;
  options_json: string;
  answer_json: string;
  explanation: string;
  note?: string | null;
  ai_explanation?: string | null;
  ai_evidence?: string | null;
  source: "manual" | "ai";
  fingerprint: string;
  created_at: string;
  updated_at: string;
};

let schemaReady: Promise<void> | null = null;
const D1_BATCH_SIZE = 40;

type InsertQuestionsOptions = {
  dedupeMode?: "full" | "fingerprint";
};

type QuestionDedupRow = Pick<Question, "id" | "stem" | "options" | "fingerprint">;

function getD1(): D1Database {
  const database = (env as { DB?: D1Database }).DB;
  if (!database) {
    throw new Error("缺少数据库绑定 DB。");
  }
  return database;
}

export async function ensureSchema() {
  if (!schemaReady) {
    const db = getD1();
    schemaReady = db
      .batch(schemaStatements.map((statement) => db.prepare(statement)))
      .then(() => ensureQuestionColumns(db))
      .then(() => undefined)
      .catch((error: unknown) => {
        // Don't cache a failure for the isolate's lifetime; retry on next call.
        schemaReady = null;
        throw error;
      });
  }

  return schemaReady;
}

async function ensureQuestionColumns(db: D1Database) {
  const result = await db.prepare("PRAGMA table_info(questions)").all<{ name: string }>();
  const columnNames = new Set(result.results.map((column) => column.name));
  const statements: D1PreparedStatement[] = [];

  if (!columnNames.has("note")) {
    statements.push(
      db.prepare("ALTER TABLE questions ADD COLUMN note TEXT NOT NULL DEFAULT ''"),
    );
  }

  if (!columnNames.has("ai_explanation")) {
    statements.push(
      db.prepare("ALTER TABLE questions ADD COLUMN ai_explanation TEXT NOT NULL DEFAULT ''"),
    );
  }

  if (!columnNames.has("ai_evidence")) {
    statements.push(
      db.prepare("ALTER TABLE questions ADD COLUMN ai_evidence TEXT NOT NULL DEFAULT ''"),
    );
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }
}

export async function listBanks(): Promise<Bank[]> {
  await ensureSchema();
  const result = await getD1()
    .prepare(
      `
      SELECT
        b.id,
        b.name,
        b.created_at,
        b.updated_at,
        COUNT(q.id) AS total,
        SUM(CASE WHEN q.type = 'single' THEN 1 ELSE 0 END) AS single_count,
        SUM(CASE WHEN q.type = 'multiple' THEN 1 ELSE 0 END) AS multiple_count,
        SUM(CASE WHEN q.type = 'judge' THEN 1 ELSE 0 END) AS judge_count,
        SUM(CASE WHEN q.type = 'essay' THEN 1 ELSE 0 END) AS essay_count
      FROM banks b
      LEFT JOIN questions q ON q.bank_id = b.id
      GROUP BY b.id
      ORDER BY b.updated_at DESC
      `,
    )
    .all<BankRow>();

  return result.results.map(mapBank);
}

export async function getBank(bankId: string): Promise<Bank | null> {
  await ensureSchema();
  const result = await getD1()
    .prepare(
      `
      SELECT
        b.id,
        b.name,
        b.created_at,
        b.updated_at,
        COUNT(q.id) AS total,
        SUM(CASE WHEN q.type = 'single' THEN 1 ELSE 0 END) AS single_count,
        SUM(CASE WHEN q.type = 'multiple' THEN 1 ELSE 0 END) AS multiple_count,
        SUM(CASE WHEN q.type = 'judge' THEN 1 ELSE 0 END) AS judge_count,
        SUM(CASE WHEN q.type = 'essay' THEN 1 ELSE 0 END) AS essay_count
      FROM banks b
      LEFT JOIN questions q ON q.bank_id = b.id
      WHERE b.id = ?
      GROUP BY b.id
      `,
    )
    .bind(bankId)
    .first<BankRow>();

  return result ? mapBank(result) : null;
}

export async function createBank(name: string): Promise<Bank> {
  await ensureSchema();
  const cleanName = name.trim();
  if (!cleanName) throw new Error("题库名称不能为空。");

  const id = crypto.randomUUID();
  await getD1()
    .prepare("INSERT INTO banks (id, name) VALUES (?, ?)")
    .bind(id, cleanName)
    .run();

  const bank = await getBank(id);
  if (!bank) throw new Error("题库创建失败。");
  return bank;
}

export async function updateBank(bankId: string, name: string): Promise<Bank> {
  await ensureSchema();
  const cleanName = name.trim();
  if (!cleanName) throw new Error("题库名称不能为空。");

  await getD1()
    .prepare("UPDATE banks SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .bind(cleanName, bankId)
    .run();

  const bank = await getBank(bankId);
  if (!bank) throw new Error("题库不存在。");
  return bank;
}

export async function deleteBank(bankId: string) {
  await ensureSchema();
  await getD1().prepare("DELETE FROM banks WHERE id = ?").bind(bankId).run();
}

export async function compareBanks(
  leftBankId: string,
  rightBankId: string,
): Promise<BankCompareResult> {
  if (leftBankId === rightBankId) {
    throw new Error("请选择两个不同的题库。");
  }

  const { leftBank, rightBank, leftQuestions, rightQuestions } =
    await loadBankComparisonData(leftBankId, rightBankId);

  return {
    leftBank,
    rightBank,
    ...compareQuestionSets(leftQuestions, rightQuestions),
  };
}

export async function copyMissingQuestionsBetweenBanks(
  leftBankId: string,
  rightBankId: string,
  direction: "left-to-right" | "right-to-left",
): Promise<{
  comparison: BankCompareResult;
  targetBank: Bank;
  inserted: Question[];
  skipped: Array<{ input: NewQuestionInput; duplicate: Question }>;
}> {
  const comparison = await compareBanks(leftBankId, rightBankId);
  const targetBankId = direction === "left-to-right" ? rightBankId : leftBankId;
  const sourceQuestions =
    direction === "left-to-right" ? comparison.leftOnly : comparison.rightOnly;

  const result = await insertQuestions(
    targetBankId,
    sourceQuestions.map(questionToNewQuestionInput),
    { dedupeMode: "fingerprint" },
  );
  const targetBank = await getBank(targetBankId);
  if (!targetBank) throw new Error("目标题库不存在。");

  const updatedComparison: BankCompareResult = {
    ...comparison,
    leftOnly: direction === "left-to-right" ? [] : comparison.leftOnly,
    rightOnly: direction === "right-to-left" ? [] : comparison.rightOnly,
  };

  return {
    comparison: updatedComparison,
    targetBank,
    inserted: result.inserted,
    skipped: result.skipped,
  };
}

export async function mergeBanksIntoNewBank(
  leftBankId: string,
  rightBankId: string,
  name?: string,
): Promise<{
  comparison: BankCompareResult;
  bank: Bank;
  inserted: Question[];
  skipped: Array<{ input: NewQuestionInput; duplicate: Question }>;
}> {
  const { leftBank, rightBank, leftQuestions, rightQuestions } =
    await loadBankComparisonData(leftBankId, rightBankId);
  const comparison: BankCompareResult = {
    leftBank,
    rightBank,
    ...compareQuestionSets(leftQuestions, rightQuestions),
  };
  const cleanName =
    name?.trim() || `${comparison.leftBank.name} + ${comparison.rightBank.name}`;

  const bank = await createBank(cleanName);
  const result = await insertQuestions(
    bank.id,
    [
      ...leftQuestions.map(questionToNewQuestionInput),
      ...comparison.rightOnly.map(questionToNewQuestionInput),
    ],
    { dedupeMode: "fingerprint" },
  );
  const mergedBank = await getBank(bank.id);
  if (!mergedBank) throw new Error("合并题库创建失败。");

  return {
    comparison,
    bank: mergedBank,
    inserted: result.inserted,
    skipped: result.skipped,
  };
}

export async function listQuestions(
  bankId: string,
  filters: { type?: string | null; category?: string | null } = {},
): Promise<Question[]> {
  await ensureSchema();

  const conditions = ["bank_id = ?"];
  const bindings: unknown[] = [bankId];

  if (filters.type && isQuestionType(filters.type)) {
    conditions.push("type = ?");
    bindings.push(filters.type);
  }

  if (filters.category && filters.category !== "all") {
    conditions.push("category = ?");
    bindings.push(filters.category);
  }

  const result = await getD1()
    .prepare(
      `
      SELECT *
      FROM questions
      WHERE ${conditions.join(" AND ")}
      ORDER BY created_at DESC
      `,
    )
    .bind(...bindings)
    .all<QuestionRow>();

  return result.results.map(mapQuestion);
}

async function loadBankComparisonData(leftBankId: string, rightBankId: string) {
  if (leftBankId === rightBankId) {
    throw new Error("请选择两个不同的题库。");
  }

  const [leftBank, rightBank, leftQuestions, rightQuestions] = await Promise.all([
    getBank(leftBankId),
    getBank(rightBankId),
    listQuestions(leftBankId),
    listQuestions(rightBankId),
  ]);

  if (!leftBank) throw new Error("A 题库不存在。");
  if (!rightBank) throw new Error("B 题库不存在。");

  return {
    leftBank,
    rightBank,
    leftQuestions,
    rightQuestions,
  };
}

export async function getQuestion(questionId: string): Promise<Question | null> {
  await ensureSchema();
  const row = await getD1()
    .prepare("SELECT * FROM questions WHERE id = ?")
    .bind(questionId)
    .first<QuestionRow>();

  return row ? mapQuestion(row) : null;
}

export async function updateQuestion(
  questionId: string,
  input: NewQuestionInput,
): Promise<Question> {
  await ensureSchema();
  const existing = await getQuestion(questionId);
  if (!existing) throw new Error("题目不存在。");

  const normalized = normalizeQuestionInput({ ...input, source: existing.source });
  const nextFingerprint = questionComparisonText(normalized);
  const currentFingerprint = existing.fingerprint || questionComparisonText(existing);

  // Keep the 90% similarity check for inserts. Updates only reject an exact
  // duplicate of another question, otherwise similar exam items cannot be edited.
  if (nextFingerprint !== currentFingerprint) {
    const otherQuestions = (await listQuestionsForDedup(existing.bankId)).filter(
      (question) => question.id !== existing.id,
    );
    const duplicate = findExactDuplicateQuestion(nextFingerprint, otherQuestions);
    if (duplicate) {
      throw new Error(`发现重复题：${duplicate.stem}`);
    }
  }

  const questionContentChanged =
    existing.type !== normalized.type ||
    existing.category !== normalized.category ||
    existing.stem !== normalized.stem ||
    JSON.stringify(existing.options) !== JSON.stringify(normalized.options) ||
    JSON.stringify(existing.answer) !== JSON.stringify(normalized.answer) ||
    existing.explanation !== normalized.explanation;
  const nextAIExplanation = questionContentChanged ? "" : existing.aiExplanation;
  const nextAIEvidence = questionContentChanged ? "" : existing.aiEvidence;

  const db = getD1();
  await db.batch([
    db
      .prepare(
        `
        UPDATE questions
        SET
          type = ?,
          category = ?,
          stem = ?,
          options_json = ?,
          answer_json = ?,
          explanation = ?,
          note = ?,
          ai_explanation = ?,
          ai_evidence = ?,
          fingerprint = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        `,
      )
      .bind(
        normalized.type,
        normalized.category,
        normalized.stem,
        JSON.stringify(normalized.options),
        JSON.stringify(normalized.answer),
        normalized.explanation,
        normalized.note,
        nextAIExplanation,
        nextAIEvidence,
        nextFingerprint,
        questionId,
      ),
    db
      .prepare("UPDATE banks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .bind(existing.bankId),
  ]);

  const updated = await getQuestion(questionId);
  if (!updated) throw new Error("题目不存在。");
  return updated;
}

export async function insertQuestions(
  bankId: string,
  inputs: NewQuestionInput[],
  options: InsertQuestionsOptions = {},
): Promise<{
  inserted: Question[];
  skipped: Array<{ input: NewQuestionInput; duplicate: Question }>;
  appended: Question[];
}> {
  await ensureSchema();
  const db = getD1();
  const dedupeMode = options.dedupeMode ?? "full";
  const existing = await listQuestions(bankId);
  const existingIds = new Set(existing.map((question) => question.id));
  const pool: Question[] = existing.map((question) => ({ ...question }));
  const insertedInputs: Question[] = [];
  const updatedById = new Map<string, Question>();
  const skipped: Array<{ input: NewQuestionInput; duplicate: Question }> = [];
  const sessionEssays: Question[] = [];
  const statements: D1PreparedStatement[] = [];

  for (const input of inputs) {
    const normalized = normalizeQuestionInput(input);
    const normalizedFingerprint = questionComparisonText(normalized);
    const duplicate =
      dedupeMode === "fingerprint"
        ? findExactDuplicateQuestion(normalizedFingerprint, pool)
        : findImportDuplicate(normalized, pool, { continuationParents: sessionEssays });

    if (hasAppendableEssayParts(duplicate) && duplicate) {
      const parent = pool.find((question) => question.id === duplicate.questionId);
      if (parent) {
        const merged = mergeEssayInput(parent, normalized);
        parent.category = merged.category ?? parent.category;
        parent.stem = merged.stem ?? parent.stem;
        parent.answer = merged.answer ?? parent.answer;
        parent.explanation = merged.explanation ?? parent.explanation;
        parent.fingerprint = questionComparisonText(parent);
        parent.updatedAt = new Date().toISOString();
        parent.aiExplanation = "";
        parent.aiEvidence = "";
        if (existingIds.has(parent.id) && !insertedInputs.some((question) => question.id === parent.id)) {
          updatedById.set(parent.id, parent);
        }
        if (parent.type === "essay" && !sessionEssays.some((question) => question.id === parent.id)) {
          sessionEssays.push(parent);
        }
        continue;
      }
    }

    if (duplicate) {
      const duplicateQuestion = pool.find((question) => question.id === duplicate.questionId);
      if (duplicateQuestion) {
        skipped.push({ input: normalized, duplicate: duplicateQuestion });
        continue;
      }
    }

    const question: Question = {
      id: crypto.randomUUID(),
      bankId,
      ...normalized,
      aiExplanation: "",
      aiEvidence: "",
      source: normalized.source ?? "manual",
      fingerprint: normalizedFingerprint,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    pool.push(question);
    insertedInputs.push(question);
    if (question.type === "essay") sessionEssays.push(question);
  }

  for (const question of insertedInputs) {
    statements.push(
      db
        .prepare(
          `
          INSERT INTO questions (
            id,
            bank_id,
            type,
            category,
            stem,
            options_json,
            answer_json,
            explanation,
            note,
            source,
            fingerprint
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
        )
        .bind(
          question.id,
          bankId,
          question.type,
          question.category,
          question.stem,
          JSON.stringify(question.options),
          JSON.stringify(question.answer),
          question.explanation,
          question.note,
          question.source,
          question.fingerprint,
        ),
    );
  }

  for (const question of updatedById.values()) {
    statements.push(
      db
        .prepare(
          `
          UPDATE questions
          SET
            category = ?,
            stem = ?,
            answer_json = ?,
            explanation = ?,
            fingerprint = ?,
            ai_explanation = '',
            ai_evidence = '',
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
          `,
        )
        .bind(
          question.category,
          question.stem,
          JSON.stringify(question.answer),
          question.explanation,
          question.fingerprint,
          question.id,
        ),
    );
  }

  if (statements.length > 0) {
    statements.push(
      db
        .prepare("UPDATE banks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(bankId),
    );
    await runStatementBatches(db, statements);
  }

  return {
    inserted: insertedInputs,
    skipped,
    appended: [...updatedById.values()],
  };
}

export async function deleteQuestion(questionId: string) {
  await ensureSchema();
  const existing = await getQuestion(questionId);
  if (!existing) return;

  const db = getD1();
  await db.batch([
    db.prepare("DELETE FROM questions WHERE id = ?").bind(questionId),
    db
      .prepare("UPDATE banks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .bind(existing.bankId),
  ]);
}

export async function updateQuestionAIExplanation(
  questionId: string,
  explanation: string,
  evidence: string,
): Promise<Question> {
  await ensureSchema();
  const cleanExplanation = explanation.trim();
  if (!cleanExplanation) throw new Error("解析内容不能为空。");
  const cleanEvidence = evidence.trim();

  const db = getD1();
  await db.batch([
    db
      .prepare(
        `
        UPDATE questions
        SET ai_explanation = ?, ai_evidence = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        `,
      )
      .bind(cleanExplanation, cleanEvidence, questionId),
    db
      .prepare(
        `
        UPDATE banks
        SET updated_at = CURRENT_TIMESTAMP
        WHERE id = (SELECT bank_id FROM questions WHERE id = ?)
        `,
      )
      .bind(questionId),
  ]);

  const question = await getQuestion(questionId);
  if (!question) throw new Error("题目不存在。");
  return question;
}

function mapBank(row: BankRow): Bank {
  const counts = {
    single: Number(row.single_count ?? 0),
    multiple: Number(row.multiple_count ?? 0),
    judge: Number(row.judge_count ?? 0),
    essay: Number(row.essay_count ?? 0),
  };

  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    total: Number(row.total ?? 0),
    counts,
  };
}

function mapQuestion(row: QuestionRow): Question {
  return {
    id: row.id,
    bankId: row.bank_id,
    type: QUESTION_TYPES.includes(row.type) ? row.type : "single",
    category: row.category || "未分类",
    stem: row.stem,
    options: parseJson<OptionItem[]>(row.options_json, []),
    answer: parseJson<string[]>(row.answer_json, []),
    explanation: row.explanation,
    note: row.note ?? "",
    aiExplanation: row.ai_explanation ?? "",
    aiEvidence: row.ai_evidence ?? "",
    source: row.source === "ai" ? "ai" : "manual",
    fingerprint: row.fingerprint,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

async function listQuestionsForDedup(bankId: string): Promise<QuestionDedupRow[]> {
  const result = await getD1()
    .prepare(
      `
      SELECT id, stem, options_json, fingerprint
      FROM questions
      WHERE bank_id = ?
      `,
    )
    .bind(bankId)
    .all<{
      id: string;
      stem: string;
      options_json: string;
      fingerprint: string;
    }>();

  return result.results.map((row) => ({
    id: row.id,
    stem: row.stem,
    options: parseJson<OptionItem[]>(row.options_json, []),
    fingerprint: row.fingerprint,
  }));
}

function findExactDuplicateQuestion(
  fingerprint: string,
  existing: QuestionDedupRow[],
): { questionId: string; stem: string; similarity: number } | null {
  const duplicate = existing.find(
    (question) => (question.fingerprint || questionComparisonText(question)) === fingerprint,
  );
  if (!duplicate) return null;
  return {
    questionId: duplicate.id,
    stem: duplicate.stem,
    similarity: 1,
  };
}

async function runStatementBatches(db: D1Database, statements: D1PreparedStatement[]) {
  for (let index = 0; index < statements.length; index += D1_BATCH_SIZE) {
    await db.batch(statements.slice(index, index + D1_BATCH_SIZE));
  }
}
