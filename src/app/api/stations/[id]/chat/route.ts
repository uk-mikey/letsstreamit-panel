import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { chatMessages, stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import { canManageStation } from "@/lib/stations";
import { clientIp } from "@/lib/turnstile";
import { flag, guardAbuse } from "@/lib/fingerprint";
import { readJsonBody } from "@/lib/request-body";
import { chatNameOf, chatStatusFor, cleanChatBody } from "@/lib/chat-rules";
import { chatSettingsOf, listChat, publicShout } from "@/lib/chat";

export const dynamic = "force-dynamic";

/**
 * The shoutbox on a station's public page.
 *
 * GET is what the box polls; POST is a listener's shout. Both are public — the
 * station page is — so the rules that matter are here: the box is closed unless
 * the owner switched it on, a shout is pre-moderated when the station asks for
 * that, and the per-visitor limit is the same `guardAbuse` path song requests
 * use, so one device cannot flood a station's box.
 */
async function stationById(id: string) {
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await stationById(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const user = await getCurrentUser();
  const settings = chatSettingsOf(st);
  if (!settings.enabled) {
    return Response.json(
      { enabled: false, moderation: settings.moderation, slowMode: settings.slowMode, messages: [] },
      { headers: { "cache-control": "no-store" } }
    );
  }

  const rows = await listChat(st.id);
  return Response.json(
    {
      enabled: true,
      moderation: settings.moderation,
      slowMode: settings.slowMode,
      canManage: Boolean(user && (user.role === "admin" || user.id === st.userId)),
      signedIn: Boolean(user),
      messages: rows.map((row) => publicShout(row)),
    },
    { headers: { "cache-control": "no-store" } }
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await stationById(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const settings = chatSettingsOf(st);
  if (!settings.enabled) {
    return Response.json({ error: "This station's shoutbox is closed." }, { status: 403 });
  }

  const read = await readJsonBody<{ body?: string; name?: string; fingerprintRequestId?: string }>(req);
  if (!read.ok) return read.response;

  const body = cleanChatBody(read.body.body);
  if (!body) return Response.json({ error: "Write a message first." }, { status: 400 });

  // Slow mode is a rate limit expressed in seconds: one shout per window, per
  // visitor. The same visitor hash the song request form uses is what counts, so
  // a shared connection cannot sidestep it by changing a name in the form.
  const guard = await guardAbuse({
    kind: "chat",
    stationId: st.id,
    ip: clientIp(req.headers),
    userAgent: req.headers.get("user-agent"),
    requestId: read.body.fingerprintRequestId ?? null,
    limit: 1,
    windowMs: Math.max(settings.slowMode, 1) * 1000,
    label: "messages",
  });
  if (!guard.allowed) return Response.json({ error: guard.reason }, { status: 429 });

  const user = await getCurrentUser();
  const owner = Boolean(user && (user.role === "admin" || user.id === st.userId));
  const name = user
    ? owner
      ? chatNameOf(settings.username, st.name)
      : chatNameOf(user.name, "Listener")
    : chatNameOf(read.body.name, "Listener");

  const [row] = await db()
    .insert(chatMessages)
    .values({
      stationId: st.id,
      userId: user?.id ?? null,
      name,
      body,
      status: chatStatusFor(settings.moderation),
    })
    .returning();
  if (!row) return Response.json({ error: "The shout could not be saved." }, { status: 500 });

  // The shout is saved either way: a failure to record the abuse flag must not
  // turn a published message into a 500 (and then a listener who retries posts
  // it twice).
  try {
    await flag({ kind: "chat", stationId: st.id, hash: guard.visitorHash });
  } catch {
    /* the guard's own table is best-effort here */
  }

  return Response.json(
    {
      pending: row.status === "pending",
      message: publicShout(row),
      // What the box says while a shout waits: honest about the queue rather
      // than pretending it went live.
      notice:
        row.status === "pending"
          ? "Thanks — the station reads new shouts before they appear."
          : "",
    },
    { status: 201, headers: { "cache-control": "no-store" } }
  );
}
