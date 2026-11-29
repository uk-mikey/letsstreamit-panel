import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { readJsonBody } from "@/lib/request-body";
import { importLibrary } from "@/lib/library-import";
import { refreshRotationFor } from "@/lib/rotation";

/**
 * Bulk library import (src/lib/library-import.ts): an M3U or CSV/txt of paths
 * that already exist under this station's media directory — a library copied in
 * over FTP, or exported from another panel.
 *
 * `dryRun: true` reports what would be indexed and what is missing without
 * writing. The real import refreshes the rotation queue afterwards, exactly like
 * an upload, so imported tracks can play at the next tick rather than whenever
 * the window happens to be rebuilt.
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;

  const read = await readJsonBody<{ text?: string; dryRun?: boolean }>(req);
  if (!read.ok) return read.response;
  const text = typeof read.body.text === "string" ? read.body.text : "";
  if (!text.trim()) return Response.json({ error: "Paste an M3U, or one file path per line." }, { status: 400 });
  // 2 MB of text is far more than 5,000 paths need and keeps the body bounded.
  if (text.length > 2_000_000) return Response.json({ error: "That list is too large." }, { status: 413 });

  const report = await importLibrary(id, { text, dryRun: read.body.dryRun === true });
  if ("error" in report) return Response.json(report, { status: 400 });
  if (!report.dryRun && report.imported.length > 0) {
    await refreshRotationFor(id);
  }
  return Response.json(report, { status: report.dryRun ? 200 : 201 });
}
