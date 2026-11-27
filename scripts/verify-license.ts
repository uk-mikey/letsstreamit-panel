/**
 * Licence keys — the rules, the gate, and the whole loop, against the real panel.
 *
 *   npx tsx scripts/verify-license.ts          # pure checks + live checks
 *   npx tsx scripts/verify-license.ts --pure   # the rules alone: no panel, no database
 *
 * The feature is one promise: a key issued from **Admin → Licence** is what lets
 * an account use the panel, and without one the panel is locked. That promise is
 * spread over a page guard (`requireUser`), a station-API guard
 * (`requireStationApi`), a key format, a one-live-activation rule and three
 * modes — so the halves are checked where they can be:
 *
 *   * **The pure half** (`src/lib/license-shared.ts`) is a table: the key text
 *     and its transcription rules, the state of a key, and `licenseGate` for
 *     every mode/activation combination. No database, no clock, no panel.
 *   * **The live half** drives the panel on 127.0.0.1:3000 with its own accounts,
 *     station and keys: an install with no keys refuses nothing, issuing one arms
 *     the gate, a locked account is redirected from `/dashboard` and refused with
 *     402 by station operations, activating unlocks it, a second key is refused,
 *     revoking locks it again with a different sentence, restoring unlocks it,
 *     an admin can redeem and release on a customer's behalf, an expiry that
 *     passes locks the account, and switching the mode off lets an unlicensed
 *     account work again.
 *
 * It also proves the two things a key system must never get wrong: the database
 * holds a SHA-256 and never the plaintext, and the panel's own pages never render
 * a key in full. Everything it creates is removed in the `finally` blocks — its
 * accounts, its stations, its keys (by a label unique to this run) and the mode
 * it moved.
 *
 * Deliberately out of scope, because they are *choices* rather than behaviour to
 * assert here: admins are never gated, listener routes (favourites, follows,
 * requests, polls, reactions) are never gated, and a running engine is not
 * stopped when a key disappears. Those are documented in `src/lib/license.ts` and
 * exercised by the checks below only where they are observable — the listener
 * route and the admin page.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  LICENSE_ALPHABET,
  LICENSE_DIGITS,
  LICENSE_GROUPS,
  LICENSE_MESSAGES,
  LICENSE_MODE_HINT,
  LICENSE_MODES,
  activationState,
  formatLicenseDigits,
  licenseExpiryLabel,
  licenseGate,
  licenseKeyFromBytes,
  licenseKeyIssue,
  licenseKeyPrefix,
  licenseKeyState,
  licenseKeyView,
  maskedLicenseKey,
  normalizeLicenseKey,
  parseLicenseMode,
  type LicenseMode,
} from "../src/lib/license-shared";

let checks = 0;
let failures = 0;

function section(title: string) {
  console.log(`\n${title}`);
}

function check(label: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (!ok) failures += 1;
  const suffix = ok || detail === undefined ? "" : ` — ${JSON.stringify(detail)}`;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${suffix}`);
}

function skip(label: string, why: string) {
  console.log(`  SKIP  ${label} — ${why}`);
}

/* ==========================================================================
 * The rules — no database, no panel
 * ======================================================================== */

function pureChecks() {
  section("The key text · an alphabet that survives a phone call");

  check("the alphabet is Crockford base32", LICENSE_ALPHABET.length === 32);
  check(
    "and leaves out the four characters a human misreads",
    !/[ILOU]/.test(LICENSE_ALPHABET),
    LICENSE_ALPHABET
  );
  check(`a key is ${LICENSE_DIGITS} digits in ${LICENSE_GROUPS} groups`, LICENSE_DIGITS === 20 && LICENSE_GROUPS === 4);

  const bytes = Uint8Array.from({ length: LICENSE_DIGITS }, (_, i) => i * 7 + 3);
  const key = licenseKeyFromBytes(bytes);
  check("bytes make a key", /^LSI(-[0-9A-HJKMNP-TV-Z]{5}){4}$/.test(key), key);
  check("the same bytes make the same key", licenseKeyFromBytes(bytes) === key);
  check(
    "different bytes make a different key",
    licenseKeyFromBytes(Uint8Array.from({ length: LICENSE_DIGITS }, () => 1)) !== key
  );
  check("the prefix is one group, so a key can be named", licenseKeyPrefix(key) === key.slice(0, 9), licenseKeyPrefix(key));
  check("and a name never shows the rest", maskedLicenseKey(licenseKeyPrefix(key)).endsWith("…"));

  section("Transcription · what a customer actually types");

  check("upper case is the same key", normalizeLicenseKey(key.toLowerCase()) === key);
  check("a pasted key with spaces is the same key", normalizeLicenseKey(key.split("-").join(" ")) === key);
  check("dashes anywhere are the same key", normalizeLicenseKey(key.replace(/-/g, "")) === key);
  check("the prefix is optional", normalizeLicenseKey(key.replace("LSI-", "")) === key);
  check("surrounding noise is dropped", normalizeLicenseKey(`  ${key}\n`) === key);

  // The two classic misreadings: O for zero, and I or L for one. Rebuilt from a
  // key that contains both digits, so the substitution is actually exercised.
  const withDigits = licenseKeyFromBytes(
    Uint8Array.from({ length: LICENSE_DIGITS }, (_, i) => (i % 5 === 0 ? 0 : i))
  );
  const hasZero = withDigits.includes("0");
  const hasOne = withDigits.includes("1");
  check(
    "a key with the confusable digits exists for this check",
    hasZero && hasOne,
    withDigits
  );
  check(
    "O is read as zero",
    normalizeLicenseKey(withDigits.replace(/0/g, "O")) === withDigits,
    withDigits.replace(/0/g, "O")
  );
  check(
    "I and L are read as one",
    normalizeLicenseKey(withDigits.replace(/1/g, "I")) === withDigits &&
      normalizeLicenseKey(withDigits.replace(/1/g, "L")) === withDigits
  );
  check("a digit short is not a key", normalizeLicenseKey(key.slice(0, -2)) === null);
  check("a digit too many is not a key", normalizeLicenseKey(`${key}Z`) === null);
  check("a character outside the alphabet is not a key", normalizeLicenseKey(`${key.slice(0, -1)}U`) === null);
  check("nothing at all is not a key", normalizeLicenseKey("") === null && normalizeLicenseKey(null) === null);
  check(
    "formatting regroups digits",
    formatLicenseDigits("01234567890123456789") === "LSI-01234-56789-01234-56789",
    formatLicenseDigits("01234567890123456789")
  );
  check("the empty key gets its own sentence", (licenseKeyIssue("") || "").includes("Enter the licence key"));
  check(
    "and a malformed one names the shape it should have",
    (licenseKeyIssue("hello") || "").includes("LSI-"),
    licenseKeyIssue("hello")
  );
  check("a well-formed key has no complaint", licenseKeyIssue(key) === null);

  section("The mode · three answers, one default");

  check("nothing stored means automatic", parseLicenseMode("") === "auto" && parseLicenseMode(null) === "auto");
  check("and so does nonsense", parseLicenseMode("maybe") === "auto");
  check("on is on, in every spelling a host might type", (["on", "ON", "1", "true", "always"] as const).every((v) => parseLicenseMode(v) === "on"));
  check("off is off, likewise", (["off", "OFF", "0", "false", "never"] as const).every((v) => parseLicenseMode(v) === "off"));
  check("every mode has a label and a hint", LICENSE_MODES.every((m) => LICENSE_MODE_HINT[m].length > 40));

  section("A key's state · the first true thing about it");

  const now = Date.UTC(2026, 0, 15, 12, 0, 0);
  const future = new Date(now + 30 * 24 * 3600 * 1000);
  const past = new Date(now - 24 * 3600 * 1000);
  check("nothing used yet", licenseKeyState({ seats: 1, activations: 0, expiresAt: null, revokedAt: null }, now) === "unused");
  check("one of one used", licenseKeyState({ seats: 1, activations: 1, expiresAt: null, revokedAt: null }, now) === "active");
  check("a revoked key is revoked even with seats left", licenseKeyState({ seats: 5, activations: 0, expiresAt: future, revokedAt: past }, now) === "revoked");
  check("an expired key is expired even unused", licenseKeyState({ seats: 1, activations: 0, expiresAt: past, revokedAt: null }, now) === "expired");
  check("a future expiry is not an expiry", licenseKeyState({ seats: 1, activations: 0, expiresAt: future, revokedAt: null }, now) === "unused");
  check("revocation beats expiry", licenseKeyState({ seats: 1, activations: 1, expiresAt: past, revokedAt: past }, now) === "revoked");
  check(
    "the view the admin page renders keeps the mask and the words",
    (() => {
      const view = licenseKeyView(
        {
          id: "k",
          prefix: "LSI-7K3M9",
          label: "Kiosk FM",
          plan: "growth",
          seats: 2,
          activations: 1,
          expiresAt: null,
          revokedAt: null,
          createdAt: new Date(now).toISOString(),
          createdByEmail: "host@example.com",
          activatedBy: ["a@example.com"],
        },
        now
      );
      return view.masked === "LSI-7K3M9…" && view.stateLabel === "In use" && view.expiryLabel === "No expiry" && view.createdBy === "host@example.com";
    })()
  );
  check("an expiry in the past reads as expired", licenseExpiryLabel(new Date(Date.now() - 3600_000)).startsWith("Expired"));
  check("no expiry is said, not left blank", licenseExpiryLabel(null) === "No expiry");

  check("an activation with no key is 'required'", activationState(null, now) === "required");
  check("a good activation is 'activated'", activationState({ expiresAt: future, revokedAt: null }, now) === "activated");
  check("a revoked key's activation is 'revoked'", activationState({ expiresAt: null, revokedAt: past }, now) === "revoked");
  check("an expired key's activation is 'expired'", activationState({ expiresAt: past, revokedAt: null }, now) === "expired");

  section("The gate · every way an account is let in or shut out");

  const gate = (input: Partial<Parameters<typeof licenseGate>[0]>) =>
    licenseGate({ role: "user", mode: "auto", keysIssued: 0, activation: null, now, ...input });

  check("an admin is never gated", gate({ role: "admin", mode: "on" }).allowed && gate({ role: "admin" }).code === "admin");
  check("an install with no keys refuses nobody", gate({}).allowed && gate({}).code === "no_keys");
  check(
    "issuing one key arms the gate",
    !gate({ keysIssued: 1 }).allowed && gate({ keysIssued: 1 }).code === "required"
  );
  check(
    "and the refusal is a sentence about a licence, not a generic 403",
    gate({ keysIssued: 1 }).message === LICENSE_MESSAGES.required && gate({ keysIssued: 1 }).message.includes("licence key")
  );
  check("mode off lets an unlicensed account in", gate({ mode: "off", keysIssued: 3 }).allowed);
  check("mode on refuses even with no keys issued", !gate({ mode: "on" }).allowed);
  check(
    "an activated account is let in",
    gate({ keysIssued: 1, activation: { expiresAt: null, revokedAt: null } }).allowed
  );
  check(
    "a revoked key locks it again, with its own sentence",
    (() => {
      const r = gate({ keysIssued: 1, activation: { expiresAt: null, revokedAt: past } });
      return !r.allowed && r.code === "revoked" && r.message === LICENSE_MESSAGES.revoked && r.message !== LICENSE_MESSAGES.required;
    })()
  );
  check(
    "an expired key locks it too, and says so differently again",
    (() => {
      const r = gate({ keysIssued: 1, activation: { expiresAt: past, revokedAt: null } });
      return !r.allowed && r.code === "expired" && r.message === LICENSE_MESSAGES.expired && r.message !== LICENSE_MESSAGES.revoked;
    })()
  );
  check(
    "a key expiring in the future still works",
    gate({ keysIssued: 1, activation: { expiresAt: future, revokedAt: null } }).allowed
  );
  check(
    "every refusal has a sentence and every allowance has none",
    LICENSE_MODES.every((mode: LicenseMode) =>
      [0, 1].every((keysIssued) =>
        [null, { expiresAt: past, revokedAt: null }, { expiresAt: null, revokedAt: past }, { expiresAt: future, revokedAt: null }].every(
          (activation) => {
            const r = gate({ mode, keysIssued, activation });
            return r.allowed ? r.message === "" : r.message.length > 40;
          }
        )
      )
    )
  );
}

/* ==========================================================================
 * The panel — the loop a host and a customer actually perform
 * ======================================================================== */

const PANEL = process.env.PANEL_URL || "http://127.0.0.1:3000";
const run = randomBytes(4).toString("hex");
/** Unique to this run, so the cleanup can only ever delete its own keys. */
const MARK = `verify-license-${run}`;

type Person = { id: string; token: string; role: "admin" | "user"; email: string };

async function liveChecks() {
  const { getPool } = await import("../src/lib/db");
  const { ensureMigrations } = await import("../src/lib/migrate");
  const pool = getPool();

  const people: Person[] = [0, 1, 2].map((i) => ({
    id: randomUUID(),
    token: randomBytes(32).toString("hex"),
    role: i === 0 ? "admin" : "user",
    email: `license-${run}-${i}@example.invalid`,
  }));
  const admin = people[0];
  const customer = people[1];
  const second = people[2];
  const station = randomUUID();
  let originalMode: string | null = null;
  let modeSettingExisted = false;

  async function req(path: string, who: Person | null, init: { method?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = {};
    if (who) headers.Cookie = `lss_session=${who.token}`;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(`${PANEL}${path}`, {
      headers,
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "manual",
      // Generous on purpose: `next dev` compiles a route the first time it is
      // asked for it, and a compile that takes twenty seconds is not a failure of
      // anything this script is checking.
      signal: AbortSignal.timeout(60_000),
    });
  }

  async function adminAction(body: Record<string, unknown>) {
    const res = await req("/api/admin/license", admin, { body });
    const json = (await res.json()) as {
      error?: string;
      note?: string;
      mintedKeys?: string[];
      keys?: { id: string; masked: string; label: string; activations: number; state: string; stateLabel: string }[];
      roster?: { id: string; email: string; blocked: boolean; code: string; message: string; keyPrefix: string }[];
      summary?: { mode: string; enforced: boolean; keysIssued: number; blocked: number; activated: number };
      modes?: { mode: string }[];
      maxBatch?: number;
    };
    return { status: res.status, json };
  }

  async function statusOf(who: Person) {
    const res = await req("/api/account/license", who);
    return {
      status: res.status,
      json: (await res.json()) as {
        allowed: boolean;
        code: string;
        message: string;
        mode: string;
        enforced: boolean;
        activation: { masked: string; state: string } | null;
        history: { prefix: string; releasedAt: string | null; reason: string }[];
      },
    };
  }

  async function page(path: string, who: Person | null) {
    const res = await req(path, who);
    return { status: res.status, location: res.headers.get("location") || "", text: await res.text() };
  }

  async function keyIdFor(masked: string): Promise<string> {
    const rows = await pool.query<{ id: string }>(
      "SELECT id FROM license_keys WHERE label = $1 AND key_prefix = $2 ORDER BY created_at DESC LIMIT 1",
      [MARK, masked.replace("…", "")]
    );
    return rows.rows[0]?.id ?? "";
  }

  try {
    await ensureMigrations();

    // The mode this install was found in, restored at the end: this script moves
    // it three times, and leaving it moved would change how the panel behaves for
    // whoever runs it next.
    const modeRow = await pool.query<{ value: string }>("SELECT value FROM settings WHERE key = 'license_enforce'");
    originalMode = modeRow.rows[0]?.value ?? null;
    modeSettingExisted = modeRow.rows.length > 0;

    for (const p of people) {
      await pool.query(
        "INSERT INTO users(id,email,password_hash,name,role,email_verified) VALUES ($1,$2,'not-a-login-password',$3,$4,true)",
        [p.id, p.email, p.role === "admin" ? "Licence host" : "Licence customer", p.role]
      );
      await pool.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '20 minutes')", [
        p.id,
        createHash("sha256").update(p.token).digest("hex"),
      ]);
    }
    await pool.query(
      "INSERT INTO stations(id,user_id,name,slug,port,source_password,ladder) SELECT $1,$2,'Licence test',$3,p,'fixture-password','64,96' FROM generate_series(61000,64000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
      [station, customer.id, `license-${station}`]
    );

    const keysBefore = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM license_keys");

    /* ------------------------------------------------- instance with no keys */

    section("Live · an install that has never issued a key");

    const document = await req("/api/admin/license", admin);
    const doc = (await document.json()) as { modes: { mode: string }[]; summary: { mode: string } };
    check("the licence document loads for an admin", document.status === 200, document.status);
    check("it offers all three modes", doc.modes?.length === 3, doc.modes);
    check(
      "and reports the mode this install is in",
      ["auto", "on", "off"].includes(doc.summary?.mode),
      doc.summary?.mode
    );
    check("a customer cannot read it", (await req("/api/admin/license", customer)).status === 403);

    if (keysBefore.rows[0]?.n === 0 && doc.summary?.mode === "auto") {
      check(
        "with no key issued, the panel behaves exactly as before",
        (await page("/dashboard", customer)).status === 200,
        (await page("/dashboard", customer)).status
      );
      check(
        "which the status endpoint says out loud",
        (await statusOf(customer)).json.code === "no_keys",
        (await statusOf(customer)).json
      );
    } else {
      skip(
        "with no key issued, the panel behaves exactly as before",
        keysBefore.rows[0]?.n > 0
          ? `this install already holds ${keysBefore.rows[0].n} keys`
          : `the mode is "${doc.summary?.mode}", not auto`
      );
    }

    /* ------------------------------------------------------------- issuing */

    section("Live · issuing a key arms the gate");

    const junk = await adminAction({ action: "generate", count: 0, label: MARK });
    check("zero keys are refused with a sentence", junk.status === 400 && /At least one/.test(junk.json.error || ""), junk.json.error);
    const tooMany = await adminAction({ action: "generate", count: 500, label: MARK });
    check("and so is a silly batch", tooMany.status === 400 && /at most/.test(tooMany.json.error || ""), tooMany.json.error);
    const pastExpiry = await adminAction({ action: "generate", count: 1, label: MARK, expiresAt: "2001-01-01" });
    check("an expiry in the past is refused", pastExpiry.status === 400 && /past/.test(pastExpiry.json.error || ""), pastExpiry.json.error);

    const issued = await adminAction({ action: "generate", count: 1, label: MARK, plan: "verify", seats: 1 });
    const firstKey = (issued.json.mintedKeys || [])[0] || "";
    check("a key is issued", issued.status === 201 && /^LSI(-[0-9A-HJKMNP-TV-Z]{5}){4}$/.test(firstKey), issued.json.error);
    check(
      "and the response says it cannot be shown again",
      /cannot be shown again/.test(issued.json.note || ""),
      issued.json.note
    );
    check(
      "the list describes it without revealing it",
      (issued.json.keys || [])[0]?.masked === `${licenseKeyPrefix(firstKey)}…`,
      (issued.json.keys || [])[0]
    );
    check("its label is the one it was given", (issued.json.keys || [])[0]?.label === MARK);

    const stored = await pool.query<{ key_hash: string; key_prefix: string; seats: number }>(
      "SELECT key_hash, key_prefix, seats FROM license_keys WHERE label = $1",
      [MARK]
    );
    check("the database holds a hash, not the key", stored.rows[0]?.key_hash !== firstKey, stored.rows[0]?.key_hash?.slice(0, 12));
    check(
      "which is the SHA-256 of the canonical key",
      stored.rows[0]?.key_hash === createHash("sha256").update(firstKey).digest("hex")
    );
    check("nothing anywhere stores the plaintext", !JSON.stringify(stored.rows).includes(firstKey));

    section("Live · a locked account meets the gate");

    const lockedDashboard = await page("/dashboard", customer);
    check(
      "the dashboard sends it to the activation screen",
      [302, 307].includes(lockedDashboard.status) && lockedDashboard.location.includes("/activate"),
      { status: lockedDashboard.status, location: lockedDashboard.location }
    );
    const lockedStation = await page(`/dashboard/stations/${station}`, customer);
    check(
      "and so does a station page",
      [302, 307].includes(lockedStation.status) && lockedStation.location.includes("/activate"),
      { status: lockedStation.status, location: lockedStation.location }
    );

    const createRefused = await req("/api/stations", customer, { body: { name: "Nope", engine: "icecast" } });
    const createBody = (await createRefused.clone().json()) as { code?: string; error?: string };
    check("creating a station is refused with 402", createRefused.status === 402, createRefused.status);
    check("and names the licence in its code", createBody.code === "license_required", createBody.code);
    check(
      "with the sentence the activation screen shows",
      createBody.error === LICENSE_MESSAGES.required,
      createBody.error
    );
    const editRefused = await req(`/api/stations/${station}`, customer, { method: "PATCH", body: { name: "Renamed" } });
    check("editing a station is refused too", editRefused.status === 402, editRefused.status);
    // Deleting rather than starting: `POST /start` would also try to launch an
    // engine (slow, and irrelevant to what is being checked), while a refused
    // delete is proved by the row still being there afterwards.
    const deleteRefused = await req(`/api/stations/${station}`, customer, { method: "DELETE" });
    check("and deleting one", deleteRefused.status === 402, deleteRefused.status);
    check(
      "which refuses before touching anything",
      (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM stations WHERE id=$1", [station])).rows[0]?.n === 1
    );
    const importRefused = await req("/api/stations/import", customer, { body: { bundle: {} } });
    check("and importing a package", importRefused.status === 402, importRefused.status);

    const listenerRoute = await req("/api/favorites", customer);
    check(
      "while a listener's own favourites are left alone",
      listenerRoute.status !== 402 && listenerRoute.status !== 307,
      listenerRoute.status
    );

    const activationScreen = await page("/activate", customer);
    check("the activation screen renders for a locked account", activationScreen.status === 200, activationScreen.status);
    check("and says what it is for", activationScreen.text.includes("Activate your licence key"));
    check("with the history of what it has activated", activationScreen.text.includes("Licence history"));
    check("and never carries a key in full", !activationScreen.text.includes(firstKey));

    section("Live · redeeming a key");

    const wrongShape = await req("/api/account/license", customer, { body: { key: "not-a-key" } });
    const wrongBody = (await wrongShape.json()) as { error?: string };
    check("a key that is not a key is refused", wrongShape.status === 400, wrongShape.status);
    check("with the shape it should have", /LSI-/.test(wrongBody.error || ""), wrongBody.error);

    const stranger = licenseKeyFromBytes(randomBytes(LICENSE_DIGITS));
    const unknown = await req("/api/account/license", customer, { body: { key: stranger } });
    const unknownBody = (await unknown.json()) as { error?: string };
    check("a well-formed key from another install is refused", unknown.status === 400, unknown.status);
    check("and says it was not issued here", /not issued by this install/.test(unknownBody.error || ""), unknownBody.error);

    // The transcription rules, live: lower case, spaces, no prefix, no dashes.
    const messy = firstKey.toLowerCase().replace(/-/g, " ");
    const activated = await req("/api/account/license", customer, { body: { key: messy } });
    const activatedBody = (await activated.json()) as {
      activated?: { masked: string };
      allowed?: boolean;
      code?: string;
    };
    check("a key typed with spaces and lower case still works", activated.status === 201, activated.status);
    check("and the account is licensed afterwards", activatedBody.allowed === true && activatedBody.code === "activated", activatedBody);
    check("the answer names the key it activated", activatedBody.activated?.masked === `${licenseKeyPrefix(firstKey)}…`);

    const live = await pool.query<{ n: number; from: string }>(
      "SELECT count(*)::int AS n, min(activated_from) AS from FROM license_activations WHERE user_id = $1 AND released_at IS NULL",
      [customer.id]
    );
    check("exactly one live activation exists", live.rows[0]?.n === 1, live.rows[0]?.n);
    const used = await pool.query<{ activations: number }>("SELECT activations FROM license_keys WHERE key_hash = $1", [
      createHash("sha256").update(firstKey).digest("hex"),
    ]);
    check("and the key counts it", used.rows[0]?.activations === 1, used.rows[0]?.activations);

    const unlocked = await page("/dashboard", customer);
    check("the panel works now", unlocked.status === 200, unlocked.status);
    const editAllowed = await req(`/api/stations/${station}`, customer, { method: "PATCH", body: { name: "Licence test" } });
    check("and station operations are allowed again", editAllowed.status === 200, editAllowed.status);
    const licensedScreen = await page("/activate", customer);
    check(
      "a licensed account that opens the activation screen is sent to the panel",
      [302, 307].includes(licensedScreen.status) && licensedScreen.location.includes("/dashboard"),
      { status: licensedScreen.status, location: licensedScreen.location }
    );

    const secondKeyIssued = await adminAction({ action: "generate", count: 1, label: MARK, seats: 1 });
    const secondKey = (secondKeyIssued.json.mintedKeys || [])[0] || "";
    const already = await req("/api/account/license", customer, { body: { key: secondKey } });
    const alreadyBody = (await already.json()) as { error?: string };
    check("a licensed account cannot quietly switch keys", already.status === 400, already.status);
    check("and is told to release the one it has", /already activated/.test(alreadyBody.error || ""), alreadyBody.error);

    /* ------------------------------------------------------------ revoking */

    section("Live · revocation, in both directions");

    const firstKeyId = await keyIdFor(`${licenseKeyPrefix(firstKey)}…`);
    check("the issued key can be found again by its prefix", firstKeyId !== "", firstKeyId);
    const revoked = await adminAction({ action: "revoke", id: firstKeyId });
    check("revoking answers with the refreshed list", revoked.status === 200 && !!revoked.json.note, revoked.json.error);
    check("and says who it locks out", /locked out/.test(revoked.json.note || ""), revoked.json.note);
    const revokedRow = (revoked.json.keys || []).find((k) => k.id === firstKeyId);
    check(
      "the key now reads as revoked in the list the host sees",
      revokedRow?.state === "revoked" && revokedRow?.stateLabel === "Revoked",
      revokedRow
    );
    check(
      "and the database records when",
      (
        await pool.query<{ revoked_at: Date | null }>("SELECT revoked_at FROM license_keys WHERE id=$1", [firstKeyId])
      ).rows[0]?.revoked_at !== null
    );

    const afterRevoke = await statusOf(customer);
    check("the account is locked out again", afterRevoke.json.allowed === false, afterRevoke.json);
    check("with the revocation's own sentence", afterRevoke.json.message === LICENSE_MESSAGES.revoked, afterRevoke.json.message);
    check("which is not the 'no key' sentence", afterRevoke.json.message !== LICENSE_MESSAGES.required);
    check("its activation is reported as revoked", afterRevoke.json.activation?.state === "revoked", afterRevoke.json.activation);
    const revokedPage = await page("/dashboard", customer);
    check("and the panel is closed to it", [302, 307].includes(revokedPage.status), revokedPage.status);
    const revokedScreen = await page("/activate", customer);
    check(
      "the activation screen explains the revocation and keeps the key's history",
      revokedScreen.status === 200 && revokedScreen.text.includes("revoked"),
      revokedScreen.status
    );

    const restored = await adminAction({ action: "revoke", id: firstKeyId, revoked: false });
    check("restoring the key answers", restored.status === 200, restored.json.error);
    check("and says the accounts are licensed again", /licensed again/.test(restored.json.note || ""), restored.json.note);
    check("the panel is open once more", (await page("/dashboard", customer)).status === 200);
    check("and the status says activated", (await statusOf(customer)).json.code === "activated");

    /* --------------------------------------------- the admin does it for them */

    section("Live · the host redeems and releases on a customer's behalf");

    // A key that is dead, so the replacement path (rather than the "already
    // activated" refusal) is what gets exercised.
    await adminAction({ action: "revoke", id: firstKeyId });
    const forThem = await adminAction({ action: "activate", userId: customer.id, key: secondKey });
    check("the host can activate a key for an account", forThem.status === 200, forThem.json.error);
    check(
      "and the note names the account and the key",
      (forThem.json.note || "").includes(customer.email) && (forThem.json.note || "").includes(`${licenseKeyPrefix(secondKey)}…`),
      forThem.json.note
    );
    const replaced = await pool.query<{ n: number; reason: string }>(
      "SELECT count(*)::int AS n, min(released_reason) AS reason FROM license_activations WHERE user_id=$1 AND released_at IS NOT NULL",
      [customer.id]
    );
    check("the dead activation was released, not deleted", replaced.rows[0]?.n === 1, replaced.rows[0]?.n);
    check("with a reason recorded for it", (replaced.rows[0]?.reason || "").length > 10, replaced.rows[0]?.reason);
    check("the customer is licensed on the new key", (await statusOf(customer)).json.code === "activated");
    check("and its activations were counted", (await statusOf(customer)).json.activation?.masked === `${licenseKeyPrefix(secondKey)}…`);

    const seatBack = await pool.query<{ activations: number }>("SELECT activations FROM license_keys WHERE key_hash=$1", [
      createHash("sha256").update(secondKey).digest("hex"),
    ]);
    check("the replacement key is in use", seatBack.rows[0]?.activations === 1, seatBack.rows[0]?.activations);
    const oldSeat = await pool.query<{ activations: number }>("SELECT activations FROM license_keys WHERE id=$1", [firstKeyId]);
    check("while the dead key's seat went back", oldSeat.rows[0]?.activations === 0, oldSeat.rows[0]?.activations);

    const released = await adminAction({ action: "release", userId: customer.id });
    check("the host can end an activation", released.status === 200, released.json.error);
    check("and the panel closes for that account", [302, 307].includes((await page("/dashboard", customer)).status));
    const afterRelease = await statusOf(customer);
    check("which is reported as needing a key again", afterRelease.json.code === "required", afterRelease.json.code);
    check(
      "with the released run kept in the history",
      afterRelease.json.history.some((h) => h.releasedAt && h.reason.length > 0),
      afterRelease.json.history
    );
    const missing = await adminAction({ action: "release", userId: customer.id });
    check("releasing twice is refused rather than silently fine", missing.status === 404, missing.status);

    /* ------------------------------------------------------------- expiry */

    section("Live · a key that expires");

    const expiringIssued = await adminAction({
      action: "generate",
      count: 1,
      label: MARK,
      seats: 1,
      expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10),
    });
    const expiringKey = (expiringIssued.json.mintedKeys || [])[0] || "";
    check("a key with an expiry can be issued", expiringIssued.status === 201, expiringIssued.json.error);
    const activatedExpiring = await adminAction({ action: "activate", userId: second.id, key: expiringKey });
    check("and activated", activatedExpiring.status === 200, activatedExpiring.json.error);
    check("the second customer is licensed", (await page("/dashboard", second)).status === 200);
    const expiringId = await keyIdFor(`${licenseKeyPrefix(expiringKey)}…`);
    await pool.query("UPDATE license_keys SET expires_at = now() - interval '1 hour' WHERE id=$1", [expiringId]);
    const expiredStatus = await statusOf(second);
    check("once it passes, the account is locked out", expiredStatus.json.allowed === false, expiredStatus.json);
    check("with the expiry's own sentence", expiredStatus.json.message === LICENSE_MESSAGES.expired, expiredStatus.json.message);
    check("the activation is reported as expired", expiredStatus.json.activation?.state === "expired", expiredStatus.json.activation);
    check("and the panel is closed", [302, 307].includes((await page("/dashboard", second)).status));
    const afterExpiryDoc = (await (await req("/api/admin/license", admin)).json()) as {
      keys: { id: string; state: string; stateLabel: string }[];
    };
    const expiringRow = afterExpiryDoc.keys.find((k) => k.id === expiringId);
    check(
      "an expired key is listed as expired, not as usable",
      expiringRow?.state === "expired" && expiringRow?.stateLabel === "Expired",
      expiringRow
    );

    /* --------------------------------------------------------------- modes */

    section("Live · the three modes, switched from the admin panel");

    const off = await adminAction({ action: "mode", mode: "off" });
    check("the gate can be turned off", off.status === 200, off.json.error);
    check("and the answer explains what that means", /Off/.test(off.json.note || ""), off.json.note);
    check("an unlicensed account works again", (await page("/dashboard", customer)).status === 200);
    check(
      "and so do its station operations",
      (await req(`/api/stations/${station}`, customer, { method: "PATCH", body: { name: "Licence test" } })).status === 200
    );
    check("while the status endpoint says why", ["mode_off", "admin"].includes((await statusOf(customer)).json.code));

    const on = await adminAction({ action: "mode", mode: "on" });
    check("turning it on refuses an account with no key at all", on.status === 200, on.json.error);
    check(
      "which the status endpoint reports as required",
      (await statusOf(customer)).json.code === "required",
      (await statusOf(customer)).json.code
    );
    const auto = await adminAction({ action: "mode", mode: "auto" });
    check("and back to automatic", auto.status === 200 && auto.json.summary?.mode === "auto", auto.json.summary);
    check("where an issued key is what arms it", auto.json.summary?.enforced === true, auto.json.summary);

    /* ------------------------------------------------------- the real pages */

    section("Live · the pages a host and a customer actually see");

    const adminPage = await page("/admin/license", admin);
    check("Admin → Licence renders", adminPage.status === 200, adminPage.status);
    check("with the gate's own switch", adminPage.text.includes("Generate keys") && adminPage.text.includes("Issued keys"));
    check("the accounts that are licensed", adminPage.text.includes("Accounts"));
    check("and the sentence a blocked customer is shown", adminPage.text.includes(LICENSE_MESSAGES.required.slice(0, 40)));
    check("the page never prints a key in full", !adminPage.text.includes(secondKey) && !adminPage.text.includes(firstKey));
    check("but names the keys it holds", adminPage.text.includes(`${licenseKeyPrefix(secondKey)}…`));

    const adminOnActivate = await page("/activate", admin);
    check(
      "an admin who opens the activation screen is sent to the keys",
      [302, 307].includes(adminOnActivate.status) && adminOnActivate.location.includes("/admin/license"),
      { status: adminOnActivate.status, location: adminOnActivate.location }
    );

    const navPage = await page("/admin", admin);
    check("the admin navigation offers Licence", navPage.text.includes("/admin/license") && navPage.text.includes("Licence"));

    const customerRoster = (await adminAction({ action: "mode", mode: "auto" })).json.roster || [];
    const rosterRow = customerRoster.find((r) => r.email === customer.email);
    check("the roster lists the customer", !!rosterRow, customerRoster.length);
    check("as blocked while it has no key", rosterRow?.blocked === true && rosterRow?.code === "required", rosterRow);
    check("with the sentence it is shown", rosterRow?.message === LICENSE_MESSAGES.required, rosterRow?.message);

    /* --------------------------------------------------------------- tidying */

    section("Live · what the script leaves behind");

    const deleted = await adminAction({ action: "delete", id: expiringId });
    check("a key can be deleted outright", deleted.status === 200, deleted.json.error);
    check(
      "and its activations go with it",
      (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM license_activations WHERE key_id=$1", [expiringId]))
        .rows[0]?.n === 0
    );
    check("its accounts are still listed", (deleted.json.roster || []).some((r) => r.email === second.email));
  } finally {
    // Only this run's keys, matched by the label it put on them; and the mode it
    // moved. Everything else the script made is deleted by cascade with the users
    // and the station.
    await pool.query("DELETE FROM license_keys WHERE label = $1", [MARK]).catch(() => {});
    if (originalMode !== null) {
      await pool
        .query("UPDATE settings SET value=$1 WHERE key='license_enforce'", [originalMode])
        .catch(() => {});
    } else if (!modeSettingExisted) {
      await pool.query("DELETE FROM settings WHERE key='license_enforce'").catch(() => {});
    }
    await pool.query("DELETE FROM stations WHERE id=$1", [station]).catch(() => {});
    for (const p of people) {
      await pool.query("DELETE FROM users WHERE id=$1", [p.id]).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

async function main() {
  pureChecks();
  if (process.argv.includes("--pure")) {
    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    process.exit(failures === 0 ? 0 : 1);
  }
  try {
    await liveChecks();
  } catch (err) {
    failures += 1;
    console.error("\nLive checks could not run:", err instanceof Error ? err.message : err);
    console.error("(the panel answers on 127.0.0.1:3000 and shares this database — is it running?)");
  }
  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
