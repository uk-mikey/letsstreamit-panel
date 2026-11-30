/**
 * How each streaming engine is *named*, which engines a station may be created
 * on, and what a missing one needs.
 *
 * The ids in this file (`icecast`, `icecast-kh`, `rsas`, `hls`, `shoutcast`,
 * `shoutcast1`, `mediamtx`, `srs`, `red5`, `nginx`, `liquidsoap`) are database values, API keys and binary
 * names —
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
  | "rsas"
  | "hls"
  | "shoutcast"
  | "shoutcast1"
  | "mediamtx"
  | "srs"
  | "red5"
  | "red5free"
  | "nginx"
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
 * `videoEngineReport()`/`videoEngineReports()` in `src/lib/video.ts` (the video
 * ingests), because those
 * are the two modules allowed to touch `fs`.
 */
export type EngineTrouble = "missing" | "not-executable" | "missing-loader";

/**
 * What the New station form needs to know about one engine: whether it can be
 * started on this server, and if not, why — without the version/exec probes the
 * admin Environment card does. `binary` is the probed path, and `interpreter`
 * is the ELF loader the kernel would need (the 32-bit legacy case).
 */
export type EngineStatus = {
  id: string;
  label: string;
  present: boolean;
  trouble: EngineTrouble | null;
  binary: string;
  interpreter?: string;
};

export type EngineReport = {
  id: string;
  label: string;
  present: boolean;
  /**
   * Why the binary will not run, when it will not — `missing`, `not-executable`
   * for a file that is there without its executable bit (a copy, an archive
   * extraction or an uploaded tree drops it), or `missing-loader` for an ELF
   * whose interpreter is absent. The last one is the legacy 32-bit Shoutcast
   * binary on a host that never got 32-bit glibc: the file is executable, but
   * the kernel cannot start it because `/lib/ld-linux.so.2` is missing.
   * `null` when it can be spawned.
   *
   * `present` is this field's short form (`trouble === null`), and neither of
   * the last two cases may be described as "no binary": the file is right
   * there, and the fix is a chmod or a 32-bit runtime, not a reinstall.
   */
  trouble?: EngineTrouble | null;
  /** The ELF interpreter the binary asks for, when it is an ELF at all. */
  interpreter?: string;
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
 * Every audio engine the panel can run, in the order the Environment list shows
 * them: the streaming servers an operator picks between, then the AutoDJ. The
 * video ingests are deliberately **not** here — they are a separate per-station
 * choice, and their binaries live in `src/lib/video.ts` (`BIN.mediamtx`,
 * `BIN.srs`, `BIN.red5`, `BIN.red5free` and `BIN.nginx`), which is why `VIDEO_ENGINES` below
 * names them for the screens that show them here.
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
    id: "rsas",
    label: "Rocket Streaming Audio Server (RSAS)",
    needs:
      "install.sh downloads the official x86_64 RSAS build to /opt/rsas/rsas (RSAS_BIN picks another binary)",
  },
  {
    id: "hls",
    label: "HLS (HTTP Live Streaming)",
    needs:
      "install.sh installs Icecast 2 and ffmpeg; HLS uses Icecast as its origin and ffmpeg as its segment packager (FFMPEG_BIN picks another ffmpeg)",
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
  return VIDEO_ENGINES.find((one) => one.id === id)?.label ?? id;
}

/** What this engine needs, or "" for an id this panel does not know. */
export function engineNeeds(id: string): string {
  const known = BY_ID.get(id as EngineId);
  if (known) return known.needs;
  return VIDEO_ENGINES.find((one) => one.id === id)?.needs ?? "";
}

/**
 * The servers a live-video station can be built on.
 *
 * All take RTMP from OBS and serve HLS to the panel's proxy, but they are
 * separate products with separate APIs: MediaMTX is a static Go server managed
 * through its control API, SRS is the C++ Simple Realtime Server with an
 * on_publish hook, Red5 Pro is a Java server whose round-trip validator asks the
 * panel about each publish, Red5 Free is the open-source RTMP-only Red5 server
 * whose stream the panel packages into HLS with ffmpeg, and NGINX RTMP is nginx's
 * RTMP module writing HLS. A station stores which one serves it
 * (`stations.engine`), exactly like a radio stores its streaming server, so the
 * Video tab, the health screen and a transfer bundle all name the engine that is
 * really running.
 *
 * The first entry is the default for a video station that did not name one —
 * the historical behaviour, and the engine older stations already use.
 */
export const VIDEO_ENGINES = [
  {
    id: "mediamtx" as const,
    label: "MediaMTX (RTMP → HLS)",
    hint: "Publish from OBS over RTMP — the panel serves the HLS playback",
    needs: "install.sh downloads the MediaMTX release to /usr/local/bin/mediamtx; live video also needs ffmpeg",
  },
  {
    id: "srs" as const,
    label: "SRS (RTMP → HLS)",
    hint: "The Simple Realtime Server — OBS publishes over RTMP and SRS writes the HLS the panel serves",
    needs: "install.sh downloads the official SRS 6 release to /usr/local/bin/srs; live video also needs ffmpeg",
  },
  {
    id: "red5" as const,
    label: "Red5 Pro (RTMP → HLS)",
    hint: "Red5 Pro's licensed Java server — OBS publishes over RTMP and Red5 writes the HLS the panel serves",
    needs:
      "a licensed Red5 Pro server at /usr/local/red5pro (or RED5_HOME); set RED5_ARCHIVE_URL when running install.sh to unpack your distribution automatically",
  },
  {
    id: "red5free" as const,
    label: "Red5 Free (RTMP → HLS via ffmpeg)",
    hint: "The free open-source Red5 server — OBS publishes over RTMP and the panel packages it into the HLS it serves",
    needs:
      "install.sh downloads the official Red5 Server 2.0.53 release to /opt/red5 and Java 21; live video also needs ffmpeg for the HLS bridge",
  },
  {
    id: "nginx" as const,
    label: "NGINX RTMP (RTMP → HLS)",
    hint: "nginx with the RTMP module — OBS publishes over RTMP and nginx writes the HLS the panel serves",
    needs:
      "nginx with the RTMP module (libnginx-mod-rtmp on Debian/Ubuntu, nginx-mod-rtmp on RHEL/Alpine, or Nginx Plus's rtmp module); install.sh installs the distro module where it can",
  },
] as const;

export type VideoEngineId = (typeof VIDEO_ENGINES)[number]["id"];

/** The engine a video station gets when it does not name one. */
export const VIDEO_ENGINE = VIDEO_ENGINES[0];

/**
 * The engines the New station form offers for a **video** station, in the same
 * shape as the audio choices. `value` is the id stored on the station.
 */
export const VIDEO_ENGINE_CHOICES: { value: string; label: string; hint?: string }[] =
  VIDEO_ENGINES.map((one) => ({ value: one.id, label: one.label, hint: one.hint }));

/** Kept for callers that only need the default choice. */
export const VIDEO_ENGINE_CHOICE = VIDEO_ENGINE_CHOICES[0];

/**
 * The engines the New station form offers for an **audio** station, in the order
 * it lists them. `hint` is what the option's one-line explanation says.
 *
 * `icecast-kh` is Icecast with Karl Heyes' patches: several listens per
 * connection, better burst handling when a station is full, and per-mount HTTP
 * headers. It reads the same XML config and serves the same status pages as
 * Icecast 2, so the panel treats the two as one family everywhere except the
 * binary it starts — see `isIcecastFamily` and `icecastConfigPath`.
 *
 * `rsas` is Rocket Broadcaster's Icecast-compatible server. It speaks the same
 * source protocol and has Icecast's mounts and status endpoints (the JSON one
 * once its Icecast status-page emulation is on), but its logging, TLS and
 * security XML differ from Icecast's, so it gets a config of its own rather than
 * being handed Icecast's file.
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
  {
    value: "rsas",
    label: "Rocket Streaming Audio Server (RSAS)",
    hint: "Rocket Broadcaster's Icecast-compatible server — same mounts and status pages on its own build; install.sh installs the official x86_64 release (RSAS_BIN picks another binary)",
  },
  {
    value: "hls",
    label: "HLS (HTTP Live Streaming)",
    hint: "Icecast origin with Apple HLS segments packaged by ffmpeg and served through the panel's HTTPS proxy — works in Safari natively and in other browsers through hls.js",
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

/**
 * True when `value` names one of the streaming servers a radio can be built
 * on. Used by the admin user table, which assigns an account to one of them:
 * strict, because an assignment is stored and later forced onto a station, so
 * a typo must be refused rather than silently become Icecast 2.
 */
export function isAudioEngine(value: unknown): value is string {
  return (
    typeof value === "string" && AUDIO_ENGINE_CHOICES.some((choice) => choice.value === value)
  );
}

/** A video engine id from anything stored or submitted; unknown values default. */
export function normalizeVideoEngine(value: unknown): VideoEngineId {
  if (value === "srs") return "srs";
  if (value === "red5") return "red5";
  if (
    value === "red5free" ||
    value === "red5-free" ||
    value === "red5_free" ||
    value === "red5-open-source"
  ) {
    return "red5free";
  }
  if (value === "nginx") return "nginx";
  return "mediamtx";
}

/**
 * True for the engines that behave like Icecast: the panel's Icecast 2 package,
 * the KH fork, RSAS and the HLS engine. They speak the same source protocol,
 * serve a mount per station and answer the same status endpoints (RSAS through
 * its Icecast emulation), so every branch that used to ask
 * `engine === "icecast"` asks this instead — the mount name, the JSON
 * statistics, the HTTPS listener and the Liquidsoap output all follow from it.
 * Only the generated config is per-engine: RSAS rejects or ignores several
 * Icecast-only nodes.
 *
 * `hls` is in the family because it uses a private Icecast origin. Its public
 * delivery is the panel's HLS proxy, not the mount, which is why the tune-in
 * branches still ask `isHlsEngine` before offering a direct listener URL.
 */
export function isIcecastFamily(engine: string | null | undefined): boolean {
  return engine === "icecast" || engine === "icecast-kh" || engine === "rsas" || engine === "hls";
}

/** True for the audio engine that publishes HLS segments instead of a mount. */
export function isHlsEngine(engine: string | null | undefined): boolean {
  return engine === "hls";
}

/** True for the engines that are Shoutcast DNAS: v2 and the legacy 1.9.8. */
export function isShoutcastFamily(engine: string | null | undefined): boolean {
  return engine === "shoutcast" || engine === "shoutcast1";
}

/** True when this station is served by one of the video ingests. */
export function isVideoEngine(engine: string | null | undefined): boolean {
  return (
    engine === "mediamtx" ||
    engine === "srs" ||
    engine === "red5" ||
    engine === "red5free" ||
    engine === "nginx"
  );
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
 * *family*, not the exact binary: the Icecast-family builds read as one value and
 * both Shoutcast generations as another, and the receiving panel runs whichever
 * member of that family it has installed — a 1.9.8 station imported onto a host
 * with only DNAS 2 still starts. A video station names its chosen ingest
 * (MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP), because "icecast" would be a lie about what
 * serves it and the receiving panel must know which server to start.
 */
export function transferEngineValue(engine: unknown, kind: unknown): string {
  if (kind === "video") return normalizeVideoEngine(engine);
  if (engine === "hls") return "hls";
  if (isShoutcastFamily(typeof engine === "string" ? engine : "")) return "shoutcast";
  // Icecast 2, Icecast KH and RSAS share the same source protocol and mounts, so
  // a package names the family and the receiving panel starts the build it has.
  return "icecast";
}

export function engineFromValue(value: unknown, kind: "audio" | "video" = "audio"): string {
  if (kind === "video") return normalizeVideoEngine(value);
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (v === "shoutcast") return "shoutcast";
  if (v === "shoutcast1") return "shoutcast1";
  if (v === "icecast-kh" || v === "icecastkh" || v === "icecast_kh" || v === "kh") return "icecast-kh";
  if (v === "rsas" || v === "rocket" || v === "rocketbroadcaster" || v === "rocket-streaming-audio-server")
    return "rsas";
  if (v === "hls" || v === "http-live-streaming" || v === "apple-hls") return "hls";
  return "icecast";
}
