import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { listForUser, parseSave, removeForUser, saveForUser } from "@/lib/listen-later";

export const dynamic = "force-dynamic";

/**
 * A listener's own play-later queue (src/lib/listen-later.ts).
 *
 * GET    → everything saved, newest first
 * POST   → save (idempotent per item)
 * DELETE → remove one by ?id=
 *
 * Signed-in only, and every query is scoped to the caller's own user id — there
 * is no route to read somebody else's queue.
 */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const items = await listForUser(user.id);
  return Response.json({ items }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = parseSave(body);
  if (!parsed.value) return Response.json({ error: parsed.error }, { status: 400 });
  try {
    const item = await saveForUser(user.id, parsed.value);
    return Response.json({ item }, { status: 201 });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const id = new URL(req.url).searchParams.get("id") || "";
  const ok = id ? await removeForUser(user.id, id) : false;
  if (!ok) return Response.json({ error: "Item not found." }, { status: 404 });
  return Response.json({ ok: true });
}
