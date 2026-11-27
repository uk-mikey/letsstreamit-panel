import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { createApiKey, getApiBaseUrl, listApiKeys, ownedStations } from "@/lib/apikeys";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import {
  API_KEY_PREFIX,
  API_SCOPES,
  maskedApiKey,
  parseScopes,
  resolveApiBaseUrl,
  scopesLabel,
} from "@/lib/api-console-shared";
import { panelOrigin } from "@/lib/panel-origin";

/**
 * The account's own API keys (`/dashboard/api`).
 *
 *   GET  — what this account holds, plus what the console needs to render a
 *          snippet: the stations a key can be scoped to and the resolved base
 *          URL. Nothing here is secret: a stored key is a hash, and the response
 *          carries only its mask.
 *   POST — mint one. The plaintext key is in the response and nowhere else, ever
 *          — that is the whole reason this is a fetch from a client component
 *          instead of the server action that used to silently discard it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A stored key as the console and this API describe it. */
function keyView(row: {
  id: string;
  name: string;
  prefix: string;
  stationId: string | null;
  stationName: string | null;
  scopes: string;
  lastUsedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    name: row.name,
    masked: maskedApiKey(row.prefix),
    scopes: parseScopes(row.scopes),
    scopesLabel: scopesLabel(row.scopes),
    stationId: row.stationId,
    stationName: row.stationName ?? null,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
  };
}

export async function GET(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  const [keys, owned, custom] = await Promise.all([
    listApiKeys(user.id),
    ownedStations(user.id),
    getApiBaseUrl(user.id),
  ]);
  const origin = panelOrigin(req.headers.get("host"));
  return Response.json({
    keys: keys.map(keyView),
    scopes: API_SCOPES,
    stations: owned.map((st) => ({ id: st.id, name: st.name })),
    keyPrefix: API_KEY_PREFIX,
    customBaseUrl: custom,
    baseUrl: resolveApiBaseUrl(custom, origin),
    defaultBaseUrl: resolveApiBaseUrl("", origin),
  });
}

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: { name?: string; scope?: string; stationId?: string; scopes?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // A station-scoped key has to name a station this account actually owns: the
  // key's whole meaning is "only this one", and a key pointed at somebody
  // else's station would be refused by the read routes anyway.
  let stationId: string | null = null;
  if (body.scope === "station") {
    const wanted = String(body.stationId || "");
    if (!wanted) return Response.json({ error: "Pick which station the key is for." }, { status: 400 });
    const rows = await db()
      .select({ id: stations.id })
      .from(stations)
      .where(and(eq(stations.id, wanted), eq(stations.userId, user.id)))
      .limit(1);
    if (!rows[0]) return Response.json({ error: "That station is not on this account." }, { status: 404 });
    stationId = rows[0].id;
  }

  const created = await createApiKey({
    userId: user.id,
    stationId,
    name: String(body.name || ""),
    scopes: body.scopes,
  });
  if ("error" in created) return Response.json({ error: created.error }, { status: 400 });

  return Response.json(
    {
      ok: true,
      key: created.key,
      masked: maskedApiKey(created.prefix),
      scopes: created.scopes,
      scopesLabel: scopesLabel(created.scopes),
      stationId,
    },
    { status: 201 }
  );
}
