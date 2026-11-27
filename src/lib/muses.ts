/**
 * Muses Radio Player integration — https://www.muses.org
 *
 * Muses is a free, open-source HTML5 player for internet radio (MP3/OGG/AAC)
 * that works with both Icecast and Shoutcast. It is loaded from Muses' own CDN
 * and embedded with one script tag, so nothing is vendored into this app and
 * no API key is required.
 *
 * Everything here is dependency-free and derived from Muses' own setup
 * generator (`generateMusesHostedCode()` on muses.org/setup), so the snippet we
 * emit is byte-compatible with what Muses produces by hand.
 *
 * Audio only: Muses plays an audio stream, so video stations never show it.
 */

export const MUSES_SCRIPT_URL = "https://hosted.muses.org/mrp.js";

/**
 * The skins Muses offers through its hosted generator, with their real pixel
 * dimensions. Taken from the `skinsArray` on muses.org/setup — Muses ships 84
 * skins in total but marks only these 8 as eligible for the hosted code
 * generator, so offering anything else would emit a player that cannot render.
 */
export type MusesSkin = {
  /** Skin file name passed to MRP.insert({ skin: … }). */
  id: string;
  label: string;
  width: number;
  height: number;
};

export const MUSES_SKINS: MusesSkin[] = [
  { id: "mcclean", label: "McClean", width: 180, height: 60 },
  { id: "radiovoz", label: "RadioVoz", width: 220, height: 69 },
  { id: "tweety", label: "Tweety", width: 189, height: 62 },
  { id: "compact", label: "Compact", width: 191, height: 46 },
  { id: "darkconsole", label: "DarkConsole", width: 190, height: 62 },
  { id: "universelle", label: "Universelle", width: 155, height: 65 },
  { id: "uuskin", label: "UUSkin", width: 166, height: 83 },
  { id: "e76", label: "E76", width: 130, height: 75 },
];

/** McClean is the `default: true` skin in Muses' own catalog. */
export const DEFAULT_MUSES_SKIN = "mcclean";

export function musesSkin(id: string | null | undefined): MusesSkin {
  return MUSES_SKINS.find((s) => s.id === id) ?? MUSES_SKINS[0];
}

export function validMusesSkin(id: string): boolean {
  return MUSES_SKINS.some((s) => s.id === id);
}

export type MusesSettings = {
  enabled: boolean;
  skin: MusesSkin;
  volume: number;
  autoplay: boolean;
};

/** Narrow an arbitrary DB row to validated Muses settings. */
export function musesSettingsFor(st: {
  kind?: string | null;
  musesEnabled?: boolean | null;
  musesSkin?: string | null;
  musesVolume?: number | null;
  musesAutoplay?: boolean | null;
}): MusesSettings {
  const volume = st.musesVolume;
  return {
    // Video stations stream HLS video — Muses is an audio player.
    enabled: !!st.musesEnabled && (st.kind ?? "audio") === "audio",
    skin: musesSkin(st.musesSkin),
    volume:
      typeof volume === "number" && Number.isFinite(volume)
        ? Math.min(100, Math.max(0, Math.round(volume)))
        : 80,
    autoplay: !!st.musesAutoplay,
  };
}

/** The stream URL a Muses player should play for this station. */
export function musesStreamUrl(origin: string, stationId: string): string {
  // The HTTPS stream proxy is same-origin, CORS-open and Range-capable, so it
  // works from any site the player is embedded on.
  return `${origin.replace(/\/$/, "")}/api/stations/${stationId}/stream`;
}

/** Escape a value for use inside a single-quoted JavaScript string literal. */
function jsStr(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\r/g, "")
    .replace(/\n/g, " ");
}

/**
 * The `MRP.insert({...})` call, matching the option set Muses' own generator
 * emits. `forceHTML5` skips Flash fallback (dead since 2020) and `jsevents`
 * keeps the documented event API working.
 */
export function musesInsertSource(input: {
  streamUrl: string;
  title: string;
  settings: MusesSettings;
  elementId?: string;
  objectId?: string;
}): string {
  const { streamUrl, title, settings } = input;
  const lines = [
    "MRP.insert({",
    `'url':'${jsStr(streamUrl)}',`,
    `'volume':${settings.volume},`,
    `'autoplay':${settings.autoplay ? "true" : "false"},`,
    "'forceHTML5':true,",
    "'jsevents':true,",
    "'buffering':0,",
    `'title':'${jsStr(title)}',`,
    "'wmode':'transparent',",
    `'skin':'${settings.skin.id}',`,
    `'width':${settings.skin.width},`,
    `'height':${settings.skin.height}`,
  ];
  // `elementId`/`id` scope the instance to our own container instead of Muses'
  // global default, so a page can hold more than one player safely.
  if (input.elementId) lines.splice(1, 0, `'elementId':'${jsStr(input.elementId)}',`);
  if (input.objectId) lines.splice(1, 0, `'id':'${jsStr(input.objectId)}',`);
  lines.push("});");
  return lines.join("\n");
}

/**
 * The copy-paste snippet station owners drop on their own website. Mirrors the
 * `AUTO-GENERATED MUSES RADIO PLAYER CODE` block from muses.org/setup, including
 * the marker comments so it is recognisable later.
 */
export function musesEmbedCode(input: {
  streamUrl: string;
  title: string;
  settings: MusesSettings;
}): string {
  const insert = musesInsertSource(input);
  return [
    "<!-- BEGINS: AUTO-GENERATED MUSES RADIO PLAYER CODE -->",
    `<script type="text/javascript" src="${MUSES_SCRIPT_URL}"></script>`,
    `<script type="text/javascript">`,
    insert,
    `</script>`,
    "<!-- ENDS: AUTO-GENERATED MUSES RADIO PLAYER CODE -->",
  ].join("\n");
}
