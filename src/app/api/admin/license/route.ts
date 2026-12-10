import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  LicenseInputError,
  LicenseServerError,
  issueLicense,
  licenseServerStatus,
  saveLicenseServerSettings,
  suspendLicense,
  verifyLicenseToken,
} from "@/lib/license-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin → Server settings → Licence server, and the licence card on Admin →
 * System overview.
 *
 *   GET   the connection state (never the token)
 *   PATCH save the base URL, product id or write token
 *   POST  issue one licence for a customer, or suspend one by id
 *
 * The token lives only in this panel's own settings table, and every answer
 * below is built from the masked status — a response cannot echo what it was
 * never given.
 */

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

function failure(err: unknown): Response {
  if (err instanceof LicenseInputError) {
    return Response.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof LicenseServerError) {
    return Response.json(
      { error: err.message },
      { status: err.code === "not-configured" ? 503 : 502 }
    );
  }
  console.error("[admin/license] request failed:", err);
  return Response.json(
    { error: "The licence request failed. Check the server log for the cause." },
    { status: 500 }
  );
}

export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  try {
    return Response.json({ config: await licenseServerStatus() });
  } catch (err) {
    return failure(err);
  }
}

export async function PATCH(req: NextRequest) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;

  let body: {
    url?: unknown;
    productId?: unknown;
    token?: unknown;
    clearToken?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const config = await saveLicenseServerSettings(body);
    return Response.json({
      ok: true,
      config,
      message: config.tokenSet
        ? `Saved. Licences are issued from ${config.url}.`
        : "Saved. Add the licence server token before issuing a licence.",
    });
  } catch (err) {
    return failure(err);
  }
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    if (body.action === "issue") {
      const license = await issueLicense({
        customerName: body.customerName,
        customerEmail: body.customerEmail,
        durationDays: body.durationDays,
        maxActivations: body.maxActivations,
        tier: body.tier,
        sendEmail: body.sendEmail,
      });
      return Response.json({ ok: true, license });
    }

    if (body.action === "suspend") {
      const licenseId = await suspendLicense(body.licenseId);
      return Response.json({ ok: true, licenseId });
    }

    if (body.action === "verify") {
      // Read-only: one authenticated GET. No licence is created or changed.
      const verification = await verifyLicenseToken();
      return Response.json({ ok: true, verification });
    }

    return Response.json(
      { error: 'Unknown action. Use "issue", "suspend" or "verify".' },
      { status: 400 }
    );
  } catch (err) {
    return failure(err);
  }
}
