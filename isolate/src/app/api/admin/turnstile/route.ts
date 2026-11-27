import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  clearTurnstileKeys,
  saveTurnstileKeys,
  testTurnstileKeys,
  turnstileConfig,
} from "@/lib/turnstile";
import { keyShapeHint, validKeyReason, type KeyTestVerdict } from "@/lib/turnstile-shared";

/**
 * Admin → Server settings → Turnstile.
 *
 * The secret is never sent back to the browser — the panel is told whether one
 * is set, never what it is. `source` says where each half came from, so an
 * operator editing a field that an environment variable overrides is told that,
 * rather than watching a save appear to do nothing.
 *
 * `test` is the useful one: it probes the *effective* secret with Cloudflare's
 * documented dummy token, and a refusal of that token proves the secret was
 * accepted. See keyTestVerdict in src/lib/turnstile-shared.ts.
 */
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

type Status = {
  siteKey: string;
  secretSet: boolean;
  enabled: boolean;
  configured: boolean;
  halfConfigured: boolean;
  envLocked: boolean;
  source: { siteKey: string; secretKey: string };
};

async function status(): Promise<Status> {
  const config = await turnstileConfig();
  return {
    // The site key is public (it is rendered into the page), so the panel can
    // show it back. The secret never leaves the server.
    siteKey: config.siteKey,
    secretSet: config.secretKey !== "",
    enabled: config.enabled,
    configured: config.configured,
    halfConfigured: config.halfConfigured,
    envLocked: config.envLocked,
    source: config.source,
  };
}

export async function GET() {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;
  return Response.json(await status());
}

type Body = { action?: string; siteKey?: string; secretKey?: string };

export async function POST(req: NextRequest) {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    switch (body.action) {
      case "save": {
        const siteKey = (body.siteKey || "").trim();
        const secretKey = (body.secretKey || "").trim();
        if (!siteKey && !secretKey) {
          return Response.json(
            { error: "Enter the site key, the secret key, or both." },
            { status: 400 }
          );
        }

        // Structural checks only — see validTurnstileKey for why the format is
        // not second-guessed. A shape that looks wrong is a warning, not a
        // rejection: it is the operator's key, and Cloudflare is the authority.
        const problem =
          (siteKey ? validKeyReason(siteKey, "site") : null) ||
          (secretKey ? validKeyReason(secretKey, "secret") : null);
        if (problem) return Response.json({ error: problem }, { status: 400 });

        const warnings = [keyShapeHint(siteKey), keyShapeHint(secretKey)].filter(
          (w): w is string => w !== null
        );

        await saveTurnstileKeys({ siteKey, secretKey });
        const fresh = await status();
        return Response.json({
          ...fresh,
          ok: true,
          warnings,
          message: fresh.configured
            ? "Turnstile keys saved — the check is now enforced on sign-in and sign-up."
            : "Saved. Turnstile stays off until both a site key and a secret key are set.",
        });
      }

      case "clear": {
        await clearTurnstileKeys();
        const fresh = await status();
        return Response.json({
          ...fresh,
          ok: true,
          message: fresh.enabled
            ? "Saved keys removed — the environment variables are still in force."
            : "Turnstile is off again: no widget is rendered and no token is required.",
        });
      }

      case "test": {
        const verdict: KeyTestVerdict = await testTurnstileKeys();
        return Response.json({ ...(await status()), ...verdict, action: "test" });
      }

      default:
        return Response.json({ error: "Unknown action. Use save, clear or test." }, { status: 400 });
    }
  } catch (err) {
    console.error("[turnstile] admin action failed:", err);
    return Response.json({ error: "That change could not be saved." }, { status: 500 });
  }
}
