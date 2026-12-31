/**
 * Now-playing badge — a small self-contained SVG that shows what a station is
 * playing right now, for forums, signatures and README files.
 *
 * The status badge next to this one (src/lib/station-status.ts) answers "is it
 * on air". This one answers "what is on": the live track when there is one, and
 * otherwise the same on-air / offline state. It is static (no script, no
 * animation, no external font or image) so it survives where someone pastes it.
 * Text comes from an engine's ICY title, which anyone with the source password
 * can set — so every string is truncated first and XML-escaped second.
 */

export type BadgeStyle = "dark" | "light";
export type BadgeSize = "full" | "compact";

export type BadgeState = {
  kind: "playing" | "on-air" | "offline";
  line1: string;
  line2: string;
};

/**
 * Turn what the panel knows into the two lines the badge draws.
 *
 * `running` is the panel's own view of the station (the engine is meant to be
 * serving). A running station with no track is "On air" — a live DJ can be
 * silent between songs, and a video station never reports a track here.
 */
export function badgeState(input: {
  running: boolean;
  title?: string | null;
  artist?: string | null;
}): BadgeState {
  if (!input.running) return { kind: "offline", line1: "Offline", line2: "" };
  const title = clean(input.title);
  if (!title) return { kind: "on-air", line1: "On air", line2: "" };
  const artist = clean(input.artist);
  return { kind: "playing", line1: title, line2: artist ?? "" };
}

/** Control characters out, runs of whitespace to one space. */
function clean(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Shorten plain text to at most `max` characters, ending in an ellipsis when
 * something was cut. Done on the raw text, before escaping, so an entity is
 * never sliced in half.
 */
export function fitText(text: string, max: number): string {
  const clean_ = clean(text);
  const budget = Math.max(1, Math.floor(max));
  if (clean_.length <= budget) return clean_;
  if (budget === 1) return "…";
  return `${clean_.slice(0, budget - 1).trimEnd()}…`;
}

/** XML-escape for both text nodes and quoted attribute values. */
export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Only a literal #rrggbb is accepted: the accent ends up in an SVG attribute. */
function accentOf(value: string | null | undefined, fallback: string): string {
  return /^#[0-9a-f]{6}$/i.test(value ?? "") ? (value as string) : fallback;
}

const FONT =
  "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Pixel sizes per badge size. Widths are fixed so an embed never reflows. */
export const BADGE_SIZES: Record<BadgeSize, { width: number; height: number }> = {
  full: { width: 380, height: 78 },
  compact: { width: 260, height: 44 },
};

// Average glyph width as a fraction of the font size, close enough for a
// system sans-serif and cheap enough to run on every request without measuring.
const CHAR_WIDTH = 0.58;

/** Characters of `text` that fit in `px` pixels at `fontSize`. */
function charsFor(px: number, fontSize: number): number {
  return Math.max(1, Math.floor(px / (fontSize * CHAR_WIDTH)));
}

export type TrackBadgeInput = {
  state: BadgeState;
  stationName: string;
  accent?: string | null;
  style?: BadgeStyle;
  size?: BadgeSize;
  /** Draw the station name row (full size only). Default true. */
  label?: boolean;
};

/**
 * Build the badge SVG. Pure: the route fetches the state and the settings, this
 * only lays out pixels and escapes text.
 */
export function trackBadgeSvg(input: TrackBadgeInput): string {
  const style: BadgeStyle = input.style === "light" ? "light" : "dark";
  const size: BadgeSize = input.size === "compact" ? "compact" : "full";
  const { width, height } = BADGE_SIZES[size];
  const palette =
    style === "light"
      ? {
          bg: "#ffffff",
          stroke: "#d7dbe3",
          text: "#111827",
          muted: "#5b6472",
          track: "#e5e8ee",
          dot: "#8a93a3",
        }
      : {
          bg: "#0f1115",
          stroke: "#262a33",
          text: "#f5f6f8",
          muted: "#9aa3b2",
          track: "#232833",
          dot: "#7b8494",
        };

  const live = input.state.kind !== "offline";
  const accent = live ? accentOf(input.accent, "#ff6a1a") : palette.dot;
  const station = clean(input.stationName) || "LetsStreamIt";
  const state = input.state;

  // The label the badge announces to assistive tech and to whoever hovers it.
  const aria =
    state.kind === "playing"
      ? `${station} — ${state.line1}${state.line2 ? ` by ${state.line2}` : ""}`
      : `${station} — ${state.line1}`;
  const titleText = xmlEscape(fitText(aria, 160));

  // A filled dot with two fading rings while on air; a hollow ring offline.
  const dot =
    live
      ? (() => {
          const cy = size === "compact" ? height / 2 : 21;
          const cx = 20;
          return `<circle cx="${cx}" cy="${cy}" r="7" fill="${accent}" opacity="0.18"/><circle cx="${cx}" cy="${cy}" r="4" fill="${accent}"/>`;
        })()
      : (() => {
          const cy = size === "compact" ? height / 2 : 21;
          return `<circle cx="20" cy="${cy}" r="4" fill="none" stroke="${accent}" stroke-width="1.5"/>`;
        })();

  let body = "";
  if (size === "compact") {
    // One line: "Title — Artist" while playing, else the state word.
    const oneLine =
      state.kind === "playing"
        ? state.line2
          ? `${state.line1} — ${state.line2}`
          : state.line1
        : state.line1;
    const text = fitText(oneLine, charsFor(width - 34 - 14, 13));
    body = `<text x="34" y="${Math.round(height / 2) + 5}" font-family="${FONT}" font-size="13" font-weight="700" fill="${live ? palette.text : palette.muted}">${xmlEscape(text)}</text>`;
  } else {
    const pad = 14;
    const textX = 34;
    const textPx = width - textX - pad;
    let labelRow = "";
    let titleY = 46;
    let subY = 65;
    if (input.label !== false) {
      const label = fitText(station.toUpperCase(), charsFor(textPx, 10));
      labelRow = `<text x="${textX}" y="26" font-family="${FONT}" font-size="10" font-weight="600" letter-spacing="1.1" fill="${palette.muted}">${xmlEscape(label)}</text>`;
    } else {
      // No label row: lift the two text lines to keep the card balanced.
      titleY = 36;
      subY = 55;
    }
    const line1 = fitText(state.line1, charsFor(textPx, 15));
    const line2 = fitText(state.line2, charsFor(textPx, 12));
    body =
      `${labelRow}` +
      `<text x="${textX}" y="${titleY}" font-family="${FONT}" font-size="15" font-weight="700" fill="${live ? palette.text : palette.muted}">${xmlEscape(line1)}</text>` +
      (line2
        ? `<text x="${textX}" y="${subY}" font-family="${FONT}" font-size="12" fill="${palette.muted}">${xmlEscape(line2)}</text>`
        : "");
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${titleText}">` +
    `<title>${titleText}</title>` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="${palette.bg}" stroke="${palette.stroke}"/>` +
    `<rect x="0" y="10" width="4" height="${height - 20}" rx="2" fill="${accent}" opacity="${live ? "1" : "0.5"}"/>` +
    dot +
    body +
    `</svg>`
  );
}

/** Parse the route's query string into render options. Never throws. */
export function badgeOptionsFromQuery(params: URLSearchParams): {
  style: BadgeStyle;
  size: BadgeSize;
  label: boolean;
} {
  const style: BadgeStyle = params.get("style") === "light" ? "light" : "dark";
  const size: BadgeSize = params.get("size") === "compact" ? "compact" : "full";
  const rawLabel = params.get("label");
  const label = !(rawLabel === "0" || rawLabel === "off" || rawLabel === "false");
  return { style, size, label };
}
