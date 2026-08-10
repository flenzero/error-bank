import { copyMissingQuestionsBetweenBanks, mergeBanksIntoNewBank } from "@/lib/db";

export const runtime = "edge";

type CompareAction = "left-to-right" | "right-to-left" | "merge";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      leftBankId?: unknown;
      rightBankId?: unknown;
      action?: unknown;
      name?: unknown;
    };
    const leftBankId = typeof body.leftBankId === "string" ? body.leftBankId : "";
    const rightBankId = typeof body.rightBankId === "string" ? body.rightBankId : "";
    const action = typeof body.action === "string" ? body.action : "";
    const name = typeof body.name === "string" ? body.name : undefined;

    if (!isCompareAction(action)) {
      return Response.json({ error: "未知的对比操作。" }, { status: 400 });
    }

    if (action === "merge") {
      const result = await mergeBanksIntoNewBank(leftBankId, rightBankId, name);
      return Response.json(result, { status: 201 });
    }

    const result = await copyMissingQuestionsBetweenBanks(
      leftBankId,
      rightBankId,
      action,
    );
    return Response.json(result);
  } catch (error) {
    return jsonError(error, 400);
  }
}

function isCompareAction(value: string): value is CompareAction {
  return value === "left-to-right" || value === "right-to-left" || value === "merge";
}

function jsonError(error: unknown, status = 500) {
  return Response.json(
    { error: error instanceof Error ? error.message : "请求失败。" },
    { status },
  );
}
