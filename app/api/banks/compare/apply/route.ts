import { copyMissingQuestionsBetweenBanks, mergeBanksIntoNewBank } from "@/lib/db";
import {
  isRecord,
  JSON_BODY_LIMITS,
  jsonError,
  parseOptionalBankName,
  readJsonBody,
} from "@/lib/requestGuards";

export const runtime = "edge";

type CompareAction = "left-to-right" | "right-to-left" | "merge";

export async function POST(request: Request) {
  try {
    const json = await readJsonBody(request, JSON_BODY_LIMITS.small);
    const body = isRecord(json) ? json : {};
    const leftBankId = typeof body.leftBankId === "string" ? body.leftBankId : "";
    const rightBankId = typeof body.rightBankId === "string" ? body.rightBankId : "";
    const action = typeof body.action === "string" ? body.action : "";
    const name = parseOptionalBankName(body.name);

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
