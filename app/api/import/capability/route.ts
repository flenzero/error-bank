import { env } from "cloudflare:workers";
import { getAIConfig, resolveWorkerEnv } from "@/lib/aiConfig";
import {
  canUseGeminiVisionOcr,
  canUseOpenAiVisionOcr,
  hasWorkersAiBinding,
} from "@/lib/visionOcr";

export const runtime = "edge";

export async function GET() {
  const envSource = resolveWorkerEnv(env as Record<string, string | undefined>);
  const aiConfig = getAIConfig(envSource);

  const supportsImageImport =
    aiConfig.imageProvider === "openai" && Boolean(aiConfig.openai.apiKey);
  const supportsTextImport = aiConfig.textProvider === "deepseek";
  const supportsGeminiVisionOcr = !supportsImageImport && canUseGeminiVisionOcr(envSource);
  const supportsOpenAiVisionOcr = !supportsImageImport && canUseOpenAiVisionOcr(envSource);
  const supportsWorkersAiOcr = !supportsImageImport && hasWorkersAiBinding();
  const supportsVisionOcr =
    supportsGeminiVisionOcr || supportsOpenAiVisionOcr || supportsWorkersAiOcr;

  const visionEngine = supportsGeminiVisionOcr
    ? "gemini"
    : supportsOpenAiVisionOcr
      ? "openai"
      : supportsWorkersAiOcr
        ? "workers-ai"
        : "none";

  return Response.json(
    {
      imageProvider: aiConfig.imageProvider,
      textProvider: aiConfig.textProvider,
      supportsImageImport,
      supportsTextImport,
      supportsVisionOcr,
      supportsGeminiVisionOcr,
      supportsOpenAiVisionOcr,
      supportsWorkersAiOcr,
      visionEngine,
      imageMessage: supportsImageImport
        ? "当前可以直接用 OpenAI 识别图片错题。"
        : supportsVisionOcr
          ? `当前将用视觉模型（${visionEngine}）识图，再用 DeepSeek 解析错题；失败时自动回退本地 Paddle OCR。`
          : aiConfig.imageProvider === "deepseek"
            ? "当前将用本地 Paddle OCR 识别图片，再用 DeepSeek 解析。可配置 GEMINI_API_KEY 提升题库截图识别。"
            : "当前未配置可用的图片识别能力。",
      textMessage: supportsTextImport
        ? "当前可用 DeepSeek 解析错题文字。"
        : "当前未配置 DeepSeek 文字导入能力。",
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
