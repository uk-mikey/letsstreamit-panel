/**
 * The shoutbox's rules, without a database.
 *
 * A public text box is the easiest way to put something on someone else's
 * station, so the decisions about what a shout is — one line, a bounded length,
 * a name, which moderation state it lands in — live here as pure functions and
 * are checked by scripts/verify-shoutbox.ts. `src/lib/chat.ts` is the database
 * side; the two modules are split so this one can be tested without Postgres.
 */

/** Longest shout, in characters (code points, so an emoji is one). */
export const CHAT_BODY_MAX = 280;

/** Longest display name. */
export const CHAT_NAME_MAX = 40;

/** How many visible shouts one read returns. */
export const CHAT_PAGE_SIZE = 60;

/** The slowest a visitor may be throttled to, in seconds. */
export const CHAT_SLOW_MAX = 300;

/** Pre-moderate everything, or publish immediately. */
export type ChatModeration = "off" | "all";

/** What a moderator may do to one shout. */
export type ChatAction = "approve" | "hide" | "pin" | "unpin" | "delete";

export const CHAT_ACTIONS: ChatAction[] = ["approve", "hide", "pin", "unpin", "delete"];

/** Anything unrecognised is the safe value: moderated. */
export function chatModerationOf(value: unknown): ChatModeration {
  return value === "off" ? "off" : "all";
}

/** Seconds between one visitor's shouts, clamped to the band the column holds. */
export function chatSlowModeOf(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, CHAT_SLOW_MAX);
}

/**
 * A shout as it will be stored, or "" when there is nothing to store.
 *
 * Control characters (including the bidi overrides that can make a message read
 * as something else) are removed rather than escaped: this is a one-line box in
 * a plain text node, and a shout that renders differently from how it was typed
 * is worse than one that renders shorter. Newlines collapse to spaces for the
 * same reason — the box is a single line, and a "shout" that is eleven lines of
 * pasted lyrics is not a shout.
 */
export function cleanChatBody(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    // Zero-width and bidi controls are removed outright: they are invisible, so
    // turning them into a space would change the words a shout appears to have.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    // Visible-ish controls (tabs, newlines, escapes) become one space each.
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Slicing by code point keeps an emoji whole; `.slice` would cut its surrogate
  // pair in half and store a replacement character.
  return [...cleaned].slice(0, CHAT_BODY_MAX).join("").trim();
}

/** A display name, or `fallback` when the visitor gave nothing usable. */
export function chatNameOf(raw: unknown, fallback: string): string {
  const cleaned =
    typeof raw === "string"
      ? raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e]/g, " ").replace(/\s+/g, " ").trim()
      : "";
  if (!cleaned) return fallback;
  return [...cleaned].slice(0, CHAT_NAME_MAX).join("").trim() || fallback;
}

/** Where a new shout lands given the station's moderation setting. */
export function chatStatusFor(moderation: ChatModeration): "visible" | "pending" {
  return moderation === "all" ? "pending" : "visible";
}

/** A moderator action from untrusted input, or null. */
export function chatActionOf(value: unknown): ChatAction | null {
  return typeof value === "string" && (CHAT_ACTIONS as string[]).includes(value)
    ? (value as ChatAction)
    : null;
}

/**
 * Whether a moderator action may apply to a shout in this state.
 *
 * The one rule that matters: **pin is a publish action**, so it only applies to
 * an already-visible shout. Approving something deleted, or pinning something
 * pending, would bring a message back to the public page through a button the
 * moderator pressed for another reason. Hiding and deleting only ever remove.
 */
export function chatActionAllowed(status: string, action: ChatAction): boolean {
  switch (action) {
    case "approve":
    case "hide":
      return status !== "deleted";
    case "pin":
      return status === "visible";
    case "unpin":
    case "delete":
      return true;
    default:
      return false;
  }
}
