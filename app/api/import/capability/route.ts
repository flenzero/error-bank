import { env } from "cloudflare:workers";
import { getAIConfig } from "@/lib/aiConfig";

export const runtime = "edge";

export async function GET() {
  const aiConfig = getAIConfig({
    ...(env as Record<string, string | undefined>),
    ...process.env,
  });

  const supportsImageImport =
    aiConfig.imageProvider === "openai" && Boolean(aiConfig.openai.apiKey);
  const supportsTextImport = aiConfig.textProvider === "deepseek";

  return Response.json({
    imageProvider: aiConfig.imageProvider,
    textProvider: aiConfig.textProvider,
    supportsImageImport,
    supportsTextImport,
    imageMessage: supportsImageImport
      ? "当前可以直接识别图片。"
      : aiConfig.imageProvider === "deepseek"
        ? "当前将自动 OCR 图片，再用 DeepSeek 解析错题。"
        : "当前未配置可用的图片识别 Key。",
    textMessage: supportsTextImport
      ? "当前可以自动 OCR 并用 DeepSeek 解析错题。"
      : "当前未配置 DeepSeek 文字导入能力。",
  });
}
