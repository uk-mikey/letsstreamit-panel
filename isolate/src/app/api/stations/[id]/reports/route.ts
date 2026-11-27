import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { isoDay, parseRange, playLog, sponsorReport, toCsv } from "@/lib/reports";
import { monthRange, rightsCsv, rightsFileName, rightsReport } from "@/lib/rights";

/**
 * Reports (features 11 & 15) — the station's play log (royalty/publisher
 * reporting) and sponsor plays, as JSON for the dashboard or CSV to download.
 * Owner or admin only.
 *
 * GET /api/stations/<id>/reports?kind=plays|sponsors|rights&format=csv&from=&to=
 *
 * `kind=rights` is the same play log with each title's ISRC tag and a calendar
 * month by default — the shape a royalty or publisher filing takes.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (user.role !== "admin" && user.id !== st.userId) {
    return Response.json({ error: "Only the station owner can read reports." }, { status: 403 });
  }

  const url = new URL(req.url);
  const requested = url.searchParams.get("kind");
  const kind = requested === "sponsors" ? "sponsors" : requested === "rights" ? "rights" : "plays";
  const format = url.searchParams.get("format");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  // Rights reporting defaults to the current calendar month, not "last 30 days".
  const range =
    kind === "rights" && !from && !to
      ? monthRange()
      : parseRange(from, to);

  if (kind === "rights") {
    const data = await rightsReport(st.id, range);
    if (format === "csv") {
      return csvResponse(rightsCsv({ name: st.name, slug: st.slug }, range, data), rightsFileName(st, range));
    }
    return Response.json({
      kind,
      from: isoDay(range.from),
      to: isoDay(range.to),
      rows: data,
      missingIsrc: data.filter((r) => !r.isrc).length,
    });
  }

  if (kind === "sponsors") {
    const data = await sponsorReport(st.id, range);
    if (format === "csv") {
      const csv = toCsv(
        ["Sponsor", "Kind", "Plays", "Configured interval (min)", "Last played"],
        data.map((r) => [
          r.sponsor,
          r.kind,
          r.plays,
          r.configuredInterval,
          r.lastPlayed ? new Date(r.lastPlayed).toISOString() : "",
        ])
      );
      return csvResponse(csv, `${st.slug || st.id}-sponsors-${isoDay(range.from)}.csv`);
    }
    return Response.json({ kind, from: isoDay(range.from), to: isoDay(range.to), rows: data });
  }

  const data = await playLog(st.id, range);
  if (format === "csv") {
    const csv = toCsv(
      ["Artist", "Title", "Plays", "First played", "Last played"],
      data.map((r) => [
        r.artist || "",
        r.title,
        r.plays,
        new Date(r.firstPlayed).toISOString(),
        new Date(r.lastPlayed).toISOString(),
      ])
    );
    return csvResponse(csv, `${st.slug || st.id}-plays-${isoDay(range.from)}.csv`);
  }
  return Response.json({ kind, from: isoDay(range.from), to: isoDay(range.to), rows: data });
}

function csvResponse(body: string, filename: string): Response {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^\w.-]/g, "")}"`,
      "Cache-Control": "no-store",
    },
  });
}
