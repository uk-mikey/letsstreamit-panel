import { isResponse, requireUserApi } from "@/lib/auth";
import { deleteApiKey } from "@/lib/apikeys";

/**
 * `DELETE /api/account/api-keys/<id>` — revoke a key.
 *
 * Scoped to the caller's own account by `deleteApiKey`, so an id belonging to
 * somebody else is a 404 rather than a way to revoke another account's access.
 * Revoking is immediate: `resolveApiKey` looks the hash up on every request, so
 * the next call with a deleted key is a 401 with nothing to expire.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  const { id } = await ctx.params;
  const removed = await deleteApiKey(user.id, id);
  if (!removed) return Response.json({ error: "No such key on this account." }, { status: 404 });
  return Response.json({ ok: true });
}
