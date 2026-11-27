#!/usr/bin/env tsx
/**
 * Checks for "applying" a certificate — `src/lib/web-services.ts`.
 *
 *   npx tsx scripts/verify-web-services.ts
 *
 * Issuing a certificate only writes files, and a running nginx keeps the one it
 * read at startup: that is the bug this feature fixes, and it is also the thing
 * that is easy to get wrong in the other direction — reloading the wrong thing,
 * or silently doing nothing on a host that has no reverse proxy.
 *
 * So the checks fall in three layers:
 *
 *   * **detection** is a pure function of the host, and is checked for shape
 *     (installed implies a binary, the active set is a subset);
 *   * **the reload** is actually run against this machine's own web server when
 *     the script is root, and nginx is then asked to serve a page again — a
 *     reload that "succeeded" while taking the site down is not a pass;
 *   * **the HTTP contract** drives `POST /api/admin/ssl` { action: "apply" } as a
 *     real admin, and proves a non-admin and a signed-out caller are refused.
 *   * **the certificate authority choice** is read back from the same endpoint
 *     and then exercised where it matters: issuing at a CA whose External
 *     Account Binding credentials are missing has to be refused *before* an
 *     order is placed, because Google's EAB key is consumed by the single
 *     registration it authorises. The refusal is checked against a locally
 *     running panel only — no request ever leaves this host.
 *
 * The live apply restarts the stations that are on air, so it is skipped when
 * anything is running — a test must not cut listeners on somebody's broadcast.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";
import { CERTIFICATE_AUTHORITIES, authorityDef, validCa } from "../src/lib/acme-shared";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { setSetting } from "../src/lib/settings";
import {
  activeWebServers,
  detectWebServers,
  onAirStations,
  reloadPlan,
  reloadWebServers,
  serviceStepsMessage,
  type ServiceStep,
} from "../src/lib/web-services";

const origin = process.env.PANEL_URL || "http://127.0.0.1:3000";
const proxyUrl = process.env.NGINX_URL || "http://127.0.0.1";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

async function httpStatus(url: string): Promise<number> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(5000) })).status;
  } catch {
    return 0;
  }
}

async function main() {
  const alive = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(5000) })
    .then((r) => r.ok)
    .catch(() => false);
  if (!alive) {
    console.error(`\nThe panel is not answering on ${origin} — start it, then run this again.`);
    process.exit(1);
  }

  await ensureMigrations();
  const pool = getPool();

  /* ------------------------------------------------------------ detection */

  section("Detection · what is on this host");

  const servers = detectWebServers();
  check("nginx, Caddy and Apache are all considered", servers.length === 3, servers.map((s) => s.id));
  check("an installed server has a resolved binary", servers.every((s) => !s.installed || !!s.binary), servers);
  check("a server that is not installed resolves no binary", servers.every((s) => s.installed || s.binary === null));
  check(
    "the active set only holds installed, not-stopped servers",
    activeWebServers().every((s) => s.installed && s.active !== false)
  );
  const nginx = servers.find((s) => s.id === "nginx");
  check("nginx is detected on this host", Boolean(nginx?.installed), nginx);
  check("and it is reporting a running state", nginx?.active === true, nginx);

  /* ---------------------------------------------------------- reload plan */

  section("Reload plan · every reload is tried before any restart");

  const plan = reloadPlan({ id: "nginx", unit: "nginx", binary: "/usr/sbin/nginx" }, true);
  const firstRestart = plan.findIndex((c) => c.restart === true);
  check("a restart is available as the last resort", firstRestart !== -1, plan.map((c) => c.note));
  check("the first attempt is the systemd reload", plan[0]?.bin === "systemctl" && plan[0]?.args[0] === "reload", plan[0]);
  check(
    "nothing is interrupted before every reload strategy has failed",
    firstRestart !== -1 && plan.slice(0, firstRestart).every((c) => c.restart !== true),
    plan.map((c) => c.note)
  );
  check(
    "nginx's own -s reload is in the reload phase",
    plan.slice(0, firstRestart === -1 ? plan.length : firstRestart).some((c) => c.args.includes("-s")),
    plan.map((c) => c.note)
  );
  check(
    "a host without systemd is never restarted",
    reloadPlan({ id: "nginx", unit: "nginx", binary: "/usr/sbin/nginx" }, false).every((c) => c.restart !== true),
    reloadPlan({ id: "nginx", unit: "nginx", binary: "/usr/sbin/nginx" }, false).map((c) => c.note)
  );
  check(
    "a server with no nginx-style signal still gets a service reload",
    reloadPlan({ id: "caddy", unit: "caddy", binary: null }, true).some((c) => c.bin === "service"),
    reloadPlan({ id: "caddy", unit: "caddy", binary: null }, true).map((c) => c.note)
  );

  /* --------------------------------------------------------------- reload */

  section("Reload · the reverse proxy is actually reloaded");

  check(
    "an all-ok summary says the certificate was applied",
    /applied/i.test(serviceStepsMessage([{ service: "nginx", ok: true, detail: "reloaded" }]))
  );
  check(
    "a failing summary names the service that did not reload",
    /nginx/.test(serviceStepsMessage([{ service: "nginx", ok: false, detail: "boom" }]))
  );

  const root = typeof process.getuid === "function" && process.getuid() === 0;
  if (!root) {
    console.log("  skip  the live reload (this script is not running as root)");
  } else {
    const before = await httpStatus(`${proxyUrl}/api/health`);
    const steps = reloadWebServers();
    const nginxStep = steps.find((s) => s.service === "nginx");
    check("a reload is reported for nginx", Boolean(nginxStep), steps);
    check("and it succeeded", nginxStep?.ok === true, nginxStep);
    if (nginxStep?.ok) {
      const after = await httpStatus(`${proxyUrl}/api/health`);
      check("nginx still serves the panel after the reload", after === 200, { before, after });
      check("the panel answered through the proxy before the reload too", before === 200, before);
    }
    console.log(`  ·     ${steps.map((s) => `${s.service}: ${s.detail}`).join(" | ")}`);
  }

  /* ---------------------------------------------------------- HTTP contract */

  section("Live · the admin action over HTTP");

  const users = [
    { id: randomUUID(), token: randomBytes(32).toString("hex"), role: "admin" },
    { id: randomUUID(), token: randomBytes(32).toString("hex"), role: "user" },
  ];
  const call = (who: number | null, body?: unknown) =>
    fetch(`${origin}/api/admin/ssl`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(who === null ? {} : { Cookie: `lss_session=${users[who].token}` }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
      redirect: "manual",
    });

  try {
    for (const u of users) {
      await pool.query(
        "INSERT INTO users(id,email,name,password_hash,role,email_verified) VALUES($1,$2,$3,'test-no-login',$4,true)",
        [u.id, `${u.role}-${u.id}@example.invalid`, `Web services ${u.role}`, u.role]
      );
      await pool.query(
        "INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '15 minutes')",
        [u.id, createHash("sha256").update(u.token).digest("hex")]
      );
    }

    const anon = await call(null, { action: "apply" });
    check("a signed-out caller is refused", anon.status === 401, anon.status);
    const nonAdmin = await call(1, { action: "apply" });
    check("a non-admin cannot reload the host's services", nonAdmin.status === 403, nonAdmin.status);

    const get = await call(0);
    const payload = (await get.json()) as {
      services?: { id: string }[];
      onAir?: { count: number; names: string[] };
      ca?: unknown;
      eabConfigured?: Record<string, boolean>;
      apiKeyConfigured?: Record<string, boolean>;
    };
    check("the admin page is told which services exist", Array.isArray(payload.services), payload.services);
    check("nginx is listed for this host", Boolean(payload.services?.some((s) => s.id === "nginx")));

    // Icecast only reads the certificate at station start, so the page has to
    // know which stations are on air — that is what makes the restart button
    // actionable instead of a leap of faith.
    const live = await onAirStations();
    const dbRunning = (
      await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM stations WHERE status = 'running'")
    ).rows[0].n;
    check("on-air stations are reported to the page", typeof payload.onAir?.count === "number", payload.onAir);
    check("and the count matches the database", payload.onAir?.count === dbRunning, {
      reported: payload.onAir?.count,
      db: dbRunning,
    });
    check("the helper agrees with the same query", live.count === dbRunning, live);

    /* ---------------------------------------------------- the CA contract */

    section("Live · the certificate authority is a choice, and its EAB is checked first");

    const originalCa = validCa(payload.ca) ? payload.ca : "letsencrypt";
    check("the page is told which authority is selected", validCa(payload.ca), payload.ca);
    check(
      "and it is one the panel offers, with a label the page can render",
      validCa(payload.ca) && authorityDef(payload.ca).label.length > 3,
      payload.ca
    );
    check(
      "every authority reports whether its EAB credentials are configured",
      Boolean(payload.eabConfigured) &&
        CERTIFICATE_AUTHORITIES.every((a) => typeof payload.eabConfigured?.[a.id] === "boolean"),
      payload.eabConfigured
    );
    check("Let's Encrypt needs no credentials and is always ready", payload.eabConfigured?.letsencrypt === true);
    // ZeroSSL can be set up with its own API key instead of a pasted EAB pair,
    // so the page is told which of the two an install actually has.
    check(
      "the page is told whether that authority's own API key is saved",
      Boolean(payload.apiKeyConfigured) &&
        CERTIFICATE_AUTHORITIES.every((a) => typeof payload.apiKeyConfigured?.[a.id] === "boolean"),
      payload.apiKeyConfigured
    );
    check(
      "and only ZeroSSL has such a key, so the other two report false",
      payload.apiKeyConfigured?.letsencrypt === false && payload.apiKeyConfigured?.googletrust === false,
      payload.apiKeyConfigured
    );

    const eabMissing = CERTIFICATE_AUTHORITIES.find(
      (a) => a.eab !== null && payload.eabConfigured?.[a.id] === false
    );
    if (!eabMissing) {
      console.log("  skip  the missing-EAB refusal (every authority needing EAB is configured on this host)");
    } else {
      const refused = await call(0, {
        action: "issue",
        domain: "verify-eab.example.com",
        email: "verify@example.invalid",
        method: "http-01",
        ca: eabMissing.id,
      });
      const body = (await refused.json()) as { error?: string };
      const error = body.error ?? "";
      check("issuing at a CA without its EAB credentials is refused", refused.status >= 400, refused.status);
      check("and the refusal names the authority", error.includes(eabMissing.label), error);
      check(
        "and both environment variables to set",
        error.includes(eabMissing.eab!.kidEnv) && error.includes(eabMissing.eab!.hmacEnv),
        error
      );
      check(
        "and it never says the CA refused it, because nothing was sent",
        !/unauthorized|malformed external|network/i.test(error),
        error
      );
      // Saving the form's choice is what makes the next attempt the same choice,
      // so the refusal must leave the install's own authority as it was.
      await setSetting("acme_ca", originalCa);
      const after = (await (await call(0)).json()) as { ca?: unknown };
      check("the install's own authority was put back", after.ca === originalCa, {
        want: originalCa,
        got: after.ca,
      });
    }

    if (dbRunning > 0) {
      console.log(`  skip  the live apply (${dbRunning} station(s) on air — a test must not cut listeners)`);
    } else {
      const applied = await call(0, { action: "apply" });
      const body = (await applied.json()) as { ok?: boolean; steps?: ServiceStep[]; message?: string };
      check("apply is accepted", applied.status === 200 && body.ok === true, applied.status);
      check("apply answers with per-service steps", Array.isArray(body.steps) && body.steps.length > 0, body.steps);
      check(
        "the steps have the shape the page renders",
        (body.steps ?? []).every(
          (s) => typeof s.service === "string" && typeof s.ok === "boolean" && typeof s.detail === "string"
        ),
        body.steps
      );
      check("the reply carries a sentence for the operator", typeof body.message === "string" && body.message.length > 0);
    }

    // The page an operator actually presses on. The apply button is asserted but
    // never clicked, so this cannot restart anything.
    const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
    try {
      const browserOrigin = process.env.RADIO_BROWSER_ORIGIN || origin;
      const context = await browser.newContext();
      await context.addCookies([{ name: "lss_session", value: users[0].token, url: browserOrigin }]);
      const tab = await context.newPage();
      const runtimeErrors: string[] = [];
      const apiCalls: string[] = [];
      tab.on("pageerror", (e) => runtimeErrors.push(e.message));
      tab.on("response", (r) => {
        if (r.url().includes("/api/admin/ssl")) apiCalls.push(`${r.status()} ${r.url()}`);
      });
      await tab.goto(`${browserOrigin}/admin/settings/ssl`);
      await tab.getByRole("heading", { name: "Applying the certificate" }).waitFor({ timeout: 20_000 });
      await tab.getByRole("button", { name: /Reload web server & restart stations/ }).waitFor();
      check("the SSL page shows the reload card and its button", true);
      // The authority picker is a client component rendering a shipped constant,
      // so all three have to be on screen even before the status fetch answers.
      await tab.getByRole("heading", { name: "Which authority issues it" }).waitFor({ timeout: 10_000 });
      for (const a of CERTIFICATE_AUTHORITIES) {
        check(`the page offers ${a.label} as an authority`, (await tab.getByText(a.label, { exact: true }).count()) > 0);
      }
      check("each offer is labelled free", (await tab.getByText("free", { exact: true }).count()) === CERTIFICATE_AUTHORITIES.length);
      if (eabMissing) {
        // The badge depends on the status fetch — it cannot be shown until the
        // API says which credentials are present — so this waits for that
        // answer instead of racing it.
        const flagged = await tab
          .getByText(/needs EAB keys/)
          .first()
          .waitFor({ timeout: 10_000 })
          .then(() => true)
          .catch(() => false);
        check("and the one missing its EAB keys is flagged", flagged);
        // A badge is only useful if it turns into instructions: picking that
        // authority has to name the two variables to set. Checking a radio
        // submits nothing, so this cannot issue or spend anything.
        const index = CERTIFICATE_AUTHORITIES.findIndex((a) => a.id === eabMissing.id);
        await tab.locator('input[name="acme-ca"]').nth(index).check();
        const named = await tab
          .getByText(eabMissing.eab!.kidEnv)
          .first()
          .waitFor({ timeout: 10_000 })
          .then(() => true)
          .catch(() => false);
        check("selecting it names the environment variables to set", named);
      }
      // With a station on air the card must say a restart is needed — the reload
      // cannot reach Icecast, and that is the whole reason the button exists.
      if (dbRunning > 0) {
        try {
          await tab.getByText(/still serving the certificate it started with/).waitFor({ timeout: 10_000 });
          check("the page warns that an on-air station still holds the old certificate", true);
        } catch {
          // The page is hydrated by the time the button is visible, so a missing
          // warning means either the panel's own status fetch never ran or the
          // reply said something else. Say which, rather than only "timeout".
          check("the page warns that an on-air station still holds the old certificate", false, {
            apiCalls,
            runtimeErrors,
            text: (await tab.locator("main").innerText().catch(() => "")).slice(0, 400),
          });
        }
      } else {
        console.log("  skip  the on-air warning (no station is running)");
      }
      check("the page raises no runtime errors", runtimeErrors.length === 0, runtimeErrors);
      await context.close();
    } catch (err) {
      check("the SSL page shows the reload card and its button", false, (err as Error).message);
    } finally {
      await browser.close();
    }
  } finally {
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users.map((u) => u.id)]).catch(() => {});
    await pool.end().catch(() => {});
  }

  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("verify-web-services failed:", err);
  process.exit(1);
});
