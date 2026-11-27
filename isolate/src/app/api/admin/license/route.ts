import { isResponse, requireUserApi } from "@/lib/auth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 // Admin → Licence — removed.
 *
 * The Licence feature was removed from this panel, so this endpoint no longer
 * exists. The file is kept briefly so stale clients get a clear refusal rather
 * than a cryptic JSON-shaped error, then it can be removed once nothing calls
 * `/api/admin/license` anymore.
 */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return Response.json(
    { error: "The Licence feature was removed from this panel." },
    { status: 503 }
  );
}

export async function POST() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return Response.json(
    { error: "The Licence feature was removed from this panel." },
    { status: 503 }
  );
}

