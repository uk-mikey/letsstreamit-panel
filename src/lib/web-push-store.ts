/**
 * Storage for the panel app's Web Push subscriptions and dedupe ledger.
 *
 * The two tables are defined here rather than in src/lib/schema.ts because
 * they belong to this feature alone (migration 0055_web_push.sql creates the
 * same shape). `db().select().from(...)` works with these table objects — the
 * db module passes the schema only to enable the relational query API, which
 * nothing here uses.
 */
import { and, eq, sql } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { db } from "./db";
import { assertPublicHttpUrl } from "./net-guard";
import { users } from "./schema";

export const webPushSubscriptions = pgTable(
  "web_push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent").notNull().default(""),
    wantsShift: boolean("wants_shift").notNull().default(true),
    wantsAlerts: boolean("wants_alerts").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [index("web_push_subscriptions_user_idx").on(t.userId)]
);

export const webPushLog = pgTable(
  "web_push_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [
    uniqueIndex("web_push_log_dedupe_uq").on(t.userId, t.kind, t.dedupeKey),
    index("web_push_log_sent_idx").on(t.sentAt),
  ]
);

export type WebPushSubRow = typeof webPushSubscriptions.$inferSelect;

/** One browser per phone/laptop; twenty is generous and keeps a runaway loop bounded. */
export const MAX_WEB_PUSH_SUBSCRIPTIONS = 20;

export type SubscriptionInput = {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  wantsShift?: boolean;
  wantsAlerts?: boolean;
};

export type SaveSubscriptionResult = { ok: true; row: WebPushSubRow } | { ok: false; error: string };

function decodeKey(value: string, bytes: number): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const buf = Buffer.from(value, "base64url");
  return buf.length === bytes ? buf : null;
}

/**
 * Validate and store one browser subscription.
 *
 * The endpoint is checked by the outbound guard here (and again at send time):
 * it becomes a server-side POST, so a private address must never be stored.
 * Keys are checked for the exact sizes RFC 8291 uses — a subscription with a
 * truncated key would otherwise sit in the table and fail on every alert.
 */
export async function saveSubscription(input: SubscriptionInput): Promise<SaveSubscriptionResult> {
  const endpoint = input.endpoint.trim();
  if (endpoint.length > 2048) return { ok: false, error: "Subscription endpoint is too long." };
  const guarded = await assertPublicHttpUrl(endpoint);
  if (!guarded.ok) return { ok: false, error: "Subscription endpoint is not a public https address." };
  if (guarded.value.protocol !== "https:") return { ok: false, error: "Subscription endpoints must use https." };

  const p256dh = decodeKey(input.p256dh.trim(), 65);
  if (!p256dh || p256dh[0] !== 0x04) return { ok: false, error: "Invalid subscription key (p256dh)." };
  const auth = decodeKey(input.auth.trim(), 16);
  if (!auth) return { ok: false, error: "Invalid subscription secret (auth)." };

  // The same browser may already be registered under a different account
  // (someone signed out and a colleague signed in on a shared PC). Reassigning
  // the row is what makes alerts follow the person now using it.
  const existing = await db()
    .select({ id: webPushSubscriptions.id, userId: webPushSubscriptions.userId })
    .from(webPushSubscriptions)
    .where(eq(webPushSubscriptions.endpoint, endpoint))
    .limit(1);
  if (!existing[0] || existing[0].userId !== input.userId) {
    const owned = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(webPushSubscriptions)
      .where(eq(webPushSubscriptions.userId, input.userId));
    if ((owned[0]?.n ?? 0) >= MAX_WEB_PUSH_SUBSCRIPTIONS) {
      return { ok: false, error: `This account already has ${MAX_WEB_PUSH_SUBSCRIPTIONS} devices registered for alerts.` };
    }
  }

  const values = {
    userId: input.userId,
    endpoint,
    p256dh: input.p256dh.trim(),
    auth: input.auth.trim(),
    userAgent: (input.userAgent ?? "").slice(0, 300),
    wantsShift: input.wantsShift !== false,
    wantsAlerts: input.wantsAlerts !== false,
    updatedAt: new Date(),
  };
  const rows = await db()
    .insert(webPushSubscriptions)
    .values(values)
    .onConflictDoUpdate({ target: webPushSubscriptions.endpoint, set: values })
    .returning();
  return { ok: true, row: rows[0] };
}

export async function listUserSubscriptions(userId: string): Promise<WebPushSubRow[]> {
  return db().select().from(webPushSubscriptions).where(eq(webPushSubscriptions.userId, userId));
}

/** Remove one browser for this account. Returns false when it was not theirs. */
export async function removeSubscription(userId: string, endpoint: string): Promise<boolean> {
  const rows = await db()
    .delete(webPushSubscriptions)
    .where(and(eq(webPushSubscriptions.userId, userId), eq(webPushSubscriptions.endpoint, endpoint)))
    .returning({ id: webPushSubscriptions.id });
  return rows.length > 0;
}

/** The push service said the subscription is gone (404/410). */
export async function removeSubscriptionById(id: string): Promise<void> {
  await db().delete(webPushSubscriptions).where(eq(webPushSubscriptions.id, id));
}

export async function setSubscriptionPreferences(
  userId: string,
  prefs: { wantsShift?: boolean; wantsAlerts?: boolean },
  endpoint?: string
): Promise<number> {
  const set: Partial<{ wantsShift: boolean; wantsAlerts: boolean; updatedAt: Date }> = { updatedAt: new Date() };
  if (typeof prefs.wantsShift === "boolean") set.wantsShift = prefs.wantsShift;
  if (typeof prefs.wantsAlerts === "boolean") set.wantsAlerts = prefs.wantsAlerts;
  const where = endpoint
    ? and(eq(webPushSubscriptions.userId, userId), eq(webPushSubscriptions.endpoint, endpoint))
    : eq(webPushSubscriptions.userId, userId);
  const rows = await db()
    .update(webPushSubscriptions)
    .set(set)
    .where(where)
    .returning({ id: webPushSubscriptions.id });
  return rows.length;
}
