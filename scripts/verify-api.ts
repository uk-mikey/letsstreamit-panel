#!/usr/bin/env tsx
/**
 * Checks for the account API console (`/dashboard/api`) and the `/api/v1` calls
 * it documents.
 *
 *   npx tsx scripts/verify-api.ts               # pure checks + live checks
 *   npx tsx scripts/verify-api.ts --pure        # pure checks only
 *   npx tsx scripts/verify-api.ts --skip-page   # leave out the console's HTML render
 *
 * The console exists because the API never handed anybody a key: the one screen
 * that minted them threw the plaintext away, and nothing said which URL to call.
 * So the two things worth checking are the rules a value must satisfy to be
 * usable ({@link normalizeApiBaseUrl}, scope parsing, the catalogue) and the
 * real round trip — a key minted through the console API, stored as a hash only,
 * then accepted by `/api/v1/me`, `/api/v1/stations` and the three station views,
 * with the refusals (missing scope, another account's station, revoked key)
 * exercised rather than assumed.
 *
 * The live half needs the panel on PANEL_URL (default http://127.0.0.1:3000).
 * It creates its own accounts and stations and removes them again, including the
 * keys, which cascade with the account.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import {
  API_BASE_URL_MAX,
  API_FUNCTIONS,
  API_KEY_PLACEHOLDER,
  API_PATH,
  API_SCOPES,
  MAX_API_KEYS_PER_ACCOUNT,
  apiUrl,
  curlExample,
  defaultApiBaseUrl,
  fillStationId,
  jsExample,
  maskedApiKey,
  normalizeApiBaseUrl,
  parseScopes,
  resolveApiBaseUrl,
  scopesLabel,
  serializeScopes,
} from "../src/lib/api-console-shared";

let checks = 0;
let failures = 0;

function check(label: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) {
    console.log(`  ok  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail).slice(0, 300)}`}`);
}

function section(title: string) {
  console.log(`\n${title}`);
}

const BASE = process.env.PANEL_URL || "http://127.0.0.1:3000";

// -------------------------------------------------------------- the URL rules

const okUrl = (input: string) => {
  const res = normalizeApiBaseUrl(input);
  return res.ok ? res.value : `REFUSED: ${res.error}`;
};

section("Base URL · what a person types, and what gets stored");

check("a bare origin gets the API path", okUrl("https://radio.example.com") === `https://radio.example.com${API_PATH}`, okUrl("https://radio.example.com"));
check("a bare origin with a slash is the same thing", okUrl("https://radio.example.com/") === `https://radio.example.com${API_PATH}`);
check("a URL that already carries the path is kept", okUrl(`https://radio.example.com${API_PATH}`) === `https://radio.example.com${API_PATH}`);
check("a trailing slash is normalised away", okUrl(`https://radio.example.com${API_PATH}/`) === `https://radio.example.com${API_PATH}`);
check("a sub-path install is kept", okUrl("https://host.example/radio") === "https://host.example/radio");
check("a deeper API prefix is kept", okUrl("https://host.example/radio/api/v1") === "https://host.example/radio/api/v1");
check("a port survives", okUrl("http://192.168.1.9:3000") === `http://192.168.1.9:3000${API_PATH}`);
check("surrounding whitespace is trimmed", okUrl("  https://radio.example.com  ") === `https://radio.example.com${API_PATH}`);
check("http is accepted (a LAN install)", okUrl("http://radio.lan") === `http://radio.lan${API_PATH}`);

check("an empty value is refused (clearing is a separate action)", !normalizeApiBaseUrl("").ok && !normalizeApiBaseUrl("   ").ok);
check("a scheme-less host is refused, and the sentence says what to add", normalizeApiBaseUrl("radio.example.com").ok === false && String((normalizeApiBaseUrl("radio.example.com") as { error: string }).error).includes("https://"));
check("a non-http scheme is refused", !normalizeApiBaseUrl("ftp://radio.example.com").ok);
check("a javascript: URL is refused (it would end up in a customer's snippet)", !normalizeApiBaseUrl("javascript:alert(1)").ok);
check("a credential in the URL is refused", !normalizeApiBaseUrl("https://user:pw@radio.example.com").ok);
check("a query string is refused", !normalizeApiBaseUrl("https://radio.example.com?key=1").ok);
check("a fragment is refused", !normalizeApiBaseUrl("https://radio.example.com#x").ok);
check("an over-long URL is refused", !normalizeApiBaseUrl(`https://radio.example.com/${"x".repeat(API_BASE_URL_MAX)}`).ok);

check("nothing stored means the panel's own address", resolveApiBaseUrl("", "https://panel.example") === defaultApiBaseUrl("https://panel.example"));
check("a stored value wins", resolveApiBaseUrl("https://radio.example.com", "https://panel.example") === `https://radio.example.com${API_PATH}`);
check("a stored value that no longer parses falls back rather than breaking a snippet", resolveApiBaseUrl("ftp://nope", "https://panel.example") === defaultApiBaseUrl("https://panel.example"));
check("the default strips a trailing slash from the origin", defaultApiBaseUrl("https://panel.example/") === `https://panel.example${API_PATH}`);

// -------------------------------------------------------------- scope parsing

section("Scopes · stored as the CSV the routes read");

check("an array is kept in canonical order", JSON.stringify(parseScopes(["history", "read"])) === JSON.stringify(["read", "history"]));
check("read is always included", parseScopes(["stats"]).includes("read"));
check("an unknown scope is dropped, not stored", JSON.stringify(parseScopes(["read", "admin", "everything"])) === JSON.stringify(["read"]));
check("duplicates collapse", JSON.stringify(parseScopes(["stats", "stats", "read"])) === JSON.stringify(["read", "stats"]));
check("a CSV string works (that is the column's own shape)", JSON.stringify(parseScopes("read,stats")) === JSON.stringify(["read", "stats"]));
check("case and padding are ignored", JSON.stringify(parseScopes(" READ , History ")) === JSON.stringify(["read", "history"]));
check("nothing at all is read-only", JSON.stringify(parseScopes(undefined)) === JSON.stringify(["read"]) && JSON.stringify(parseScopes(null)) === JSON.stringify(["read"]));
check("a number is refused rather than coerced", JSON.stringify(parseScopes(7)) === JSON.stringify(["read"]));
check("the stored CSV round-trips", serializeScopes(["history", "read", "stats"]) === "read,stats,history");
check("the label names the scopes", scopesLabel("read,stats") === "Now playing & schedule · Listener statistics", scopesLabel("read,stats"));
check("every catalogue scope is a real scope", API_SCOPES.every((s) => parseScopes([s.id]).includes(s.id)));
check("and read is not offered as optional", API_SCOPES[0]?.id === "read");
check("the key cap is the documented one", MAX_API_KEYS_PER_ACCOUNT === 25);

// ------------------------------------------------------------------- key mask

section("Keys · the one thing the list may show");

check("a key is masked to its prefix", maskedApiKey("ab12cd") === "lsi_ab12cd_…", maskedApiKey("ab12cd"));
check("a missing prefix does not produce a usable-looking key", maskedApiKey("") === "lsi__…");

// ------------------------------------------------------------------ catalogue

section("Calls · the catalogue the console renders");

check("every call has a unique id", new Set(API_FUNCTIONS.map((f) => f.id)).size === API_FUNCTIONS.length);
check("every path is absolute and under the API base", API_FUNCTIONS.every((f) => f.path.startsWith("/")));
check("every method is GET or POST", API_FUNCTIONS.every((f) => f.method === "GET" || f.method === "POST"));
check(
  "every write call carries a sample body (so “Try” sends what the snippet shows)",
  API_FUNCTIONS.filter((f) => f.method === "POST").every((f) => typeof f.sampleBody === "function")
);
check("and no read call invents one", API_FUNCTIONS.filter((f) => f.method === "GET").every((f) => f.sampleBody === undefined));
check("every declared scope is a real scope", API_FUNCTIONS.every((f) => f.scope === null || parseScopes([f.scope]).includes(f.scope)));
check("paths needing a station say so", API_FUNCTIONS.filter((f) => f.path.includes("{id}")).every((f) => f.needsStation));
check(
  "and the one call that needs one from the body rather than the path is the push send",
  API_FUNCTIONS.filter((f) => !f.path.includes("{id}") && f.needsStation).map((f) => f.id).join(",") === "push-send"
);
check(
  "the key-only read calls are marked as such",
  API_FUNCTIONS.filter((f) => f.keyRequired && f.scope === null && !f.path.startsWith("/push")).map((f) => f.id).sort().join(",") === "me,stations"
);
check("now playing is offered without a key", API_FUNCTIONS.find((f) => f.id === "nowplaying")?.keyRequired === false);
check("and so is the push catalogue an app draws before signing in", API_FUNCTIONS.find((f) => f.id === "push-events")?.keyRequired === false);
check(
  "the calls that write are the push ones, and they need the push scope",
  API_FUNCTIONS.filter((f) => f.method === "POST").map((f) => f.id).join(",") === "push-register,push-send" &&
    API_FUNCTIONS.find((f) => f.id === "push-send")?.scope === "push"
);
check("registering a device needs a key but no extra scope (the app is the caller)", API_FUNCTIONS.find((f) => f.id === "push-register")?.scope === null);
check("the push scope is offered as optional, like stats and history", parseScopes(["read"]).length === 1 && API_SCOPES.some((s) => s.id === "push"));
check("and read is still the one every key has", JSON.stringify(parseScopes(["push"])) === JSON.stringify(["read", "push"]));
check("history and stats each name their scope", API_FUNCTIONS.find((f) => f.id === "history")?.scope === "history" && API_FUNCTIONS.find((f) => f.id === "stats")?.scope === "stats");
check("every call has a sentence explaining it", API_FUNCTIONS.every((f) => f.title.length > 0 && f.detail.length > 20));

check("a base and a path join with one slash", apiUrl("https://radio.example.com/api/v1", "/stations") === "https://radio.example.com/api/v1/stations");
check("a trailing slash on the base is tolerated", apiUrl("https://radio.example.com/api/v1/", "/stations") === "https://radio.example.com/api/v1/stations");
check("a path without a leading slash still joins", apiUrl("https://radio.example.com/api/v1", "stations") === "https://radio.example.com/api/v1/stations");
check("{id} is filled in only when there is one", fillStationId("/stations/{id}", "abc") === "/stations/abc" && fillStationId("/stations/{id}") === "/stations/{id}");

const curl = curlExample({ base: `https://radio.example.com${API_PATH}`, key: "lsi_ab12cd_secret", path: "/stations/{id}", stationId: "st-1" });
check("the curl snippet carries the key", curl.includes("Authorization: Bearer lsi_ab12cd_secret"));
check("the curl snippet carries the resolved URL", curl.includes("https://radio.example.com/api/v1/stations/st-1"));
check("with no key the snippet says where it goes", curlExample({ base: `https://radio.example.com${API_PATH}`, path: "/me" }).includes(API_KEY_PLACEHOLDER));
const js = jsExample({ base: `https://radio.example.com${API_PATH}`, key: "lsi_ab12cd_secret", path: "/stations/{id}", stationId: "st-1" });
check("the JS snippet is the same call", js.includes("https://radio.example.com/api/v1/stations/st-1") && js.includes("lsi_ab12cd_secret"));

if (process.argv.includes("--pure")) {
  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}
// A broken rule makes the live half meaningless — the console would be driving
// routes with a key or URL that never should have been accepted.
if (failures > 0) process.exit(1);

// ------------------------------------------------------------------ live half

async function req(
  path: string,
  init: { cookie?: string; key?: string; method?: string; body?: unknown; timeoutMs?: number } = {}
) {
  const headers: Record<string, string> = {};
  if (init.cookie) headers.Cookie = `lss_session=${init.cookie}`;
  if (init.key) headers.Authorization = `Bearer ${init.key}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: "manual",
    // Generous by default: in dev the first call to a route compiles it, which
    // on a small machine is several seconds — not the request hanging.
    signal: AbortSignal.timeout(init.timeoutMs ?? 45_000),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* an HTML page (a redirect, an error page) — the text is the evidence */
  }
  return { status: res.status, json, text };
}

async function main() {
  await ensureMigrations();
  const pool = getPool();
  const owner = { id: randomUUID(), token: randomBytes(32).toString("hex") };
  const other = { id: randomUUID(), token: randomBytes(32).toString("hex") };
  const stationA = randomUUID();
  const stationB = randomUUID();
  const foreign = randomUUID();
  const keys: string[] = [];

  try {
    for (const [i, p] of [owner, other].entries()) {
      await pool.query(
        "INSERT INTO users (id,email,password_hash,name,email_verified) VALUES ($1,$2,'no-login-password',$3,true)",
        [p.id, `verify-api-${p.id}@example.invalid`, `API verification ${i}`]
      );
      await pool.query(
        "INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')",
        [p.id, createHash("sha256").update(p.token).digest("hex")]
      );
    }
    for (const [id, who] of [
      [stationA, owner.id],
      [stationB, owner.id],
      [foreign, other.id],
    ] as const) {
      await pool.query(
        "INSERT INTO stations (id,user_id,name,port,source_password) SELECT $1,$2,'API verification',p,'fixture-not-secret' FROM generate_series(61000,65000) p WHERE NOT EXISTS (SELECT 1 FROM stations WHERE port=p) LIMIT 1",
        [id, who]
      );
    }

    section("Live · the console API");
    const auth = await req("/api/account/api-keys");
    check("a signed-out caller is refused", auth.status === 401, auth.status);

    const empty = await req("/api/account/api-keys", { cookie: owner.token });
    const emptyBody = empty.json as { keys?: unknown[]; stations?: unknown[]; baseUrl?: string; defaultBaseUrl?: string; customBaseUrl?: string } | null;
    check("a fresh account has no keys", empty.status === 200 && emptyBody?.keys?.length === 0, empty.status);
    check("and its URL is the panel's own", emptyBody?.baseUrl === emptyBody?.defaultBaseUrl && String(emptyBody?.baseUrl).endsWith(API_PATH), emptyBody?.baseUrl);
    check("and it can scope a key to its own stations", emptyBody?.stations?.length === 2, emptyBody?.stations);

    const created = await req("/api/account/api-keys", {
      cookie: owner.token,
      body: { name: "Verify all", scope: "all", scopes: ["read", "stats", "history", "admin"] },
    });
    const createdBody = created.json as { key?: string; masked?: string; scopes?: string[]; stationId?: string | null } | null;
    check("a key is minted", created.status === 201 && !!createdBody?.key, created.status);
    const fullKey = String(createdBody?.key ?? "");
    keys.push(fullKey);
    check("it is the documented shape", /^lsi_[a-f0-9]{6}_[A-Za-z0-9_-]{24,}$/.test(fullKey), fullKey.slice(0, 14));
    check("an unknown scope is not granted", JSON.stringify(createdBody?.scopes) === JSON.stringify(["read", "stats", "history"]), createdBody?.scopes);
    check("the response shows the mask, never a second copy of the secret", createdBody?.masked === maskedApiKey(fullKey.split("_")[1] as string), createdBody?.masked);

    const stored = await pool.query<{ key_hash: string; prefix: string; scopes: string; user_id: string }>(
      "SELECT key_hash, prefix, scopes, user_id FROM api_keys WHERE user_id=$1",
      [owner.id]
    );
    check("exactly one row was written", stored.rows.length === 1, stored.rows.length);
    check("only a hash is stored", stored.rows[0]?.key_hash === createHash("sha256").update(fullKey).digest("hex"), stored.rows[0]?.key_hash?.slice(0, 12));
    check("the plaintext appears in no column", !JSON.stringify(stored.rows[0]).includes(fullKey.split("_")[2] as string));
    check("the scopes are stored as CSV", stored.rows[0]?.scopes === "read,stats,history", stored.rows[0]?.scopes);

    const listed = await req("/api/account/api-keys", { cookie: owner.token });
    const listedBody = listed.json as { keys?: { masked?: string; scopesLabel?: string; stationName?: string | null }[] } | null;
    check("the list shows the mask", listedBody?.keys?.[0]?.masked === createdBody?.masked, listedBody?.keys?.[0]);
    check("and names the scopes in words", String(listedBody?.keys?.[0]?.scopesLabel).includes("Track history"), listedBody?.keys?.[0]?.scopesLabel);

    const noName = await req("/api/account/api-keys", { cookie: owner.token, body: { name: "  " } });
    check("a key without a name is refused", noName.status === 400, noName.status);
    const foreignStation = await req("/api/account/api-keys", {
      cookie: owner.token,
      body: { name: "Not mine", scope: "station", stationId: foreign },
    });
    check("a key cannot be scoped to somebody else's station", foreignStation.status === 404, foreignStation.status);

    section("Live · the custom API URL");
    const saved = await req("/api/account/api-url", { cookie: owner.token, method: "PUT", body: { url: "https://radio.example.test" } });
    const savedBody = saved.json as { baseUrl?: string; customBaseUrl?: string } | null;
    check("a bare address is stored with the API path", savedBody?.baseUrl === `https://radio.example.test${API_PATH}`, savedBody?.baseUrl);
    const readBack = await req("/api/account/api-url", { cookie: owner.token });
    check("and reads back the same", (readBack.json as { baseUrl?: string } | null)?.baseUrl === savedBody?.baseUrl);
    const badUrl = await req("/api/account/api-url", { cookie: owner.token, method: "PUT", body: { url: "ftp://nope" } });
    check("an unusable address is refused with a sentence", badUrl.status === 400 && !!badUrl.json?.error, badUrl.json?.error);
    const cleared = await req("/api/account/api-url", { cookie: owner.token, method: "PUT", body: { url: "" } });
    check("clearing falls back to the panel's own address", (cleared.json as { baseUrl?: string; customBaseUrl?: string } | null)?.customBaseUrl === "" && String((cleared.json as { baseUrl?: string } | null)?.baseUrl).includes("127.0.0.1"), (cleared.json as { baseUrl?: string } | null)?.baseUrl);

    // Skippable: rendering the console compiles a page plus its client bundle,
    // which on a small dev machine is by far the heaviest request here and can
    // take the whole run past a CI timeout. Everything it asserts is also what
    // the API sections below prove; `--skip-page` is for a machine that cannot
    // afford both, never for a passing suite.
    if (!process.argv.includes("--skip-page")) {
      section("Live · the panel's own page");
      const page = await req("/dashboard/api", { cookie: owner.token, timeoutMs: 90_000 });
      check("the console renders for the signed-in account", page.status === 200, page.status);
      check("it shows the URL section", page.text.includes("Your API URL"));
      check("it shows the key list", page.text.includes("API keys") && page.text.includes(createdBody?.masked ?? "nope"));
      check("it offers the calls", page.text.includes("What you can call") && page.text.includes("Bearer"));
      check("and the snippet builder", page.text.includes("Copy a snippet"));
      const signedOut = await req("/dashboard/api");
      check("a signed-out visitor is sent to sign-in", signedOut.status === 307 || signedOut.status === 302, signedOut.status);
    }

    section("Live · the calls a key authorises");
    const noKey = await req("/api/v1/me");
    check("a key is required for /me", noKey.status === 401, noKey.status);
    const me = await req("/api/v1/me", { key: fullKey });
    const meBody = me.json as {
      account?: { email?: string };
      key?: { masked?: string; scopes?: string[]; scopesLabel?: string };
      baseUrl?: string;
    } | null;
    check("/me names the account", me.status === 200 && meBody?.account?.email === `verify-api-${owner.id}@example.invalid`, meBody?.account);
    check("and the key's own scopes", meBody?.key?.scopesLabel?.includes("Track history") === true, meBody?.key?.scopesLabel);
    check("and the base URL it is reached on", String(meBody?.baseUrl).endsWith(API_PATH), meBody?.baseUrl);
    const viaQuery = await req(`/api/v1/me?api_key=${fullKey}`);
    check("the documented query-parameter form works too", viaQuery.status === 200, viaQuery.status);
    const wrongKey = await req("/api/v1/me", { key: "lsi_abcdef_not-a-real-key-000000000000" });
    check("a made-up key is refused", wrongKey.status === 401, wrongKey.status);

    const stations = await req("/api/v1/stations", { key: fullKey });
    const stationsBody = stations.json as { count?: number; stations?: { id?: string; urls?: { api?: string } }[] } | null;
    check("the list is exactly the key's own account", stationsBody?.count === 2, stationsBody?.count);
    check("it never lists another account's station", !stations.text.includes(foreign), stationsBody);
    check("and each row links to its own detail document", String(stationsBody?.stations?.[0]?.urls?.api).includes(`/api/v1/stations/${stationA}`), stationsBody?.stations?.[0]?.urls);

    const openNow = await req(`/api/v1/stations/${stationA}`);
    check("now playing answers without a key", openNow.status === 200 && !!openNow.json?.nowplaying, openNow.status);
    const bogus = await req(`/api/v1/stations/${stationA}?view=everything`, { key: fullKey });
    check("an unknown view is refused and the real ones are named", bogus.status === 400 && String(bogus.json?.error).includes("stats"), bogus.json?.error);

    const history = await req(`/api/v1/stations/${stationA}?view=history`, { key: fullKey });
    check("history answers with the key", history.status === 200 && Array.isArray(history.json?.recent), history.status);
    const stats = await req(`/api/v1/stations/${stationA}?view=stats&hours=24`, { key: fullKey });
    check("stats answers with the key (the view that used to be documented and missing)", stats.status === 200 && Array.isArray(stats.json?.stats) && typeof stats.json?.allTimePeak === "number", stats.status);
    const clamped = await req(`/api/v1/stations/${stationA}?view=stats&hours=999`, { key: fullKey });
    check("the stats window is clamped, not accepted", clamped.json?.hours === 168, clamped.json?.hours);

    section("Live · the refusals a customer will hit");
    const readOnly = await req("/api/account/api-keys", { cookie: owner.token, body: { name: "Verify read-only", scope: "all", scopes: ["read"] } });
    const readOnlyKey = String((readOnly.json as { key?: string } | null)?.key ?? "");
    keys.push(readOnlyKey);
    const readOnlyHistory = await req(`/api/v1/stations/${stationA}?view=history`, { key: readOnlyKey });
    check("a key without the history scope is refused, and told which scope it needs", readOnlyHistory.status === 403 && String(readOnlyHistory.json?.error).includes("history"), readOnlyHistory.json?.error);
    const readOnlyMe = await req("/api/v1/me", { key: readOnlyKey });
    check("but the same key can still identify itself", readOnlyMe.status === 200, readOnlyMe.status);

    const scoped = await req("/api/account/api-keys", { cookie: owner.token, body: { name: "Verify station-scoped", scope: "station", stationId: stationA } });
    const scopedKey = String((scoped.json as { key?: string } | null)?.key ?? "");
    keys.push(scopedKey);
    const scopedList = await req("/api/v1/stations", { key: scopedKey });
    check("a station-scoped key lists exactly one station", (scopedList.json as { count?: number } | null)?.count === 1, (scopedList.json as { count?: number } | null)?.count);
    const scopedOther = await req(`/api/v1/stations/${stationB}?view=history`, { key: scopedKey });
    check("and is refused on another of its owner's stations", scopedOther.status === 403, scopedOther.status);
    const notMine = await req(`/api/v1/stations/${foreign}?view=history`, { key: fullKey });
    check("an account-wide key is refused on a stranger's station", notMine.status === 403, notMine.status);
    const ownerSession = await req(`/api/v1/stations/${stationA}?view=stats`, { cookie: owner.token });
    check("the owner's own session reads the same document (the dashboard path)", ownerSession.status === 200, ownerSession.status);

    section("Live · revoking");
    const keyId = String(stored.rows[0] && (listedBody?.keys?.[0] as { id?: string })?.id);
    const revoked = await req(`/api/account/api-keys/${keyId}`, { cookie: owner.token, method: "DELETE" });
    check("the key is revoked", revoked.status === 200, revoked.status);
    const afterRevoke = await req("/api/v1/me", { key: fullKey });
    check("and stops working on the very next call", afterRevoke.status === 401, afterRevoke.status);
    const twice = await req(`/api/account/api-keys/${keyId}`, { cookie: owner.token, method: "DELETE" });
    check("revoking it again is a 404, not an error", twice.status === 404, twice.status);
    const foreignRevoke = await req(`/api/account/api-keys/${keyId}`, { cookie: other.token, method: "DELETE" });
    check("another account cannot revoke a key it does not own", foreignRevoke.status === 404, foreignRevoke.status);
  } finally {
    for (const id of [stationA, stationB, foreign]) await pool.query("DELETE FROM stations WHERE id=$1", [id]);
    for (const p of [owner, other]) await pool.query("DELETE FROM users WHERE id=$1", [p.id]);
    await pool.end();
  }

  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
