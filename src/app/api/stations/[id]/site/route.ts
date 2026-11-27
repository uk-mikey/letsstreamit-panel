import { NextRequest } from "next/server";
import { requireStationApi } from "@/lib/stations";
import { emptySite, getSiteDoc, resetSiteDoc, saveSiteDoc } from "@/lib/site";

/**
 * A station's editable DJ website (src/lib/site.ts), owner-only.
 *
 * Owner rather than crew: this is authored public-facing copy, the same class
 * of change as branding and the landing-page settings — not operating the
 * station. A crew member gets the 404 `requireStationApi(..., { owner: true })`
 * gives everything else they cannot touch, so a foreign station stays
 * indistinguishable from a missing one.
 *
 * GET    → the current document (defaults when the owner never saved one).
 * PUT    → replace the whole document (site + pages) — the editor holds it all.
 * DELETE → unpublish *and* clear it (the row and its pages).
 */

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  try {
    return Response.json(await getSiteDoc(access.st.id));
  } catch (err) {
    console.error("[site] read failed:", err);
    return Response.json({ error: "Could not load the DJ website." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const doc = await saveSiteDoc(access.st.id, body, access.user.id);
    return Response.json({ ok: true, ...doc });
  } catch (err) {
    console.error("[site] save failed:", err);
    return Response.json({ error: "Could not save the DJ website." }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  try {
    await resetSiteDoc(access.st.id);
    return Response.json({ ok: true, site: emptySite(), pages: [] });
  } catch (err) {
    console.error("[site] reset failed:", err);
    return Response.json({ error: "Could not reset the DJ website." }, { status: 500 });
  }
}
