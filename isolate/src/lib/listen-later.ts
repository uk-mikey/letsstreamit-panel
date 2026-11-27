/**
 * Listen later — a signed-in listener's own queue.
 *
 * The player has always been able to play what is on air *now*; episodes and
 * recordings could only be found again by going back to the station page they
 * live on. This is the missing "save it for the commute": one row per saved
 * episode, recording or track, unique per user so saving twice is a no-op.
 *
 * `href` and `offlineUrl` are validated to be same-origin paths and are the only
 * things rendered as links, so a crafted save cannot become an off-site redirect
 * (or a `javascript:` URL) in somebody's dashboard.
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "./db";
import { listenLater } from "./schema";

export const LISTEN_LATER_KINDS = ["episode", "recording", "track"] as const;
export type ListenLaterKind = (typeof LISTEN_LATER_KINDS)[number];

export type ListenLaterItem = typeof listenLater.$inferSelect;

const MAX_ITEMS = 200;

export type SaveInput = {
  stationId: string | null;
  kind: ListenLaterKind;
  refId: string;
  title: string;
  subtitle: string;
  href: string;
  offlineUrl: string | null;
};

function trimmed(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** Only an app path counts; anything with a scheme or a host is refused. */
export function safePath(value: unknown): string | null {
  const path = trimmed(value, 400);
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (/[\s<>"']/.test(path)) return null;
  return path;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSave(input: unknown): { value?: SaveInput; error?: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Expected a JSON object." };
  const body = input as Record<string, unknown>;
  const kind = LISTEN_LATER_KINDS.includes(body.kind as ListenLaterKind) ? (body.kind as ListenLaterKind) : null;
  if (!kind) return { error: `kind must be one of ${LISTEN_LATER_KINDS.join(", ")}.` };
  const refId = trimmed(body.refId, 200);
  if (!refId || !/^[A-Za-z0-9:._-]{1,200}$/.test(refId)) return { error: "A valid refId is required." };
  const title = trimmed(body.title, 160);
  if (!title) return { error: "A title is required." };
  const href = safePath(body.href);
  if (!href) return { error: "href must be a path on this panel." };
  const offline = body.offlineUrl === undefined || body.offlineUrl === null ? null : safePath(body.offlineUrl);
  if (body.offlineUrl && !offline) return { error: "offlineUrl must be a path on this panel." };
  const stationId = typeof body.stationId === "string" && UUID.test(body.stationId) ? body.stationId : null;
  return {
    value: { stationId, kind, refId, title, subtitle: trimmed(body.subtitle, 200), href, offlineUrl: offline },
  };
}

/** Save (or re-save, which updates the copy) one item. */
export async function saveForUser(userId: string, input: SaveInput): Promise<ListenLaterItem> {
  const count = await listForUser(userId);
  if (count.length >= MAX_ITEMS && !count.some((i) => i.kind === input.kind && i.refId === input.refId)) {
    throw new Error(`Your queue holds ${MAX_ITEMS} items — remove one before saving another.`);
  }
  const rows = await db()
    .insert(listenLater)
    .values({ userId, ...input })
    .onConflictDoUpdate({
      target: [listenLater.userId, listenLater.kind, listenLater.refId],
      set: { title: input.title, subtitle: input.subtitle, href: input.href, offlineUrl: input.offlineUrl },
    })
    .returning();
  return rows[0];
}

export async function listForUser(userId: string, limit = MAX_ITEMS): Promise<ListenLaterItem[]> {
  return db()
    .select()
    .from(listenLater)
    .where(eq(listenLater.userId, userId))
    .orderBy(desc(listenLater.createdAt))
    .limit(Math.min(MAX_ITEMS, Math.max(1, limit)));
}

export async function removeForUser(userId: string, id: string): Promise<boolean> {
  const rows = await db()
    .delete(listenLater)
    .where(and(eq(listenLater.userId, userId), eq(listenLater.id, id)))
    .returning({ id: listenLater.id });
  return rows.length > 0;
}

export async function isSaved(userId: string, kind: ListenLaterKind, refId: string): Promise<boolean> {
  const rows = await db()
    .select({ id: listenLater.id })
    .from(listenLater)
    .where(and(eq(listenLater.userId, userId), eq(listenLater.kind, kind), eq(listenLater.refId, refId)))
    .limit(1);
  return rows.length > 0;
}

/** Label for the queue's grouped headings. */
export function kindLabel(kind: string): string {
  if (kind === "recording") return "Recording";
  if (kind === "track") return "Track";
  return "Episode";
}
