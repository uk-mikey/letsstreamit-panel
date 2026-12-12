import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { getAiSettings, listAiCredentials, saveAiSettings } from "@/lib/ai-assistant";
import { parseAiProviders } from "@/lib/ai-shared";

/**
 * Admin → AI: the panel switch, the provider allow-list and every account that
 * has added a key. The key itself is never in this response — the mask and the
 * model are enough for oversight.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function adminOnly() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Administrators only." }, { status: 403 });
  return user;
}

export async function GET() {
  const user = await adminOnly();
  if (isResponse(user)) return user;
  const [settings, credentials] = await Promise.all([getAiSettings(), listAiCredentials()]);
  return Response.json({
    enabled: settings.enabled,
    providers: settings.providers,
    credentials,
  });
}

export async function PUT(req: NextRequest) {
  const user = await adminOnly();
  if (isResponse(user)) return user;

  let body: { enabled?: unknown; providers?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  await saveAiSettings({
    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    providers: body.providers === undefined ? undefined : parseAiProviders(body.providers),
  });
  const settings = await getAiSettings();
  return Response.json({ ok: true, enabled: settings.enabled, providers: settings.providers });
}
