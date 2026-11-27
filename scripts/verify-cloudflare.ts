#!/usr/bin/env tsx
/**
 * Checks for the Cloudflare proxy feature — `src/lib/cloudflare-shared.ts` (the
 * decision layer) and `src/lib/cloudflare.ts` (the API client).
 *
 *   npx tsx scripts/verify-cloudflare.ts
 *
 * Two things are worth guarding here, and neither is visible in the admin UI:
 *
 *   * **Which record an operator is about to flip.** Turning the orange cloud
 *     off for the wrong hostname takes the panel offline, and a zone commonly
 *     holds both `example.com` and a `*.example.com` that serves the panel. The
 *     matching rule is therefore exercised directly.
 *
 *   * **What a token that lacks a scope does.** Cloudflare answers with a 400
 *     carrying code 10000 and the words "Authentication error", which tells an
 *     operator nothing about which permission to add. The client is run against
 *     canned API payloads through an injected `fetch`, so the request bodies,
 *     the parsing and the permission mapping are all checked for real — with no
 *     credentials and without touching a live DNS zone.
 *
 * The synchronous half runs on import (like scripts/verify-site.ts); the half
 * that talks to the client runs in `main()`, so nothing depends on top-level
 * await.
 */

import {
  bustCloudflareCache,
  cfRequest,
  cloudflareConfigured,
  cloudflareProxySnapshot,
  cloudflareZone,
  createDnsRecord,
  listDnsRecords,
  setRecordProxied,
  setZoneSslMode,
  toDnsRecord,
  zoneSslMode,
  type CfFetch,
} from "../src/lib/cloudflare";
import {
  SSL_MODES,
  canDisableProxy,
  canEnableProxy,
  cloudflareErrorMessage,
  describeProxyState,
  isIpLiteral,
  normalizeHost,
  originMatches,
  pickRecord,
  proxiableType,
  recordNameFor,
  recordServesHost,
  sameHostname,
  sslModeLabel,
  sslModeProxiesSafely,
  ttlLabel,
  validSslMode,
  type DnsRecord,
} from "../src/lib/cloudflare-shared";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const rec = (over: Partial<DnsRecord> = {}): DnsRecord => ({
  id: "r1",
  type: "A",
  name: "panel.example.com",
  content: "203.0.113.10",
  proxied: true,
  proxiable: true,
  ttl: 1,
  ...over,
});

/* ------------------------------------------------------------------ hosts */

section("Hosts · what a hostname compares as");

check("case is folded", normalizeHost("Panel.Example.COM") === "panel.example.com");
check("a trailing dot is dropped", normalizeHost("panel.example.com.") === "panel.example.com");
check("a port is dropped", normalizeHost("panel.example.com:3000") === "panel.example.com");
check("an IPv6 literal in brackets loses them", normalizeHost("[2606:4700::1]") === "2606:4700::1");
check("a bare IPv6 literal is left alone", normalizeHost("2606:4700::1") === "2606:4700::1");
check("whitespace is trimmed", normalizeHost("  panel.example.com  ") === "panel.example.com");
check("an empty value stays empty", normalizeHost(null) === "" && normalizeHost("   ") === "");

check("the same host compares equal across forms", sameHostname("Panel.example.com:443", "panel.example.com."));
check("different hosts do not", sameHostname("a.example.com", "b.example.com") === false);
check("two empty values are not 'the same host'", sameHostname("", "") === false);

/* ---------------------------------------------------------------- matching */

section("Matching · which record serves this hostname");

check("an exact name matches exactly", recordServesHost("panel.example.com", "panel.example.com") === "exact");
check("a wildcard covers one label", recordServesHost("*.example.com", "panel.example.com") === "wildcard");
check("a wildcard is not exact", recordServesHost("*.example.com", "example.com") === null);
check("a wildcard does not cover two labels", recordServesHost("*.example.com", "a.b.example.com") === null);
check("an unrelated name does not match", recordServesHost("shop.example.com", "panel.example.com") === null);
check("a parent zone is not a match", recordServesHost("example.com", "panel.example.com") === null);
check("matching is case-insensitive", recordServesHost("PANEL.example.com", "panel.example.com") === "exact");
check("an empty name matches nothing", recordServesHost("", "panel.example.com") === null);

section("Matching · the record an operator means");

const zoneRecords: DnsRecord[] = [
  rec({ id: "apex", name: "example.com", content: "203.0.113.10" }),
  rec({ id: "wild", name: "*.example.com", type: "CNAME", content: "example.com" }),
  rec({ id: "www", name: "www.example.com", content: "203.0.113.10" }),
  rec({ id: "other", name: "shop.example.com", content: "203.0.113.99" }),
];

check("an exact record wins over a wildcard", pickRecord(zoneRecords, "www.example.com")?.id === "www");
check("a host with only a wildcard gets the wildcard", pickRecord(zoneRecords, "panel.example.com")?.id === "wild");
check("a host with neither is not guessed", pickRecord(zoneRecords, "nope.other.test") === null);
check("the apex resolves to its own record", pickRecord(zoneRecords, "example.com")?.id === "apex");
check("a different subdomain gets its own record", pickRecord(zoneRecords, "shop.example.com")?.id === "other");
check("an empty zone finds nothing", pickRecord([], "panel.example.com") === null);

// An A and a TXT may share a name; only the A has an orange cloud, so the
// proxiable one has to be the record the panel offers to flip.
const shared: DnsRecord[] = [
  rec({ id: "txt", type: "TXT", content: "v=spf1 -all", proxiable: false, proxied: false }),
  rec({ id: "a", type: "A", content: "203.0.113.10" }),
];
check("a proxiable record wins over a non-proxiable one of the same name", pickRecord(shared, "panel.example.com")?.id === "a");

// Two overlapping wildcards: DNS itself picks the longer, more specific one.
const nested: DnsRecord[] = [
  rec({ id: "outer", name: "*.example.com", type: "CNAME", content: "example.com" }),
  rec({ id: "inner", name: "*.panel.example.com", type: "CNAME", content: "panel.example.com" }),
];
check("the more specific wildcard wins", pickRecord(nested, "a.panel.example.com")?.id === "inner");
check("a DNS-only record is still found", pickRecord([rec({ proxied: false, ttl: 300 })], "panel.example.com")?.proxied === false);

/* ------------------------------------------------------------------ types */

section("Records · what Cloudflare will and will not proxy");

check("A is proxiable", proxiableType("A"));
check("AAAA is proxiable", proxiableType("AAAA"));
check("CNAME is proxiable", proxiableType("CNAME"));
check("lower case is accepted", proxiableType("cname"));
check("TXT is not", proxiableType("TXT") === false);
check("MX is not", proxiableType("MX") === false);
check("NS is not", proxiableType("NS") === false);
check("an empty type is not", proxiableType("") === false);

check("a missing `proxiable` is derived from the type", toDnsRecord({ id: "x", name: "a.example.com", type: "A" })?.proxiable === true);
check("and denied for a TXT", toDnsRecord({ id: "x", name: "a.example.com", type: "TXT" })?.proxiable === false);
check("a record without an id is dropped", toDnsRecord({ name: "a.example.com", type: "A" }) === null);
check("a record without a name is dropped", toDnsRecord({ id: "x", type: "A" }) === null);
check("a null payload is dropped", toDnsRecord(null) === null);
check("the proxy flag defaults to false", toDnsRecord({ id: "x", name: "a.example.com", type: "A" })?.proxied === false);

check("the record name for the apex is @", recordNameFor("example.com", "example.com") === "@");
check("a subdomain of the zone keeps its name", recordNameFor("panel.example.com", "example.com") === "panel.example.com");
check("a name outside the zone is sent as-is", recordNameFor("panel.other.test", "example.com") === "panel.other.test");
check("an empty host has no record name", recordNameFor("", "example.com") === "");

check("an auto TTL reads as Auto", ttlLabel(1) === "Auto");
check("a fixed TTL keeps its seconds", ttlLabel(300) === "300s");
check("a missing TTL prints a dash", ttlLabel(0) === "—" && ttlLabel(null) === "—");

/* -------------------------------------------------------------- addresses */

section("Addresses · the origin a record would point at");

check("a plain IPv4 is an address", isIpLiteral("203.0.113.10"));
check("an IPv4 with an out-of-range octet is not", isIpLiteral("203.0.113.300") === false);
check("a three-part IPv4 is not", isIpLiteral("203.0.113") === false);
check("a full IPv6 is an address", isIpLiteral("2606:4700:4700::1111"));
check("a compressed IPv6 is an address", isIpLiteral("::1"));
check("an IPv4 with a port still reads as an address", isIpLiteral("203.0.113.10:3000"));
check("a hostname is not an address", isIpLiteral("panel.example.com") === false);
check("an empty value is not an address", isIpLiteral("") === false);
check("two :: groups are rejected", isIpLiteral("2606::4700::1") === false);

/* --------------------------------------------------------------- ssl mode */

section("SSL mode · the setting a proxied record depends on");

check("Full (strict) carries a proxied origin", sslModeProxiesSafely("strict"));
check("Full does too", sslModeProxiesSafely("full"));
check("Flexible does not", sslModeProxiesSafely("flexible") === false);
check("Off does not", sslModeProxiesSafely("off") === false);
check("an unreadable mode is not assumed safe", sslModeProxiesSafely(null) === false);

check("strict is a valid mode", validSslMode("strict"));
check("flexible is a valid mode", validSslMode("flexible"));
check("an invented mode is refused", validSslMode("strictish") === false);
check("a non-string is refused", validSslMode(1) === false);
check("an empty value is refused", validSslMode("") === false);

check("every mode has a label and a note", SSL_MODES.every((m) => m.label.length > 0 && m.note.length > 0));
check("the modes are unique", new Set(SSL_MODES.map((m) => m.id)).size === SSL_MODES.length);
check("strict reads as Full (strict)", sslModeLabel("strict") === "Full (strict)");
check("an unknown mode reads as Unknown", sslModeLabel("nonsense") === "Unknown");

/* ------------------------------------------------------------ the states */

section("The proxy state · what the panel offers");

const base = { configured: true, zone: { name: "example.com" }, host: "panel.example.com", sslMode: "strict" };
const asName = (v: unknown) => v as { name: string };
const asWarn = (v: unknown) => v as { sslWarning: boolean };

check("no credentials means unconfigured", describeProxyState({ ...base, configured: false, record: null }).state === "unconfigured");
check("an unreadable zone is reported, not ignored", describeProxyState({ ...base, zone: null, zoneError: "denied", record: null }).state === "no-zone");
check("a missing record points at the name to create", describeProxyState({ ...base, record: null }).state === "no-record");
check("the name to create is the hostname", asName(describeProxyState({ ...base, record: null })).name === "panel.example.com");
check("the apex suggests @", asName(describeProxyState({ ...base, host: "example.com", record: null })).name === "@");
check("a DNS-only record can be proxied", describeProxyState({ ...base, record: rec({ proxied: false }) }).state === "dns-only");
check("a proxied record reads as proxied", describeProxyState({ ...base, record: rec() }).state === "proxied");
check("a TXT record is refused rather than offered", describeProxyState({ ...base, record: rec({ type: "TXT", proxiable: false }) }).state === "not-proxiable");

check("a proxied record on Flexible warns", asWarn(describeProxyState({ ...base, record: rec(), sslMode: "flexible" })).sslWarning === true);
check("a proxied record on Full (strict) does not warn", asWarn(describeProxyState({ ...base, record: rec() })).sslWarning === false);
check("an unreadable SSL mode warns rather than assuming", asWarn(describeProxyState({ ...base, record: rec(), sslMode: null })).sslWarning === true);
check("a DNS-only record never warns about SSL", describeProxyState({ ...base, record: rec({ proxied: false }), sslMode: "flexible" }).state === "dns-only");

check("a missing record offers Enable", canEnableProxy(describeProxyState({ ...base, record: null })));
check("a DNS-only record offers Enable", canEnableProxy(describeProxyState({ ...base, record: rec({ proxied: false }) })));
check("a proxied record offers Disable", canDisableProxy(describeProxyState({ ...base, record: rec() })));
check("a proxied record does not offer Enable too", canEnableProxy(describeProxyState({ ...base, record: rec() })) === false);
const notProxiable = describeProxyState({ ...base, record: rec({ type: "MX", proxiable: false }) });
check("a non-proxiable record offers neither", !canEnableProxy(notProxiable) && !canDisableProxy(notProxiable));
check("a wildcard record is what gets flipped", pickRecord([rec({ id: "w", name: "*.example.com", type: "CNAME" })], "panel.example.com")?.id === "w");

/* ------------------------------------------------------- origin pointing */

section("Origin · does the live record still point here");

check("a matching A record matches", originMatches(rec({ content: "203.0.113.10" }), "203.0.113.10") === true);
check("a different address does not", originMatches(rec({ content: "198.51.100.7" }), "203.0.113.10") === false);
check("a CNAME is not comparable", originMatches(rec({ type: "CNAME", content: "example.com" }), "203.0.113.10") === null);
check("no record is not comparable", originMatches(null, "203.0.113.10") === null);
check("no known origin is not comparable", originMatches(rec(), null) === null);
check("an address with a port still compares", originMatches(rec({ content: "203.0.113.10" }), "203.0.113.10:3000") === true);

/* ------------------------------------------------------------ error copy */

section("Failure copy · every code says what to do");

const codes = ["not_configured", "unauthorized", "forbidden", "not_found", "rate_limited", "api", "network"] as const;
check("every code has a sentence", codes.every((code) => cloudflareErrorMessage(code).length > 20));
check("the messages are distinct", new Set(codes.map((c) => cloudflareErrorMessage(c))).size === codes.length);
check("a permission failure names the scope to add", cloudflareErrorMessage("forbidden").includes("Zone → DNS → Edit"));
check("and the SSL scope too", cloudflareErrorMessage("forbidden").includes("Zone → Zone Settings → Edit"));
check("an unconfigured panel names the variables", cloudflareErrorMessage("not_configured").includes("CLOUDFLARE_API_TOKEN") && cloudflareErrorMessage("not_configured").includes("CLOUDFLARE_ZONE_ID"));
check("an unknown zone points at the zone id", cloudflareErrorMessage("not_found").includes("CLOUDFLARE_ZONE_ID"));
check("a raw detail is quoted when there is one", cloudflareErrorMessage("api", "boom").includes("boom"));
check("and a generic sentence when there is not", cloudflareErrorMessage("api") === "Cloudflare refused that request.");

/* ---------------------------------------------------------------- client */

const ENV = { CLOUDFLARE_API_TOKEN: "test-token", CLOUDFLARE_ZONE_ID: "zone-abc" };
type Route = { status?: number; body: unknown };
type Stub = (url: string, init: RequestInit) => Route | null;

/** A fake api.cloudflare.com that records every request it is handed. */
function stubFetch(route: Stub) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: CfFetch = async (url, init) => {
    calls.push({ url, init });
    const matched = route(url, init);
    if (!matched) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(matched.body), {
      status: matched.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetchImpl, calls };
}

const zonePayload = {
  success: true,
  result: { id: "zone-abc", name: "example.com", status: "active", plan: { name: "Free Website" } },
};
const recordPayload = {
  success: true,
  result: [
    { id: "r1", type: "A", name: "panel.example.com", content: "203.0.113.10", proxied: true, proxiable: true, ttl: 1 },
  ],
};
const sslPayload = { success: true, result: { value: "strict" } };

async function main() {
  section("The client · is it configured");

  check("no token means not configured", cloudflareConfigured({ CLOUDFLARE_ZONE_ID: "zone-abc" }) === false);
  check("no zone id means not configured", cloudflareConfigured({ CLOUDFLARE_API_TOKEN: "t" }) === false);
  check("both means configured", cloudflareConfigured(ENV));

  section("The client · a request it builds");

  {
    const { fetchImpl, calls } = stubFetch(() => ({ body: sslPayload }));
    const result = await zoneSslMode({ env: ENV, fetchImpl });
    const call = calls[0];
    const headers = call?.init.headers as Record<string, string> | undefined;
    check("the SSL mode is read from result.value", result.ok && result.value === "strict", result);
    check("the zone id is in the URL", call?.url === "https://api.cloudflare.com/client/v4/zones/zone-abc/settings/ssl", call?.url);
    check("the token is sent as a bearer", headers?.Authorization === "Bearer test-token");
    check("a GET carries no body", call?.init.body === undefined);
    check("the request is not cached", call?.init.cache === "no-store");
  }

  {
    bustCloudflareCache();
    const { fetchImpl } = stubFetch(() => ({ body: zonePayload }));
    const result = await cloudflareZone({ env: ENV, fetchImpl });
    check("the zone is reported as ok", result.ok && result.name === "example.com" && result.checked);
    check("the zone's status and plan come through", result.status === "active" && result.plan === "Free Website");
  }

  {
    bustCloudflareCache();
    const { fetchImpl, calls } = stubFetch(() => ({ body: zonePayload }));
    await cloudflareZone({ env: ENV, fetchImpl });
    await cloudflareZone({ env: ENV, fetchImpl });
    check("the zone is cached so page loads stay cheap", calls.length === 1, calls.length);
    bustCloudflareCache();
    await cloudflareZone({ env: ENV, fetchImpl });
    check("busting the cache forces a re-read", calls.length === 2, calls.length);
  }

  section("The client · creating a record");

  {
    const { fetchImpl, calls } = stubFetch(() => ({
      body: { success: true, result: { id: "new1", type: "A", name: "panel.example.com", content: "203.0.113.10", proxied: true, proxiable: true, ttl: 1 } },
    }));
    const result = await createDnsRecord(
      { name: "panel.example.com", type: "A", content: "203.0.113.10", proxied: true },
      { env: ENV, fetchImpl }
    );
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    check("the record comes back parsed", result.ok && result.value.id === "new1" && result.value.proxied, result);
    check("it is a POST to the records endpoint", calls[0]?.init.method === "POST" && calls[0]?.url.endsWith("/dns_records"));
    check("a proxied record is sent with proxied:true", body.proxied === true);
    check("and with Cloudflare's automatic TTL", body.ttl === 1, body.ttl);
    check("the name and address are sent verbatim", body.name === "panel.example.com" && body.content === "203.0.113.10");
  }

  {
    const { fetchImpl, calls } = stubFetch(() => ({
      body: { success: true, result: { id: "new2", type: "A", name: "panel.example.com", content: "203.0.113.10", proxied: false, ttl: 300 } },
    }));
    await createDnsRecord(
      { name: "panel.example.com", type: "A", content: "203.0.113.10", proxied: false },
      { env: ENV, fetchImpl }
    );
    check("a DNS-only record keeps a real TTL", JSON.parse(String(calls[0]?.init.body)).ttl === 300);
  }

  section("The client · the proxy switch");

  {
    const { fetchImpl, calls } = stubFetch(() => ({
      body: { success: true, result: { id: "r1", type: "A", name: "panel.example.com", content: "203.0.113.10", proxied: true, proxiable: true, ttl: 1 } },
    }));
    const result = await setRecordProxied("r1", true, { env: ENV, fetchImpl });
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    check("switching on is a PATCH of that record", calls[0]?.init.method === "PATCH" && Boolean(calls[0]?.url.endsWith("/dns_records/r1")), calls[0]?.url);
    check("proxied:true is sent", body.proxied === true);
    check("the TTL moves to Auto with the flag", body.ttl === 1, body.ttl);
    check("the updated record is returned", result.ok && result.value.proxied === true);
  }

  {
    const { fetchImpl, calls } = stubFetch(() => ({
      body: { success: true, result: { id: "r1", type: "A", name: "panel.example.com", content: "203.0.113.10", proxied: false, proxiable: true, ttl: 300 } },
    }));
    await setRecordProxied("r1", false, { env: ENV, fetchImpl });
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    check("switching off sends proxied:false", body.proxied === false);
    check("and restores a concrete TTL, which Cloudflare requires", body.ttl === 300, body.ttl);
  }

  section("The client · writing the SSL mode");

  {
    const { fetchImpl, calls } = stubFetch(() => ({ body: sslPayload }));
    const result = await setZoneSslMode("strict", { env: ENV, fetchImpl });
    check("it is a PATCH to the ssl setting", calls[0]?.init.method === "PATCH" && Boolean(calls[0]?.url.endsWith("/settings/ssl")));
    check("the mode is sent as value", JSON.parse(String(calls[0]?.init.body)).value === "strict");
    check("the stored mode is returned", result.ok && result.value === "strict");
  }

  section("The client · a token that lacks a scope");

  const failuresTable: [string, Route, string][] = [
    ["400 + code 10000 reads as an invalid token", { status: 400, body: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } }, "unauthorized"],
    ["9109 reads as an invalid token", { status: 403, body: { success: false, errors: [{ code: 9109, message: "Invalid access token" }] } }, "unauthorized"],
    ["a bare 403 reads as a missing permission", { status: 403, body: { success: false, errors: [{ code: 0, message: "Forbidden" }] } }, "forbidden"],
    ["401 reads as unauthorized", { status: 401, body: { success: false, errors: [] } }, "unauthorized"],
    ["404 + code 1001 reads as a wrong zone id", { status: 404, body: { success: false, errors: [{ code: 1001, message: "Invalid zone identifier" }] } }, "not_found"],
    ["429 reads as rate limiting", { status: 429, body: { success: false, errors: [] } }, "rate_limited"],
    ["a 500 reads as a generic API failure", { status: 500, body: { errors: [{ message: "Internal error" }] } }, "api"],
  ];
  for (const [label, route, expected] of failuresTable) {
    const { fetchImpl } = stubFetch(() => route);
    const result = await cfRequest<unknown>({ token: "t", zoneId: "zone-abc" }, "/zones/zone-abc/dns_records", { fetchImpl });
    check(label, !result.ok && result.code === expected, result);
  }

  {
    const fetchImpl: CfFetch = async () => {
      throw new Error("ENOTFOUND api.cloudflare.com");
    };
    const result = await cfRequest<unknown>({ token: "t", zoneId: "zone-abc" }, "/zones/zone-abc/dns_records", { fetchImpl });
    check("an unreachable API reads as a network failure", !result.ok && result.code === "network", result);
  }

  {
    const { fetchImpl } = stubFetch(() => ({ body: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } }));
    const result = await listDnsRecords({ env: ENV, fetchImpl });
    check("a refused record list is not reported as an empty zone", !result.ok && result.code === "unauthorized", result);
  }

  section("The client · the assembled snapshot");

  {
    const { fetchImpl } = stubFetch((url) => {
      if (url.includes("/dns_records")) return { body: recordPayload };
      if (url.includes("/settings/ssl")) return { body: sslPayload };
      return { body: zonePayload };
    });
    bustCloudflareCache();
    const snap = await cloudflareProxySnapshot({ host: "panel.example.com", originIp: "203.0.113.10" }, { env: ENV, fetchImpl });
    check("the zone is named", snap.zoneName === "example.com");
    check("the record serving the host is found", snap.record?.id === "r1", snap.record);
    check("it reads as proxied", snap.state.state === "proxied", snap.state);
    check("the panel offers to turn it off", snap.canDisable && !snap.canEnable);
    check("the SSL mode is read and labelled", snap.sslMode === "strict" && snap.sslLabel === "Full (strict)");
    check("no warning on Full (strict)", snap.error === null && (snap.state.state === "proxied" ? snap.state.sslWarning === false : false));
    check("the origin is seen to match", snap.originMatches === true);
    check("the hostname is echoed for the UI", snap.host === "panel.example.com");
  }

  {
    const { fetchImpl } = stubFetch((url) => {
      if (url.includes("/dns_records")) {
        return { body: { success: true, result: [{ id: "r9", type: "A", name: "panel.example.com", content: "198.51.100.7", proxied: false, proxiable: true, ttl: 300 }] } };
      }
      if (url.includes("/settings/ssl")) return { body: sslPayload };
      return { body: zonePayload };
    });
    bustCloudflareCache();
    const snap = await cloudflareProxySnapshot({ host: "panel.example.com", originIp: "203.0.113.10" }, { env: ENV, fetchImpl });
    check("a DNS-only record offers Enable", snap.state.state === "dns-only" && snap.canEnable && !snap.canDisable);
    check("a stale origin is reported rather than hidden", snap.originMatches === false);
  }

  {
    const { fetchImpl } = stubFetch((url) =>
      url.includes("/dns_records")
        ? { body: { success: true, result: [] } }
        : url.includes("/settings/ssl")
          ? { body: sslPayload }
          : { body: zonePayload }
    );
    bustCloudflareCache();
    const snap = await cloudflareProxySnapshot({ host: "panel.example.com" }, { env: ENV, fetchImpl });
    check("an empty zone offers to create the record", snap.state.state === "no-record", snap.state);
    check("and names it for the operator", snap.state.state === "no-record" && snap.state.name === "panel.example.com");
    check("no origin ip means the comparison is unknown", snap.originMatches === null);
  }

  {
    // The zone is readable but DNS is not: the panel must say so rather than
    // presenting an empty record list as if the hostname had no record.
    const { fetchImpl } = stubFetch((url) =>
      url.includes("/dns_records")
        ? { status: 403, body: { success: false, errors: [{ code: 0, message: "Forbidden" }] } }
        : url.includes("/settings/ssl")
          ? { body: sslPayload }
          : { body: zonePayload }
    );
    bustCloudflareCache();
    const snap = await cloudflareProxySnapshot({ host: "panel.example.com" }, { env: ENV, fetchImpl });
    check("a denied record list is reported as an error", snap.error?.code === "forbidden", snap.error);
    check("with the scope to add named in the message", (snap.error?.message || "").includes("Zone → DNS → Edit"));
    check("and the zone is still shown", snap.zoneName === "example.com");
    check("nothing is offered as clickable", !snap.canEnable && !snap.canDisable);
  }

  {
    // Zone:Read only — the record list works, the SSL setting does not. That is
    // a usable panel, so it must not be treated as a failure of the feature.
    const { fetchImpl } = stubFetch((url) =>
      url.includes("/dns_records")
        ? { body: recordPayload }
        : url.includes("/settings/ssl")
          ? { status: 403, body: { success: false, errors: [{ code: 0, message: "Forbidden" }] } }
          : { body: zonePayload }
    );
    bustCloudflareCache();
    const snap = await cloudflareProxySnapshot({ host: "panel.example.com" }, { env: ENV, fetchImpl });
    check("an unreadable SSL setting still leaves the record usable", snap.record?.id === "r1");
    check("the SSL mode reads as not readable", snap.sslMode === null && snap.sslLabel === "Not readable");
    check("and the reason is attached", (snap.error?.message || "").includes("Zone Settings"));
    check("a proxied record with an unknown SSL mode warns", snap.state.state === "proxied" ? snap.state.sslWarning === true : false);
  }

  {
    const { fetchImpl } = stubFetch(() => ({ status: 403, body: { success: false, errors: [{ code: 0, message: "Forbidden" }] } }));
    bustCloudflareCache();
    const snap = await cloudflareProxySnapshot({ host: "panel.example.com" }, { env: ENV, fetchImpl });
    check("an unreadable zone reports no-zone", snap.state.state === "no-zone", snap.state);
    check("with the permission hint in the message", (snap.error?.message || "").includes("Zone → DNS → Edit"));
  }

  {
    bustCloudflareCache();
    const snap = await cloudflareProxySnapshot({ host: "panel.example.com" }, { env: {} });
    check("an unconfigured panel says so", !snap.configured && snap.state.state === "unconfigured");
    check("and asks for nothing", snap.record === null && snap.sslMode === null);
  }

  bustCloudflareCache();
}

main()
  .then(() => {
    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error("VERIFY FAILED:", err);
    process.exit(1);
  });
