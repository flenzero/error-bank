import { env } from "cloudflare:workers";
import { getAIConfig } from "./aiConfig";
import { normalizeOcrImportText } from "./ocrImportNormalize";
import type { ImportTextPage } from "./importTextBatches";

const LLAMA_VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const MOONDREAM_MODEL = "@cf/moondream/moondream3.1-9B-A2B";

const VISION_OCR_PROMPT = [
  "这是中文题目图片（手机题库 App 截图、试卷或书页）。请完整抄写图中文字，不要总结、不要翻译。",
  "必须包含：题型、题号、完整题干、全部选项、参考答案、答案解析。",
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

export function hasWorkersAiBinding(): boolean {
  return Boolean((env as EnvWithAi).AI);
}

export function canUseGeminiVisionOcr(envSource: Record<string, string | undefined>): boolean {
  return Boolean(getAIConfig(envSource).gemini.apiKey);
}

export function canUseOpenAiVisionOcr(envSource: Record<string, string | undefined>): boolean {
  return Boolean(getAIConfig(envSource).openai.apiKey);
}

export async function recognizeTextPagesFromImages(
  files: File[],
  envSource: Record<string, string | undefined>,
): Promise<ImportTextPage[]> {
  if (files.length === 0) return [];

  const failures: string[] = [];

  // Prefer Gemini Flash for Chinese quiz screenshots.
  if (canUseGeminiVisionOcr(envSource)) {
    try {
      return await recognizeWithGeminiVision(files, envSource);
    } catch (error) {
      failures.push(summarizeVisionFailure("Gemini", error));
    }
  }

  if (canUseOpenAiVisionOcr(envSource)) {
    try {
      return await recognizeWithOpenAiVision(files, envSource);
    } catch (error) {
      failures.push(summarizeVisionFailure("OpenAI", error));
    }
  }

  if (hasWorkersAiBinding()) {
    try {
      const pages: ImportTextPage[] = [];
      for (const file of files) {
        pages.push({
          fileName: file.name,
          text: await recognizeWithWorkersAi(file),
        });
      }
      return pages;
    } catch (error) {
      failures.push(summarizeVisionFailure("Workers AI", error));
    }
  }

  throw new Error(
    failures[0] || "未配置可用的视觉 OCR（可配置 GEMINI_API_KEY）。",
  );
}

async function recognizeWithGeminiVision(
  files: File[],
  envSource: Record<string, string | undefined>,
): Promise<ImportTextPage[]> {
  const aiConfig = getAIConfig(envSource);
  if (!aiConfig.gemini.apiKey) {
    throw new Error("未配置 GEMINI_API_KEY。");
  }

  const modelCandidates = uniqueModels([
    aiConfig.gemini.model,
    "gemini-3.5-flash",
    "gemini-3.6-flash",
    "gemini-2.5-flash-lite",
    "gemini-flash-latest",
  ]);

  const pages: ImportTextPage[] = [];
  for (const file of files) {
    const { mimeType, base64 } = await fileToInlineData(file);
    const errors: string[] = [];
    let text = "";
    let locationBlocked = false;

    for (const model of modelCandidates) {
      try {
        text = await callGeminiGenerateContent({
          apiKey: aiConfig.gemini.apiKey,
          model,
          mimeType,
          base64,
          prompt: VISION_OCR_PROMPT,
        });
        if (text) break;
        errors.push(`${model}:空结果`);
      } catch (error) {
        const message = toErrorMessage(error);
        errors.push(`${model}:${message}`);
        if (isGeminiLocationError(message)) {
          locationBlocked = true;
          break;
        }
      }
    }

    if (!text) {
      if (locationBlocked) {
        throw new Error(
          "Gemini 当前出站节点地区不可用（常见于 Cloudflare 香港节点）。已自动尝试备用视觉识别。",
        );
      }
      throw new Error(
        `Gemini 视觉识别失败：${file.name}${errors.length ? `（${shortenErrorList(errors)}）` : ""}`,
      );
    }

    pages.push({
      fileName: file.name,
      text: normalizeOcrImportText(text),
    });
  }

  return pages;
}

async function callGeminiGenerateContent(input: {
  apiKey: string;
  model: string;
  mimeType: string;
  base64: string;
  prompt: string;
}): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:generateContent`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": input.apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            { text: input.prompt },
            {
              inlineData: {
                mimeType: input.mimeType,
                data: input.base64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 8192,
      },
    }),
  });

  const payload = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const message = extractGeminiError(payload) || `Gemini 请求失败：${response.status}`;
    throw new Error(message);
  }

  const text = extractGeminiText(payload);
  if (!text) {
    throw new Error(`Gemini 未返回文字（${input.model}）`);
  }
  return text;
}

async function recognizeWithWorkersAi(file: File): Promise<string> {
  const ai = (env as EnvWithAi).AI;
  if (!ai) {
    throw new Error("当前 Worker 未绑定 Workers AI。");
  }

  const dataUri = await fileToDataUri(file);
  const candidates: string[] = [];
  const errors: string[] = [];

  try {
    const moondreamResult = await ai.run(MOONDREAM_MODEL, {
      task: "query",
      image: dataUri,
      question: VISION_OCR_PROMPT,
      stream: false,
      reasoning: false,
      temperature: 0.0,
      max_tokens: 2200,
    });
    const text = extractModelText(moondreamResult);
    if (text) candidates.push(text);
    else errors.push(`moondream空结果:${summarizeUnknown(moondreamResult)}`);
  } catch (error) {
    errors.push(`moondream:${toErrorMessage(error)}`);
  }

  try {
    await ai.run(LLAMA_VISION_MODEL, { prompt: "agree" });
  } catch {
    // Agreement may already be accepted.
  }

  try {
    const llamaResult = await ai.run(LLAMA_VISION_MODEL, {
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
    });
    const text = extractModelText(llamaResult);
    if (text) candidates.push(text);
    else errors.push(`llama空结果:${summarizeUnknown(llamaResult)}`);
  } catch (error) {
    errors.push(`llama:${toErrorMessage(error)}`);
  }

  const best = pickBestOcrText(candidates);
  if (!best) {
    throw new Error(
      `视觉 OCR 未识别出文字：${file.name}${errors.length ? `（${errors.join("；")}）` : ""}`,
    );
  }
  return normalizeOcrImportText(best);
}

async function recognizeWithOpenAiVision(
  files: File[],
  envSource: Record<string, string | undefined>,
): Promise<ImportTextPage[]> {
  const aiConfig = getAIConfig(envSource);
  if (!aiConfig.openai.apiKey) {
    throw new Error("未配置 OPENAI_API_KEY。");
  }

  const pages: ImportTextPage[] = [];
  for (const file of files) {
    const dataUri = await fileToDataUri(file);
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aiConfig.openai.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: aiConfig.openai.model,
        temperature: 0.1,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: VISION_OCR_PROMPT },
              {
                type: "input_image",
                image_url: dataUri,
                detail: "high",
              },
            ],
          },
        ],
      }),
    });

    const payload = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      const message =
        typeof (payload.error as { message?: unknown } | undefined)?.message === "string"
          ? (payload.error as { message: string }).message
          : `OpenAI 视觉 OCR 失败：${response.status}`;
      throw new Error(message);
    }

    const text = extractOpenAiOutputText(payload);
    if (!text) {
      throw new Error(`视觉 OCR 未识别出文字：${file.name}`);
    }
    pages.push({
      fileName: file.name,
      text: normalizeOcrImportText(text),
    });
  }

  return pages;
}

function pickBestOcrText(candidates: string[]): string {
  const ranked = candidates
    .map((text) => ({ text, score: scoreOcrText(text) }))
    .sort((left, right) => right.score - left.score);
  return ranked[0]?.text ?? "";
}

function scoreOcrText(text: string): number {
  const normalized = text.normalize("NFKC");
  const cjk = (normalized.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const answers = /参考答案|正确答案|答案\s*[:：]/.test(normalized) ? 50 : 0;
  const explanation = /答案解析|解析/.test(normalized) ? 25 : 0;
  const letterOptions = (normalized.match(/(?:^|\n)\s*[A-H][.．、]/g) ?? []).length;
  const abilityWords = (normalized.match(/能力/g) ?? []).length;
  return cjk + answers + explanation + letterOptions * 35 + abilityWords * 8;
}

async function fileToInlineData(file: File): Promise<{ mimeType: string; base64: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return {
    mimeType: file.type || "image/jpeg",
    base64: btoa(binary),
  };
}

async function fileToDataUri(file: File): Promise<string> {
  const { mimeType, base64 } = await fileToInlineData(file);
  return `data:${mimeType};base64,${base64}`;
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
        typeof (part as { text?: unknown }).text === "string"
      ) {
        chunks.push((part as { text: string }).text);
      }
    }
  }
  return chunks.join("\n").trim();
}

function extractGeminiError(payload: Record<string, unknown>): string {
  const error = payload.error;
  if (!error || typeof error !== "object") return "";
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

function extractModelText(result: unknown): string {
  const found = collectTextCandidates(result);
  return pickBestOcrText(found);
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

function summarizeVisionFailure(engine: string, error: unknown): string {
  const message = toErrorMessage(error);
  if (isGeminiLocationError(message)) {
    return `${engine}：当前节点地区不可用`;
  }
  if (/quota|rate.?limit|exceeded your current quota/i.test(message)) {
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
