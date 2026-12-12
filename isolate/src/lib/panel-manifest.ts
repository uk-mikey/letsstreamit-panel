import fs from "node:fs";
import path from "node:path";
import { buildHostedManifest, defaultReleaseNote, type HostedManifest } from "@/lib/hosted-manifest";
import { panelOrigin } from "@/lib/panel-origin";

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
 * Lives here rather than in a route file because a Next route may export only
 * its handlers and config: the extra `hostedManifestFor` export fails the
 * production type check ("Property 'hostedManifestFor' is incompatible with
 * index signature"). Shared with /hosted.manifest.json, which serves the same
 * document.
 */
export function hostedManifestFor(host: string | null, overrides: Partial<HostedManifest> = {}): HostedManifest {
  const base = buildHostedManifest({
    origin: panelOrigin(host),
    publishedAt: buildStamp(),
    notes: defaultReleaseNote(),
  });
  return { ...base, ...overrides, source: { ...base.source, ...(overrides.source ?? {}) } };
}
