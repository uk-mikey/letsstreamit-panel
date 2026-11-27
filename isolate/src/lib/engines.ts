/**
 * How each streaming engine is *named*, which engines a station may be created
 * on, and what a missing one needs.
 *
 * The ids in this file (`icecast`, `icecast-kh`, `shoutcast`, `shoutcast1`,
 * `mediamtx`, `liquidsoap`) are database values, API keys and binary names —
 * they are not answers to anybody reading a dashboard. Admin → Server settings
 * → Environment used to render them verbatim, which is how "shoutcast1 ·
 * missing" ended up on screen: true, but it reads like a typo rather than "the
 * legacy 1.9.8 server is not installed here", and it says nothing about what
 * would fix it.
 *
 * Pure and free of `node:` imports on purpose: the Environment list and the New
 * station form are client components, while the availability check itself needs
 * `fs` and lives in `src/lib/streams.ts` (`engineReport`, which pairs these names
 * with the binary paths it actually looked for).
 */

export type EngineId =
  | "icecast"
  | "icecast-kh"
  | "shoutcast"
  | "shoutcast1"
  | "mediamtx"
  | "liquidsoap";

export type EngineInfo = {
  id: EngineId;
  /** The name an operator recognises — never the internal id. */
  label: string;
  /** One line on the engine, shown when it is missing. */
  needs: string;
};

/**
 * One engine as an Environment roll call shows it: what it is called, where the
 * panel looked for its binary, and whether it is there. Built by `engineReport()`
 * in `src/lib/streams.ts` (the audio engines and the AutoDJ) and by
 * `videoEngineReport()` in `src/lib/video.ts` (the video ingest), because those
 * are the two modules allowed to touch `fs`.
 */
export type EngineReport = {
  id: string;
  label: string;
  present: boolean;
  /**
   * Why the binary will not run, when it will not — `missing`, or `not-executable`
   * for a file that is there without its executable bit (a copy, an archive
   * extraction or an uploaded tree drops it). `null` when it can be spawned.
   *
   * `present` is this field's short form (`trouble === null`), and the second
   * case is the one a screen must not describe as "no binary": the file is
   * right there, and the fix is `chmod +x`, not a reinstall.
   */
  trouble?: "missing" | "not-executable" | null;
  /** The binary this panel was configured to run. */
  binary: string;
  /** What installs it — read when `present` is false. */
  needs: string;
  /**
   * The version the binary itself reported, for the engines that answer
   * (`liquidsoap --version`). Empty when it could not be read.
   */
  version?: string;
  /**
   * A sentence about that version when it needs attention, and "" when it does
   * not — currently only used for a Liquidsoap older than the release whose
   * playlist fixes this panel depends on. See `liquidsoapInfo` in
   * src/lib/streams.ts for the two bugs behind it.
   */
  note?: string;
};

/**
 * Every engine the panel can run, in the order the Environment list shows them:
 * the streaming servers an operator picks between, then the AutoDJ. The video
 * ingest is deliberately **not** here — it is not a per-station engine and its
 * binary lives in `src/lib/video.ts` (`BIN.mediamtx`), which is why
 * `VIDEO_ENGINE` below names it for the screens that show it next to these.
 */
export const ENGINE_INFO: EngineInfo[] = [
  {
    id: "icecast",
    label: "Icecast 2",
    needs: "the panel's default engine — install.sh installs it from your distribution's packages",
  },
  {
    id: "icecast-kh",
    label: "Icecast KH",
    needs:
      "install.sh builds the Karl Heyes fork (github.com/karlheyes/icecast-kh) into /opt/icecast-kh/bin/icecast; stations on Icecast 2 or Shoutcast work without it",
  },
  {
    id: "shoutcast",
    label: "Shoutcast DNAS 2",
    needs: "install.sh downloads the x86_64 DNAS 2 build to /opt/shoutcast/sc_serv",
  },
  {
    id: "shoutcast1",
    label: "Shoutcast DNAS 1.9.8 (Classic)",
    needs:
      "install.sh installs the 2007 32-bit build and the 32-bit libc it needs; stations on any other engine work without it",
  },
  {
    id: "liquidsoap",
    label: "Liquidsoap (AutoDJ)",
    needs: "install.sh installs it from your distribution's packages; without it AutoDJ cannot play",
  },
];

const BY_ID = new Map(ENGINE_INFO.map((e) => [e.id, e]));

/** The label for an engine id, falling back to the id for anything unknown. */
export function engineLabel(id: string): string {
  const known = BY_ID.get(id as EngineId);
  if (known) return known.label;
  return id === VIDEO_ENGINE.id ? VIDEO_ENGINE.label : id;
}

/** What this engine needs, or "" for an id this panel does not know. */
export function engineNeeds(id: string): string {
  const known = BY_ID.get(id as EngineId);
  if (known) return known.needs;
  return id === VIDEO_ENGINE.id ? VIDEO_ENGINE.needs : "";
}

/**
 * The single engine behind a live-video station.
 *
 * A radio station picks between four streaming servers; a video station has one
 * path — OBS publishes over RTMP and MediaMTX restreams it as HLS — so the
 * engine is not a choice there, it is the product. It is still stored on the
 * station (`stations.engine`), because "what serves this station" belongs in one
 * column whatever kind of station it is, and it keeps the dashboard, the API and
 * the transfer bundle honest about a video station instead of calling it
 * "icecast" and leaving a reader to work it out from `kind`.
 */
export const VIDEO_ENGINE = {
  id: "mediamtx" as const,
  label: "MediaMTX (RTMP → HLS)",
  needs: "install.sh downloads the MediaMTX release to /usr/local/bin/mediamtx; live video also needs ffmpeg",
};

/**
 * The engines the New station form offers for an **audio** station, in the order
 * it lists them. `hint` is what the option's one-line explanation says.
 *
 * `icecast-kh` is Icecast with Karl Heyes' patches: several listens per
 * connection, better burst handling when a station is full, and per-mount HTTP
 * headers. It reads the same XML config and serves the same status pages as
 * Icecast 2, so the panel treats the two as one family everywhere except the
 * binary it starts — see `isIcecastFamily` and `icecastConfigPath`.
 */
export const AUDIO_ENGINE_CHOICES: { value: string; label: string; hint?: string }[] = [
  { value: "icecast", label: "Icecast 2" },
  {
    value: "icecast-kh",
    label: "Icecast KH",
    // The hint is a one-liner the form shows whatever the state of the server,
    // so it must not claim a dependency: "needs /opt/..." read as "this is
    // missing" on a panel where the fork was installed, and named a path
    // ICECAST_KH_BIN can move. Where the binary really is is the Environment
    // roll call's job (it prints the path that was probed).
    hint: "Karl Heyes' fork — Icecast 2's config and status pages on its own build; install.sh installs it (ICECAST_KH_BIN picks another binary)",
  },
  { value: "shoutcast", label: "Shoutcast DNAS 2" },
  {
    value: "shoutcast1",
    label: "Shoutcast DNAS 1.9.8 (Classic)",
    // Same rule as the KH hint above: the form shows this whatever the state of
    // the server, so "needs /opt/shoutcast1/sc_serv" read as "this one is
    // missing" on a panel where the 2007 binary was sitting in that very path,
    // and it named a location SHOUTCAST1_BIN can move. Admin → Server settings
    // → Environment prints the path that was actually probed.
    hint: "Nullsoft's 1.9.8 server (2007, 32-bit) — install.sh installs it at /opt/shoutcast1/sc_serv with the 32-bit libc it needs (SHOUTCAST1_BIN picks another binary)",
  },
];

/** The one engine a video station can be created on (see `VIDEO_ENGINE`). */
export const VIDEO_ENGINE_CHOICE = {
  value: VIDEO_ENGINE.id as string,
  label: VIDEO_ENGINE.label,
  hint: "Publish from OBS over RTMP — the panel serves the HLS playback",
};

/**
 * True for the engines that are Icecast: the panel's Icecast 2 package and the
 * KH fork. They speak the same source protocol, are configured by the same XML
 * and answer the same status endpoints, so every branch that used to ask
 * `engine === "icecast"` asks this instead — the mount name, the JSON statistics,
 * the HTTPS listener and the Liquidsoap output all follow from it.
 */
export function isIcecastFamily(engine: string | null | undefined): boolean {
  return engine === "icecast" || engine === "icecast-kh";
}

/** True for the engines that are Shoutcast DNAS: v2 and the legacy 1.9.8. */
export function isShoutcastFamily(engine: string | null | undefined): boolean {
  return engine === "shoutcast" || engine === "shoutcast1";
}

/** True when this station is served by the MediaMTX video ingest. */
export function isVideoEngine(engine: string | null | undefined): boolean {
  return engine === "mediamtx";
}

/**
 * The engine to store for whatever a caller asked for.
 *
 * One function for the create form, the station API, the billing/provisioning
 * API, the migration importers and the transfer bundles, so nothing can store an
 * id the rest of the panel does not recognise, and nothing has to re-derive the
 * video case. Unknown values — including an old bundle that called a video
 * station "icecast" — land on the right answer for the station's kind rather
 * than being refused: the panel's rule is that a station is always startable.
 */
/**
 * The engine value a **transfer bundle** carries.
 *
 * A package travels between panels and versions, so it names the engine
 * *family*, not the exact binary: both Icecast builds read as one value and both
 * Shoutcast generations as another, and the receiving panel runs whichever
 * member of that family it has installed — a 1.9.8 station imported onto a host
 * with only DNAS 2 still starts. A video station names its single engine,
 * because there is nothing to pick and "icecast" would be a lie about what
 * serves it.
 */
export function transferEngineValue(engine: unknown, kind: unknown): string {
  if (kind === "video") return VIDEO_ENGINE.id;
  return isShoutcastFamily(typeof engine === "string" ? engine : "") ? "shoutcast" : "icecast";
}

export function engineFromValue(value: unknown, kind: "audio" | "video" = "audio"): string {
  if (kind === "video") return VIDEO_ENGINE.id;
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (v === "shoutcast") return "shoutcast";
  if (v === "shoutcast1") return "shoutcast1";
  if (v === "icecast-kh" || v === "icecastkh" || v === "icecast_kh" || v === "kh") return "icecast-kh";
  return "icecast";
}
