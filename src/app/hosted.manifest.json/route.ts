import { hostedManifestFor } from "@/app/api/version/route";

export const dynamic = "force-dynamic";

/**
 * This server's hosted manifest, at a path that looks like a file.
 *
 * It exists because the manifest is usually fetched by something that is not a
 * browser and does not know this panel's routes — install.sh, a curl in an
 * ops runbook, a static file server being handed a release. `/api/version` has
 * always served the same document, and still does; this is the name to give
 * somebody who is about to write it into a config file.
 *
 * Nothing here is secret: a version, where the tarball is, and the command that
 * installs it. It is served from whatever host the request arrived on, so a
 * self-hosted panel needs no configuration to hand out its own manifest.
 */
export async function GET(req: Request) {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  return Response.json(hostedManifestFor(host), {
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
    },
  });
}
