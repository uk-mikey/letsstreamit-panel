import { NextRequest } from "next/server";
import { canManageStation, requireStationApi } from "@/lib/stations";
import { chatActionOf } from "@/lib/chat-rules";
import { chatQueue, chatSettingsOf, moderateChat } from "@/lib/chat";

export const dynamic = "force-dynamic";

/**
 * The owner's shoutbox queue.
 *
 * GET returns everything pending or hidden, each tidied into what the dashboard
 * card renders plus a spam hint. POST applies one action. Both go through
 * `requireStationApi` + `canManageStation`, so an owner, an admin — and not a DJ
 * who merely runs a show on the station — may read and act.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  if (!canManageStation(access.role)) {
    return Response.json({ error: "Only the station's owner can moderate its shoutbox." }, { status: 403 });
  }

  const rows = await chatQueue(access.st.id);
  return Response.json(
    {
      settings: chatSettingsOf(access.st),
      queue: rows.map((row) => ({
        id: row.id,
        name: row.name,
        body: row.body,
        status: row.status,
        pinned: row.pinned,
        createdAt: row.createdAt.toISOString(),
      })),
    },
    { headers: { "cache-control": "private, no-store" } }
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  if (!canManageStation(access.role)) {
    return Response.json({ error: "Only the station's owner can moderate its shoutbox." }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const action = chatActionOf(body.action);
  const messageId = typeof body.id === "string" ? body.id : "";
  if (!action || !messageId) {
    return Response.json({ error: "Unknown shoutbox action." }, { status: 400 });
  }

  const result = await moderateChat(access.st.id, messageId, action);
  if (!result.ok) {
    return result.reason === "missing"
      ? Response.json({ error: "That shout is not on this station." }, { status: 404 })
      : Response.json(
          { error: `A ${action} does not apply to a shout in that state.` },
          { status: 409 }
        );
  }

  return Response.json(
    { ok: true, id: result.row.id, status: result.row.status, pinned: result.row.pinned },
    { headers: { "cache-control": "private, no-store" } }
  );
}
