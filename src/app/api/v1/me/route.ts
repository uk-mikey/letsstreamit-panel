import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { resolveApiKey } from "@/lib/apikeys";
import {
  apiUrl,
  maskedApiKey,
  resolveApiBaseUrl,
  scopesLabel,
} from "@/lib/api-console-shared";
import { panelOrigin } from "@/lib/panel-origin";

/**
 * `GET /api/v1/me` — the key looking at itself.
 *
 * This is the call a customer makes when something does not work, so it answers
 * the questions they would otherwise ask support: which account is this key on,
 * what may it do, and what base URL does this panel think it is reachable on.
 *
 * The account's email is returned on purpose — the key already acts as that
 * account, and a wrong answer here ("this key is not mine") is the fastest way
 * to notice a key pasted into the wrong project. The key's own secret is never
 * echoed: only the masked prefix, which is also what the console lists.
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

  const rows = await db()
    .select({ email: users.email, name: users.name, apiBaseUrl: users.apiBaseUrl })
    .from(users)
    .where(eq(users.id, principal.userId))
    .limit(1);
  const account = rows[0];
  // A key whose account was deleted is refused rather than reported as an
  // anonymous one: `api_keys.user_id` cascades, so this is a race, not a state.
  if (!account) {
    return Response.json({ error: "The account behind this key no longer exists." }, { status: 401 });
  }

  const base = resolveApiBaseUrl(account.apiBaseUrl, panelOrigin(req.headers.get("host")));
  return Response.json({
    ok: true,
    account: { email: account.email, name: account.name },
    key: {
      name: principal.name,
      prefix: maskedApiKey(principal.prefix),
      scopes: [...principal.scopes],
      scopesLabel: scopesLabel([...principal.scopes]),
      stationId: principal.stationId,
    },
    baseUrl: base,
    links: {
      stations: apiUrl(base, "/stations"),
      documentation: `${panelOrigin(req.headers.get("host"))}/dashboard/api`,
    },
  });
}
