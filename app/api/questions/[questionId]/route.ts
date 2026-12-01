import { deleteQuestion, updateQuestion } from "@/lib/db";
import {
  JSON_BODY_LIMITS,
  jsonError,
  parseQuestionInput,
  readJsonBody,
} from "@/lib/requestGuards";

export const runtime = "edge";

type RouteContext = {
  params: Promise<{ questionId: string }>;
};

export async function DELETE(_: Request, context: RouteContext) {
  try {
    const { questionId } = await context.params;
    await deleteQuestion(questionId);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "请求失败。" },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { questionId } = await context.params;
    const input = parseQuestionInput(
      await readJsonBody(request, JSON_BODY_LIMITS.question),
    );
    const question = await updateQuestion(questionId, input);
    return Response.json({ question });
  } catch (error) {
    return jsonError(error, 400);
  }
}
