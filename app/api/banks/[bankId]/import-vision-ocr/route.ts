import { getBank } from "@/lib/db";
import {
  formatBytes,
  MAX_IMPORT_IMAGE_BYTES,
  MAX_VISION_OCR_BATCH_BYTES,
  VISION_OCR_BATCH_COUNT,
} from "@/lib/imageImportLimits";
import { resolveWorkerEnv } from "@/lib/aiConfig";
import { recognizeTextPagesFromImages } from "@/lib/visionOcr";
import { env } from "cloudflare:workers";

export const runtime = "edge";

const MAX_VISION_OCR_BATCH = VISION_OCR_BATCH_COUNT;

type RouteContext = {
  params: Promise<{ bankId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    const bank = await getBank(bankId);
    if (!bank) return Response.json({ error: "题库不存在。" }, { status: 404 });

    const formData = await request.formData();
    const files = formData
      .getAll("images")
      .filter((item): item is File => item instanceof File && item.size > 0);

    if (files.length === 0) {
      return Response.json({ error: "请先选择图片。" }, { status: 400 });
    }

    if (files.length > MAX_VISION_OCR_BATCH) {
      return Response.json(
        { error: `视觉 OCR 单批最多 ${MAX_VISION_OCR_BATCH} 张图片。` },
        { status: 400 },
      );
    }

    const oversized = files.find((file) => file.size > MAX_IMPORT_IMAGE_BYTES);
    if (oversized) {
      return Response.json(
        { error: `单张图片不能超过 ${formatBytes(MAX_IMPORT_IMAGE_BYTES)}。` },
        { status: 400 },
      );
    }

    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > MAX_VISION_OCR_BATCH_BYTES) {
      return Response.json(
        { error: `单批图片总大小不能超过 ${formatBytes(MAX_VISION_OCR_BATCH_BYTES)}。` },
        { status: 413 },
      );
    }

    const startedAt = Date.now();
    const { pages, failures, diagnostics } = await recognizeTextPagesFromImages(
      files,
      resolveWorkerEnv(env as Record<string, string | undefined>),
    );
    // One line per batch in Workers logs: which model answered and how long each image took.
    console.log(
      JSON.stringify({
        event: "vision-ocr",
        images: files.length,
        bytes: totalBytes,
        ms: Date.now() - startedAt,
        diagnostics,
      }),
    );

    if (pages.length === 0) {
      return Response.json(
        { error: failures[0]?.message || "视觉 OCR 没有识别出文字。", failures, diagnostics },
        { status: 502 },
      );
    }

    return Response.json({
      pages,
      failures,
      diagnostics,
      engine: "vision",
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "视觉 OCR 失败。" },
      { status: 400 },
    );
  }
}
