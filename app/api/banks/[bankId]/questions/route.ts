import { getBank, insertQuestions, listQuestions } from "@/lib/db";
import {
  JSON_BODY_LIMITS,
  jsonError,
  parseQuestionInputs,
  readJsonBody,
} from "@/lib/requestGuards";

export const runtime = "edge";

type RouteContext = {
  params: Promise<{ bankId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    const url = new URL(request.url);
    const questions = await listQuestions(bankId, {
      type: url.searchParams.get("type"),
      category: url.searchParams.get("category"),
    });
    return Response.json(
      { questions },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    const questions = parseQuestionInputs(
      await readJsonBody(request, JSON_BODY_LIMITS.questions),
    );
    const bank = await getBank(bankId);
    if (!bank) return Response.json({ error: "题库不存在。" }, { status: 404 });

    const result = await insertQuestions(bankId, questions);
    return Response.json(result, { status: 201 });
  } catch (error) {
    return jsonError(error, 400);
  }
}
