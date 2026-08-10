import { deleteQuestion, updateQuestion } from "@/lib/db";
import type { NewQuestionInput } from "@/lib/types";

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
    const body = (await request.json()) as NewQuestionInput;
    const question = await updateQuestion(questionId, body);
    return Response.json({ question });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "请求失败。" },
      { status: 400 },
    );
  }
}
