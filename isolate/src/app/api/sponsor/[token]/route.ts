import { NextRequest } from "next/server";
import { portalRange, resolveSponsorLink, sponsorPortalReport } from "@/lib/sponsor-portal";
import { toCsv } from "@/lib/reports";

export const dynamic = "force-dynamic";

const DAYS = new Set([7, 30, 90]);

/**
 * The sponsor report as CSV, for the spreadsheet the advertiser actually keeps.
 *
 * Same token, same authorization as the page — a link that has been revoked or
 * has expired downloads nothing.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const resolved = await resolveSponsorLink(token);
  if (!resolved) return Response.json({ error: "This report link is not valid." }, { status: 404 });

  const requested = Number(new URL(req.url).searchParams.get("days"));
  const days = DAYS.has(requested) ? requested : 30;
  const report = await sponsorPortalReport(resolved.station.id, resolved.link, portalRange(days));

  const csv = toCsv(
    ["Sponsor", "Station", "Period start", "Period end", "Spot", "Type", "Plays", "Last aired"],
    report.rows.map((row) => [
      resolved.link.sponsor,
      resolved.station.name,
      report.from.toISOString().slice(0, 10),
      report.to.toISOString().slice(0, 10),
      row.spot,
      row.kind,
      row.plays,
      row.lastPlayed ? new Date(row.lastPlayed).toISOString() : "",
    ])
  );
  const summary = toCsv(
    ["Summary"],
    [
      ["Total plays", String(report.totalPlays)],
      ["Average audience", String(report.averageListeners)],
      ["Estimated reach", String(report.reachEstimate)],
    ]
  );
  const name = `${resolved.link.sponsor}-${report.from.toISOString().slice(0, 10)}.csv`.replace(/[^\w.-]/g, "-");
  return new Response(`${summary}\r\n${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
