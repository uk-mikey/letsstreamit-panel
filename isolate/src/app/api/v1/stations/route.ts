import { NextRequest } from "next/server";
import { getApiBaseUrl, resolveApiKey, stationsForKey } from "@/lib/apikeys";
import { apiUrl, resolveApiBaseUrl } from "@/lib/api-console-shared";
import { panelOrigin } from "@/lib/panel-origin";

/**
 * `GET /api/v1/stations` — every station this key may read.
 *
 * The detail route takes an id, and until now the only way to learn one was to
 * read it out of the panel's own URL. That is fine for a person and useless for
 * a script, so this is the entry point: one call gives the ids, and each row
 * carries the URL of its own detail document, built from the account's own API
 * base URL.
 *
 * Deliberately cheap — it reads the database and never touches an engine. Live
 * now-playing is a per-station call (`GET /api/v1/stations/<id>`), so a station
 * whose engine is wedged cannot make the list hang.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const principal = await resolveApiKey(req.headers, url);
  if (!principal) {
    return Response.json(
      { error: "An API key is required: Authorization: Bearer lsi_…" },
      { status: 401 }
    );
  }

  const rows = await stationsForKey(principal);
  const base = resolveApiBaseUrl(
    await getApiBaseUrl(principal.userId),
    panelOrigin(req.headers.get("host"))
  );

  return Response.json({
    count: rows.length,
    baseUrl: base,
    stations: rows.map((st) => ({
      id: st.id,
      name: st.name,
      slug: st.slug,
      kind: st.kind,
      engine: st.engine,
      status: st.status,
      bitrate: st.bitrate,
      maxListeners: st.maxListeners,
      urls: {
        page: `/s/${st.slug || st.id}`,
        api: apiUrl(base, `/stations/${st.id}`),
        history: apiUrl(base, `/stations/${st.id}?view=history`),
        stats: apiUrl(base, `/stations/${st.id}?view=stats`),
      },
    })),
  });
}
