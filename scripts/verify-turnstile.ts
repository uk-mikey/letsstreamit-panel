#!/usr/bin/env tsx
/**
 * Checks for the Turnstile admin feature — `src/lib/turnstile-shared.ts` (the
 * rules), `src/lib/turnstile.ts` (keys + verification) and the settings table
 * they are stored in.
 *
 *   npx tsx scripts/verify-turnstile.ts
 *
 * The things worth guarding, in the order they can hurt you:
 *
 *   * **Which key wins.** An environment variable overriding a saved value is
 *     invisible from the admin panel — the save just looks like it did nothing —
 *     so precedence and the "you are being overridden" flag are checked.
 *   * **Not reading the probe backwards.** The "Test keys" button sends a token
 *     that is *meant* to be refused; only a complaint about the **secret** means
 *     the operator has the wrong key. Telling someone with working keys to go
 *     and fix them is the failure mode this whole mapping exists to prevent.
 *   * **`setSetting` refusing an unregistered key.** The settings table only
 *     accepts keys declared in src/lib/settings.ts, so the stored round trip is
 *     exercised against the real database.
 *
 * The last two sections talk to Cloudflare for real, with its own published
 * always-pass test secret and with a bogus one, which is what checks the
 * classification against the service rather than against my reading of it. Both
 * are skipped (not failed) when the sandbox has no outbound network. Whatever is
 * stored is read first and put back afterwards.
 */

import { getSetting, setSetting } from "../src/lib/settings";
import {
  clearTurnstileKeys,
  saveTurnstileKeys,
  testTurnstileKeys,
  turnstileConfig,
  verifyTurnstile,
} from "../src/lib/turnstile";
import {
  PROBE_TOKEN,
  classifySiteverify,
  keyShapeHint,
  keyTestVerdict,
  resolveKey,
  resolveTurnstile,
  siteverifyCodes,
  sourceLabel,
  validKeyReason,
  validTurnstileKey,
} from "../src/lib/turnstile-shared";

let checks = 0;
let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function skip(name: string, why: string): void {
  skipped += 1;
  console.log(`  SKIP  ${name} — ${why}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const SITE = `0x4AAAAAAA${"a".repeat(15)}`;
const SECRET = `0x4AAAAAAA${"b".repeat(26)}`;
const TEST_SITE = "1x00000000000000000000AA";
const TEST_SECRET = "1x0000000000000000000000000000000AA";

/* ------------------------------------------------------------- precedence */

section("Precedence · which key is in force");

check("an environment value wins over a saved one", resolveKey("env-value", "stored-value").value === "env-value");
check("and is reported as coming from the environment", resolveKey("env-value", "stored-value").source === "env");
check("a saved value is used when the environment is unset", resolveKey("", "stored-value").value === "stored-value");
check("and is reported as coming from the admin", resolveKey("", "stored-value").source === "admin");
check("nothing set means no source", resolveKey("", "").source === "none" && resolveKey(null, null).value === "");
check("whitespace counts as unset", resolveKey("   ", "  stored  ").value === "stored");
check("a stored value is trimmed", resolveKey("", "  stored  ").value === "stored");

const shopConfigured = resolveTurnstile({ siteKey: SITE, secretKey: SECRET }, {});
check("both in the environment is configured", shopConfigured.configured && shopConfigured.enabled);
check("and nothing is being overridden", shopConfigured.envLocked === false);

const adminConfigured = resolveTurnstile({}, { siteKey: SITE, secretKey: SECRET });
check("both saved in the panel is configured too", adminConfigured.configured);
check("and both are reported as saved here", adminConfigured.source.siteKey === "admin" && adminConfigured.source.secretKey === "admin");

const mixed = resolveTurnstile({ siteKey: TEST_SITE }, { siteKey: SITE, secretKey: SECRET });
check("the environment can win on one field only", mixed.siteKey === TEST_SITE && mixed.secretKey === SECRET);
check("a mixed install still works", mixed.configured);
check("and the overridden field is flagged", mixed.envLocked === true);
check("while the saved-only field is not", resolveTurnstile({ siteKey: TEST_SITE }, { secretKey: SECRET }).envLocked === false);

const half = resolveTurnstile({}, { siteKey: SITE });
check("a site key alone is enabled but not configured", half.enabled && !half.configured);
check("and is flagged as half-configured", half.halfConfigured);
check("a secret alone draws no widget", !resolveTurnstile({}, { secretKey: SECRET }).enabled);
check("and is not called half-configured", !resolveTurnstile({}, { secretKey: SECRET }).halfConfigured);
check("an install with nothing set is off", !resolveTurnstile({}, {}).enabled && !resolveTurnstile({}, {}).configured);

/* --------------------------------------------------------------- key shape */

section("Keys · what a paste is allowed to look like");

check("a live site key passes", validTurnstileKey(SITE, "site"));
check("a live secret key passes", validTurnstileKey(SECRET, "secret"));
check("Cloudflare's always-pass test keys pass", validTurnstileKey(TEST_SITE, "site") && validTurnstileKey(TEST_SECRET, "secret"));
check("a short paste is refused", validTurnstileKey("0x4AAAA", "site") === false);
check("an empty value is refused", validTurnstileKey("", "secret") === false && validTurnstileKey("   ", "secret") === false);
check("a wrapped paste is refused", validTurnstileKey(`${SITE}\n${SECRET}`, "site") === false);
check("a non-ASCII value is refused", validTurnstileKey("0x4AAAAAAAé".padEnd(24, "x"), "site") === false);
check("an over-long value is refused", validTurnstileKey("0x" + "a".repeat(70), "site") === false);
// A key long enough to be refused as a site key but accepted as a secret, so
// the two ceilings are genuinely different rather than both generous.
check("a secret gets more room than a site key", validTurnstileKey("0x" + "b".repeat(70), "secret") === true && validTurnstileKey("0x" + "b".repeat(70), "site") === false);

check("an empty field says so", (validKeyReason("", "site") || "").includes("required"));
check("a space names the wrap", (validKeyReason(`${SITE} ${SECRET}`, "site") || "").includes("line break"));
check("a short key names the length", (validKeyReason("0x4AAAA", "secret") || "").includes("too short"));
check("a good key has no complaint", validKeyReason(SITE, "site") === null && validKeyReason(SECRET, "secret") === null);
check("the message says which key it means", (validKeyReason("", "secret") || "").startsWith("Secret key"));

check("a real-looking key raises no hint", keyShapeHint(SITE) === null && keyShapeHint(TEST_SITE) === null);
check("an empty field raises no hint either", keyShapeHint("") === null && keyShapeHint(null) === null);
check("something that is not a key raises a hint", (keyShapeHint("my-turnstile-key-1234567890") || "").includes("0x"));
check("and the hint is a hint, not a refusal", keyShapeHint("my-turnstile-key-1234567890") !== null && validTurnstileKey("my-turnstile-key-1234567890", "site") === true);

/* ------------------------------------------------------------ siteverify */

section("siteverify · what Cloudflare's answer means");

check("success means passed", classifySiteverify({ success: true }) === "passed");
check("invalid-input-secret means a bad secret", classifySiteverify({ success: false, "error-codes": ["invalid-input-secret"] }) === "bad-secret");
check("missing-input-secret means a bad secret too", classifySiteverify({ success: false, "error-codes": ["missing-input-secret"] }) === "bad-secret");
check("invalid-input-response means the token was refused", classifySiteverify({ success: false, "error-codes": ["invalid-input-response"] }) === "rejected");
check("missing-input-response is the same", classifySiteverify({ success: false, "error-codes": ["missing-input-response"] }) === "rejected");
check("timeout-or-duplicate is its own case", classifySiteverify({ success: false, "error-codes": ["timeout-or-duplicate"] }) === "duplicate");
check("bad-request is malformed", classifySiteverify({ success: false, "error-codes": ["bad-request"] }) === "malformed");
check("internal-error is theirs, not ours", classifySiteverify({ success: false, "error-codes": ["internal-error"] }) === "server-error");
check("an unknown code is not guessed at", classifySiteverify({ success: false, "error-codes": ["something-new"] }) === "unknown");

check("a false with no codes is not a pass", classifySiteverify({ success: false }) === "unknown");
check("a false with an empty list is not a pass", classifySiteverify({ success: false, "error-codes": [] }) === "unknown");
check("no payload at all is not a pass", classifySiteverify(null) === "unknown" && classifySiteverify(undefined) === "unknown");
check("success is only believed when true", classifySiteverify({ success: "true" as unknown as boolean }) !== "passed");

// The heart of the test button: a working secret answering the probe token must
// not be read as a broken secret.
check(
  "a refusal of the probe token is NOT a bad secret",
  classifySiteverify({ success: false, "error-codes": ["invalid-input-response"] }) !== "bad-secret"
);
check(
  "a bad secret alongside anything else still wins",
  classifySiteverify({ success: false, "error-codes": ["invalid-input-response", "invalid-input-secret"] }) === "bad-secret"
);
check("the code order does not matter", classifySiteverify({ success: false, "error-codes": ["invalid-input-secret", "invalid-input-response"] }) === "bad-secret");

check("junk in error-codes is ignored", siteverifyCodes({ "error-codes": [1, null, "bad-request"] as unknown as string[] }).length === 1);
check("a missing list is an empty list", siteverifyCodes({}).length === 0 && siteverifyCodes(null).length === 0);

section("The test button · what it tells the operator");

const working = keyTestVerdict("rejected", ["invalid-input-response"]);
check("a refused probe token passes", working.ok && working.status === "working");
check("and says the secret was accepted", working.message.includes("secret key was accepted"));
check("Cloudflare's own test secret is called out", keyTestVerdict("passed").message.includes("test keys"));
check("a duplicate token still means the secret works", keyTestVerdict("duplicate").ok);

const badSecret = keyTestVerdict("bad-secret", ["invalid-input-secret"]);
check("a bad secret fails", !badSecret.ok && badSecret.status === "bad-secret");
check("and names the secret key, not the site key", badSecret.message.includes("Secret Key"));
check("an unreachable API is its own case", keyTestVerdict("unreachable").status === "unreachable");
check("and points at the network", keyTestVerdict("unreachable").message.includes("outbound network"));
check("a malformed request fails without blaming the key", !keyTestVerdict("malformed").ok && !keyTestVerdict("malformed").message.includes("wrong"));
check("an unknown answer fails safely", !keyTestVerdict("unknown", ["weird"]).ok);
check("every verdict carries a message", (["passed", "rejected", "duplicate", "bad-secret", "malformed", "server-error", "unreachable", "unknown"] as const).every((o) => keyTestVerdict(o).message.length > 20));
check("codes are handed back for the panel", keyTestVerdict("rejected", ["invalid-input-response"]).codes.length === 1);
check("the probe token is not empty", typeof PROBE_TOKEN === "string" && PROBE_TOKEN.length > 0);

check("source labels read like English", sourceLabel("env") === "environment variable" && sourceLabel("admin") === "saved here" && sourceLabel("none") === "not set");

/* ------------------------------------------------------------ live checks */

async function main() {
  section("Stored keys · the real settings table");

  // Read first: this script must put the install back exactly as it found it.
  const original = {
    siteKey: await getSetting("turnstile_site_key"),
    secretKey: await getSetting("turnstile_secret_key"),
  };

  try {
    await clearTurnstileKeys();
    let config = await turnstileConfig();
    check("cleared means nothing is configured", !config.enabled && !config.configured && config.secretKey === "");
    check("and no key is claimed", config.source.siteKey === "none" && config.source.secretKey === "none");

    await saveTurnstileKeys({ siteKey: SITE });
    config = await turnstileConfig();
    check("a site key alone is stored and enabled", config.enabled && config.siteKey === SITE);
    check("and comes from the panel, not the environment", config.source.siteKey === "admin");
    check("with no secret, it is not enforced", !config.configured && config.halfConfigured);

    await saveTurnstileKeys({ secretKey: SECRET });
    config = await turnstileConfig();
    check("adding a secret enforces the check", config.configured && config.secretKey === SECRET);
    check("and the site key survived a secret-only save", config.siteKey === SITE);
    check("which is what 'leave it empty to keep it' promises", config.source.secretKey === "admin");

    const secondSite = `0x4AAAAAAA${"c".repeat(15)}`;
    await saveTurnstileKeys({ siteKey: secondSite });
    config = await turnstileConfig();
    check("a site-key-only save leaves the secret alone", config.secretKey === SECRET);
    // There is no cache to invalidate: this is the regression guard for the bug
    // where a saved key took up to a minute to reach the sign-in page, because
    // the admin route and the page hold separate module instances.
    check("the new value is live on the very next read", config.siteKey === secondSite);
    const reRead = await turnstileConfig();
    check("and on the read after that", reRead.siteKey === secondSite);

    // The environment still wins, and the panel is told so — with no
    // invalidation step in between.
    const envSite = `0x4AAAAAAA${"d".repeat(15)}`;
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = envSite;
    config = await turnstileConfig();
    check("an environment variable overrides the saved value", config.siteKey === envSite);
    check("and is reported as the environment", config.source.siteKey === "env");
    check("and the panel is told a saved value is being overridden", config.envLocked === true);
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

    section("Verification · the gate sign-in actually uses");

    config = await turnstileConfig();
    check("the saved keys are back in force", config.siteKey === secondSite && config.secretKey === SECRET);

    const noToken = await verifyTurnstile(null);
    check("a missing token is refused once the check is on", noToken.ok === false);

    const wrongSecret = await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX");
    if (wrongSecret.ok === false && wrongSecret.error.includes("unavailable")) {
      skip("a wrong secret fails closed", "no outbound network to challenges.cloudflare.com");
    } else {
      check(
        "a wrong secret is reported as a misconfiguration, not a failed visitor",
        wrongSecret.ok === false && wrongSecret.error.includes("misconfigured"),
        wrongSecret
      );
    }

    const probe = await testTurnstileKeys();
    if (probe.status === "unreachable") {
      skip("the test button against a bad secret", "no outbound network");
    } else {
      check("the test button reports the bad secret", probe.status === "bad-secret", probe);
    }

    await clearTurnstileKeys();
    const offAgain = await verifyTurnstile(null);
    check("with no keys the check is skipped, not failed", offAgain.ok === true && offAgain.skipped === true);

    // Cloudflare's own always-pass test keys: a live answer that exercises the
    // success path and the classification together.
    await saveTurnstileKeys({ siteKey: TEST_SITE, secretKey: TEST_SECRET });
    const livePass = await testTurnstileKeys();
    if (livePass.status === "unreachable") {
      skip("Cloudflare's test keys verify end to end", "no outbound network");
    } else {
      check("Cloudflare's always-pass test secret is accepted", livePass.ok === true, livePass);
      check("and the panel says these are test keys", livePass.message.includes("test keys"));
      const verified = await verifyTurnstile(PROBE_TOKEN);
      check("a real verification call passes with them", verified.ok === true, verified);
    }
  } finally {
    await setSetting("turnstile_site_key", original.siteKey);
    await setSetting("turnstile_secret_key", original.secretKey);
  }

  const restored = await turnstileConfig();
  check(
    "the install was left exactly as it was found",
    restored.siteKey === original.siteKey.trim() && restored.secretKey === original.secretKey.trim(),
    { now: restored.source, expected: original }
  );

  const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
  console.log(`\n${checks} checks${skipped ? ` · ${skipped} skipped` : ""} · ${total}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("VERIFY FAILED:", err);
  process.exit(1);
});
