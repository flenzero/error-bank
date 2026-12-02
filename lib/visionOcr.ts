import { env } from "cloudflare:workers";
import { getAIConfig } from "./aiConfig";
import { normalizeOcrImportText } from "./ocrImportNormalize";
import type { ImportTextPage } from "./importTextBatches";

const LLAMA_VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const MOONDREAM_MODEL = "@cf/moondream/moondream3.1-9B-A2B";

/** Tried after the configured model (GEMINI_MODEL / config/ai.settings.json). */
const GEMINI_FALLBACK_MODELS = ["gemini-3.6-flash", "gemini-3.5-flash-lite"];
/**
 * Copying text off a screenshot needs no reasoning. Gemini 3 thinks at
 * "medium" by default, which made one screenshot take minutes. A model that
 * rejects a level is retried with the next one; null sends no thinkingConfig.
 */
const GEMINI_THINKING_LEVELS: Array<string | null> = ["minimal", "low", null];
/** One model call. A screenshot normally comes back in 5–20 s. */
const VISION_ATTEMPT_TIMEOUT_MS = 60_000;
/** Stop trying more models for one image after this; the client then runs local OCR on it. */
const VISION_IMAGE_BUDGET_MS = 120_000;

const VISION_OCR_PROMPT = [
  "这是中文题目图片（手机题库 App 截图、试卷或书页）。请逐字抄写图中实际出现的文字，不要总结、不要翻译、不要解题。",
  "按原样抄写图中出现的题型、题号、完整题干、全部选项；图中印有参考答案、答案解析时也照抄。",
  "图中没有出现的内容一律不写：没有答案就不写答案，没有解析就不写解析，绝对不要自己作答或补写。",
  "选项如果只有绿色√或红色×、没有印刷 A/B/C/D，请按从上到下写成：",
  "A. 选项正文",
  "B. 选项正文",
  "C. 选项正文",
  "D. 选项正文",
  "只保留参考答案，忽略我的答案。",
  "图中如果有表格，必须用 Markdown 表格逐格抄写，例如：",
  "| 项目 | 金额 |",
  "| --- | --- |",
  "| 服务费 | 25 |",
  "第一行是表头，第二行固定写 | --- |，每个单元格用 | 分隔；空单元格留空；合并单元格在它覆盖的每一格里重复内容；单元格内换行写成 <br>。不要把表格改写成句子或列表，也不要漏掉数字。",
  "同一个表头在图中重复出现几次，就写成几个独立的表格，每个都带表头，不要把重复的表头写成表格里的一行。",
  "大括号（}）汇总出的合计金额不要单独占一列，写在被汇总的最后一行后面，例如“未分配利润 2 800（合计 33 000）”。",
  "会计分录不是表格：按图中原样每个科目写一行，例如“借：股本 20 000”“贷：长期股权投资 34 000”，不要写成 | 表格，也不要用制表符对齐。",
  "金额后面的括号说明（如“（倒挤）”“（调整后）”）照图抄写；图中没有的说明不要添加。",
  "除表格外只输出纯文本，不要使用标题、加粗、列表、代码块等其他 Markdown。",
].join("\n");

type WorkersAiBinding = {
  run: (
    model: string,
    inputs: Record<string, unknown>,
  ) => Promise<unknown>;
};

type EnvWithAi = {
  AI?: WorkersAiBinding;
};

export type VisionEngine = "gemini" | "openai" | "workers-ai";

/** A recognized page; index is the image's position in the request. */
export type VisionOcrPage = ImportTextPage & { index: number };

export type VisionOcrFailure = {
  index: number;
  fileName: string;
  message: string;
};

/** Per-image timing, returned to the client and logged, to see where time goes. */
export type VisionOcrDiagnostic = {
  index: number;
  fileName: string;
  bytes: number;
  ok: boolean;
  engine?: VisionEngine;
  model?: string;
  ms: number;
  /** One entry per model call, e.g. "gemini-3.6-flash[minimal]:ok 7.9s". */
  attempts: string[];
  thoughtsTokens?: number;
  outputTokens?: number;
};

export type VisionOcrResult = {
  pages: VisionOcrPage[];
  failures: VisionOcrFailure[];
  diagnostics: VisionOcrDiagnostic[];
};

type InlineImage = {
  mimeType: string;
  base64: string;
};

type RecognizedText = {
  text: string;
  engine: VisionEngine;
  model: string;
  thoughtsTokens?: number;
  outputTokens?: number;
};

/** What the images of one request learn about the engines, so each problem costs one call. */
type VisionRunState = {
  geminiDeadModels: Set<string>;
  geminiThinkingLevel: Map<string, string | null>;
  geminiLocationBlocked: boolean;
  openAiSkipReasoning: boolean;
  workersAiAgreement?: Promise<void>;
};

type AiConfig = ReturnType<typeof getAIConfig>;

type EngineAvailability = {
  gemini: boolean;
  openai: boolean;
  workersAi: boolean;
};

class VisionHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "VisionHttpError";
    this.status = status;
  }
}

export function hasWorkersAiBinding(): boolean {
  return Boolean((env as EnvWithAi).AI);
}

export function canUseGeminiVisionOcr(envSource: Record<string, string | undefined>): boolean {
  return Boolean(getAIConfig(envSource).gemini.apiKey);
}

export function canUseOpenAiVisionOcr(envSource: Record<string, string | undefined>): boolean {
  return Boolean(getAIConfig(envSource).openai.apiKey);
}

/**
 * Recognize every image in parallel. Each image tries Gemini, then OpenAI,
 * then Workers AI on its own, so one bad image does not send the others to a
 * slower engine. Images that every engine fails on come back in `failures`.
 */
export async function recognizeTextPagesFromImages(
  files: File[],
  envSource: Record<string, string | undefined>,
): Promise<VisionOcrResult> {
  const aiConfig = getAIConfig(envSource);
  const engines: EngineAvailability = {
    gemini: Boolean(aiConfig.gemini.apiKey),
    openai: Boolean(aiConfig.openai.apiKey),
    workersAi: hasWorkersAiBinding(),
  };
  if (!engines.gemini && !engines.openai && !engines.workersAi) {
    throw new Error("未配置可用的视觉 OCR（可配置 GEMINI_API_KEY）。");
  }

  const state: VisionRunState = {
    geminiDeadModels: new Set(),
    geminiThinkingLevel: new Map(),
    geminiLocationBlocked: false,
    openAiSkipReasoning: false,
  };

  const outcomes = await Promise.all(
    files.map((file, index) => recognizeOneImage(file, index, aiConfig, engines, state)),
  );

  const result: VisionOcrResult = { pages: [], failures: [], diagnostics: [] };
  for (const outcome of outcomes) {
    result.diagnostics.push(outcome.diagnostic);
    if (outcome.page) result.pages.push(outcome.page);
    if (outcome.failure) result.failures.push(outcome.failure);
  }
  return result;
}

async function recognizeOneImage(
  file: File,
  index: number,
  aiConfig: AiConfig,
  engines: EngineAvailability,
  state: VisionRunState,
): Promise<{ page?: VisionOcrPage; failure?: VisionOcrFailure; diagnostic: VisionOcrDiagnostic }> {
  const startedAt = Date.now();
  const deadline = startedAt + VISION_IMAGE_BUDGET_MS;
  const attempts: string[] = [];
  const errors: string[] = [];
  let recognized: RecognizedText | null = null;

  try {
    const image = await fileToInlineData(file);

    if (engines.gemini) {
      try {
        recognized = await recognizeWithGemini(image, aiConfig, state, attempts, deadline);
      } catch (error) {
        errors.push(summarizeVisionFailure("Gemini", error));
      }
    }

    if (!recognized && engines.openai) {
      try {
        recognized = await recognizeWithOpenAi(image, aiConfig, state, attempts, deadline);
      } catch (error) {
        errors.push(summarizeVisionFailure("OpenAI", error));
      }
    }

    if (!recognized && engines.workersAi) {
      try {
        recognized = await recognizeWithWorkersAi(image, state, attempts);
      } catch (error) {
        errors.push(summarizeVisionFailure("Workers AI", error));
      }
    }
  } catch (error) {
    errors.push(toErrorMessage(error));
  }

  const diagnostic: VisionOcrDiagnostic = {
    index,
    fileName: file.name,
    bytes: file.size,
    ok: Boolean(recognized),
    engine: recognized?.engine,
    model: recognized?.model,
    ms: Date.now() - startedAt,
    attempts,
    thoughtsTokens: recognized?.thoughtsTokens,
    outputTokens: recognized?.outputTokens,
  };

  if (!recognized) {
    return {
      diagnostic,
      failure: {
        index,
        fileName: file.name,
        message: errors.join("；") || "视觉 OCR 未识别出文字。",
      },
    };
  }

  return {
    diagnostic,
    page: { index, fileName: file.name, text: normalizeOcrImportText(recognized.text) },
  };
}

async function recognizeWithGemini(
  image: InlineImage,
  aiConfig: AiConfig,
  state: VisionRunState,
  attempts: string[],
  deadline: number,
): Promise<RecognizedText> {
  const apiKey = aiConfig.gemini.apiKey;
  if (!apiKey) throw new Error("未配置 GEMINI_API_KEY。");

  const errors: string[] = [];
  for (const model of uniqueModels([aiConfig.gemini.model, ...GEMINI_FALLBACK_MODELS])) {
    if (state.geminiLocationBlocked) break;
    if (state.geminiDeadModels.has(model)) continue;
    if (deadline - Date.now() < 5_000) {
      errors.push("超出单张图片的时间上限");
      break;
    }

    try {
      return await callGeminiModel(apiKey, model, image, state, attempts, deadline);
    } catch (error) {
      const message = toErrorMessage(error);
      errors.push(`${model}:${message}`);
      if (isGeminiLocationError(message)) {
        state.geminiLocationBlocked = true;
        break;
      }
      // A retired model or an exhausted quota will not recover within this request.
      if (isModelUnavailableError(error) || isRateLimitError(message)) {
        state.geminiDeadModels.add(model);
      }
    }
  }

  if (state.geminiLocationBlocked) {
    throw new Error(
      "Gemini 当前出站节点地区不可用（常见于 Cloudflare 香港节点）。已自动尝试备用视觉识别。",
    );
  }
  throw new Error(
    `Gemini 视觉识别失败${errors.length ? `（${shortenErrorList(errors)}）` : ""}`,
  );
}

/** Call one model, lowering the thinking level until the model accepts it. */
async function callGeminiModel(
  apiKey: string,
  model: string,
  image: InlineImage,
  state: VisionRunState,
  attempts: string[],
  deadline: number,
): Promise<RecognizedText> {
  const levels = state.geminiThinkingLevel.has(model)
    ? [state.geminiThinkingLevel.get(model) ?? null]
    : GEMINI_THINKING_LEVELS;

  let lastError: unknown = new Error("没有可用的思考级别");
  for (const level of levels) {
    const attemptStartedAt = Date.now();
    const label = `${model}[${level ?? "default"}]`;
    try {
      const result = await callGeminiGenerateContent({
        apiKey,
        model,
        image,
        thinkingLevel: level,
        timeoutMs: attemptTimeout(deadline),
      });
      state.geminiThinkingLevel.set(model, level);
      attempts.push(`${label}:ok ${secondsSince(attemptStartedAt)}`);
      return {
        text: result.text,
        engine: "gemini",
        model: result.modelVersion && result.modelVersion !== model
          ? `${model}→${result.modelVersion}`
          : model,
        thoughtsTokens: result.thoughtsTokens,
        outputTokens: result.outputTokens,
      };
    } catch (error) {
      lastError = error;
      attempts.push(`${label}:${shortError(error)} ${secondsSince(attemptStartedAt)}`);
      const rejectedThinking =
        error instanceof VisionHttpError &&
        error.status === 400 &&
        /thinking/i.test(error.message);
      if (!rejectedThinking) throw error;
    }
  }
  throw lastError;
}

async function callGeminiGenerateContent(input: {
  apiKey: string;
  model: string;
  image: InlineImage;
  thinkingLevel: string | null;
  timeoutMs: number;
}): Promise<{
  text: string;
  modelVersion?: string;
  thoughtsTokens?: number;
  outputTokens?: number;
}> {
  // No temperature: Gemini 3 ignores it and newer models reject it.
  const generationConfig: Record<string, unknown> = { maxOutputTokens: 8192 };
  if (input.thinkingLevel) {
    generationConfig.thinkingConfig = { thinkingLevel: input.thinkingLevel };
  }

  const { response, payload } = await postJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:generateContent`,
    { "x-goog-api-key": input.apiKey },
    {
      contents: [
        {
          role: "user",
          parts: [
            { text: VISION_OCR_PROMPT },
            { inlineData: { mimeType: input.image.mimeType, data: input.image.base64 } },
          ],
        },
      ],
      generationConfig,
    },
    input.timeoutMs,
  );

  if (!response.ok) {
    throw new VisionHttpError(
      response.status,
      extractGeminiError(payload) || `Gemini 请求失败：${response.status}`,
    );
  }

  const text = extractGeminiText(payload);
  if (!text) {
    const reason = extractGeminiFinishReason(payload);
    throw new Error(`Gemini 未返回文字${reason ? `（${reason}）` : ""}`);
  }

  const usage = payload.usageMetadata as Record<string, unknown> | undefined;
  return {
    text,
    modelVersion: typeof payload.modelVersion === "string" ? payload.modelVersion : undefined,
    thoughtsTokens: numberOrUndefined(usage?.thoughtsTokenCount),
    outputTokens: numberOrUndefined(usage?.candidatesTokenCount),
  };
}

async function recognizeWithOpenAi(
  image: InlineImage,
  aiConfig: AiConfig,
  state: VisionRunState,
  attempts: string[],
  deadline: number,
): Promise<RecognizedText> {
  const apiKey = aiConfig.openai.apiKey;
  if (!apiKey) throw new Error("未配置 OPENAI_API_KEY。");
  const model = aiConfig.openai.model;

  const request = async (withReasoning: boolean) => {
    const attemptStartedAt = Date.now();
    const label = `${model}[${withReasoning ? "low" : "default"}]`;
    try {
      // No temperature: the GPT-5 family rejects it. Low reasoning keeps OCR fast.
      const { response, payload } = await postJson(
        "https://api.openai.com/v1/responses",
        { Authorization: `Bearer ${apiKey}` },
        {
          model,
          ...(withReasoning ? { reasoning: { effort: "low" } } : {}),
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: VISION_OCR_PROMPT },
                {
                  type: "input_image",
                  image_url: toDataUri(image),
                  detail: "high",
                },
              ],
            },
          ],
        },
        attemptTimeout(deadline),
      );

      if (!response.ok) {
        const message =
          typeof (payload.error as { message?: unknown } | undefined)?.message === "string"
            ? (payload.error as { message: string }).message
            : `OpenAI 视觉 OCR 失败：${response.status}`;
        throw new VisionHttpError(response.status, message);
      }

      const text = extractOpenAiOutputText(payload);
      if (!text) throw new Error("OpenAI 未返回文字");
      attempts.push(`${label}:ok ${secondsSince(attemptStartedAt)}`);
      return text;
    } catch (error) {
      attempts.push(`${label}:${shortError(error)} ${secondsSince(attemptStartedAt)}`);
      throw error;
    }
  };

  let text: string;
  if (state.openAiSkipReasoning) {
    text = await request(false);
  } else {
    try {
      text = await request(true);
    } catch (error) {
      // Models without reasoning (gpt-4o, gpt-4.1…) reject the parameter.
      const rejectedReasoning =
        error instanceof VisionHttpError &&
        error.status === 400 &&
        /reasoning/i.test(error.message);
      if (!rejectedReasoning) throw error;
      state.openAiSkipReasoning = true;
      text = await request(false);
    }
  }

  return { text, engine: "openai", model };
}

async function recognizeWithWorkersAi(
  image: InlineImage,
  state: VisionRunState,
  attempts: string[],
): Promise<RecognizedText> {
  const ai = (env as EnvWithAi).AI;
  if (!ai) {
    throw new Error("当前 Worker 未绑定 Workers AI。");
  }

  const dataUri = toDataUri(image);
  // Llama needs its license accepted once; share that call across the request.
  state.workersAiAgreement ??= ai.run(LLAMA_VISION_MODEL, { prompt: "agree" }).then(
    () => undefined,
    () => undefined, // Agreement may already be accepted.
  );

  const runModel = async (name: string, run: () => Promise<unknown>) => {
    const attemptStartedAt = Date.now();
    try {
      const result = await run();
      const text = extractModelText(result);
      attempts.push(`${name}:${text ? "ok" : "空结果"} ${secondsSince(attemptStartedAt)}`);
      return text
        ? { name, text }
        : { name, error: `${name}空结果:${summarizeUnknown(result)}` };
    } catch (error) {
      attempts.push(`${name}:${shortError(error)} ${secondsSince(attemptStartedAt)}`);
      return { name, error: `${name}:${toErrorMessage(error)}` };
    }
  };

  const results = await Promise.all([
    runModel("moondream", () =>
      ai.run(MOONDREAM_MODEL, {
        task: "query",
        image: dataUri,
        question: VISION_OCR_PROMPT,
        stream: false,
        reasoning: false,
        temperature: 0.0,
        max_tokens: 2200,
      }),
    ),
    state.workersAiAgreement.then(() =>
      runModel("llama", () =>
        ai.run(LLAMA_VISION_MODEL, {
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: VISION_OCR_PROMPT },
                { type: "image_url", image_url: { url: dataUri } },
              ],
            },
          ],
          max_tokens: 1800,
          temperature: 0.1,
        }),
      ),
    ),
  ]);

  const best = results
    .filter((item): item is { name: string; text: string } => typeof item.text === "string")
    .map((item) => ({ ...item, score: scoreOcrText(item.text) }))
    .sort((left, right) => right.score - left.score)[0];
  if (!best) {
    const errors = results.map((item) => item.error).filter(Boolean);
    throw new Error(`视觉 OCR 未识别出文字${errors.length ? `（${errors.join("；")}）` : ""}`);
  }
  return { text: best.text, engine: "workers-ai", model: best.name };
}

/** POST JSON and read the reply, with one timeout covering both. */
async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<{ response: Response; payload: Record<string, unknown> }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let payload: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object") payload = parsed as Record<string, unknown>;
    } catch {
      payload = { error: { message: text.slice(0, 200) || `HTTP ${response.status}` } };
    }
    return { response, payload };
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw error;
  }
}

function attemptTimeout(deadline: number): number {
  return Math.max(1_000, Math.min(VISION_ATTEMPT_TIMEOUT_MS, deadline - Date.now()));
}

function scoreOcrText(text: string): number {
  const normalized = text.normalize("NFKC");
  const cjk = (normalized.match(/[一-鿿]/g) ?? []).length;
  const answers = /参考答案|正确答案|答案\s*[:：]/.test(normalized) ? 50 : 0;
  const explanation = /答案解析|解析/.test(normalized) ? 25 : 0;
  const letterOptions = (normalized.match(/(?:^|\n)\s*[A-H][.．、]/g) ?? []).length;
  const abilityWords = (normalized.match(/能力/g) ?? []).length;
  return cjk + answers + explanation + letterOptions * 35 + abilityWords * 8;
}

async function fileToInlineData(file: File): Promise<InlineImage> {
  return {
    mimeType: file.type || "image/jpeg",
    base64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
  };
}

/** Base64 in 32KB chunks; one String.fromCharCode per byte was needlessly slow. */
function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function toDataUri(image: InlineImage): string {
  return `data:${image.mimeType};base64,${image.base64}`;
}

function extractGeminiText(payload: Record<string, unknown>): string {
  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return "";

  const chunks: string[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const content = (candidate as { content?: unknown }).content;
    if (!content || typeof content !== "object") continue;
    const parts = (content as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (
        part &&
        typeof part === "object" &&
        typeof (part as { text?: unknown }).text === "string" &&
        // Thought summaries are not part of the answer.
        (part as { thought?: unknown }).thought !== true
      ) {
        chunks.push((part as { text: string }).text);
      }
    }
  }
  return chunks.join("\n").trim();
}

function extractGeminiFinishReason(payload: Record<string, unknown>): string {
  const candidates = payload.candidates;
  if (Array.isArray(candidates) && candidates[0] && typeof candidates[0] === "object") {
    const reason = (candidates[0] as { finishReason?: unknown }).finishReason;
    if (typeof reason === "string") return reason;
  }
  const feedback = payload.promptFeedback;
  if (feedback && typeof feedback === "object") {
    const blockReason = (feedback as { blockReason?: unknown }).blockReason;
    if (typeof blockReason === "string") return blockReason;
  }
  return "";
}

function extractGeminiError(payload: Record<string, unknown>): string {
  const error = payload.error;
  if (!error || typeof error !== "object") return "";
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

function extractModelText(result: unknown): string {
  return collectTextCandidates(result)
    .map((text) => ({ text, score: scoreOcrText(text) }))
    .sort((left, right) => right.score - left.score)[0]?.text ?? "";
}

function collectTextCandidates(value: unknown, depth = 0): string[] {
  if (value == null || depth > 6) return [];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (typeof value !== "object") return [];

  if (Array.isArray(value)) {
    return value.flatMap((item) => collectTextCandidates(item, depth + 1));
  }

  const record = value as Record<string, unknown>;
  const preferredKeys = ["answer", "response", "text", "description", "content", "output_text"];
  const texts: string[] = [];

  for (const key of preferredKeys) {
    if (key in record) {
      texts.push(...collectTextCandidates(record[key], depth + 1));
    }
  }

  if ("result" in record) {
    texts.push(...collectTextCandidates(record.result, depth + 1));
  }

  return texts;
}

function extractOpenAiOutputText(payload: Record<string, unknown>): string {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const output = payload.output;
  if (!Array.isArray(output)) return "";

  const chunks: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object" || !("content" in item)) continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (
        part &&
        typeof part === "object" &&
        "text" in part &&
        typeof (part as { text?: unknown }).text === "string"
      ) {
        chunks.push((part as { text: string }).text);
      }
    }
  }
  return chunks.join("\n").trim();
}

function uniqueModels(models: string[]): string[] {
  return Array.from(new Set(models.map((item) => item.trim()).filter(Boolean)));
}

function isGeminiLocationError(message: string): boolean {
  return /location is not supported|FAILED_PRECONDITION/i.test(message);
}

function isModelUnavailableError(error: unknown): boolean {
  if (error instanceof VisionHttpError && error.status === 404) return true;
  return /no longer available|is not found for API version|not supported for generateContent/i.test(
    toErrorMessage(error),
  );
}

function isRateLimitError(message: string): boolean {
  return /quota|rate.?limit|exceeded your current quota|RESOURCE_EXHAUSTED/i.test(message);
}

function summarizeVisionFailure(engine: string, error: unknown): string {
  const message = toErrorMessage(error);
  if (isGeminiLocationError(message)) {
    return `${engine}：当前节点地区不可用`;
  }
  if (isRateLimitError(message)) {
    return `${engine}：免费额度不足或限流`;
  }
  if (/no longer available|is not found for API version/i.test(message)) {
    return `${engine}：模型已下线，请更新 GEMINI_MODEL`;
  }
  return `${engine}：${message.slice(0, 160)}`;
}

function shortenErrorList(errors: string[]): string {
  return errors
    .map((item) => item.replace(/\s+/g, " ").slice(0, 120))
    .slice(0, 3)
    .join("；");
}

function shortError(error: unknown): string {
  const status = error instanceof VisionHttpError ? `${error.status} ` : "";
  return `${status}${toErrorMessage(error).replace(/\s+/g, " ").slice(0, 80)}`;
}

function secondsSince(startedAt: number): string {
  return `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarizeUnknown(value: unknown): string {
  try {
    return JSON.stringify(value).slice(0, 180);
  } catch {
    return String(value);
  }
}
