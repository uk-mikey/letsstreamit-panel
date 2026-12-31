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
  "1.1.13":
    "1.1.13 Beta — ten new features: a DJ chat bot for Telegram and Discord that answers help, nowplaying, listeners, queue and skip and posts when a station goes live; station groups that copy a playlist, schedule, rotation or backup stream to many stations; rotation feedback from listener likes and skips; time-based automations; a now-playing lower third on video streams; an installable app with push alerts for shift starts and stream problems; station presets for new stations; an open shift board where crew claim free slots; public now-playing SVG badges; and a best-time-to-go-live heatmap on analytics.",
  "1.1.12":
    "1.1.12 — a 2 GB server can finish the production build again: the update now runs in two parts and says so — source and dependencies first, then the build — and part 2 can run alone with `sh -s -- build`, so a failed build no longer redoes the download and install. The installer adds swap up to 4 GB, stops the panel while it builds so its memory goes to the compiler, frees the page cache, reads a container's real memory limit instead of the host's, writes the build log, prints its path and last 30 lines with `sh -s -- logs` when the folder is not known, and caps the build's V8 heap at 768 MB (1024 MB when 4 GB of real swap backs it; zram does not count, so a host with only zram now gets a swap file); a heap-limit failure retries bigger, a killed build retries at 640 MB. The panel now runs on Next.js 16.4.6, the patched release in the 16.4 line: it closes every advisory that 16.4.3 carried, including the one that made it stop the build after compilation with no error at all — exactly how the update failed on a 2 GB server. Next 16.5.1 closes them too, but the adapter that hosts this site cannot run 16.5 yet, so the release stays on the patched 16.4 line. The build also keeps the upgrade reminder off, so a future advisory cannot stop an unattended install. It also stops writing Turbopack's build cache (a cold build peaked near 2 GB with it). A build that writes no `.next/BUILD_ID` now counts as failed, so a silent stop can never pass as success. The stock nginx welcome page no longer stands in for the panel: the installer stops and disables the nginx its package starts, Caddy mode stops it first, and the panel stops it when you choose ports 80 or 443. The SSL page's Apply button keeps the configured domain in the nginx site instead of writing `server_name _`, and a boot refresh repairs an existing site. The admin overview now loads the public panel URL and warns when it shows the nginx welcome page instead of the panel. The nginx site now puts http2 on the listen line (`listen 443 ssl http2;`), so nginx versions before 1.25.1 accept the config instead of failing with “unknown directive http2”. The release check now requires the GitHub backup installer to pin the same archive hash before it writes the release archive. If nginx is installed and its service is stopped or failed, the panel starts it after the site config passes `nginx -t`, so the domain comes back without a manual restart. Security hardening in this refresh: the OBS overlay no longer places station data in an inline script, nginx site values are validated, private keys/configs/backups/.env.local/updater files are written 0600 (existing files tightened), and the installer and updater reject unsafe URLs, shell characters and newline injection. The panel is otherwise 1.1.11. FTP and upload fixes in this refresh: FTP over TLS works again (the combined cert+key PEM is split before Node builds the TLS context, instead of AUTH TLS failing with 431 and FileZilla reporting no directory listing), saving FTP settings opens the host firewall's FTP control and passive ports too, and music uploads over 10 MB work again because the Next.js proxy body limit is 128 MB instead of the 10 MB default. The install, update, build, logs and uninstall commands, the panel's one-click updater and update.sh now use the onair installer at onair.letsstreamit.com/install.sh, with GitHub, Google Drive and OneDrive backup copies. Source downloads use onair.letsstreamit.com/source first, with GitHub, Google Drive and OneDrive backups. The release check now reads the GitHub-hosted version.json feed (panel repository first, installer repository as backup) instead of onair/api/version and the stale Google Drive copy.",
  "1.1.11":
    "1.1.11 — the panel passes a clean production type check again: the version manifest helpers moved out of the route file, so a build that checks types no longer stops on the extra `sourceDigest` export. The installer and the panel are otherwise 1.1.10.",
  "1.1.10":
    "1.1.10 — the installer's OneDrive fallback now carries the 1.1.10 archive, so the backup mirror no longer serves an older release; on servers with 2 GB RAM or less it also frees memory before the build. The panel is otherwise 1.1.9.",
  "1.1.9":
    "1.1.9 — the production build now uses one page-data worker, which halves the biggest memory peak of `next build`, so a small build machine no longer runs out of memory; the panel is otherwise 1.1.8 Beta AI.",
  "1.1.8":
    "1.1.8 Beta AI — an AI assistant answers questions about a station from the account's own Claude, ChatGPT, Gemini or Grok key: what is on air, listener counts, repeats, errors and the schedule, with read-only look-ups and station tools for an error summary, a listener summary and show notes.",
  "1.1.6":
    "The panel's public address is now a Server settings field, used by verification mail, password resets, digests and sponsor links (APP_URL still takes precedence); administrators can assign an account a streaming server, and the stations that account creates are built on it; the installer now sends one install report after a successful install — a machine fingerprint, the installed version and the domain — to letsstreamit.com/install/report, skipped on a dry run and unable to fail the install; every Server settings tab shares one width, Plugins returns to the top-level Admin navigation, the theme studio adds Coffee, Neon, Rosewood, Sakura and Mint, and headings across the admin and dashboard carry icons.",
  "1.1.5":
    "Spots stop billing live shows: a due spot is held while the AutoDJ is not what listeners hear, with a per-spot wait or skip policy (break-in waits for the source-tree work), an atomic claim so two overlapping rotations cannot queue or count the same spot, and one rotation at a time per station so a playlist rebuild cannot overwrite a queue a tick just wrote — the Rotation tab says which spot is held and why; HLS gains a multi-bitrate ladder and per-stream metadata, SRT ingress joins the video ingests, and station usage is metered per stream; a silence alarm, transcript search across recordings, and an opt-in shoutbox with pre-moderation and a moderator view; the Health tab reports engine caps (and moves the panel into its own cgroup where the kernel allows it), the engine cards and System overview tiles gain icons, the theme studio gains Ocean, Grape, Terminal, Slate, Sand, Coffee, Neon, Rosewood, Sakura and Mint, and the DJ website opens with ten ready-made templates that fill copy and pages without touching publish state.",
  "1.1.4":
    "Live video can now run on MediaMTX, SRS, Red5 Free, NGINX RTMP or optional Red5 Pro with a licensed archive, chosen per station — each on its own RTMP port, with the stream key as the publish path and checked on publish where the engine supports it, HLS served through the panel's own HTTPS origin, the installer and firewall opening every ingest port, and a failed ingest spawn logged instead of taking the panel down; Red5 Free is the open-source RTMP-only server, installed at /opt/red5 and packaged into HLS by ffmpeg; audio adds Rocket Streaming Audio Server (RSAS, x86_64) and HLS audio beside Icecast 2, Icecast KH and both Shoutcast builds, with HLS playing in the panel's player through hls.js (natively in Safari), backing off instead of reload-looping while a station is off air, and its tune-in links pointing at the HLS manifest rather than a nonexistent direct stream, and its audience reads as unknown rather than counting the ffmpeg packager as a listener; an engine binary that is present but not executable now says so, with the chmod that fixes it, instead of reporting the engine as not installed; the landing page's Engines section lists every engine, all five video ingests included, and an older saved list is brought up to the current cards without dropping its custom cards; status and FTP links fall back to the server's own IP when no domain or public_ip is configured, and Admin → Server settings is split into General, Storage, FTP, Appearance, Metadata and Engines sections, gains a Public IP field, and gains an Update tab with the running version, this build's note, the notes for an available update and the one-click updater.",
  "1.1.3":
    "Shoutcast DNAS 1.9.8 is checked before a station is created — the form says when its binary or 32-bit loader is missing and asks before going ahead, a failed start names the package that fixes it, and the installer verifies the loader it just installed; FTP uploads work from another machine out of the box (the listeners bind all interfaces, FTP_BIND pins one), PASV replies name the server instead of echoing the client, and the passive port answers only the client that opened it; the public status page still renders when the database is down; and every station page links to its landing page, DJ website and the Android app.",
  "1.1.2":
    "Go live from the browser with no encoder and simulcast a network show onto another station; adaptive quality for weak connections, listener-side stall telemetry and a graceful listener-limit page; signed tune-in links for members-only stations; sponsorship campaigns with flight dates, dayparts and caps; loudness-levelled AutoDJ uploads; archive-hour slots that play a recording; bulk M3U/CSV library import with duplicate detection; request ETAs; and the server IP on the status page.",
  "1.1.1":
    "Billing plans now carry the streaming engine, mount point, HD sound, AutoDJ disk allowance and station count — enforced when a customer is provisioned and reported by the usage call — and the plan catalogue downloads to JSON and imports from another panel; first-run setup locks itself once the panel has an admin; every station has a 24-hour listener map on its dashboard and public page; and production installs no longer miss the Tailwind PostCSS build toolchain (it is a runtime dependency, and the installer restores it when absent).",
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
