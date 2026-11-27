import fs from "node:fs";
import path from "node:path";
import { buildHostedManifest, defaultReleaseNote, type HostedManifest } from "@/lib/hosted-manifest";
import { panelOrigin } from "@/lib/panel-origin";

export const dynamic = "force-dynamic";

/**
 * When the files of this build landed on the server. A manifest's `publishedAt`
 * is only useful if it is the *release's* date rather than the moment somebody
 * happened to ask, and `package.json` is written by the unpack every install and
 * update performs — so its mtime is this build's arrival time, stable across
 * restarts. A self-hoster publishing a manifest for other machines should
 * generate the file instead (`npm run manifest`), where the date is set once.
 */
function buildStamp(): string {
  try {
    return fs.statSync(path.join(process.cwd(), "package.json")).mtime.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

/**
 * The manifest for this server, addressed as the caller reached it.
 *
 * Shared with /hosted.manifest.json, which serves the same document: one route
 * cannot import from the other's body without both existing, so this is the
 * exported helper they agree on (`hostedManifestFor`).
 */
export function hostedManifestFor(host: string | null, overrides: Partial<HostedManifest> = {}): HostedManifest {
  const base = buildHostedManifest({
    origin: panelOrigin(host),
    publishedAt: buildStamp(),
    notes: defaultReleaseNote(),
  });
  return { ...base, ...overrides, source: { ...base.source, ...(overrides.source ?? {}) } };
}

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
