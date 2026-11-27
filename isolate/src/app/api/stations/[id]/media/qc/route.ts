import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { qcAvailable, qcSummary, scanBatch } from "@/lib/library-qc";

export const dynamic = "force-dynamic";

/**
 * Library QC (src/lib/library-qc.ts).
 *
 * GET  → what has been found so far, and whether this host can analyse at all
 * POST → check the next batch of files; the client repeats until remaining is 0
 *
 * Available to crew as well as the owner: it only reads files and records
 * findings, and a DJ is exactly the person who notices the library sounds wrong.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const [summary, available] = await Promise.all([qcSummary(access.st.id), qcAvailable()]);
  return Response.json({ summary, available }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;

  let limit = 8;
  try {
    const body = (await req.json()) as { limit?: unknown };
    const n = Math.round(Number(body?.limit));
    if (Number.isFinite(n)) limit = Math.min(25, Math.max(1, n));
  } catch {
    /* an empty body uses the default batch */
  }

  try {
    const result = await scanBatch(access.st.id, limit);
    const summary = await qcSummary(access.st.id);
    return Response.json({ ok: true, ...result, summary });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
