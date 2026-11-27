import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import {
  callinConfigured,
  callinProvider,
  parseCallin,
  recordCallin,
  verifyCallinToken,
} from "@/lib/callin";
import { capture } from "@/lib/analytics";
import { readTextBody, WEBHOOK_BODY_LIMIT } from "@/lib/request-body";
import { dispatchWebhooks } from "@/lib/webhooks";
import type { StationRow } from "@/lib/types";

/**
 * AI call-in webhook (feature 10).
 *
 * Point the voice provider's end-of-call webhook at
 *   POST /api/webhooks/callin?token=<CALLIN_WEBHOOK_TOKEN>&station=<station-id-or-slug>
 * and every finished call becomes a pending song request the DJ sees in the
 * Requests tab. The token is compared in constant time; the provider's payload
 * shape (Vapi, Retell or Bland) is normalised in src/lib/callin.ts.
 */
export const dynamic = "force-dynamic";

async function resolveStation(key: string | null) {
  if (key) {
    const byId = await db().select().from(stations).where(eq(stations.id, key)).limit(1);
    if (byId[0]) return byId[0];
    const bySlug = await db().select().from(stations).where(eq(stations.slug, key)).limit(1);
    if (bySlug[0]) return bySlug[0];
  }
  const first = await db().select().from(stations).limit(1);
  return first[0] ?? null;
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") || req.headers.get("x-callin-token");
  if (!callinConfigured()) {
    return Response.json(
      { error: "The call-in line is not configured — add its webhook token and a provider key in Admin → Integrations." },
      { status: 503 }
    );
  }
  if (!verifyCallinToken(token)) {
    return Response.json({ error: "Invalid call-in token." }, { status: 401 });
  }

  // The token is checked first, so this cap matters for a leaked token rather
  // than for anonymous traffic — but a transcript has no business being 64 MB.
  const raw = await readTextBody(req, WEBHOOK_BODY_LIMIT);
  if (!raw.ok) return raw.response;
  let payload: unknown;
  try {
    payload = JSON.parse(raw.body);
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  const st = await resolveStation(url.searchParams.get("station"));
  if (!st) return Response.json({ error: "No station to attach this call to." }, { status: 404 });

  const parsed = parseCallin(payload);
  if (parsed.transcript === "" && parsed.summary === "") {
    // Providers also post call-started / ringing events; acknowledge and ignore.
    return Response.json({ ok: true, ignored: true, reason: "No transcript in this event." });
  }

  const result = await recordCallin(st.id, parsed);
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });

  void capture("callin_received", parsed.from || "unknown", {
    stationId: st.id,
    provider: callinProvider(),
    durationSecs: parsed.durationSecs,
  });
  // DJs can watch for call-ins through the same webhooks as everything else.
  void dispatchWebhooks(st as unknown as StationRow, "track", `call-in from ${parsed.from || "a listener"}`);

  return Response.json({ ok: true, station: st.name, requestId: result.requestId });
}
