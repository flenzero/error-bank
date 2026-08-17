import { normalizeQuestionInput, listQuestions, getBank } from "@/lib/db";
import { recognizeQuestionsFromImages } from "@/lib/aiImport";
import { parseImportGuidance } from "@/lib/importGuidance";
import {
  formatBytes,
  IMPORT_IMAGE_BATCH_COUNT,
  MAX_IMPORT_IMAGE_BATCH_BYTES,
  MAX_IMPORT_IMAGE_BYTES,
} from "@/lib/imageImportLimits";
import { findDuplicateQuestion } from "@/lib/text";
import type { NewQuestionInput, Question } from "@/lib/types";

export const runtime = "edge";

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
    const guidance = parseImportGuidance({
      expectedCount: formData.get("expectedCount"),
      alreadyRecognized: formData.get("alreadyRecognized"),
      userPrompt: formData.get("userPrompt"),
    });

    if (files.length === 0) {
      return Response.json({ error: "请先选择图片。" }, { status: 400 });
    }

    if (files.length > IMPORT_IMAGE_BATCH_COUNT) {
      return Response.json(
        { error: `单批最多识别 ${IMPORT_IMAGE_BATCH_COUNT} 张图片。` },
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
    if (totalBytes > MAX_IMPORT_IMAGE_BATCH_BYTES) {
      return Response.json(
        { error: `单批图片总大小不能超过 ${formatBytes(MAX_IMPORT_IMAGE_BATCH_BYTES)}。` },
        { status: 413 },
      );
    }

    const recognized = await recognizeQuestionsFromImages(files, guidance);
    const existingQuestions = await listQuestions(bankId);
    const acceptedInBatch: Question[] = [];

    const items = recognized.map((raw, index) => {
      const question = normalizeQuestionInput(raw);
      const duplicate = findDuplicateQuestion(question, [
        ...existingQuestions,
        ...acceptedInBatch,
      ]);

      if (!duplicate) {
        acceptedInBatch.push({
          id: `preview-${index}`,
          bankId,
          ...question,
          aiExplanation: "",
          aiEvidence: "",
          source: "ai",
          fingerprint: "",
          createdAt: "",
          updatedAt: "",
        });
      }

      return {
        tempId: crypto.randomUUID(),
        selected: !duplicate,
        question: {
          ...question,
          source: "ai" as const,
        } satisfies NewQuestionInput,
        duplicate,
      };
    });

    return Response.json({ items });
  } catch (error) {
    return jsonError(error, 400);
  }
}

function jsonError(error: unknown, status = 500) {
  return Response.json(
    { error: error instanceof Error ? error.message : "请求失败。" },
    { status },
  );
}
