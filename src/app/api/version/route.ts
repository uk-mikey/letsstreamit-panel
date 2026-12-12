import { hostedManifestFor } from "@/lib/panel-manifest";

export const dynamic = "force-dynamic";

/**
 * Version manifest. Other installs fetch this to learn the newest version this
 * server offers, where its source tarball is and the one command that installs
 * it — the whole hosted manifest, with
 * `name`/`version`/`notes`/`url`/`publishedAt` kept at the top level so every
 * consumer of the older `{version, notes}` shape keeps working.
 */
export async function GET(req: Request) {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  return Response.json(hostedManifestFor(host), {
    headers: { "cache-control": "no-store" },
  });
}
