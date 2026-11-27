import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { getApiBaseUrl, setApiBaseUrl } from "@/lib/apikeys";
import { normalizeApiBaseUrl, resolveApiBaseUrl } from "@/lib/api-console-shared";
import { panelOrigin } from "@/lib/panel-origin";

/**
 * The account's custom API URL.
 *
 *   GET — the stored value ("" when the account has never set one) and the two
 *         URLs the console shows: the resolved one and the panel's own default.
 *   PUT — save one, or clear it with an empty `url`.
 *
 * Per account rather than per install, because the address that works depends
 * on where the caller's code runs: a panel reached at `radio.example.com`
 * through a reverse proxy may believe its own origin is an internal host, and an
 * install under a sub-path (`https://host/radio`) has a prefix the panel cannot
 * guess. Nothing here can *prove* the address works — that is what the test
 * calls on the console are for — so the rules are the ones a stored value must
 * satisfy to be usable at all, and the sentence explaining a refusal is what the
 * form shows.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const origin = panelOrigin(req.headers.get("host"));
  const custom = await getApiBaseUrl(user.id);
  return Response.json({
    customBaseUrl: custom,
    baseUrl: resolveApiBaseUrl(custom, origin),
    defaultBaseUrl: resolveApiBaseUrl("", origin),
  });
}

export async function PUT(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: { url?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const raw = String(body.url ?? "").trim();
  // Clearing is a real action (fall back to the panel's own address), so an
  // empty string is accepted here and only here — a blank value can never be
  // stored as "set to something".
  let value = "";
  if (raw !== "") {
    const normalized = normalizeApiBaseUrl(raw);
    if (!normalized.ok) return Response.json({ error: normalized.error }, { status: 400 });
    value = normalized.value;
  }

  await setApiBaseUrl(user.id, value);
  const origin = panelOrigin(req.headers.get("host"));
  return Response.json({
    ok: true,
    customBaseUrl: value,
    baseUrl: resolveApiBaseUrl(value, origin),
    defaultBaseUrl: resolveApiBaseUrl("", origin),
  });
}
