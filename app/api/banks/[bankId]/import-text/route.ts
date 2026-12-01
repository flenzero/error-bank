import { normalizeQuestionInput, listQuestions, getBank } from "@/lib/db";
import { recognizeQuestionsFromText } from "@/lib/aiImport";
import { parseImportGuidance } from "@/lib/importGuidance";
import { annotateImportDuplicates, hasAppendableEssayParts } from "@/lib/essay";
import type { NewQuestionInput } from "@/lib/types";
import {
  JSON_BODY_LIMITS,
  jsonError,
  parseImportTextBody,
  readJsonBody,
} from "@/lib/requestGuards";

export const runtime = "edge";

type RouteContext = {
  params: Promise<{ bankId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    // Validate size before touching the DB or spending AI quota.
    const body = parseImportTextBody(
      await readJsonBody(request, JSON_BODY_LIMITS.importText),
    );
    const bank = await getBank(bankId);
    if (!bank) return Response.json({ error: "题库不存在。" }, { status: 404 });

    const { text, memory } = body;
    const guidance = parseImportGuidance({
      expectedCount: body.expectedCount,
      alreadyRecognized: body.alreadyRecognized,
      userPrompt: body.userPrompt,
    });
    const recognized = await recognizeQuestionsFromText(text, { memory, ...guidance });
    const existingQuestions = await listQuestions(bankId);
    const questions = recognized.map((raw) =>
      normalizeQuestionInput({ ...raw, source: "ai" }),
    );
    const annotated = annotateImportDuplicates(questions, existingQuestions);

    const items = annotated.map(({ question, duplicate }) => ({
      tempId: crypto.randomUUID(),
      selected: !duplicate || hasAppendableEssayParts(duplicate),
      question: {
        ...question,
        source: "ai" as const,
      } satisfies NewQuestionInput,
      duplicate,
    }));

    return Response.json({ items });
  } catch (error) {
    return jsonError(error, 400);
  }
}
