import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  PANEL_MODULES,
  PROVISIONING_ACTIONS,
  ACTION_SUMMARY,
  parsePackages,
  provisioningKeyHint,
} from "@/lib/provisioning-shared";
import {
  clearProvisioningKey,
  generateProvisioningKey,
  listProvisionedServices,
  listProvisioningEvents,
  provisioningConfig,
  provisioningPackages,
  resetProvisioningSettings,
  saveProvisioningKey,
  saveProvisioningPackages,
  setProvisioningEnabled,
} from "@/lib/provisioning";

/**
 * Admin → Server settings → Provisioning.
 *
 * The whole feature in one place: the key the billing platforms authenticate
 * with, the on/off switch, the plan catalogue they can sell, every service they
 * manage, and the audit trail. The key *is* shown here — an operator has to
 * paste it into WHMCS and five other panels, and a value nobody can read is a
 * value somebody works around by writing it on a sticky note — but the response
 * is `no-store` so it never lands in a cache.
 */
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

async function snapshot() {
  const config = await provisioningConfig();
  const [packages, services, events] = await Promise.all([
    provisioningPackages(),
    listProvisionedServices(50).catch(() => []),
    listProvisioningEvents(30).catch(() => []),
  ]);
  return {
    configured: config.configured,
    enabled: config.enabled,
    envLocked: config.envLocked,
    source: config.source,
    // An environment key is never echoed back — the panel does not hold it.
    key: config.key,
    services,
    events,
    packages,
    actions: PROVISIONING_ACTIONS.map((a) => ({ action: a, summary: ACTION_SUMMARY[a] })),
    modules: PANEL_MODULES,
  };
}

export async function GET() {
  const guard = await requireAdmin();
  if (guard instanceof Response) return guard;
  return Response.json(await snapshot(), { headers: { "cache-control": "no-store" } });
}

type Body = { action?: string; key?: string; packages?: unknown };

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
    let message = "";
    switch (body.action) {
      case "regenerate": {
        if ((process.env.PROVISIONING_API_KEY || "").trim()) {
          return Response.json(
            {
              error:
                "The key in force comes from a PROVISIONING_API_KEY variable set in this server's own environment — unset it there to generate the key from this panel.",
            },
            { status: 400 }
          );
        }
        const key = generateProvisioningKey();
        await saveProvisioningKey(key);
        message = "New key generated. Paste it into your billing panels — the old key stopped working.";
        break;
      }

      case "save-key": {
        const key = (body.key || "").trim();
        if (key.length < 12) {
          return Response.json({ error: "That key looks too short to be usable." }, { status: 400 });
        }
        const hint = provisioningKeyHint(key);
        await saveProvisioningKey(key);
        message = hint
          ? `Key saved. Note: ${hint}`
          : "Key saved. Billing panels using the previous key will now be refused.";
        break;
      }

      case "clear": {
        await clearProvisioningKey();
        message = "Key removed — the provisioning API refuses every request until a new one is set.";
        break;
      }

      case "enable": {
        await setProvisioningEnabled(true);
        message = "Provisioning is on.";
        break;
      }

      case "disable": {
        await setProvisioningEnabled(false);
        message =
          "Provisioning is off. Existing services keep running; billing panels get a clear refusal.";
        break;
      }

      case "save-packages": {
        const list = parsePackages(body.packages);
        await saveProvisioningPackages(list);
        message = `Plan catalogue saved (${list.length} plan${list.length === 1 ? "" : "s"}).`;
        break;
      }

      case "reset": {
        await resetProvisioningSettings();
        message = "Provisioning settings cleared (key, switch and plan catalogue).";
        break;
      }

      default:
        return Response.json(
          { error: "Unknown action. Use regenerate, save-key, clear, enable, disable, save-packages or reset." },
          { status: 400 }
        );
    }

    return Response.json({ ...(await snapshot()), ok: true, message });
  } catch (err) {
    console.error("[provisioning] admin action failed:", err);
    return Response.json({ error: "That change could not be saved." }, { status: 500 });
  }
}
