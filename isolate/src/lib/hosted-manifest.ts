/**
 * The hosted manifest — the document that says what the newest release of *this
 * server* is, where its source tarball lives, and the one command that updates
 * an install to it.
 *
 * The panel already served a version manifest (`/api/version`, a bare
 * `{version, notes}`) and already read one back (`checkForUpdates` in
 * ./version.ts). What it could not do was hand an operator the whole document,
 * so a self-hoster had to read the source to find out what to put in it, and an
 * update still needed `SOURCE_URL=` by hand. This module is that document:
 *
 *   - the panel serves it at `/hosted.manifest.json` (route.ts next to this
 *     file) and at `/api/version`, both built from the origin the request arrived
 *     on, so "host it on my own server" needs no configuration at all;
 *   - `npm run manifest -- --origin https://radio.example.com` writes the same
 *     document to a file, for hosting it somewhere the panel is not (a static
 *     host, an object store, a CDN) — that is the file an operator pins a
 *     release with;
 *   - `install.sh` reads it when `MANIFEST_URL` is set, and takes the source URL
 *     and the expected version from it instead of being told both;
 *   - `/api/updates` reports a manifest's source and its update command, so "how
 *     do I update this box" is answered by the manifest rather than by the docs.
 *
 * `manifestVersion` is this document's own schema version, not the app's: a
 * future field can be added without an install mistaking a newer document for a
 * broken one, and a parser that meets a version it does not know keeps the
 * fields it does understand instead of refusing the whole file.
 *
 * Pure (no fs, no database, no clock beyond the `publishedAt` a caller passes),
 * so the document is asserted in scripts/verify-manifest.ts rather than trusted.
 */
import pkg from "../../package.json";

export const APP_NAME = "LetsStreamIt";
export const APP_VERSION: string = pkg.version;

/** The schema version of *this document* (see the note above). */
export const HOSTED_MANIFEST_VERSION = 1;

/** Where the panel serves this document. `/api/version` serves it too. */
export const HOSTED_MANIFEST_PATH = "/hosted.manifest.json";

/** The panel's own port and data directory, as install.sh creates them. */
export const PANEL_PORT = 3000;
export const PANEL_DATA_DIR = "/var/lib/letsstreamit";
export const HEALTH_PATH = "/api/health";

export type HostedManifestSource = {
  /** The tarball an install downloads: the panel's own /source, or any URL. */
  url: string;
  /** Optional `sha256sum` of that tarball, for an operator who pins one. */
  sha256: string | null;
};

export type HostedManifest = {
  manifestVersion: number;
  name: string;
  version: string;
  /** ISO timestamp of the release this document describes. */
  publishedAt: string;
  /** Release notes, shown by the admin update screen. */
  notes: string;
  /** Human-facing release page, when there is one. */
  url: string | null;
  source: HostedManifestSource;
  install: { script: string; command: string };
  update: { script: string; command: string; uninstallCommand: string };
  requirements: { node: string };
  runtime: { port: number; dataDir: string; healthPath: string };
  /** Anything else the operator put in the file, kept as written. */
  extra: Record<string, unknown>;
};

export type HostedManifestInput = {
  /** Public origin of the panel serving this document, e.g. https://radio.example.com */
  origin: string;
  version?: string;
  name?: string;
  notes?: string;
  publishedAt?: string | Date;
  releaseUrl?: string | null;
  /** Defaults to `<origin>/source` — the panel serves its own source. */
  sourceUrl?: string;
  sourceSha256?: string | null;
  node?: string;
  port?: number;
  dataDir?: string;
  healthPath?: string;
  /** Defaults to `<origin>/install.sh`. */
  scriptUrl?: string;
  extra?: Record<string, unknown>;
};

/**
 * What each release changed, in one line, for panels that have not been handed a
 * release document with proper notes. Only the releases this source tree was
 * shipped as are listed: an unknown version still gets the plain "this build"
 * sentence below, so a local build or a fork does not claim somebody else's
 * changelog entry.
 */
const RELEASE_NOTES: Record<string, string> = {
  "1.1.1":
    "Billing plans now carry the audio engine, mount point, HD sound, AutoDJ disk allowance and stream count (and download/import between panels); the install guide retires once the panel is installed; every station has a live listener map on its dashboard and public page.",
};

/**
 * The note a build gives itself when no release document carries one. Shared
 * with the changelog feed (./changelog.ts) so a panel with no published history
 * still announces exactly the release it is running, in the same words.
 */
export function defaultReleaseNote(version: string = APP_VERSION): string {
  return RELEASE_NOTES[version] ?? `${APP_NAME} ${version} — the build this server serves.`;
}

/** Trailing slashes off, so `https://x/` and `https://x` build one URL. */
export function trimOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

/** An http(s) URL, or "" — the only URLs a manifest may carry. */
export function normalizeHttpUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text) return "";
  try {
    const parsed = new URL(text);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? text : "";
  } catch {
    return "";
  }
}

function clampPort(value: unknown, fallback: number): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 && n < 65536 ? n : fallback;
}

function isoDate(value: string | Date | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

/**
 * The manifest for a release, defaulted so that the only thing a caller *must*
 * supply is the origin the panel is reachable on: everything else — the source
 * tarball, the installer, the ports, the data directory — follows from the
 * conventions install.sh already keeps.
 */
export function buildHostedManifest(input: HostedManifestInput): HostedManifest {
  const origin = trimOrigin(input.origin);
  const script = `${origin}/install.sh`;
  const source = normalizeHttpUrl(input.sourceUrl) || `${origin}/source`;
  const node = (input.node || pkg.engines?.node || "").trim();
  return {
    manifestVersion: HOSTED_MANIFEST_VERSION,
    name: (input.name || APP_NAME).trim() || APP_NAME,
    version: (input.version || APP_VERSION).trim(),
    publishedAt: isoDate(input.publishedAt),
    notes: (input.notes || "").trim(),
    url: normalizeHttpUrl(input.releaseUrl) || null,
    source: {
      url: source,
      // Only a real sha256 is written down: a mistyped one is worse than none,
      // because an install that pins a bad sum cannot verify the tarball it got.
      sha256: /^[0-9a-f]{64}$/.test((input.sourceSha256 ?? "").trim().toLowerCase())
        ? (input.sourceSha256 ?? "").trim().toLowerCase()
        : null,
    },
    install: { script, command: `curl -fsSL ${script} | sh` },
    update: {
      script,
      command: `curl -fsSL ${script} | sh -s -- update`,
      uninstallCommand: `curl -fsSL ${script} | sh -s -- uninstall`,
    },
    requirements: { node },
    runtime: {
      port: clampPort(input.port, PANEL_PORT),
      dataDir: (input.dataDir || PANEL_DATA_DIR).trim() || PANEL_DATA_DIR,
      healthPath: (input.healthPath || HEALTH_PATH).trim() || HEALTH_PATH,
    },
    extra: input.extra && typeof input.extra === "object" ? input.extra : {},
  };
}

/** A string field, trimmed, defaulting to "". */
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A browser-facing command string: one line, no newlines, no leading/trailing space. */
function command(value: unknown): string {
  return text(value).replace(/\s*\n\s*/g, " ").slice(0, 400);
}

/**
 * Read a manifest, whoever wrote it.
 *
 * Tolerant on purpose: a self-hoster may hand-write `{"version": "1.2.3"}` (which
 * is what the old feed was) or `{"source": "https://…/source.tar.gz"}`, and both
 * are understood — the missing parts are defaulted from this build's own
 * conventions, and the short forms are folded into the full shape. Only a
 * document with no usable `version` is refused, because comparing against a
 * blank version is the one thing that would report nonsense every time.
 */
export function parseHostedManifest(raw: unknown): HostedManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const doc = raw as Record<string, unknown>;
  const version = text(doc.version);
  if (!version) return null;

  // `source` is either the full object or a bare URL string.
  const sourceRaw = doc.source;
  let sourceUrl = "";
  let sha256: string | null = null;
  if (typeof sourceRaw === "string") {
    sourceUrl = normalizeHttpUrl(sourceRaw);
  } else if (sourceRaw && typeof sourceRaw === "object") {
    const s = sourceRaw as Record<string, unknown>;
    sourceUrl = normalizeHttpUrl(s.url);
    const sum = text(s.sha256).toLowerCase();
    sha256 = /^[0-9a-f]{64}$/.test(sum) ? sum : null;
  }

  // `install` / `update` are either `{script, command}` or a bare command.
  const readStep = (value: unknown): { script: string; command: string } => {
    if (typeof value === "string") return { script: "", command: command(value) };
    if (value && typeof value === "object") {
      const step = value as Record<string, unknown>;
      return { script: normalizeHttpUrl(step.script), command: command(step.command) };
    }
    return { script: "", command: "" };
  };
  const install = readStep(doc.install);
  const updateRaw = readStep(doc.update);
  const update =
    updateRaw.script || updateRaw.command
      ? updateRaw
      : { script: "", command: "" };
  const uninstall =
    doc.update && typeof doc.update === "object"
      ? command((doc.update as Record<string, unknown>).uninstallCommand)
      : "";

  const requirements = doc.requirements && typeof doc.requirements === "object" ? (doc.requirements as Record<string, unknown>) : {};
  const runtime = doc.runtime && typeof doc.runtime === "object" ? (doc.runtime as Record<string, unknown>) : {};
  const manifestVersion = Math.floor(Number(doc.manifestVersion));

  const known = new Set([
    "manifestVersion",
    "name",
    "version",
    "publishedAt",
    "notes",
    "url",
    "source",
    "install",
    "update",
    "requirements",
    "runtime",
    "extra",
  ]);
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) if (!known.has(key)) extra[key] = value;
  if (doc.extra && typeof doc.extra === "object" && !Array.isArray(doc.extra)) {
    Object.assign(extra, doc.extra as Record<string, unknown>);
  }

  return {
    manifestVersion: Number.isFinite(manifestVersion) && manifestVersion > 0 ? manifestVersion : HOSTED_MANIFEST_VERSION,
    name: text(doc.name) || APP_NAME,
    version,
    publishedAt: text(doc.publishedAt) || "",
    notes: command(doc.notes),
    url: normalizeHttpUrl(doc.url) || null,
    source: { url: sourceUrl, sha256 },
    install,
    update: { script: update.script, command: update.command, uninstallCommand: uninstall },
    requirements: { node: text(requirements.node) },
    runtime: {
      port: clampPort(runtime.port, PANEL_PORT),
      dataDir: text(runtime.dataDir) || PANEL_DATA_DIR,
      healthPath: text(runtime.healthPath) || HEALTH_PATH,
    },
    extra,
  };
}

/** The manifest as the CLI prints it: the values an operator would look up. */
export function manifestLines(manifest: HostedManifest): string[] {
  const lines = [
    `${manifest.name} ${manifest.version}`,
    `source           ${manifest.source.url || "(not set)"}${manifest.source.sha256 ? ` · sha256 ${manifest.source.sha256.slice(0, 12)}…` : ""}`,
    `install          ${manifest.install.command || "(not set)"}`,
    `update           ${manifest.update.command || "(not set)"}`,
    `node             ${manifest.requirements.node || "(any)"}`,
    `runtime          :${manifest.runtime.port} · ${manifest.runtime.dataDir} · ${manifest.runtime.healthPath}`,
  ];
  if (manifest.url) lines.push(`release page     ${manifest.url}`);
  return lines;
}
