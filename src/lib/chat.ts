/**
 * The database side of the shoutbox: reads, moderation writes and settings.
 *
 * Every read here filters on `status`, which is the whole security model of the
 * box: a pending or hidden shout is never returned by the public list, so a
 * mistake in one route cannot leak what a moderator has not released. The only
 * place that returns unfiltered rows is `chatQueue`, which is owner-only.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { chatMessages, stations } from "./schema";
import {
  CHAT_PAGE_SIZE,
  chatActionAllowed,
  chatModerationOf,
  chatSlowModeOf,
  type ChatAction,
  type ChatModeration,
} from "./chat-rules";

export type ChatRow = typeof chatMessages.$inferSelect;

/** What the public sees of one shout. No user id, no status, no moderation data. */
export type PublicShout = {
  id: string;
  name: string;
  body: string;
  pinned: boolean;
  createdAt: string;
};

export function publicShout(row: ChatRow): PublicShout {
  return {
    id: row.id,
    name: row.name,
    body: row.body,
    pinned: row.pinned,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The visible box for a station, oldest first (the order it is read in).
 *
 * The limit is taken from the newest end and then reversed: a busy box shows the
 * last sixty shouts, not the first sixty ever.
 */
export async function listChat(stationId: string, limit = CHAT_PAGE_SIZE): Promise<ChatRow[]> {
  const rows = await db()
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.stationId, stationId), eq(chatMessages.status, "visible")))
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit);
  return rows.reverse();
}

/** The owner's queue: everything waiting or withdrawn, oldest first. */
export async function chatQueue(stationId: string, limit = 100): Promise<ChatRow[]> {
  return db()
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.stationId, stationId),
        inArray(chatMessages.status, ["pending", "hidden"])
      )
    )
    .orderBy(asc(chatMessages.createdAt))
    .limit(limit);
}

export type ModerateResult =
  | { ok: true; row: ChatRow }
  | { ok: false; reason: "missing" | "invalid" };

/**
 * Apply one moderator action.
 *
 * The row is read first because the transition matters: a delete must not be
 * reversible by a stray approve, and a pin must never publish a pending shout.
 * `stationId` is part of every lookup, so a moderator of one station cannot act
 * on another station's shout by guessing its id. Deleting keeps the row — the
 * abuse trail is worth more than the space.
 */
export async function moderateChat(
  stationId: string,
  id: string,
  action: ChatAction
): Promise<ModerateResult> {
  const found = await db()
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.id, id), eq(chatMessages.stationId, stationId)))
    .limit(1);
  const row = found[0];
  if (!row) return { ok: false, reason: "missing" };
  if (!chatActionAllowed(row.status, action)) return { ok: false, reason: "invalid" };

  const patch =
    action === "approve"
      ? { status: "visible", moderatedAt: new Date() }
      : action === "hide"
        ? { status: "hidden", pinned: false, moderatedAt: new Date() }
        : action === "pin"
          ? { pinned: true }
          : action === "unpin"
            ? { pinned: false }
            : { status: "deleted", pinned: false, moderatedAt: new Date() };

  const rows = await db()
    .update(chatMessages)
    .set(patch)
    .where(and(eq(chatMessages.id, id), eq(chatMessages.stationId, stationId)))
    .returning();
  return rows[0] ? { ok: true, row: rows[0] } : { ok: false, reason: "missing" };
}

/** The owner's switches, as the dashboard card edits them. */
export type ChatSettings = {
  enabled: boolean;
  moderation: ChatModeration;
  slowMode: number;
  username: string;
};

export function chatSettingsOf(st: {
  chatEnabled: boolean;
  chatModeration: string;
  chatSlowMode: number;
  chatUsername: string;
}): ChatSettings {
  return {
    enabled: st.chatEnabled,
    moderation: chatModerationOf(st.chatModeration),
    slowMode: chatSlowModeOf(st.chatSlowMode),
    username: st.chatUsername,
  };
}

export async function setChatSettings(
  stationId: string,
  patch: { enabled?: unknown; moderation?: unknown; slowMode?: unknown; username?: unknown }
): Promise<ChatSettings | null> {
  const set: Partial<typeof stations.$inferInsert> = {};
  // Only keys actually sent are written: the dashboard's switches and its slow
  // mode come from the same form, but a future caller may send one.
  if (patch.enabled !== undefined) set.chatEnabled = patch.enabled === true;
  if (patch.moderation !== undefined) set.chatModeration = chatModerationOf(patch.moderation);
  if (patch.slowMode !== undefined) set.chatSlowMode = chatSlowModeOf(patch.slowMode);
  if (patch.username !== undefined) {
    set.chatUsername =
      typeof patch.username === "string" ? patch.username.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  }
  if (Object.keys(set).length === 0) return null;
  const rows = await db().update(stations).set(set).where(eq(stations.id, stationId)).returning();
  const st = rows[0];
  if (!st) return null;
  return chatSettingsOf(st);
}
