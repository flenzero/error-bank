import { compareBanks } from "@/lib/db";
import { isRecord, JSON_BODY_LIMITS, jsonError, readJsonBody } from "@/lib/requestGuards";

export const runtime = "edge";

export async function POST(request: Request) {
  try {
    const json = await readJsonBody(request, JSON_BODY_LIMITS.small);
    const body = isRecord(json) ? json : {};
    const leftBankId = typeof body.leftBankId === "string" ? body.leftBankId : "";
    const rightBankId = typeof body.rightBankId === "string" ? body.rightBankId : "";

    const comparison = await compareBanks(leftBankId, rightBankId);
    return Response.json({ comparison });
  } catch (error) {
    return jsonError(error, 400);
  }
}
