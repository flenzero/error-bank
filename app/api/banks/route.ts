import { createBank, listBanks } from "@/lib/db";
import { JSON_BODY_LIMITS, jsonError, parseBankName, readJsonBody } from "@/lib/requestGuards";

export const runtime = "edge";

export async function GET() {
  try {
    return Response.json(
      { banks: await listBanks() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const name = parseBankName(await readJsonBody(request, JSON_BODY_LIMITS.small));
    const bank = await createBank(name);
    return Response.json({ bank }, { status: 201 });
  } catch (error) {
    return jsonError(error, 400);
  }
}
