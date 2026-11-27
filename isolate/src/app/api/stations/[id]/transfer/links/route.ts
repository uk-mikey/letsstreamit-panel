import { NextRequest } from "next/server";
import { panelOrigin } from "@/lib/panel-origin";
import { requireStationApi } from "@/lib/stations";
import { LINK_EXPIRY_DAYS, createTransferLink, listTransferLinks, revokeTransferLink } from "@/lib/transfer";

/**
 * Publish links — how this station's package reaches another panel.
 *
 *   GET    /api/stations/<id>/transfer/links            → the links (token never returned again)
 *   POST   { label, includeSecrets, expiresInDays }     → mint one, token shown once
 *   DELETE ?id=<linkId>                                 → revoke it
 *
 * Owner/admin only. A link handed to another host keeps working until it is
 * revoked or expires — that is the point of a publish URL — so a token that
 * carried secrets is called out in the UI and never re-displayed here.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function originOf(req: NextRequest): string {
  return panelOrigin(req.headers.get("x-forwarded-host") || req.headers.get("host"));
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;
  const links = await listTransferLinks(access.st.id, originOf(req));
  return Response.json({ links, expiries: LINK_EXPIRY_DAYS }, { headers: NO_STORE });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  let body: { label?: string; includeSecrets?: boolean; expiresInDays?: number };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const days = Math.floor(Number(body.expiresInDays));
  const expiresInDays = LINK_EXPIRY_DAYS.includes(days) ? days : 30;

  const link = await createTransferLink({
    stationId: access.st.id,
    userId: access.user.id,
    label: typeof body.label === "string" ? body.label : "",
    includeSecrets: body.includeSecrets === true,
    expiresInDays,
    panel: originOf(req),
  });
  return Response.json(
    {
      link: {
        id: link.id,
        url: link.url,
        expiresAt: link.expiresAt,
        includeSecrets: body.includeSecrets === true,
      },
    },
    { status: 201, headers: NO_STORE }
  );
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;
  const linkId = new URL(req.url).searchParams.get("id");
  if (!linkId) return Response.json({ error: "Missing link id." }, { status: 400 });
  const ok = await revokeTransferLink(access.st.id, linkId);
  if (!ok) return Response.json({ error: "Link not found." }, { status: 404 });
  return Response.json({ ok: true }, { headers: NO_STORE });
}
