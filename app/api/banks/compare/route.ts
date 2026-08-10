import { compareBanks } from "@/lib/db";

export const runtime = "edge";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      leftBankId?: unknown;
      rightBankId?: unknown;
    };
    const leftBankId = typeof body.leftBankId === "string" ? body.leftBankId : "";
    const rightBankId = typeof body.rightBankId === "string" ? body.rightBankId : "";

    const comparison = await compareBanks(leftBankId, rightBankId);
    return Response.json({ comparison });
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
