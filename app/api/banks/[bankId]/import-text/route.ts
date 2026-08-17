import { normalizeQuestionInput, listQuestions, getBank } from "@/lib/db";
import { recognizeQuestionsFromText } from "@/lib/aiImport";
import { parseImportGuidance } from "@/lib/importGuidance";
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

    const body = (await request.json().catch(() => null)) as
      | {
          text?: unknown;
          memory?: unknown;
          expectedCount?: unknown;
          alreadyRecognized?: unknown;
          userPrompt?: unknown;
        }
      | null;
    const text = typeof body?.text === "string" ? body.text : "";
    const memory = typeof body?.memory === "string" ? body.memory : "";
    const guidance = parseImportGuidance({
      expectedCount: body?.expectedCount,
      alreadyRecognized: body?.alreadyRecognized,
      userPrompt: body?.userPrompt,
    });
    const recognized = await recognizeQuestionsFromText(text, { memory, ...guidance });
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
          id: `preview-text-${index}`,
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
