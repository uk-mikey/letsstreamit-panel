/**
 * Cloudflare proxy — the network half: DNS records, the orange cloud, and the
 * zone's SSL/TLS mode.
 *
 * The token and zone id are saved in Admin → Integrations → Cloudflare (a real
 * server environment variable still wins, see src/lib/integration-env.ts). A
 * read-only token (Zone:Read) is enough to *see* the zone, which is all this
 * module used to do; managing the proxy needs **Zone → DNS → Edit**, and
 * setting the SSL mode needs **Zone → Zone Settings → Edit**. Every failure
 * reports which permission is missing instead of Cloudflare's bare
 * "Authentication error".
 *
 * Two design points worth keeping:
 *
 *   * `fetch` is injectable. The requests, the parsing and the error mapping are
 *     then exercised for real in scripts/verify-cloudflare.ts against canned
 *     API payloads — including the 403-a-token-gets-when-it-lacks-a-scope case
 *     — instead of only being reasoned about. It also means the checks need no
 *     credentials and never touch a live DNS zone.
 *   * the zone lookup is cached for a minute (as it always was), because the
 *     admin pages call it on every render; every mutation clears that cache so
 *     the panel never shows a value it just changed.
 *
 * The interpretation of all this — which record an operator means, whether the
 * proxy can be turned on — lives in src/lib/cloudflare-shared.ts.
 */

import {
  type CfErrorCode,
  type DnsRecord,
  cloudflareErrorMessage,
  pickRecord,
  proxiableType,
  type ProxyState,
  describeProxyState,
  originMatches,
  sslModeLabel,
} from "./cloudflare-shared";
import { integrationValue } from "./integration-env";

export type Env = Record<string, string | undefined>;
export type CfFetch = (url: string, init: RequestInit) => Promise<Response>;

const API = "https://api.cloudflare.com/client/v4";
const TIMEOUT_MS = 8000;

export type CfCredentials = { token: string; zoneId: string };

export function cloudflareCredentials(env?: Env): CfCredentials | null {
  // An explicit env object wins — scripts/verify-cloudflare.ts drives the client
  // with canned credentials. Without one the values come from the panel's own
  // store, where a real environment variable still overrides what was saved.
  const token = (env ? env.CLOUDFLARE_API_TOKEN || "" : integrationValue("CLOUDFLARE_API_TOKEN")).trim();
  const zoneId = (env ? env.CLOUDFLARE_ZONE_ID || "" : integrationValue("CLOUDFLARE_ZONE_ID")).trim();
  if (!token || !zoneId) return null;
  return { token, zoneId };
}

export function cloudflareConfigured(env?: Env): boolean {
  return cloudflareCredentials(env) !== null;
}

/* --------------------------------------------------------------------------- *
 * The request helper
 * ------------------------------------------------------------------------ */

export type CfResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: CfErrorCode; detail?: string };

export type CfOptions = {
  fetchImpl?: CfFetch;
  env?: Env;
};

type CfEnvelope = {
  success?: boolean;
  result?: unknown;
  errors?: Array<{ code?: number; message?: string }>;
};

/**
 * Cloudflare's own error codes, split by what an operator can actually do about
 * them — the two produce completely different instructions:
 *
 *   * 6003/9109 are "that token is not valid", whatever status carries them, so
 *     the answer is always "replace CLOUDFLARE_API_TOKEN".
 *   * 10000 ("Authentication error") is what a token that is valid but missing a
 *     scope gets; it is a *permission* problem when Cloudflare reports it as
 *     403, so it follows the status. Telling someone to re-issue a perfectly
 *     good token, or to add a scope they already have, both waste their time.
 *
 * A non-403/401 status is therefore still worth reading the body for rather than
 * trusting the status alone.
 */
const INVALID_TOKEN_CODES = new Set([6003, 9109]);
const SCOPE_ERROR_CODES = new Set([10000]);
const ZONE_MISSING_CODES = new Set([1001, 7003]);

function classify(status: number, errors: CfEnvelope["errors"]): CfErrorCode {
  const first = errors?.[0]?.code ?? 0;
  if (INVALID_TOKEN_CODES.has(first)) return "unauthorized";
  if (SCOPE_ERROR_CODES.has(first)) return status === 403 ? "forbidden" : "unauthorized";
  if (ZONE_MISSING_CODES.has(first)) return "not_found";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  return "api";
}

export async function cfRequest<T>(
  creds: CfCredentials,
  path: string,
  init: { method?: string; body?: unknown; fetchImpl?: CfFetch } = {}
): Promise<CfResult<T>> {
  const doFetch: CfFetch = init.fetchImpl ?? ((url, reqInit) => fetch(url, reqInit));

  let res: Response;
  try {
    res = await doFetch(`${API}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${creds.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    console.error("[cloudflare] request failed:", (err as Error).message);
    return { ok: false, code: "network" };
  }

  let data: CfEnvelope = {};
  try {
    data = (await res.json()) as CfEnvelope;
  } catch {
    // A 5xx from the edge sometimes has no JSON body at all.
    data = {};
  }

  if (!res.ok || data.success === false) {
    const detail = data.errors?.[0]?.message ?? `HTTP ${res.status}`;
    const code = classify(res.status, data.errors);
    console.error(`[cloudflare] ${init.method ?? "GET"} ${path} → ${code}: ${detail}`);
    return { ok: false, code, detail };
  }
  return { ok: true, value: data.result as T };
}

/** Zone-scoped path, with the zone id taken from the environment. */
function zonePath(creds: CfCredentials, suffix: string): string {
  return `/zones/${encodeURIComponent(creds.zoneId)}${suffix}`;
}

/* --------------------------------------------------------------------------- *
 * Zone (unchanged contract — the Server settings page reads this)
 * ------------------------------------------------------------------------ */

export type ZoneState = {
  checked: boolean;
  ok: boolean;
  /** The zone's hex id — present once a lookup has succeeded. */
  id?: string;
  name?: string;
  status?: string;
  plan?: string;
  /** Human-readable reason the lookup failed (shown in Server settings). */
  error?: string;
  /**
   * The same failure as a code, so a caller can turn it into the right
   * instruction ("add Zone → DNS → Edit") instead of echoing Cloudflare.
   */
  errorCode?: CfErrorCode;
};

let cache: ZoneState = { checked: false, ok: false };
let cacheAt = 0;
const CACHE_MS = 60_000;

/** Forget the cached zone — called after any mutation, and by the panel's Refresh. */
export function bustCloudflareCache(): void {
  cache = { checked: false, ok: false };
  cacheAt = 0;
}

type ZonePayload = {
  id?: string;
  name?: string;
  status?: string;
  plan?: { name?: string };
};

/** Zone lookup with a 60s cache so admin pages stay snappy. */
export async function cloudflareZone(opts: CfOptions = {}): Promise<ZoneState> {
  const creds = cloudflareCredentials(opts.env);
  if (!creds) return { checked: false, ok: false, error: "not configured" };
  if (cache.checked && Date.now() - cacheAt < CACHE_MS) return cache;

  const result = await cfRequest<ZonePayload>(creds, `/zones/${encodeURIComponent(creds.zoneId)}`, {
    fetchImpl: opts.fetchImpl,
  });
  cache = result.ok
    ? {
        checked: true,
        ok: true,
        id: result.value?.id,
        name: result.value?.name,
        status: result.value?.status,
        plan: result.value?.plan?.name,
      }
    : { checked: true, ok: false, error: result.detail || result.code, errorCode: result.code };
  cacheAt = Date.now();
  return cache;
}

/* --------------------------------------------------------------------------- *
 * DNS records
 * ------------------------------------------------------------------------ */

export type RawDnsRecord = {
  id?: string;
  type?: string;
  name?: string;
  content?: string;
  proxied?: boolean;
  proxiable?: boolean;
  ttl?: number;
};

/** Narrow Cloudflare's payload to what the panel uses, deriving what it omits. */
export function toDnsRecord(raw: RawDnsRecord | null | undefined): DnsRecord | null {
  if (!raw || !raw.id || !raw.name) return null;
  const type = String(raw.type || "").toUpperCase();
  return {
    id: String(raw.id),
    type,
    name: String(raw.name),
    content: String(raw.content ?? ""),
    proxied: raw.proxied === true,
    // Older API versions omit `proxiable`; the type list is the same rule.
    proxiable: typeof raw.proxiable === "boolean" ? raw.proxiable : proxiableType(type),
    ttl: Number(raw.ttl ?? 1),
  };
}

/**
 * The zone's records. Bounded deliberately: a zone with thousands of records
 * should not be paged through just to find one name, and the panel only ever
 * needs the record for its own hostname.
 */
export async function listDnsRecords(
  opts: CfOptions & { perPage?: number } = {}
): Promise<CfResult<DnsRecord[]>> {
  const creds = cloudflareCredentials(opts.env);
  if (!creds) return { ok: false, code: "not_configured" };

  const perPage = Math.min(Math.max(opts.perPage ?? 200, 1), 500);
  const result = await cfRequest<RawDnsRecord[]>(
    creds,
    zonePath(creds, `/dns_records?per_page=${perPage}`),
    { fetchImpl: opts.fetchImpl }
  );
  if (!result.ok) return result;

  const records = (Array.isArray(result.value) ? result.value : [])
    .map((raw) => toDnsRecord(raw))
    .filter((r): r is DnsRecord => r !== null);
  return { ok: true, value: records };
}

export async function createDnsRecord(
  input: { name: string; type: string; content: string; proxied: boolean; ttl?: number },
  opts: CfOptions = {}
): Promise<CfResult<DnsRecord>> {
  const creds = cloudflareCredentials(opts.env);
  if (!creds) return { ok: false, code: "not_configured" };

  const result = await cfRequest<RawDnsRecord>(creds, zonePath(creds, "/dns_records"), {
    method: "POST",
    body: {
      type: input.type,
      name: input.name,
      content: input.content,
      // A proxied record must use the automatic TTL; Cloudflare rejects an
      // explicit one, so 1 is sent rather than the default 300.
      ttl: input.proxied ? 1 : (input.ttl ?? 300),
      proxied: input.proxied,
    },
    fetchImpl: opts.fetchImpl,
  });
  if (!result.ok) return result;
  const record = toDnsRecord(result.value);
  if (!record) return { ok: false, code: "api", detail: "Cloudflare returned no record." };
  bustCloudflareCache();
  return { ok: true, value: record };
}

/**
 * Delete a record by id — used to clean up an ACME challenge TXT record.
 *
 * Deliberately by id and never "by name": a `_acme-challenge` name can hold
 * several TXT values at once (a bare domain and its wildcard are validated in
 * one order), so removing "whatever is at that name" would break the sibling
 * challenge. The caller deletes exactly what it created.
 */
export async function deleteDnsRecord(
  recordId: string,
  opts: CfOptions = {}
): Promise<CfResult<string>> {
  const creds = cloudflareCredentials(opts.env);
  if (!creds) return { ok: false, code: "not_configured" };

  const result = await cfRequest<{ id?: string }>(
    creds,
    zonePath(creds, `/dns_records/${encodeURIComponent(recordId)}`),
    { method: "DELETE", fetchImpl: opts.fetchImpl }
  );
  if (!result.ok) return result;
  bustCloudflareCache();
  return { ok: true, value: String(result.value?.id ?? recordId) };
}

export async function setRecordProxied(
  recordId: string,
  proxied: boolean,
  opts: CfOptions = {}
): Promise<CfResult<DnsRecord>> {
  const creds = cloudflareCredentials(opts.env);
  if (!creds) return { ok: false, code: "not_configured" };

  const result = await cfRequest<RawDnsRecord>(
    creds,
    zonePath(creds, `/dns_records/${encodeURIComponent(recordId)}`),
    {
      method: "PATCH",
      // The TTL has to move with the flag: Cloudflare refuses `ttl` other than 1
      // on a proxied record and refuses 1 on a DNS-only one.
      body: { proxied, ttl: proxied ? 1 : 300 },
      fetchImpl: opts.fetchImpl,
    }
  );
  if (!result.ok) return result;
  const record = toDnsRecord(result.value);
  bustCloudflareCache();
  if (!record) return { ok: false, code: "api", detail: "Cloudflare returned no record." };
  return { ok: true, value: record };
}

/* --------------------------------------------------------------------------- *
 * Zone SSL/TLS mode
 * ------------------------------------------------------------------------ */

export async function zoneSslMode(opts: CfOptions = {}): Promise<CfResult<string>> {
  const creds = cloudflareCredentials(opts.env);
  if (!creds) return { ok: false, code: "not_configured" };
  const result = await cfRequest<{ value?: string }>(
    creds,
    zonePath(creds, "/settings/ssl"),
    { fetchImpl: opts.fetchImpl }
  );
  if (!result.ok) return result;
  return { ok: true, value: String(result.value?.value ?? "") };
}

export async function setZoneSslMode(mode: string, opts: CfOptions = {}): Promise<CfResult<string>> {
  const creds = cloudflareCredentials(opts.env);
  if (!creds) return { ok: false, code: "not_configured" };
  const result = await cfRequest<{ value?: string }>(creds, zonePath(creds, "/settings/ssl"), {
    method: "PATCH",
    body: { value: mode },
    fetchImpl: opts.fetchImpl,
  });
  if (!result.ok) return result;
  bustCloudflareCache();
  return { ok: true, value: String(result.value?.value ?? mode) };
}

/* --------------------------------------------------------------------------- *
 * The assembled view the admin sees
 * ------------------------------------------------------------------------ */

export type CloudflareProxySnapshot = {
  configured: boolean;
  host: string;
  zoneName: string | null;
  zoneStatus: string | null;
  zonePlan: string | null;
  /** A permission or lookup failure, already phrased for the operator. */
  error: { code: CfErrorCode | "zone"; message: string } | null;
  sslMode: string | null;
  sslLabel: string;
  /** The record serving this panel's hostname, wildcards included. */
  record: DnsRecord | null;
  /** This server's public address, from the public_ip setting. */
  originIp: string | null;
  /** null when there is nothing to compare (no record, or a proxied CNAME). */
  originMatches: boolean | null;
  state: ProxyState;
  canEnable: boolean;
  canDisable: boolean;
};

/**
 * Everything the Cloudflare tab renders, in one round trip.
 *
 * `originIp` is passed in rather than read here so this module stays a network
 * client with no database dependency (the route resolves the setting).
 *
 * A partial failure is not an error: a token that may read the zone but not its
 * settings still produces a usable panel, with `sslMode: null` and the reason
 * attached. Only an unreadable zone makes the whole thing unusable, because
 * then there is no record list to work from either.
 */
export async function cloudflareProxySnapshot(
  input: { host: string; originIp?: string | null },
  opts: CfOptions = {}
): Promise<CloudflareProxySnapshot> {
  const host = String(input.host || "");
  const originIp = (input.originIp || "").trim() || null;
  const base: CloudflareProxySnapshot = {
    configured: false,
    host,
    zoneName: null,
    zoneStatus: null,
    zonePlan: null,
    error: null,
    sslMode: null,
    sslLabel: "Unknown",
    record: null,
    originIp,
    originMatches: null,
    state: { state: "unconfigured" },
    canEnable: false,
    canDisable: false,
  };

  if (!cloudflareConfigured(opts.env)) return base;

  const zone = await cloudflareZone(opts);
  if (!zone.ok || !zone.name) {
    // Mapped from the *code*, so a 403 zone lookup names the scope to add
    // rather than echoing Cloudflare's "Forbidden".
    const message = cloudflareErrorMessage(zone.errorCode ?? "api", zone.error);
    return {
      ...base,
      configured: true,
      error: { code: "zone", message },
      state: describeProxyState({
        configured: true,
        zone: null,
        zoneError: message,
        record: null,
        host,
        sslMode: null,
      }),
    };
  }

  const [records, ssl] = await Promise.all([listDnsRecords(opts), zoneSslMode(opts)]);
  // A token without DNS:Read cannot list records; say so instead of showing an
  // empty zone as if the hostname had no record at all.
  if (!records.ok) {
    const message = cloudflareErrorMessage(records.code, records.detail);
    return {
      ...base,
      configured: true,
      zoneName: zone.name,
      zoneStatus: zone.status ?? null,
      zonePlan: zone.plan ?? null,
      error: { code: records.code, message },
      state: describeProxyState({
        configured: true,
        zone: { name: zone.name },
        zoneError: message,
        record: null,
        host,
        sslMode: null,
      }),
    };
  }

  const record = pickRecord(records.value, host);
  const sslMode = ssl.ok ? ssl.value : null;
  const state = describeProxyState({
    configured: true,
    zone: { name: zone.name },
    record,
    host,
    sslMode,
  });

  return {
    ...base,
    configured: true,
    zoneName: zone.name,
    zoneStatus: zone.status ?? null,
    zonePlan: zone.plan ?? null,
    // A missing SSL permission is worth showing but is not fatal.
    error: ssl.ok ? null : { code: ssl.code, message: cloudflareErrorMessage(ssl.code, ssl.detail) },
    sslMode,
    sslLabel: ssl.ok ? sslModeLabel(sslMode) : "Not readable",
    record,
    originMatches: originMatches(record, originIp),
    state,
    canEnable: state.state === "no-record" || state.state === "dns-only",
    canDisable: state.state === "proxied",
  };
}
