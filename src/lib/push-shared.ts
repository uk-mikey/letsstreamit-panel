/**
 * The mobile app's push API (`/api/v1/push/*`), shared by the server and the
 * browser.
 *
 * The panel already had a public JSON API and a per-account console
 * (`src/lib/api-console-shared.ts`), but nothing a *listener app* could use: no
 * way to register a device, no way to say which notifications it wants, and no
 * API to send one. This module owns the rules that decide what a registration
 * and a message mean, as plain functions, so they are checked
 * (`scripts/verify-push.ts`) instead of discovered by an app that registers
 * successfully and is then never reachable.
 *
 * Three things it owns:
 *
 *   * **The events.** A device subscribes to a set of event ids; the panel
 *     raises them (`station_live`, `show_reminder`, `request_playing`) or an
 *     operator sends one by hand (`announcement`). The catalogue here is what
 *     the app renders as its settings screen and what the routes accept, so an
 *     event cannot be documented and then not fire — the bug this repository
 *     already had once with an API view that was listed in an error message and
 *     implemented nowhere.
 *   * **The subscriptions.** `events` and `stations` are stored as the CSV the
 *     routes read, with `*` meaning "everything, including whatever is added
 *     later". That is deliberately not the same as a CSV listing today's
 *     values: a new event must reach the listeners who never opted out, rather
 *     than being silently dropped by a snapshot taken before it existed.
 *   * **The message.** Title, body and payload, with the limits an APNs/FCM
 *     payload actually has. A push that is refused in the app's own code with no
 *     explanation is worse than one refused here with a sentence.
 *
 * No imports on purpose: this module is safe in a client component.
 */

/** The path every push endpoint hangs off. */
export const PUSH_PATH = "/api/v1/push";

/** "Everything, now and in future versions." The one wildcard both CSV columns use. */
export const PUSH_ALL = "*";

/** Installs one account may register. A person has a phone and a tablet. */
export const MAX_PUSH_DEVICES_PER_ACCOUNT = 10;

/** Station ids one device may subscribe to (the wildcard covers the rest). */
export const MAX_PUSH_STATIONS = 100;

/** Longest title an APNs/FCM alert should carry. */
export const PUSH_TITLE_MAX = 80;

/** Longest body. Push is a glance, not a page. */
export const PUSH_BODY_MAX = 500;

/** Longest JSON payload attached to a message (the app reads it on open). */
export const PUSH_DATA_MAX = 2000;

/** Shortest thing that can be a real device token. */
export const PUSH_TOKEN_MIN = 8;

/** Longest. FCM tokens run to ~150; the bound is only here to stop an essay. */
export const PUSH_TOKEN_MAX = 4096;

/**
 * The platforms an app can declare.
 *
 * `unknown` is a real answer and not a hole: an app that cannot tell (or a
 * listener on a platform added later) still registers, it simply is not labelled
 * in the panel's list. Refusing it would lose a device to protect a label.
 */
export const PUSH_PLATFORMS: { id: string; label: string }[] = [
  { id: "ios", label: "iOS" },
  { id: "android", label: "Android" },
  { id: "web", label: "Web" },
  { id: "unknown", label: "Unknown" },
];

export function isPushPlatform(value: unknown): boolean {
  return PUSH_PLATFORMS.some((p) => p.id === value);
}

/** Whatever an app sent, as one of the known platforms (`unknown` otherwise). */
export function parsePushPlatform(input: unknown): string {
  const v = String(input ?? "").trim().toLowerCase();
  return isPushPlatform(v) ? v : "unknown";
}

export function pushPlatformLabel(platform: string): string {
  return PUSH_PLATFORMS.find((p) => p.id === platform)?.label ?? "Unknown";
}

/**
 * Every notification a device can subscribe to.
 *
 * The ids are the panel's own event names — the same vocabulary
 * src/lib/notify.ts uses — so a `station_live` push and a `station_live`
 * notification are recognisably the same thing in a log, in the app's settings
 * and in the operator's list. `audience` says who can raise it: `panel` for the
 * automatic ones the scheduler and the start route fire, `operator` for the ones
 * only a person sends, which is what the console offers as a test.
 */
export type PushEventDef = {
  id: string;
  label: string;
  hint: string;
  audience: "panel" | "operator";
};

export const PUSH_EVENTS: PushEventDef[] = [
  {
    id: "station_live",
    label: "Station went on air",
    hint: "The stream started. The app gets the station, its slug and the track that opened the show.",
    audience: "panel",
  },
  {
    id: "show_reminder",
    label: "A show is about to start",
    hint: "Sent shortly before a scheduled show, with the show's title and how many minutes are left.",
    audience: "panel",
  },
  {
    id: "request_playing",
    label: "Your request is playing",
    hint: "The track a listener asked for has come round in the rotation.",
    audience: "panel",
  },
  {
    id: "announcement",
    label: "Announcements",
    hint: "Anything the station sends by hand — a schedule change, a competition, a one-off message.",
    audience: "operator",
  },
];

export function isPushEvent(value: unknown): boolean {
  return PUSH_EVENTS.some((e) => e.id === value);
}

export function pushEventLabel(id: string): string {
  return PUSH_EVENTS.find((e) => e.id === id)?.label ?? id;
}

/** True for an event only a person sends (the console's test push). */
export function isOperatorPushEvent(id: string): boolean {
  return PUSH_EVENTS.find((e) => e.id === id)?.audience === "operator";
}

/**
 * The known event ids in a stored or submitted subscription, in catalogue
 * order. `null` means the wildcard — every event, including ones added later —
 * which is the only value that is not a plain list.
 */
function pushEventIds(value: string): string[] | null {
  const raw = String(value ?? "").trim();
  if (raw === PUSH_ALL) return null;
  const wanted = new Set(
    raw
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean)
  );
  return PUSH_EVENTS.map((e) => e.id).filter((id) => wanted.has(id));
}

/** The stored value as the API reports it back: a list of event ids, or `"*"`. */
export function pushEventIdsOf(stored: string): string[] | "*" {
  const ids = pushEventIds(stored);
  return ids === null ? PUSH_ALL : ids;
}

/**
 * A device's event subscription, as the CSV column stores it.
 *
 * Accepts an array or a comma-separated string. A value that is not given at all
 * (`undefined`/`null`) is *everything*, which is the default for an app that
 * registers without saying — a listener who only wants notifications should not
 * have to name them. Everything else is taken literally: `"*"` is everything,
 * `[]` and `""` are nothing. A listener who switched every notification off has
 * to be expressible, so the empty CSV is a real state rather than a synonym for
 * the default.
 *
 * Unknown ids are dropped rather than stored: a subscription to an event no
 * route raises is a promise the panel cannot keep, and it would show up in the
 * app's settings as a switch that does nothing.
 */
export function parsePushEvents(input: unknown): string {
  if (Array.isArray(input)) {
    if (input.some((v) => String(v).trim().toLowerCase() === PUSH_ALL)) return PUSH_ALL;
    const ids = pushEventIds(input.map((v) => String(v).trim().toLowerCase()).join(","));
    return (ids ?? []).join(",");
  }
  if (typeof input !== "string") return PUSH_ALL;
  const ids = pushEventIds(input);
  return ids === null ? PUSH_ALL : ids.join(",");
}

/** Does a stored subscription want this event? (`*` = yes, forever.) */
export function pushEventWanted(stored: string, event: string): boolean {
  const ids = pushEventIds(stored);
  if (ids === null) return true;
  return ids.includes(event);
}

/** One sentence naming what a device subscribes to, for the panel's list. */
export function pushEventsLabel(stored: string): string {
  const ids = pushEventIds(stored);
  if (ids === null) return "Everything";
  if (ids.length === 0) return "Nothing";
  return ids.map(pushEventLabel).join(" · ");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A device's station subscription, as the CSV column stores it.
 *
 * `"*"` (the default, and what a missing value means) is every station the
 * panel serves — what a general listener app wants. An explicit empty array is
 * "only what I am told about individually", which the panel uses for the test
 * push, so it stays expressible. Anything that is not a station id is dropped:
 * the column is compared against real ids on every send, and a typo would
 * otherwise sit there looking like a subscription.
 */
export function parseStationScope(input: unknown): string {
  if (Array.isArray(input)) {
    const ids = input
      .map((v) => String(v).trim().toLowerCase())
      .filter((v) => v === PUSH_ALL || UUID_RE.test(v));
    if (ids.includes(PUSH_ALL)) return PUSH_ALL;
    return [...new Set(ids)].slice(0, MAX_PUSH_STATIONS).join(",");
  }
  if (typeof input !== "string") return PUSH_ALL;
  const parts = input
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0 || parts.includes(PUSH_ALL)) return PUSH_ALL;
  return [...new Set(parts.filter((v) => UUID_RE.test(v)))].slice(0, MAX_PUSH_STATIONS).join(",");
}

/** Does a stored station scope cover this station? */
export function stationScopeWanted(stored: string, stationId: string): boolean {
  const value = String(stored ?? "").trim();
  if (value === PUSH_ALL) return true;
  return value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .includes(String(stationId ?? "").trim().toLowerCase());
}

export function stationScopeLabel(stored: string): string {
  const value = String(stored ?? "").trim();
  if (value === PUSH_ALL) return "Every station";
  const ids = value.split(",").map((v) => v.trim()).filter(Boolean);
  if (ids.length === 0) return "No stations";
  return ids.length === 1 ? "1 station" : `${ids.length} stations`;
}

/**
 * A device token, checked.
 *
 * Deliberately shape-agnostic: the token is whatever the app's push library
 * returned (an APNs hex string, an FCM registration token, an Expo token), and
 * this panel has no business insisting on a particular vendor's alphabet. What
 * it does refuse is a value that cannot be a token at all — empty, a
 * placeholder, whitespace inside it, or a length no push service issues — each
 * with a sentence, because "registered" followed by silence is the failure mode
 * an app developer cannot debug.
 */
export function validatePushToken(input: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const token = String(input ?? "").trim();
  if (!token) {
    return { ok: false, error: "A device token is required — send the one your push library returned." };
  }
  if (/\s/.test(token)) {
    return { ok: false, error: "A device token cannot contain spaces or line breaks." };
  }
  if (token.length < PUSH_TOKEN_MIN) {
    return { ok: false, error: `That token is too short to be a device token (${PUSH_TOKEN_MIN} characters minimum).` };
  }
  if (token.length > PUSH_TOKEN_MAX) {
    return { ok: false, error: `That token is longer than any push service issues (${PUSH_TOKEN_MAX} characters maximum).` };
  }
  if (/^(todo|tbd|test|placeholder|changeme|null|undefined|<.*>)$/i.test(token)) {
    return { ok: false, error: "That looks like a placeholder rather than a device token." };
  }
  return { ok: true, value: token };
}

/**
 * How a stored token is shown after registration: enough of both ends to tell
 * two devices apart, never the whole token — the same rule the API key list
 * follows, for the same reason (a token in a screenshot is a token that can be
 * used to send somebody a notification).
 */
export function maskPushToken(token: string): string {
  const value = String(token ?? "").trim();
  if (value.length <= 14) return value ? `${value.slice(0, 4)}…` : "";
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

export type PushAudience = "subscribers" | "all" | "test";

/** Who a message goes to. */
export const PUSH_AUDIENCES: { id: PushAudience; label: string; hint: string }[] = [
  {
    id: "subscribers",
    label: "Subscribers of this station and event",
    hint: "Devices that asked for this station and this kind of notification.",
  },
  {
    id: "all",
    label: "Every registered device",
    hint: "Everyone reachable by this station, whatever they subscribed to. Use sparingly.",
  },
  {
    id: "test",
    label: "Only my own devices",
    hint: "Your account's devices, for trying a message out. Nothing goes to a listener.",
  },
];

export function isPushAudience(value: unknown): value is PushAudience {
  return value === "subscribers" || value === "all" || value === "test";
}

export function parsePushAudience(input: unknown): PushAudience {
  return isPushAudience(input) ? input : "subscribers";
}

export function pushAudienceLabel(id: string): string {
  return PUSH_AUDIENCES.find((a) => a.id === id)?.label ?? id;
}

export type PushMessageInput = {
  event?: unknown;
  title?: unknown;
  body?: unknown;
  data?: unknown;
};

export type PushMessage = {
  event: string;
  title: string;
  body: string;
  /** The payload as the JSON string that is stored and sent. */
  data: string;
};

/**
 * A message the panel is willing to push, or the sentence explaining why not.
 *
 * `data` is the part the app reads when it opens the notification, so it is
 * accepted as an object or a JSON string and always ends up as a canonical JSON
 * string — one shape in the column, one shape in the request body. An array or a
 * scalar is refused: those cannot be read by key, and every app here reads keys.
 */
export function validatePushMessage(input: PushMessageInput): { ok: true; value: PushMessage } | { ok: false; error: string } {
  const event = String(input.event ?? "").trim().toLowerCase();
  if (!event) return { ok: false, error: "Name the event this push belongs to." };
  if (!isPushEvent(event)) {
    return {
      ok: false,
      error: `Unknown event. Use one of: ${PUSH_EVENTS.map((e) => e.id).join(", ")}.`,
    };
  }
  const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, error: "A push needs a title — it is the line the listener sees." };
  if (title.length > PUSH_TITLE_MAX) {
    return { ok: false, error: `Keep the title under ${PUSH_TITLE_MAX} characters; it is shown on a lock screen.` };
  }
  const body = String(input.body ?? "").replace(/\s+/g, " ").trim();
  if (body.length > PUSH_BODY_MAX) {
    return { ok: false, error: `Keep the body under ${PUSH_BODY_MAX} characters.` };
  }

  let parsed: unknown = {};
  if (typeof input.data === "string" && input.data.trim() !== "") {
    try {
      parsed = JSON.parse(input.data);
    } catch {
      return { ok: false, error: "The payload is not valid JSON." };
    }
  } else if (input.data !== undefined && input.data !== null) {
    parsed = input.data;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "The payload has to be a JSON object — the app reads it by key." };
  }
  const data = JSON.stringify(parsed);
  if (data.length > PUSH_DATA_MAX) {
    return { ok: false, error: `Keep the payload under ${PUSH_DATA_MAX} characters.` };
  }

  return { ok: true, value: { event, title, body, data } };
}

/**
 * The title and body the panel composes for its own automatic events.
 *
 * Kept here rather than in `src/lib/push.ts` because they are part of the
 * contract an app developer sees in the response and in the panel — and because
 * a route that pushes `station_live` and the scheduler that pushes
 * `show_reminder` should phrase things the same way.
 */
export function stationLiveMessage(station: { name: string; slug?: string | null; tagline?: string | null }): { title: string; body: string } {
  const title = `${station.name} is live`;
  const body = (station.tagline || "").trim() || "Tune in — the stream just started.";
  return { title: title.slice(0, PUSH_TITLE_MAX), body: body.slice(0, PUSH_BODY_MAX) };
}

export function showReminderMessage(input: { stationName: string; showTitle: string; minutes: number }): { title: string; body: string } {
  const inMinutes = Math.max(1, Math.round(input.minutes));
  const title = `${input.showTitle} starts in ${inMinutes} min`;
  const body = `${input.stationName} goes on air at the top of the hour — open the app to listen.`;
  return { title: title.slice(0, PUSH_TITLE_MAX), body: body.slice(0, PUSH_BODY_MAX) };
}

export function requestPlayingMessage(input: { stationName: string; track: string }): { title: string; body: string } {
  return {
    title: "Your request is playing".slice(0, PUSH_TITLE_MAX),
    body: `${input.track} is on ${input.stationName} now.`.slice(0, PUSH_BODY_MAX),
  };
}
