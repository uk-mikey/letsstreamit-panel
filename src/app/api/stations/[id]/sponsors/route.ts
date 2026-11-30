import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles, spots } from "@/lib/schema";
import { appUrl } from "@/lib/mailer";
import {
  createSponsorLink,
  listSponsorLinks,
  parseCreate,
  revokeSponsorLink,
} from "@/lib/sponsor-portal";

export const dynamic = "force-dynamic";

/**
 * Sponsor portal links (src/lib/sponsor-portal.ts). Owner-only: a link is a way
 * to hand a station's play numbers to someone outside the panel, so crew members
 * — who can operate the station but do not own the business — cannot mint one.
 *
 * GET    → existing links + the spots a link can be scoped to
 * POST   → create (returns the plaintext token once)
 * DELETE → revoke
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  const [links, spotRows] = await Promise.all([
    listSponsorLinks(access.st.id),
    db()
      .select({
        id: spots.id,
        kind: spots.kind,
        intervalMinutes: spots.intervalMinutes,
        enabled: spots.enabled,
        title: mediaFiles.title,
        path: mediaFiles.path,
      })
      .from(spots)
      .innerJoin(mediaFiles, eq(spots.mediaId, mediaFiles.id))
      .where(eq(spots.stationId, access.st.id)),
  ]);
  const base = await appUrl();
  return Response.json({
    links: links.map((link) => ({
      id: link.id,
      sponsor: link.sponsor,
      contactNote: link.contactNote,
      includeJingles: link.includeJingles,
      spotIds: link.spotIds,
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      revokedAt: link.revokedAt,
      lastViewedAt: link.lastViewedAt,
      viewCount: link.viewCount,
    })),
    spots: spotRows,
    base,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = parseCreate(body);
  if (!parsed.value) return Response.json({ error: parsed.error }, { status: 400 });

  const { token, link } = await createSponsorLink(access.st.id, access.user.id, parsed.value);
  const base = await appUrl();
  return Response.json(
    {
      // Shown once. The database holds only the hash, so this is the only time
      // the link can be copied — same contract as an API key.
      url: `${base}/sponsor/${token}`,
      link: { id: link.id, sponsor: link.sponsor, expiresAt: link.expiresAt },
    },
    { status: 201 }
  );
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  const linkId = new URL(req.url).searchParams.get("id") || "";
  const ok = linkId ? await revokeSponsorLink(access.st.id, linkId) : false;
  if (!ok) return Response.json({ error: "Link not found." }, { status: 404 });
  return Response.json({ ok: true });
}
