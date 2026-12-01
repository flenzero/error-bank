import { deleteBank, getBank, updateBank } from "@/lib/db";
import { JSON_BODY_LIMITS, jsonError, parseBankName, readJsonBody } from "@/lib/requestGuards";

export const runtime = "edge";

type RouteContext = {
  params: Promise<{ bankId: string }>;
};

export async function GET(_: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    const bank = await getBank(bankId);
    if (!bank) return Response.json({ error: "题库不存在。" }, { status: 404 });
    return Response.json(
      { bank },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    const name = parseBankName(await readJsonBody(request, JSON_BODY_LIMITS.small));
    const bank = await updateBank(bankId, name);
    return Response.json({ bank });
  } catch (error) {
    return jsonError(error, 400);
  }
}

export async function DELETE(_: Request, context: RouteContext) {
  try {
    const { bankId } = await context.params;
    await deleteBank(bankId);
    return Response.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}
