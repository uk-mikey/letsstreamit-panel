#!/usr/bin/env tsx
/**
 * Scratch diagnostic (not shipped): drive the real Admin → Integrations screen in
 * a headless browser — credential fields, a save that flips a card to live, the
 * billing modules that moved into the tab, and the provisioning key card.
 */
import fs from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import { integrationEnvPath } from "../src/lib/integration-env";

const origin = process.env.RADIO_TEST_ORIGIN || "http://127.0.0.1:3000";

async function main() {
  await ensureMigrations();
  const pool = getPool();
  const envFile = integrationEnvPath();
  const before = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : null;

  const adminId = randomUUID();
  const token = randomBytes(32).toString("hex");
  await pool.query(
    "INSERT INTO users(id,email,name,password_hash,email_verified,role) VALUES($1,$2,'Diag admin','x',true,'admin')",
    [adminId, `diag-integrations-${adminId}@example.invalid`]
  );
  await pool.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '15 minutes')", [
    adminId,
    createHash("sha256").update(token).digest("hex"),
  ]);

  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const problems: string[] = [];
  const ok = (name: string, cond: boolean, detail?: unknown) => {
    console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${cond || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    if (!cond) problems.push(name);
  };

  try {
    const context = await browser.newContext();
    await context.addCookies([{ name: "lss_session", value: token, url: origin }]);
    const tab = await context.newPage();
    const runtimeErrors: string[] = [];
    tab.on("pageerror", (e) => runtimeErrors.push(e.message));

    await tab.goto(`${origin}/admin/integrations`);
    await tab.getByRole("heading", { name: "Integrations", exact: true }).waitFor({ timeout: 30_000 });
    ok("the Integrations tab renders", true);

    // Credential fields, one per catalogue key, on the cards that own them.
    await tab.locator('input[name="MUX_TOKEN_SECRET"]').first().waitFor({ timeout: 15_000 });
    for (const name of ["MUX_TOKEN_ID", "MEILI_HOST", "CHATWOOT_URL", "POSTHOG_API_KEY", "S3_ENDPOINT", "STRIPE_SECRET_KEY"]) {
      ok(`field ${name} is on the page`, (await tab.locator(`input[name="${name}"]`).count()) > 0);
    }
    ok("a secret field never shows a value", (await tab.locator('input[name="MUX_TOKEN_SECRET"]').first().inputValue()) === "");
    ok("the store path is named", (await tab.getByText(/integrations\.env/).count()) > 0);
    ok("the server-variable precedence is explained", (await tab.getByText(/always wins over the saved value/i).count()) > 0);
    ok("a panel-managed integration links to its own screen", (await tab.getByText(/Server settings → Music data & lyrics/).count()) > 0);

    // The billing modules moved into this tab, with the provisioning key.
    ok("the billing section is here", (await tab.getByRole("heading", { name: "Billing panels" }).count()) > 0);
    ok("the WHMCS module is listed", (await tab.getByText("WHMCS", { exact: true }).count()) > 0);
    ok(
      "the module downloads from this tab",
      (await tab.locator('a[href="/api/admin/billing?slug=whmcs"]').count()) > 0
    );
    const provisioning = await tab.evaluate(async () => {
      const res = await fetch("/api/admin/provisioning", { cache: "no-store" });
      const body = await res.text();
      return { status: res.status, body: body.slice(0, 300) };
    });
    console.log(`    [diag] /api/admin/provisioning → ${provisioning.status} ${provisioning.body}`);
    console.log(`    [diag] billing section text: ${(await tab.locator("#billing").innerText()).slice(0, 500).replace(/\n+/g, " | ")}`);
    ok("the provisioning key card is here", (await tab.getByRole("heading", { name: "Provisioning key" }).count()) > 0);

    // Save a real value from the form and watch the card flip to live.
    const card = tab.locator("div.card", { has: tab.getByText("Episode transcription") }).first();
    await card.locator('input[name="ASSEMBLYAI_API_KEY"]').fill("diag-assemblyai-key");
    await card.getByRole("button", { name: "Save credentials" }).click();
    await tab.getByText(/Saved 1 value\(s\)/).waitFor({ timeout: 15_000 });
    const badge = await card
      .getByText(/saved on this server/)
      .first()
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    ok("the card reports the value as saved on this server", badge);
    const stored = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
    ok("the value is in the server's credentials file", stored.includes("ASSEMBLYAI_API_KEY=diag-assemblyai-key"));
    const live = await card
      .getByText("live", { exact: true })
      .first()
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    ok("and the card is live", live);

    // Remove it again (the button the operator uses) and confirm the file is clean.
    await card.getByRole("button", { name: "Remove saved values" }).first().click();
    await tab.getByText(/Removed 1 stored value/).waitFor({ timeout: 15_000 });
    const after = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
    ok("the removed value is gone from the file", !after.includes("diag-assemblyai-key"));

    // The old homes of these two screens must send an admin here, so a bookmark
    // or a support link does not land on a 404.
    for (const from of ["/admin/billing", "/admin/settings/provisioning"]) {
      const res = await context.request.get(`${origin}${from}`, { maxRedirects: 0 });
      ok(`${from} redirects into this tab`, res.status() >= 300 && res.status() < 400, res.status());
      ok(`  …to /admin/integrations#billing`, (res.headers()["location"] ?? "").includes("/admin/integrations"), res.headers()["location"]);
    }

    ok("the page raises no runtime errors", runtimeErrors.length === 0, runtimeErrors);
    await context.close();
  } finally {
    await browser.close();
    if (before === null) fs.rmSync(envFile, { force: true });
    else fs.writeFileSync(envFile, before, { mode: 0o600 });
    await pool.query("DELETE FROM sessions WHERE user_id=$1", [adminId]);
    await pool.query("DELETE FROM users WHERE id=$1", [adminId]);
  }

  console.log(problems.length === 0 ? "\nDIAG OK" : `\n${problems.length} PROBLEM(S)`);
  process.exit(problems.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
