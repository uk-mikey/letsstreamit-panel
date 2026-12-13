import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  PanelLicenseError,
  deactivatePanelLicense,
  refreshPanelLicense,
  savePanelLicense,
} from "@/lib/panel-license";
import { LicenseInputError, saveLicenseServerSettings } from "@/lib/license-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Set, replace, re-check or release the panel licence. Every action requires a
 * signed-in administrator, including the first key, so the licence cannot be
 * changed by a public visitor. The licence server is hardcoded in
 * `src/lib/panel-license.ts`; nothing here accepts a URL.
 *
 * Attempts are capped per client so an authenticated but careless caller cannot
 * hammer the licence server.
 */

const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 20;
const attempts = new Map<string, { count: number; resetAt: number }>();

function clientKey(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  return (
    forwarded.split(",")[0].trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

function tooManyAttempts(key: string): boolean {
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + ATTEMPT_WINDOW_MS });
    return false;
  }
  current.count += 1;
  return current.count > MAX_ATTEMPTS;
}

function noStore(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest) {
  if (tooManyAttempts(clientKey(req))) {
    return noStore(
      { error: "Too many attempts. Wait a few minutes and try again." },
      429
    );
  }

  const user = await requireUserApi();
  if (isResponse(user)) {
    return noStore({ error: "Sign in as an administrator to set the licence." }, 401);
  }
  if (user.role !== "admin") {
    return noStore({ error: "Only an administrator can set the licence." }, 403);
  }

  let body: { key?: unknown; action?: unknown; writeToken?: unknown };
  try {
    body = (await req.json()) as { key?: unknown; action?: unknown; writeToken?: unknown };
  } catch {
    return noStore({ error: "Invalid JSON body." }, 400);
  }

  try {
    if (body.action === "deactivate") {
      await deactivatePanelLicense();
      return noStore({ ok: true, active: false });
    }

    const info =
      body.action === "refresh"
        ? await refreshPanelLicense()
        : await savePanelLicense(typeof body.key === "string" ? body.key : "");

    // Save the optional write token only after the key worked, so a bad token
    // can never stop the panel from unlocking.
    let warning: string | undefined;
    const writeToken =
      body.action !== "refresh" && typeof body.writeToken === "string"
        ? body.writeToken.trim()
        : "";
    if (writeToken) {
      try {
        await saveLicenseServerSettings({ token: writeToken });
      } catch (err) {
        if (!(err instanceof LicenseInputError)) throw err;
        warning = `The panel is unlocked, but the write token was not saved: ${err.message}`;
      }
    }

    return noStore({ ok: true, active: true, info, warning });
  } catch (err) {
    if (err instanceof PanelLicenseError) {
      const gateway = err.code === "unreachable" || err.code === "unverified";
      return noStore({ error: err.message }, gateway ? 502 : 400);
    }
    if (err instanceof LicenseInputError) {
      return noStore({ error: err.message }, 400);
    }
    console.error("[panel/license] check failed:", err);
    return noStore({ error: "The licence check failed. Try again." }, 500);
  }
}
