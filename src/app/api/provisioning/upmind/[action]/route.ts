import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import {
  UPMIND_FUNCTIONS,
  errorCode,
  parseProvisioningRequest,
  upmindBodyToRequest,
  upmindEnvelope,
  upmindFunctionToAction,
  type UpmindFunction,
} from "@/lib/provisioning-shared";
import { provisioningConfig, provisioningKeyAccepted, runProvisioningAction } from "@/lib/provisioning";

/**
 * The Upmind bridge.
 *
 * Upmind has no customer-installable PHP provisioning provider: its built-in
 * **Generic API** integration is what a host configures, and it POSTs JSON to
 * `<base url>/<function>` — `/create`, `/getInfo`, `/suspend`, `/unsuspend`,
 * `/terminate`, `/changePackage` — then reads a `{success, message, data}`
 * response whose `data` it treats as ServiceInfo. That is exactly this route.
 *
 * Configure it in Upmind with:
 *   Base URL            https://<your-panel>/api/provisioning/upmind
 *   Authorization       Bearer <provisioning key>
 *
 * Upmind identifies an existing service by the `service_id` this route returns
 * from `create` (carried in `data.service_id`), so a customer never gets a
 * second station from a retried call.
 *
 * Responses are HTTP 200 with `success:false` on a refusal: the provider reads
 * the flag, and a 4xx/5xx would be reported as a transport failure with no
 * explanation of what actually went wrong.
 */
export const dynamic = "force-dynamic";

function presentedKey(req: NextRequest): string {
  const auth = req.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const header = req.headers.get("x-provisioning-key");
  if (header) return header.trim();
  return (new URL(req.url).searchParams.get("key") || "").trim();
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const fn = action as UpmindFunction;
  if (!(UPMIND_FUNCTIONS as readonly string[]).includes(fn)) {
    return Response.json({
      success: false,
      message: `Unknown function "${action}". Upmind calls: ${UPMIND_FUNCTIONS.join(", ")}.`,
      data: {},
    });
  }

  const config = await provisioningConfig();
  if (!config.configured) {
    return Response.json(upmindEnvelope(errorCode("not_configured")));
  }
  if (!config.enabled) {
    return Response.json(upmindEnvelope(errorCode("disabled")));
  }
  if (!(await provisioningKeyAccepted(presentedKey(req)))) {
    return Response.json(upmindEnvelope(errorCode("unauthorized")));
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = (await req.json()) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // An empty body is legitimate for /getInfo on some Blueprint setups; the
    // missing service_id is reported below instead of as a JSON error.
    body = {};
  }

  const mapped = upmindBodyToRequest(fn, body);
  // Upmind's create may not carry an id of ours; mint one so the service has a
  // stable `service_id` to be addressed by from then on.
  if (fn === "create" && !mapped.externalId) mapped.externalId = `upmind-${randomUUID()}`;

  const parsed = parseProvisioningRequest(mapped);
  if (!parsed.ok) {
    return Response.json(upmindEnvelope(errorCode(parsed.code, parsed.message)));
  }

  const result = await runProvisioningAction(parsed.request, req.headers.get("host"));
  if (!result.ok) return Response.json(upmindEnvelope(result));

  // `customFunction` is not a provisioning action; keep the bridge honest.
  if (fn === "customFunction") {
    return Response.json({
      success: false,
      message: "This provider exposes only create, getInfo, suspend, unsuspend, terminate and changePackage.",
      data: {},
    });
  }

  const extra = result.action === "sso" && result.sso ? { login_url: result.sso.url } : undefined;
  return Response.json(
    upmindEnvelope({
      ok: true,
      service: result.service,
      message: result.message,
      extra:
        typeof result.usage !== "undefined"
          ? { ...(extra ?? {}), usage: result.usage }
          : extra,
    })
  );
}

/** GET: same acknowledgement as the native endpoint, for a quick browser check. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const native = upmindFunctionToAction(action);
  return Response.json({
    service: "letsstreamit-provisioning-upmind",
    upmindFunction: action,
    nativeAction: native,
    note: "POST JSON to this path with Authorization: Bearer <provisioning key>.",
  });
}
