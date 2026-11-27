import { readPublishedBundle } from "@/lib/transfer";

/**
 * The publish endpoint another panel reads: `GET /api/transfer/<token>` returns
 * one station's package as JSON.
 *
 * Deliberately session-less — the whole point is that a host this panel has
 * never spoken to can fetch the package — so the token *is* the credential:
 * it is unguessable (24 random bytes), stored hashed, expires by default, can
 * be revoked at any moment, and its reads are counted so the owner can see the
 * link was used. An unknown, revoked or expired token gets the same 404, so the
 * endpoint cannot be used to discover which stations exist here.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const result = await readPublishedBundle(token);
  if (!result.ok)
    return Response.json(
      { error: result.error },
      { status: result.status, headers: { "Cache-Control": "no-store" } }
    );

  return new Response(JSON.stringify(result.bundle), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // A package describes one station's configuration: never cached, never
      // indexed, and the token must not travel in a Referer header.
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
}
