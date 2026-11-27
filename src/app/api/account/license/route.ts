import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { clientIp } from "@/lib/turnstile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 // The account's own licence key endpoint — removed.
 *
 * The Licence feature was removed from this panel, so this endpoint no longer
 * exists. The file is kept briefly so stale clients get a clear refusal rather
 * than a cryptic JSON-shaped error, then it can be removed once nothing calls
 * `/api/account/license` anymore.
 */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  return Response.json(
    { error: "The Licence feature was removed from this panel." },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(_req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  return Response.json(
    { error: "The Licence feature was removed from this panel." },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );
}
