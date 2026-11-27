import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { isPrivateAddress } from "@/lib/net-guard";
import {
  cloudflareConfigured,
  cloudflareProxySnapshot,
  cloudflareZone,
  createDnsRecord,
  listDnsRecords,
  setRecordProxied,
  setZoneSslMode,
  type CloudflareProxySnapshot,
} from "@/lib/cloudflare";
import {
  cloudflareErrorMessage,
  isIpLiteral,
  normalizeHost,
  pickRecord,
  recordNameFor,
  sslModeProxiesSafely,
  validSslMode,
} from "@/lib/cloudflare-shared";

/**
 * Admin → Server settings → Cloudflare.
 *
 * The panel's own hostname is the subject: the panel knows which hostname it is
 * being served on, so it can point at the exact record that carries it instead
 * of asking the operator to find it in the dashboard. `GET` reports the zone,
 * that record and the zone's SSL mode; `POST` is the three changes worth having
 * in the panel — create the record, turn the orange cloud on or off, and pick
 * the SSL mode.
 *
 * Deleting a record is deliberately absent: taking a name out of DNS is not
 * something an operator should be able to do from a panel whose own URL may
 * depend on it, and the dashboard does it properly.
 *
 * Every mutation answers with the *fresh* snapshot, so the UI never has to
 * guess what the change it just made did.
 */
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

/** The hostname the admin is actually using, and the server's own address. */
async function context(req: NextRequest) {
  const raw = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const host = normalizeHost(raw);
  const originIp = (await getSetting("public_ip")).trim() || null;
  return { host, originIp };
}

async function snapshot(req: NextRequest): Promise<CloudflareProxySnapshot> {
  const { host, originIp } = await context(req);
  return cloudflareProxySnapshot({ host, originIp });
}

export async function GET(req: NextRequest) {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;
  try {
    return Response.json(await snapshot(req));
  } catch (err) {
    console.error("[cloudflare] snapshot failed:", err);
    return Response.json(
      { error: cloudflareErrorMessage("network") },
      { status: 502 }
    );
  }
}

type ActionBody = {
  action?: string;
  ip?: string;
  proxied?: boolean;
  mode?: string;
};

function fail(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;

  let body: ActionBody;
  try {
    body = (await req.json()) as ActionBody;
  } catch {
    return fail("Invalid JSON body.");
  }

  if (!cloudflareConfigured()) {
    return fail(cloudflareErrorMessage("not_configured"), 503);
  }

  const { host, originIp } = await context(req);

  try {
    switch (body.action) {
      case "refresh": {
        // The 60s zone cache is good for page loads and wrong for a button
        // whose whole purpose is "show me the truth now".
        return Response.json(await snapshot(req));
      }

      case "create": {
        if (!host) return fail("This panel has no hostname to create a record for.");
        if (isIpLiteral(host)) {
          return fail(
            "Open the panel on its domain name (not its IP address) to manage the Cloudflare proxy."
          );
        }
        const ip = (body.ip || originIp || "").trim();
        if (!isIpLiteral(ip)) {
          return fail("Enter the public IPv4 or IPv6 address of this server.");
        }
        // The proxy is Cloudflare's public edge, so pointing it at a private
        // address would only ever produce a broken record.
        if (isPrivateAddress(ip)) {
          return fail(
            `“${ip}” is a private address, so Cloudflare could not reach it. Use this server's public address.`
          );
        }

        const zone = await cloudflareZone();
        if (!zone.ok || !zone.name) {
          return fail(cloudflareErrorMessage("api", zone.error), 502);
        }

        // Creating a second record for a name that is already served would
        // silently shadow it — the operator wants the toggle, and is told so.
        const existing = await listDnsRecords();
        if (existing.ok && pickRecord(existing.value, host)) {
          return fail(
            "That hostname already has a DNS record. Use the proxy switch on it instead of creating another."
          );
        }

        const created = await createDnsRecord({
          name: recordNameFor(host, zone.name),
          type: ip.includes(":") ? "AAAA" : "A",
          content: ip,
          proxied: true,
        });
        if (!created.ok) return fail(cloudflareErrorMessage(created.code, created.detail), 502);

        const fresh = await snapshot(req);
        return Response.json({ ...fresh, ok: true, message: `Proxied record created for ${host}.` });
      }

      case "set-proxy": {
        if (typeof body.proxied !== "boolean") {
          return fail("Send { proxied: true } or { proxied: false }.");
        }
        const records = await listDnsRecords();
        if (!records.ok) return fail(cloudflareErrorMessage(records.code, records.detail), 502);

        const record = pickRecord(records.value, host);
        if (!record) {
          return fail("No DNS record serves this hostname yet. Create one first.", 404);
        }
        if (!record.proxiable) {
          return fail(
            `Cloudflare cannot proxy a ${record.type} record, so there is nothing to switch for ${record.name}.`
          );
        }

        const updated = await setRecordProxied(record.id, body.proxied);
        if (!updated.ok) return fail(cloudflareErrorMessage(updated.code, updated.detail), 502);

        const fresh = await snapshot(req);
        // Turning the proxy ON under a mode that cannot carry an https origin is
        // allowed — the operator may be mid-reconfiguration — but it is said out
        // loud, because the symptom is a sign-in redirect loop, not an error.
        const warning =
          body.proxied && fresh.sslMode && !sslModeProxiesSafely(fresh.sslMode)
            ? `The proxy is on, but the zone's SSL mode is “${fresh.sslLabel}”. Set it to Full (strict) below or sign-in will loop.`
            : null;
        return Response.json({
          ...fresh,
          ok: true,
          message: body.proxied
            ? `Cloudflare is now proxying ${record.name}.`
            : `${record.name} is now DNS-only — Cloudflare passes traffic straight through.`,
          warning,
        });
      }

      case "set-ssl": {
        if (!validSslMode(body.mode)) {
          return fail("Choose one of: off, flexible, full, strict.");
        }
        const updated = await setZoneSslMode(body.mode);
        if (!updated.ok) return fail(cloudflareErrorMessage(updated.code, updated.detail), 502);

        const fresh = await snapshot(req);
        return Response.json({
          ...fresh,
          ok: true,
          message: `Zone SSL/TLS mode set to ${fresh.sslLabel}.`,
        });
      }

      default:
        return fail("Unknown action. Use refresh, create, set-proxy or set-ssl.");
    }
  } catch (err) {
    console.error("[cloudflare] action failed:", err);
    return Response.json({ error: cloudflareErrorMessage("network") }, { status: 502 });
  }
}
