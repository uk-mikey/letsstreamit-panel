import fs from "node:fs";
import path from "node:path";
import { challengeDir } from "@/lib/acme";

export const dynamic = "force-dynamic";

/**
 * Serves ACME HTTP-01 key authorizations during certificate issuance
 * (Admin → SSL). Unauthenticated by design — Let's Encrypt fetches
 * `http://<domain>/.well-known/acme-challenge/<token>` itself.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!/^[\w-]{1,255}$/.test(token)) {
    return new Response("Not found", { status: 404 });
  }
  try {
    const body = await fs.promises.readFile(path.join(challengeDir(), token), "utf8");
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/plain", "cache-control": "no-store" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
