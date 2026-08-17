import { createBank, listBanks } from "@/lib/db";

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
    const body = (await request.json()) as { name?: string };
    const bank = await createBank(body.name ?? "");
    return Response.json({ bank }, { status: 201 });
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
