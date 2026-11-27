import { APP_NAME, APP_VERSION, parseHostedManifest, type HostedManifest } from "./hosted-manifest";

// The name and version live with the hosted manifest (src/lib/hosted-manifest.ts)
// because that document *is* a release's identity; re-exported here so the
// callers that already import them from this module keep working.
export { APP_NAME, APP_VERSION };

/**
 * What a hosted manifest adds to an update check beyond "a newer version
 * exists": where that version's source tarball is and the command that installs
 * it. Read by the public update feed (/api/updates) so a caller is handed the
 * line to run instead of being told to read the docs.
 */
export type HostedUpdateInfo = {
  manifestVersion: number;
  name: string;
  /** The tarball the release is installed from ("" when the feed omits it). */
  sourceUrl: string;
  sha256: string | null;
  installCommand: string;
  updateCommand: string;
  node: string;
};

export type UpdateCheck = {
  currentVersion: string;
  manifestUrl: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  notes: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  checkedAt: string;
  error: string | null;
  /** Set when the feed was a hosted manifest; null for a GitHub release. */
  hosted: HostedUpdateInfo | null;
  /**
   * The manifest's own extra fields, kept server-side. A release document may
   * carry the changelog history there (`extra.changelog`) so a panel can
   * republish it — see ./changelog.ts. Never part of a browser payload.
   */
  extra: Record<string, unknown>;
};

/** The manifest's release-and-install facts, or null when there are none. */
export function hostedUpdateInfo(manifest: HostedManifest): HostedUpdateInfo {
  return {
    manifestVersion: manifest.manifestVersion,
    name: manifest.name,
    sourceUrl: manifest.source.url,
    sha256: manifest.source.sha256,
    installCommand: manifest.install.command,
    updateCommand: manifest.update.command,
    node: manifest.requirements.node,
  };
}

/** Numeric semver-ish compare: -1 when a < b, 0 when equal, 1 when a > b. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((n) => Number(n) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Fetch a manifest and compare it against the running version. The panel's own
 * automatic check (./auto-update.ts) is this function with the feed's address
 * built into the build. Never throws — network/parse problems come back as
 * `error`.
 *
 * Two shapes are understood: a full hosted manifest (source tarball, install and
 * update commands — see src/lib/hosted-manifest.ts) and the bare
 * `{version, notes, url}` file the project's own feed started as. The bare shape
 * still works, and simply has nothing to say about *how* to update.
 */
export async function checkForUpdates(manifestUrl: string): Promise<UpdateCheck> {
  const base: UpdateCheck = {
    currentVersion: APP_VERSION,
    manifestUrl,
    latestVersion: null,
    updateAvailable: false,
    notes: null,
    releaseUrl: null,
    publishedAt: null,
    checkedAt: new Date().toISOString(),
    error: null,
    hosted: null,
    extra: {},
  };

  if (!manifestUrl) {
    return { ...base, error: "No update manifest URL configured." };
  }

  try {
    const res = await fetch(manifestUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      return { ...base, error: `Manifest returned HTTP ${res.status}.` };
    }
    const data: unknown = await res.json();
    const manifest = parseHostedManifest(data);
    if (!manifest) {
      return { ...base, error: "Manifest did not include a version field." };
    }
    return {
      ...base,
      latestVersion: manifest.version,
      updateAvailable: compareVersions(APP_VERSION, manifest.version) < 0,
      notes: manifest.notes || null,
      // `url` is the release page; keep the older `releaseUrl` name as well, so
      // an install pointed at a manifest that only carries one still links to it.
      releaseUrl: manifest.url,
      publishedAt: manifest.publishedAt || null,
      hosted: hostedUpdateInfo(manifest),
      extra: manifest.extra,
    };
  } catch (err) {
    return { ...base, error: (err as Error).message || "Could not reach the manifest." };
  }
}
