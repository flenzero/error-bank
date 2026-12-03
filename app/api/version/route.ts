import { APP_BUILD_ID } from "@/lib/buildId";

export const runtime = "edge";

/** The deployed build, for pages to check whether they run an older one. */
export function GET() {
  return Response.json({ buildId: APP_BUILD_ID }, { headers: { "Cache-Control": "no-store" } });
}
