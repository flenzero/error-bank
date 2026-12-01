import type { NewQuestionInput } from "./types";

/** An error that carries the HTTP status the route should answer with. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/** Max raw JSON body size (bytes) per kind of route. */
export const JSON_BODY_LIMITS = {
  /** Bank create/rename, bank compare, login. */
  small: 16 * 1024,
  /** Single question edit. */
  question: 512 * 1024,
  /** Batch question create (client sends 15, import-docx.py sends 40 per request). */
  questions: 4 * 1024 * 1024,
  /** One AI text-import batch: text + memory + guidance. */
  importText: 128 * 1024,
} as const;

export const MAX_BANK_NAME_CHARS = 100;
/** The client batches about 5200–6600 chars per request (lib/importTextBatches.ts); allow headroom. */
export const MAX_IMPORT_TEXT_CHARS = 12_000;
/** Previous-batch memory is about 3000 chars (lib/importTextBatches.ts); allow headroom. */
export const MAX_IMPORT_MEMORY_CHARS = 6_000;
export const MAX_QUESTIONS_PER_REQUEST = 100;

export const QUESTION_FIELD_LIMITS = {
  category: 100,
  stem: 20_000,
  options: 26,
  optionId: 16,
  optionText: 5_000,
  answers: 26,
  answerText: 20_000,
  explanation: 20_000,
  note: 10_000,
} as const;

export function isJsonContentType(value: string | null | undefined): boolean {
  if (!value) return false;
  return value.split(";")[0].trim().toLowerCase() === "application/json";
}

/**
 * Read a JSON request body. Requires `Content-Type: application/json` (so a
 * cross-site HTML form cannot reach the route without a CORS preflight) and
 * stops reading once the body exceeds `maxBytes`.
 */
export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  if (!isJsonContentType(request.headers.get("content-type"))) {
    throw new HttpError(415, "请求必须使用 Content-Type: application/json。");
  }

  const text = await readBodyText(request, maxBytes);
  if (!text.trim()) throw new HttpError(400, "请求内容不能为空。");

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "请求内容不是有效的 JSON。");
  }
}

export async function readBodyText(request: Request, maxBytes: number): Promise<string> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw bodyTooLarge(maxBytes);
  }

  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw bodyTooLarge(maxBytes);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Body of POST /api/banks and PATCH /api/banks/:id. */
export function parseBankName(body: unknown): string {
  const name = isRecord(body) && typeof body.name === "string" ? body.name : "";
  assertMaxChars(name.trim(), MAX_BANK_NAME_CHARS, "题库名称");
  return name;
}

/** Optional `name` on POST /api/banks/compare/apply. */
export function parseOptionalBankName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  assertMaxChars(value.trim(), MAX_BANK_NAME_CHARS, "题库名称");
  return value;
}

/** Body of POST /api/banks/:id/import-text. */
export function parseImportTextBody(body: unknown): {
  text: string;
  memory: string;
  expectedCount: unknown;
  alreadyRecognized: unknown;
  userPrompt: unknown;
} {
  const record = isRecord(body) ? body : {};
  const text = typeof record.text === "string" ? record.text : "";
  const memory = typeof record.memory === "string" ? record.memory : "";
  assertMaxChars(text, MAX_IMPORT_TEXT_CHARS, "单批导入文字");
  assertMaxChars(memory, MAX_IMPORT_MEMORY_CHARS, "上一批上下文");

  return {
    text,
    memory,
    expectedCount: record.expectedCount,
    alreadyRecognized: record.alreadyRecognized,
    userPrompt: record.userPrompt,
  };
}

/**
 * Body of POST /api/banks/:id/questions: one question, or `{ questions: [...] }`.
 * Checks shape and size only; normalizeQuestionInput still does the content checks.
 */
export function parseQuestionInputs(body: unknown): NewQuestionInput[] {
  const list: unknown[] =
    isRecord(body) && Array.isArray(body.questions) ? body.questions : [body];

  if (list.length > MAX_QUESTIONS_PER_REQUEST) {
    throw new HttpError(
      413,
      `单次最多提交 ${MAX_QUESTIONS_PER_REQUEST} 道题，请分批提交。`,
    );
  }

  return list.map((item, index) =>
    parseQuestionInput(item, list.length > 1 ? `第 ${index + 1} 题：` : ""),
  );
}

/** Body of PATCH /api/questions/:id, or one item of a batch. */
export function parseQuestionInput(value: unknown, prefix = ""): NewQuestionInput {
  if (!isRecord(value)) throw new HttpError(400, `${prefix}题目格式不正确。`);

  const limits = QUESTION_FIELD_LIMITS;
  if (typeof value.stem !== "string") {
    throw new HttpError(400, `${prefix}题干必须是文字。`);
  }
  assertMaxChars(value.stem, limits.stem, `${prefix}题干`);
  assertOptionalText(value.category, limits.category, `${prefix}知识点`);
  assertOptionalText(value.explanation, limits.explanation, `${prefix}解析`);
  assertOptionalText(value.note, limits.note, `${prefix}注释`);

  if (value.options !== undefined) {
    if (!Array.isArray(value.options)) {
      throw new HttpError(400, `${prefix}选项格式不正确。`);
    }
    if (value.options.length > limits.options) {
      throw new HttpError(413, `${prefix}选项不能超过 ${limits.options} 个。`);
    }
    for (const option of value.options) {
      if (!isRecord(option) || typeof option.text !== "string") {
        throw new HttpError(400, `${prefix}选项格式不正确。`);
      }
      if (option.id !== undefined && typeof option.id !== "string") {
        throw new HttpError(400, `${prefix}选项编号格式不正确。`);
      }
      assertMaxChars(option.id ?? "", limits.optionId, `${prefix}选项编号`);
      assertMaxChars(option.text, limits.optionText, `${prefix}选项`);
    }
  }

  if (value.answer !== undefined) {
    if (!Array.isArray(value.answer) || value.answer.some((item) => typeof item !== "string")) {
      throw new HttpError(400, `${prefix}答案格式不正确。`);
    }
    if (value.answer.length > limits.answers) {
      throw new HttpError(413, `${prefix}答案不能超过 ${limits.answers} 项。`);
    }
    for (const item of value.answer as string[]) {
      assertMaxChars(item, limits.answerText, `${prefix}答案`);
    }
  }

  return value as unknown as NewQuestionInput;
}

/** JSON error response that honours HttpError status codes. */
export function jsonError(error: unknown, status = 500, fallbackMessage = "请求失败。") {
  return Response.json(
    { error: error instanceof Error ? error.message : fallbackMessage },
    { status: error instanceof HttpError ? error.status : status },
  );
}

function assertOptionalText(value: unknown, maxChars: number, label: string) {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") throw new HttpError(400, `${label}必须是文字。`);
  assertMaxChars(value, maxChars, label);
}

function assertMaxChars(value: string, maxChars: number, label: string) {
  if (value.length > maxChars) {
    throw new HttpError(413, `${label}不能超过 ${maxChars} 字（当前 ${value.length} 字）。`);
  }
}

function bodyTooLarge(maxBytes: number): HttpError {
  return new HttpError(413, `请求内容过大（上限 ${formatLimit(maxBytes)}）。`);
}

function formatLimit(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(0)}MB`;
}
