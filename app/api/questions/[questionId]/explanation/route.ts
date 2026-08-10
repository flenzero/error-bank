import { generateAIExplanation } from "@/lib/aiExplain";
import { getQuestion, updateQuestionAIExplanation } from "@/lib/db";

export const runtime = "edge";

type RouteContext = {
  params: Promise<{ questionId: string }>;
};

export async function POST(_: Request, context: RouteContext) {
  try {
    const { questionId } = await context.params;
    const question = await getQuestion(questionId);
    if (!question) {
      return Response.json({ error: "题目不存在。" }, { status: 404 });
    }

    const generated = await generateAIExplanation(question);
    const updatedQuestion = await updateQuestionAIExplanation(
      questionId,
      generated.explanation,
      generated.evidence,
    );

    return Response.json({ question: updatedQuestion });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "请求失败。" },
      { status: 500 },
    );
  }
}
