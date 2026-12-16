import { NextRequest } from "next/server";
import { randomBytes, randomInt } from "crypto";
import { createSession, passwordIssues, validEmail } from "@/lib/auth";
import type { PanelPortsReport } from "@/lib/panel-listener";
import type { FirewallOpenReport } from "@/lib/firewall";
import { normalizePanelPortChoice } from "@/lib/panel-ports";
import { getSettings, setSetting } from "@/lib/settings";
import { ensureAdmin, setupAvailable, setupState } from "@/lib/setup";
import { readTextBody } from "@/lib/request-body";
import { RateWindow } from "@/lib/rate-window";
import { clientIp } from "@/lib/turnstile";
import { normalizeHostname } from "@/lib/hostname";

/**
 * Setup is open only while no active admin exists, but while it is open it is a
 * public write that can mint an admin, so it gets a body cap and a per-source
 * budget rather than trusting the window to be short.
 */
const perCaller = new RateWindow(60_000, 10);

/** GET: first-run availability plus the admin-account checker (counts only). */
export async function GET() {
  try {
    const state = await setupState();
    // Which ports the panel should answer on, so the wizard opens on the choice
    // this install already has (`PANEL_PORTS` from install.sh, or a previous
    // run). A read, not a write: `getSettings` never inserts its defaults.
    const current = (await getSettings(["panel_ports"])).panel_ports;
    return Response.json({
      available: state.available,
      hasAdmin: state.hasAdmin,
      admins: state.admins,
      users: state.users,
      panelPorts: normalizePanelPortChoice(current),
      // Can this process bind a port below 1024 at all? The wizard asks before
      // anyone picks "80 and 3000": warning about the privilege on a panel that
      // runs as root (the installer's service does) teaches operators to skip
      // the warning, and it belongs only where it is true.
      privileged: (await import("@/lib/panel-listener")).canBindLowPorts(),
    });
  } catch (err) {
    console.error("[setup] availability check failed:", err);
    // Name the underlying cause so a self-hosted operator can act on it instead
    // of seeing an unexplained "could not check" dead end.
    const reason = err instanceof Error ? err.message : String(err);
    return Response.json(
      { error: `Could not check whether setup is still available: ${reason}` },
      { status: 503 }
    );
  }
}

/**
 * A strong password that always satisfies `passwordIssues`: guaranteed letters
 * ("lsi"), guaranteed digits (the numeric suffix), 20 characters total.
 */
function generatePassword(): string {
  return `lsi-${randomBytes(6).toString("hex")}${randomInt(1000, 9999)}`;
}

/** Walk the error chain for a Postgres unique-violation (concurrent setup). */
function isUniqueViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current; depth++) {
    const e = current as { code?: string; cause?: unknown };
    if (e.code === "23505") return true;
    current = e.cause;
  }
  return false;
}

/**
 * POST: auto-setup — one request runs migrations, creates the admin and
 * signs the caller in. Locked once an active admin exists; a missing admin
 * (fresh install or recovery) re-opens it — see setupState/ensureAdmin.
 *
 * The body is optional; every field has a default so an empty POST `{}` is a
 * complete install:     *   name     → "Admin"             (sign in with the username `Admin`)
 *   email    → ADMIN_EMAIL env, else admin@<panel-host>
 *   password → ADMIN_PASSWORD env, else a generated password, returned once
 *              in the response (`password`) so the UI can show it
 *
 * `panelPorts` (`3000` | `80+3000` | `80`, see src/lib/panel-ports.ts) is the
 * one host setting the wizard asks about, because no panel can discover that its
 * provider blocks port 3000: it is saved and applied here, and the outcome —
 * including the sentence explaining a port that would not bind — comes back in
 * the response as `panelPorts`.
 */
export async function POST(req: NextRequest) {
  try {
    if (!(await setupAvailable())) {
      return Response.json({ error: "Setup is already complete." }, { status: 403 });
    }
    if (!perCaller.hit(clientIp(req.headers) || "0.0.0.0")) {
      return Response.json({ error: "Too many setup attempts — try again in a minute." }, { status: 429 });
    }

    let body: {
      email?: string;
      password?: string;
      name?: string;
      domainName?: string;
      publicIp?: string;
      /** Which ports the panel answers on — see src/lib/panel-ports.ts. */
      panelPorts?: string;
      /** Outbound mail, so a scripted install can configure it up front. */
      smtpHost?: string;
      smtpPort?: number | string;
      smtpSecure?: boolean;
      smtpUser?: string;
      smtpPass?: string;
      emailFrom?: string;
    } = {};
    // Bounded, but an empty body still means "fully automatic setup".
    const raw = await readTextBody(req);
    if (!raw.ok) return raw.response;
    if (raw.body.trim() !== "") {
      try {
        body = JSON.parse(raw.body) as typeof body;
      } catch {
        return Response.json({ error: "Invalid JSON body." }, { status: 400 });
      }
    }

    const host = (req.headers.get("host") || "").split(":")[0].trim().toLowerCase();
    const hostIsDomain = host.includes(".") && !/^[\d.]+$/.test(host);
    const email =
      (body.email || process.env.ADMIN_EMAIL || "").trim().toLowerCase() ||
      (hostIsDomain ? `admin@${host}` : "admin@letsstreamit.local");
    const name = (body.name || "Admin").trim() || "Admin";
    const providedPassword = (body.password || process.env.ADMIN_PASSWORD || "").trim();
    const generatedPassword = providedPassword ? null : generatePassword();
    const password = providedPassword || generatedPassword || "";

    if (!validEmail(email)) {
      return Response.json({ error: "Enter a valid email." }, { status: 400 });
    }
    const requestedDomain = (body.domainName || "").trim();
    const normalizedDomain = requestedDomain ? normalizeHostname(requestedDomain) : null;
    if (requestedDomain && !normalizedDomain) {
      return Response.json({ error: "Enter a valid domain name." }, { status: 400 });
    }
    const issue = passwordIssues(password);
    if (issue) return Response.json({ error: issue }, { status: 400 });

    // Creates the admin — or promotes an existing account at this email and
    // revokes its sessions (setup re-opens whenever no active admin exists,
    // so the address may already belong to a regular user).
    const row = await ensureAdmin({ email, name, password });

    await createSession(
      {
        id: row.id,
        email: row.email,
        name: row.name,
        role: "admin",
        suspended: false,
        emailVerified: true,
      },
      req.headers.get("user-agent")
    );

    // Host settings the old wizard asked for, derived automatically now.
    // Best-effort: the account is what matters, so never fail setup over these.
    try {
      const domain = normalizedDomain || (hostIsDomain ? normalizeHostname(host) : null) || "";
      if (domain) await setSetting("domain_name", domain);
      const ip = (body.publicIp || "").trim();
      if (ip) await setSetting("public_ip", ip);

      // Outbound mail (Admin → Server settings → Email edits the same keys).
      // Only what was actually supplied is written, so an install that sets its
      // SMTP host in the environment is not given empty rows here.
      const smtpHost = (body.smtpHost || "").trim();
      if (smtpHost) {
        await setSetting("smtp_host", smtpHost);
        const portText = String(body.smtpPort ?? "").trim();
        const port = Number(portText);
        await setSetting(
          "smtp_port",
          Number.isFinite(port) && port > 0 && port <= 65535 ? String(port) : "587"
        );
        await setSetting("smtp_secure", body.smtpSecure ? "1" : "");
        await setSetting("smtp_user", (body.smtpUser || "").trim());
        if ((body.smtpPass || "").trim()) await setSetting("smtp_pass", (body.smtpPass || "").trim());
        if ((body.emailFrom || "").trim()) await setSetting("email_from", (body.emailFrom || "").trim());
      }
    } catch (err) {
      console.error("[setup] host settings not saved:", err);
    }

    // Which ports the panel answers on. Applied (not just stored) so a host that
    // blocks port 3000 is reachable on 80 the moment setup finishes, and so the
    // wizard can show the operator the outcome — including the sentence that
    // explains a port which could not be bound. With nothing in the body, the
    // choice this install already has (PANEL_PORTS from install.sh) is applied.
    let panelPorts: PanelPortsReport | null = null;
    try {
      const { applyPanelPorts, applySavedPanelPorts } = await import("@/lib/panel-listener");
      if (typeof body.panelPorts === "string" && body.panelPorts.trim()) {
        const choice = normalizePanelPortChoice(body.panelPorts);
        await setSetting("panel_ports", choice);
        panelPorts = await applyPanelPorts(choice);
      } else {
        panelPorts = await applySavedPanelPorts();
      }
    } catch (err) {
      console.error("[setup] panel ports not applied:", err);
    }

    // And the host firewall, for the same reason the ports were applied here and
    // not at the next boot: a wizard that finishes with "80 and 3000" on a host
    // whose ufw was only ever told about 3000 would bind port 80 and still be
    // unreachable from outside. Best-effort — the wizard's answer is the setup
    // itself, and a firewall that refuses a rule is reported, not fatal.
    let firewall: FirewallOpenReport | null = null;
    try {
      const { firewallAuto, openHostFirewall } = await import("@/lib/firewall");
      if (firewallAuto()) firewall = await openHostFirewall();
    } catch (err) {
      console.error("[setup] firewall rules failed:", err);
    }

    return Response.json({
      ok: true,
      email: row.email,
      name: row.name,
      panelPorts,
      ...(firewall ? { firewall } : {}),
      // Only a generated password is echoed back — anything the caller (or the
      // environment) supplied is already known to them.
      ...(generatedPassword ? { password: generatedPassword } : {}),
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // Two installs raced; the other one won.
      return Response.json({ error: "Setup is already complete." }, { status: 403 });
    }
    console.error("[setup] failed:", err);
    const reason = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Setup failed: ${reason}` }, { status: 500 });
  }
}
