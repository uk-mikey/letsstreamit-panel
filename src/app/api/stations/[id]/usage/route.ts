import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { USAGE_WINDOW_DAYS, usageCsv, usageRows, usageTotals } from "@/lib/usage";

export const dynamic = "force-dynamic";

/**
 * GET /api/stations/<id>/usage            → 30 days of listener-hours and transfer
 * GET /api/stations/<id>/usage?format=csv → the same rows as a file
 *
 * Owner/admin only (`owner: true`): the numbers are the station's capacity and
 * its share of the host's bandwidth, which is the operator's business rather
 * than a listener's. A DJ crew member sees the stream, not the uplink bill.
 *
 * Nothing here is computed on read — the rows are the daily totals the scheduler
 * accumulates (src/lib/usage.ts), so this endpoint is a range scan and the CSV is
 * the same arithmetic the card shows.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;

  const rows = await usageRows(access.st.id, USAGE_WINDOW_DAYS);

  if (req.nextUrl.searchParams.get("format") === "csv") {
    // A slug is operator-controlled, but a Content-Disposition header is not the
    // place to find out: anything that is not a safe file-name character is
    // dropped, and the station id stands in when nothing is left.
    const name =
      (access.st.slug || "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 60) ||
      access.st.id.slice(0, 8);
    return new Response(usageCsv(rows), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="usage-${name}.csv"`,
        "cache-control": "no-store",
      },
    });
  }

  return Response.json(
    { days: USAGE_WINDOW_DAYS, rows, totals: usageTotals(rows) },
    { headers: { "cache-control": "no-store" } }
  );
}
