import { NextRequest } from "next/server";
import {
  PROVISIONING_ACTIONS,
  errorCode,
  parseProvisioningRequest,
} from "@/lib/provisioning-shared";
import {
  PROVISIONING_DEFAULT_PACKAGE,
  provisioningConfig,
  provisioningKeyAccepted,
  runProvisioningAction,
} from "@/lib/provisioning";

/**
 * The provisioning API — one endpoint for every billing platform.
 *
 * WHMCS, Blesta, HostBill, Upmind, ClientExec and FOSSBilling all end up here
 * (the modules in `billing/` are thin clients of this route). It is a
 * server-to-server API, so the only credential is the provisioning key:
 *
 *   POST /api/provisioning
 *   Authorization: Bearer lsi_prov_…
 *   {"action":"create","panel":"whmcs","externalId":"1487","clientEmail":"…"}
 *
 * Every body field is normalised in src/lib/provisioning-shared.ts and every
 * action is performed in src/lib/provisioning.ts; this file is the HTTP edge:
 * authenticate, parse, dispatch, and turn a refusal into the right status code.
 *
 * The error vocabulary is stable and documented, because a billing module has
 * to decide what to do with a failure — `unauthorized` means "fix your key",
 * `not_found` means "this service is not on the panel", and `internal` means
 * "retry may help". Those distinctions are what stop a WHMCS cron from creating
 * duplicate stations on every run.
 */
export const dynamic = "force-dynamic";

/** The key may arrive as a bearer token, a header, or a query parameter. */
function presentedKey(req: NextRequest): string {
  const auth = req.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const header = req.headers.get("x-provisioning-key");
  if (header) return header.trim();
  return (new URL(req.url).searchParams.get("key") || "").trim();
}

/**
 * GET: the panel's own smoke test. It answers without a key and says nothing
 * that is not already public — an operator can open it in a browser to prove
 * the route exists before wiring up a billing panel.
 */
export async function GET() {
  const config = await provisioningConfig();
  return Response.json({
    service: "letsstreamit-provisioning",
    apiVersion: 1,
    endpoint: "/api/provisioning",
    configured: config.configured,
    enabled: config.enabled,
    defaultPackage: PROVISIONING_DEFAULT_PACKAGE,
    actions: PROVISIONING_ACTIONS,
  });
}

export async function POST(req: NextRequest) {
  const config = await provisioningConfig();
  if (!config.configured) {
    const err = errorCode("not_configured");
    return Response.json(err, { status: err.status });
  }
  if (!config.enabled) {
    const err = errorCode("disabled");
    return Response.json(err, { status: err.status });
  }
  if (!(await provisioningKeyAccepted(presentedKey(req)))) {
    // Deliberately vague: a caller that cannot authenticate learns nothing
    // about whether a key is configured, only that theirs is not accepted.
    const err = errorCode("unauthorized");
    return Response.json(err, { status: err.status });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    const err = errorCode("bad_request");
    return Response.json(err, { status: err.status });
  }

  const parsed = parseProvisioningRequest(raw);
  if (!parsed.ok) {
    const err = errorCode(parsed.code, parsed.message);
    return Response.json(err, { status: err.status });
  }

  const result = await runProvisioningAction(parsed.request, req.headers.get("host"));
  if (!result.ok) {
    const { status, ...body } = result;
    return Response.json(body, { status });
  }
  return Response.json(result);
}
