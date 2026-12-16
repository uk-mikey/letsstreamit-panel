/**
 * ACME certificates — issuance, renewal and the three ways this panel can prove
 * a name is yours. The certificate authority is a choice rather than a constant:
 * Let's Encrypt by default, or ZeroSSL / Google Trust Services, both of which
 * issue free certificates but only for an account they can identify through
 * External Account Binding. ZeroSSL's own API key is enough for that — the panel
 * fetches the account's EAB pair from ZeroSSL with it rather than making an
 * operator copy two values out of a dashboard ({@link zeroSslEabFromApiKey});
 * Google Trust Services has no API-key shortcut, because its EAB key only comes
 * out of a Google Cloud project. Which CAs exist, what each one demands and how bad
 * their rate limits are lives in src/lib/acme-shared.ts; this file owns the
 * network side of all three.
 *
 * The modes live in src/lib/acme-shared.ts (pure: which methods exist, what a
 * name may look like under each, how TXT answers are read, what a preflight
 * result means). This file is the half that owns acme-client, the network, and
 * the certificate files:
 *
 *   **http-01**              key authorizations are written to
 *                            `<runtime>/certs/letsencrypt/challenge/<token>` and served
 *                            publicly at `/.well-known/acme-challenge/<token>` by the
 *                            app itself. Needs port 80 to reach this panel; cannot
 *                            validate a wildcard.
 *   **dns-01 + Cloudflare**  the `_acme-challenge` TXT record is created through the
 *                            Cloudflare API, waited for, validated, and deleted again.
 *                            Needs Zone → DNS → Edit. Works with port 80 closed and
 *                            validates wildcards.
 *   **dns-01, manual**       two separate requests: `startManualOrder()` publishes the
 *                            TXT record for a human to create and persists the order,
 *                            and `finishManualOrder()` completes it once they have.
 *                            That is the only method that cannot renew unattended, so
 *                            `autoRenewIfNeeded` says so out loud instead of failing
 *                            silently 30 days before expiry.
 *
 * TLS-ALPN-01 is not offered — see the note in acme-shared.ts.
 *
 * Files under `<runtime>/certs/letsencrypt/`:
 *   account.key               — Let's Encrypt's ACME account key (persisted, reused)
 *   account-<ca>.key          — the same, one per other CA: each authority has
 *                               its own account, and Google consumes the EAB key
 *                               registering one, so they must not be shared
 *   <slug>/fullchain.pem      — leaf + intermediates (slug: example.com, or
 *                               example.com+wildcard for a `*.` order)
 *   <slug>/privkey.pem        — private key (0600)
 *   <slug>/meta.json          — issuance metadata, including the method used
 *   current.pem               — fullchain + key concatenated; Icecast reads this
 *   current.key               — the key on its own; nginx reads this one
 *   current.json              — the active pair's metadata
 *   pending.json              — a manual DNS order waiting for a person (0600,
 *                               holds the private key for that order)
 *   eab-zerossl.json          — this account's ZeroSSL EAB pair, fetched with the
 *                               saved API key and reused (0600)
 *
 * The active pair is also **published into nginx's own tree** on every issuance
 * (`/etc/nginx/ssl/letsstreamit/{fullchain.pem,privkey.pem}`) — see
 * `publishCertificateToNginx` in src/lib/nginx.ts, which the site config then
 * names, so nginx never reads a certificate out of the panel's runtime storage.
 */
import fs from "node:fs";
import dns from "node:dns/promises";
import { Resolver } from "node:dns";
import path from "node:path";
import * as acme from "acme-client";
import { RUNTIME_ROOT } from "./streams";
import { getSetting, setSetting } from "./settings";
import { integrationValue } from "./integration-env";
import { cloudflareCredentials, createDnsRecord, deleteDnsRecord } from "./cloudflare";
import { cloudflareErrorMessage } from "./cloudflare-shared";
import { reloadWebServers, serviceStepsMessage } from "./web-services";
import { nginxCertKeyPath, nginxCertPemPath, panelPort, publishCertificateToNginx, syncNginxSite } from "./nginx";
import { reloadPanelTls, stopPanelTls } from "./panel-listener";
import {
  CERTIFICATE_AUTHORITIES,
  TXT_TTL,
  PUBLIC_DNS_RESOLVERS,
  authorityDef,
  certificateAuthority,
  certificateSlug,
  challengeMethod,
  eabProblem,
  dnsRecordName,
  dnsVisibility,
  httpChallengeVerdict,
  parseCertMeta,
  parseIdentifiers,
  renewsUnattended,
  resolverAnswer,
  type CertInfo,
  type CertificateAuthority,
  type ChallengeMethod,
  type DirectoryKey,
  type DnsVisibility,
  type ParsedIdentifiers,
  type PendingChallengeView,
  type PendingEntry,
  type PreflightVerdict,
  type PublicDnsEntry,
} from "./acme-shared";

export type { CertInfo, CertificateAuthority, ChallengeMethod, DirectoryKey, PreflightVerdict } from "./acme-shared";
export {
  CERTIFICATE_AUTHORITIES,
  CHALLENGE_METHODS,
  authorityDef,
  authorityLabel,
  certificateAuthority,
  challengeMethod,
  challengeTypeFor,
  dnsRecordName,
  eabProblem,
  identifierLabel,
  isWildcard,
  parseIdentifiers,
  renewsUnattended,
  requiresEab,
  supportsWildcard,
  validCa,
  validDirectory,
  validDomain,
} from "./acme-shared";

/**
 * The directory each CA actually serves, production and test.
 *
 * acme-client ships the published URLs for Let's Encrypt and Google, so those are
 * used verbatim rather than retyped. ZeroSSL's is spelled out because the package
 * carries it once, with no test variant: ZeroSSL publishes a single directory, so
 * its `staging` entry is the same URL — and the panel says as much out loud
 * instead of pretending a rehearsal is possible there.
 */
async function writePrivateFile(file: string, data: string | Buffer, mode = 0o600): Promise<void> {
  await fs.promises.writeFile(file, data, { mode });
  // `mode` only applies when the file is created. A file left by an older
  // release can still be world-readable, so set the mode every time.
  try {
    await fs.promises.chmod(file, mode);
  } catch {
    /* filesystems without POSIX modes */
  }
}

const DIRECTORIES: Record<CertificateAuthority, Record<DirectoryKey, string>> = {
  letsencrypt: acme.directory.letsencrypt,
  zerossl: {
    production: acme.directory.zerossl.production,
    staging: acme.directory.zerossl.production,
  },
  googletrust: acme.directory.google,
};

/** The ACME directory URL for one CA and one production/staging choice. */
export function authorityDirectory(ca: CertificateAuthority, directory: DirectoryKey): string {
  return DIRECTORIES[ca][directory];
}

/**
 * The EAB pair for a CA, resolved the same way the Cloudflare token is: it is a
 * credential for a third-party account, so it is saved on the server (Admin →
 * Integrations → TLS certificates) rather than in a settings row the panel can
 * echo back.
 */
export function eabCredentials(ca: CertificateAuthority): { kid: string; hmacKey: string } | null {
  const spec = authorityDef(ca).eab;
  if (!spec) return null;
  // Saved in Admin → Integrations → TLS certificates (a variable in the server's
  // own environment still wins), the same way every other credential is held.
  const kid = integrationValue(spec.kidEnv);
  const hmacKey = integrationValue(spec.hmacEnv);
  if (!kid || !hmacKey) return null;
  return { kid, hmacKey };
}

/** ZeroSSL hands out an account's EAB pair to whoever holds its API key. */
export const ZEROSSL_EAB_URL = "https://api.zerossl.com/acme/eab-credentials";
const EAB_TIMEOUT_MS = 15_000;

/** The saved ZeroSSL API key, or an empty string. */
export function zeroSslApiKey(): string {
  return integrationValue("ZEROSSL_API_KEY").trim();
}

/**
 * Read an EAB pair out of ZeroSSL's API response.
 *
 * A pure function of the payload, so the shapes that matter — the pair, a
 * refusal that names itself, and a "successful" answer with a field missing —
 * are exercised in scripts/verify-acme.ts rather than only in production.
 * `success` is 1 (not true) on ZeroSSL's API, and an error arrives as
 * `error.type` / `error.code` beside it.
 */
export function zeroSslEabResult(
  payload: unknown
): { kid: string; hmacKey: string } | { problem: string } {
  const body = (payload ?? {}) as {
    success?: unknown;
    eab_kid?: unknown;
    eab_hmac_key?: unknown;
    error?: { type?: unknown; code?: unknown };
  };
  const kid = typeof body.eab_kid === "string" ? body.eab_kid.trim() : "";
  const hmacKey = typeof body.eab_hmac_key === "string" ? body.eab_hmac_key.trim() : "";
  if (body.success !== 1 && body.success !== true && body.success !== "1") {
    const reason = typeof body.error?.type === "string" ? body.error.type : "the API refused the key";
    const code = typeof body.error?.code === "number" ? ` (${body.error.code})` : "";
    return { problem: `${reason}${code}` };
  }
  if (!kid || !hmacKey) return { problem: "the response carried no EAB credentials" };
  return { kid, hmacKey };
}

let zeroSslEabCache: { kid: string; hmacKey: string } | null = null;

/**
 * This account's EAB pair, fetched from ZeroSSL with the saved API key.
 *
 * Cached in memory and on disk (`<runtime>/certs/letsencrypt/eab-zerossl.json`,
 * `0600`): ZeroSSL's EAB credentials are reusable, so a renewal must not spend a
 * round trip — or a rate-limited generation — on a pair this install already has.
 * Returns null when no key is saved; throws when a saved key is refused, because
 * that is the case the operator has to see.
 */
export async function zeroSslEabFromApiKey(): Promise<{ kid: string; hmacKey: string } | null> {
  const key = zeroSslApiKey();
  if (!key) return null;
  if (zeroSslEabCache) return zeroSslEabCache;

  const file = path.join(acmeRoot(), "eab-zerossl.json");
  try {
    const cached = zeroSslEabResult(JSON.parse(await fs.promises.readFile(file, "utf8")));
    if ("kid" in cached) {
      zeroSslEabCache = cached;
      return cached;
    }
  } catch {
    /* no cache yet, or it is unreadable: fetch below */
  }

  let payload: unknown;
  try {
    const res = await fetch(`${ZEROSSL_EAB_URL}?access_key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(EAB_TIMEOUT_MS),
    });
    payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      const result = zeroSslEabResult(payload);
      const why = "problem" in result ? result.problem : `HTTP ${res.status}`;
      throw new Error(`ZeroSSL refused the API key: ${why} (HTTP ${res.status})`);
    }
  } catch (err) {
    const message = (err as Error).message || "unknown error";
    throw new Error(
      /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|timed out|aborted/i.test(message)
        ? `Could not reach ZeroSSL's API to exchange the API key for EAB credentials (${message}). Check this server's outbound internet access, or paste ${authorityDef("zerossl").eab?.kidEnv} and ${authorityDef("zerossl").eab?.hmacEnv} by hand instead.`
        : message
    );
  }

  const result = zeroSslEabResult(payload);
  if ("problem" in result) throw new Error(`ZeroSSL refused the API key: ${result.problem}.`);

  const malformed = eabProblem(result.kid, result.hmacKey);
  if (malformed) throw new Error(`ZeroSSL's API returned an unusable EAB pair: ${malformed}`);

  zeroSslEabCache = result;
  try {
    await fs.promises.mkdir(acmeRoot(), { recursive: true });
    await writePrivateFile(file, JSON.stringify({ success: 1, eab_kid: result.kid, eab_hmac_key: result.hmacKey }, null, 2));
  } catch (err) {
    // Worth knowing about, not worth failing over: the pair works either way.
    console.warn("[acme] could not cache the ZeroSSL EAB pair:", (err as Error).message);
  }
  console.log("[acme] fetched this account's EAB credentials from ZeroSSL with the saved API key");
  return result;
}

/**
 * Are the credentials this CA needs to register present? Always true for Let's
 * Encrypt, which has no account of ours to identify.
 *
 * Deliberately a *cheap* answer: a saved ZeroSSL API key counts as ready because
 * the pair it buys is fetched only when an order is placed, and a status page
 * must not send a network request every time it is opened.
 */
export function eabConfigured(ca: CertificateAuthority): boolean {
  const def = authorityDef(ca);
  if (!def.eab) return true;
  if (eabCredentials(ca) !== null) return true;
  return Boolean(def.apiKey && integrationValue(def.apiKey.env).trim());
}

/** Does this CA have its own API key saved (only ZeroSSL has such a shortcut)? */
export function apiKeyConfigured(ca: CertificateAuthority): boolean {
  const spec = authorityDef(ca).apiKey;
  return Boolean(spec && integrationValue(spec.env).trim());
}

/**
 * The binding to send with the account registration, or undefined for a CA that
 * does not use one.
 *
 * Thrown *before* anything is sent: a missing or malformed EAB pair is the one
 * failure an operator can fix in ten seconds, and finding out from "malformed
 * external account binding" after a round trip — or worse, after consuming a
 * single-use Google key — would be needlessly cruel.
 *
 * Two sources, in order. A pasted pair wins, because someone who typed one meant
 * it. Otherwise a CA that offers an API key (ZeroSSL) has its pair fetched with
 * that key, which is the whole point of having saved it.
 */
async function requireEab(ca: CertificateAuthority): Promise<{ kid: string; hmacKey: string } | undefined> {
  const def = authorityDef(ca);
  if (!def.eab) return undefined;

  const pasted = eabCredentials(ca);
  if (pasted) {
    const problem = eabProblem(pasted.kid, pasted.hmacKey);
    if (problem) throw new Error(`${def.label}: ${problem}`);
    return pasted;
  }

  // Throws when a saved key is refused — an error that names the key, which is
  // more useful than "EAB is missing" for an operator who has already saved one.
  if (def.apiKey && zeroSslApiKey()) {
    const fetched = await zeroSslEabFromApiKey();
    if (fetched) return fetched;
  }

  const viaKey = def.apiKey
    ? `save ${def.apiKey.env} (${def.apiKey.label}) in Admin → Integrations → TLS certificates, or `
    : "";
  throw new Error(
    `${def.label} identifies this panel's account with External Account Binding: ${viaKey}save ${def.eab.kidEnv} and ${def.eab.hmacEnv} in Admin → Integrations → TLS certificates (${def.eab.where}) — or choose another certificate authority.`
  );
}

const RENEW_CHECK_MS = 12 * 60 * 60 * 1000; // at most once per 12h
// Every CA this panel offers issues a 90-day certificate, so one window fits
// all of them; a renewal re-issues at the authority the certificate came from.
const RENEW_BEFORE_DAYS = 30;

/** How long to wait for a challenge TXT record to appear in DNS. */
const TXT_WAIT_MS = 60_000;
const TXT_POLL_MS = 4_000;

/** How long a preflight fetch waits before calling the host unreachable. */
const PREFLIGHT_TIMEOUT_MS = 10_000;

let lastRenewCheck = 0;
let issuing = false;

function acmeRoot(): string {
  return path.join(RUNTIME_ROOT, "certs", "letsencrypt");
}

/** Directory the HTTP-01 route serves tokens from. */
export function challengeDir(): string {
  return path.join(acmeRoot(), "challenge");
}

function currentPemPath(): string {
  return path.join(acmeRoot(), "current.pem");
}

function currentMetaPath(): string {
  return path.join(acmeRoot(), "current.json");
}

/**
 * The private key on its own.
 *
 * `current.pem` is fullchain + key concatenated because Icecast 2.4.4 reads
 * both from the one `<ssl-certificate>` file. nginx wants them in separate
 * files (`ssl_certificate` / `ssl_certificate_key`), and pointing it at a file
 * that also holds a key is not something to rely on, so the key is published
 * beside it — see src/lib/nginx.ts, which names both paths in the site config.
 */
function currentKeyPath(): string {
  return path.join(acmeRoot(), "current.key");
}

function pendingPath(): string {
  return path.join(acmeRoot(), "pending.json");
}

/**
 * Where the active pair lives. Exported because the admin panel and the docs
 * both point at it (a reverse proxy reads the same files).
 */
export function certificatePaths(): {
  pem: string;
  meta: string;
  /** Where the pair is published for nginx, when nginx is installed here. */
  nginxPem: string | null;
  nginxKey: string | null;
} {
  return {
    pem: currentPemPath(),
    meta: currentMetaPath(),
    nginxPem: nginxCertPemPath(),
    nginxKey: nginxCertKeyPath(),
  };
}

export function issuingInProgress(): boolean {
  return issuing;
}

/** A client for one CA's directory, with that CA's persisted account key. */
async function clientFor(directory: DirectoryKey, ca: CertificateAuthority): Promise<acme.Client> {
  const eab = await requireEab(ca);
  return new acme.Client({
    directoryUrl: authorityDirectory(ca, directory),
    accountKey: await ensureAccountKey(ca),
    ...(eab ? { externalAccountBinding: eab } : {}),
  });
}

/**
 * The account key, created once per CA and reused.
 *
 * The same key registering on both of Let's Encrypt's directories is exactly
 * what that CA expects from one install — but it is *not* right across CA
 * boundaries: each authority keeps its own account, and Google's EAB key is
 * consumed by the single registration it authorises, so a shared key would blur
 * two accounts into one. Let's Encrypt keeps the original `account.key` path so
 * an install that predates this choice does not silently register a new account
 * — and lose its rate-limit history — on its next renewal.
 */
const accountKeyCache = new Map<string, string>();

async function ensureAccountKey(ca: CertificateAuthority): Promise<string> {
  const file = path.join(acmeRoot(), ca === "letsencrypt" ? "account.key" : `account-${ca}.key`);
  const cached = accountKeyCache.get(file);
  if (cached) return cached;
  try {
    const existing = await fs.promises.readFile(file, "utf8");
    if (existing.includes("PRIVATE KEY")) {
      accountKeyCache.set(file, existing);
      return existing;
    }
  } catch {
    /* generate below */
  }
  await fs.promises.mkdir(acmeRoot(), { recursive: true });
  const key = (await acme.crypto.createPrivateRsaKey(2048)).toString();
  await writePrivateFile(file, key);
  accountKeyCache.set(file, key);
  return key;
}

/** Register the ACME account when this install does not have one yet. */
async function ensureAccount(client: acme.Client, email: string): Promise<void> {
  const payload = { termsOfServiceAgreed: true, ...(email ? { contact: [`mailto:${email}`] } : {}) };
  try {
    client.getAccountUrl();
  } catch {
    // createAccount() finds an existing account (HTTP 200) and updates it, so
    // this is safe on every run, not just the first.
    await client.createAccount(payload);
  }
}

/* --------------------------------------------------------------------------- *
 * Status
 * ------------------------------------------------------------------------ */

/** Status of the active certificate, or null when none is installed. */
export async function getCertStatus(): Promise<CertInfo | null> {
  try {
    const raw = await fs.promises.readFile(currentMetaPath(), "utf8");
    const meta = parseCertMeta(raw);
    if (!meta) return null;
    await fs.promises.access(currentPemPath());
    // Recomputed rather than trusted: meta.json can be months old.
    const days = Math.ceil((Date.parse(meta.notAfter) - Date.now()) / 86_400_000);
    return { ...meta, daysRemaining: Number.isFinite(days) ? days : 0 };
  } catch {
    return null;
  }
}

/** Turn ACME/axios failures into something an admin can act on. */
function describeAcmeError(err: unknown, ca: CertificateAuthority = "letsencrypt"): string {
  // Our own refusals (a missing or malformed EAB pair, a bad name) carry no HTTP
  // response: they already name the CA and say what to do, and are returned
  // below as written rather than wrapped in "the CA said no".
  const e = err as {
    message?: string;
    response?: { data?: { detail?: string; title?: string; status?: number } };
  };
  const detail = e.response?.data?.detail || e.response?.data?.title;
  if (detail) return `${authorityDef(ca).label}: ${detail}`;
  const msg = (err as Error)?.message || "Unknown error";
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|getaddrinfo|network error|socket hang up/i.test(msg)) {
    return `Could not reach the ACME server (${msg}). Check this server's outbound internet access.`;
  }
  return msg;
}

/* --------------------------------------------------------------------------- *
 * Storing a certificate
 * ------------------------------------------------------------------------ */

/**
 * Write the per-name files and publish the active pair. `current.*` is written
 * last, so a crash mid-way can never leave a half-written certificate in use.
 */
async function storeCertificate(input: {
  identifiers: string[];
  privateKeyPem: string;
  certificate: string | Buffer;
  ca: CertificateAuthority;
  directory: DirectoryKey;
  method: ChallengeMethod;
}): Promise<CertInfo> {
  const root = acmeRoot();
  const slug = certificateSlug(input.identifiers);
  const domainDir = path.join(root, slug);
  await fs.promises.mkdir(domainDir, { recursive: true });

  const chain = acme.crypto.splitPemChain(input.certificate);
  const leaf = chain[0];
  const fullchain = chain.join("\n").trim() + "\n";
  const privkey = input.privateKeyPem.trim() + "\n";

  await fs.promises.writeFile(path.join(domainDir, "fullchain.pem"), fullchain, { mode: 0o644 });
  await fs.promises.writeFile(path.join(domainDir, "cert.pem"), leaf.trim() + "\n", { mode: 0o644 });
  await writePrivateFile(path.join(domainDir, "privkey.pem"), privkey);

  const info = acme.crypto.readCertificateInfo(leaf);
  const wildcard = input.identifiers.some((i) => i.startsWith("*."));
  const meta: CertInfo = {
    domain: input.identifiers[0],
    identifiers: input.identifiers,
    // The certificate's own issuer is authoritative; the fallback names the
    // authority the panel ordered from when a chain has no common name.
    issuer: info.issuer.commonName || authorityDef(input.ca).label,
    notBefore: info.notBefore.toISOString(),
    notAfter: info.notAfter.toISOString(),
    daysRemaining: Math.ceil((info.notAfter.getTime() - Date.now()) / 86_400_000),
    generatedAt: new Date().toISOString(),
    ca: input.ca,
    directory: input.directory,
    challenge: input.method,
    ...(wildcard ? { wildcard: true } : {}),
  };
  await fs.promises.writeFile(path.join(domainDir, "meta.json"), JSON.stringify(meta, null, 2), {
    mode: 0o644,
  });
  // current.pem is fullchain + private key in one file (Icecast reads both from
  // it). It must never be world-readable.
  await writePrivateFile(currentPemPath(), fullchain + privkey);
  // The key on its own is private too. nginx reads the published copy that
  // publishCertificateToNginx() writes with 0640 and its own group.
  await writePrivateFile(currentKeyPath(), privkey);
  await fs.promises.writeFile(currentMetaPath(), JSON.stringify(meta, null, 2), { mode: 0o644 });

  console.log(
    `[acme] ${authorityDef(input.ca).label} issued a ${input.directory} certificate for ${input.identifiers.join(", ")} via ${input.method} (expires ${meta.notAfter})`
  );

  // …and a file under the panel's runtime directory is not where nginx should be
  // reading it from, either: the pair is published into nginx's own tree first,
  // so the site config written below names a path inside /etc/nginx. Best
  // effort, like the rest of this: a panel that may not write /etc/nginx still
  // has to be able to issue a certificate.
  try {
    const published = publishCertificateToNginx();
    console.log(`[acme] ${published.detail}`);
  } catch (err) {
    console.warn("[acme] publishing the certificate into nginx failed:", (err as Error).message);
  }

  // Writing the files is not enough: nginx (and Caddy / Apache) keep the site
  // config and certificate path they read at startup until they are reloaded,
  // which is exactly why a freshly issued certificate used to look like it had
  // not taken effect. A reload re-reads both without dropping a listener, so it
  // is safe to do here — on a renewal as well as a first issuance. Best effort:
  // a panel that may not reload the server still has to be able to issue.
  // Writing the files is not enough on a host where nginx is the entry point:
  // its site config has to *name* the certificate before a reload can do
  // anything. syncNginxSite() writes (or refreshes) that config, so issuing a
  // certificate from the panel is enough to make nginx serve it.
  try {
    const site = await syncNginxSite({
      domain: (await getSetting("domain_name")).trim() || meta.domain,
      panelPort: panelPort(),
    });
    if (!site.ok) console.warn(`[acme] ${site.detail}`);
  } catch (err) {
    console.warn("[acme] writing the nginx site failed:", (err as Error).message);
  }

  // …and the panel's own HTTPS listener, when the ports choice asks for port 443:
  // it is the panel that serves the certificate there, so a renewal has to reach
  // it. Not a reload of a web server — the pair is swapped on the running socket,
  // or the port comes up now that a certificate exists.
  try {
    const panelTls = await reloadPanelTls();
    if (!panelTls.ok) console.warn(`[acme] ${panelTls.service}: ${panelTls.detail}`);
    else console.log(`[acme] panel HTTPS: ${panelTls.detail}`);
  } catch (err) {
    console.warn("[acme] applying the certificate to the panel's own https failed:", (err as Error).message);
  }

  try {
    const steps = reloadWebServers();
    console.log(`[acme] ${serviceStepsMessage(steps)} ${steps.map((s) => `${s.service}: ${s.detail}`).join(" · ")}`);
  } catch (err) {
    console.warn("[acme] reloading the web server failed:", (err as Error).message);
  }
  return meta;
}

/* --------------------------------------------------------------------------- *
 * http-01
 * ------------------------------------------------------------------------ */

/**
 * acme-client only reads `url` off the object handed to getOrder(), so an order
 * is resumed from the URL that was persisted rather than from a whole payload.
 */
function resumeOrder(orderUrl: string): acme.Order {
  return { url: orderUrl } as acme.Order;
}

async function issueHttp01(
  parsed: ParsedIdentifiers & { ok: true },
  email: string,
  directory: DirectoryKey,
  ca: CertificateAuthority
): Promise<CertInfo> {
  await fs.promises.mkdir(challengeDir(), { recursive: true });
  const [key, csr] = await acme.crypto.createCsr({
    commonName: parsed.identifiers[0],
    altNames: parsed.identifiers,
  });

  const client = await clientFor(directory, ca);
  const certificate = await client.auto({
    csr,
    email,
    termsOfServiceAgreed: true,
    challengePriority: ["http-01"],
    // The CA's own fetch is authoritative; skipping the internal pre-check
    // avoids false failures when the server cannot hairpin to its own
    // public IP (common behind NAT).
    skipChallengeVerification: true,
    challengeCreateFn: async (_authz, challenge, keyAuthorization) => {
      const token = challenge.token.replace(/[^\w-]/g, "");
      await fs.promises.writeFile(path.join(challengeDir(), token), keyAuthorization, "utf8");
    },
    challengeRemoveFn: async (_authz, challenge) => {
      const token = challenge.token.replace(/[^\w-]/g, "");
      await fs.promises.rm(path.join(challengeDir(), token), { force: true });
    },
  });

  return storeCertificate({
    identifiers: parsed.identifiers,
    privateKeyPem: key.toString(),
    certificate,
    ca,
    directory,
    method: "http-01",
  });
}

/* --------------------------------------------------------------------------- *
 * dns-01 (Cloudflare)
 * ------------------------------------------------------------------------ */

/** Wait for a challenge value to be visible in DNS, then give up and let the CA judge. */
async function waitForTxt(name: string, value: string, ca: CertificateAuthority): Promise<boolean> {
  const deadline = Date.now() + TXT_WAIT_MS;
  let lastError: string | null = null;
  while (Date.now() < deadline) {
    try {
      const answers = await dns.resolveTxt(name);
      if (dnsVisibility(answers, value).visible) return true;
    } catch (err) {
      lastError = (err as NodeJS.ErrnoException).code || (err as Error).message;
    }
    await new Promise((r) => setTimeout(r, TXT_POLL_MS));
  }
  console.warn(
    `[acme] ${name} did not show the challenge value within ${TXT_WAIT_MS / 1000}s (${lastError ?? "still not visible"}) — asking ${authorityDef(ca).label} anyway.`
  );
  return false;
}

async function issueDns01Cloudflare(
  parsed: ParsedIdentifiers & { ok: true },
  email: string,
  directory: DirectoryKey,
  ca: CertificateAuthority
): Promise<CertInfo> {
  if (!cloudflareCredentials()) {
    throw new Error(
      "Cloudflare is not configured — add its API token and zone id in Admin → Integrations → Cloudflare, or choose another verification method."
    );
  }

  const [key, csr] = await acme.crypto.createCsr({
    commonName: parsed.identifiers[0],
    altNames: parsed.identifiers,
  });

  // Every TXT record this run created, so cleanup deletes exactly those — never
  // "whatever is at that name", which could be a sibling order's challenge.
  const createdIds: string[] = [];

  const client = await clientFor(directory, ca);
  let certificate: string | Buffer;
  try {
    certificate = await client.auto({
      csr,
      email,
      termsOfServiceAgreed: true,
      challengePriority: ["dns-01"],
      // Our own resolver is not the authority, and a shared resolver may lag
      // behind Cloudflare's. waitForTxt() already gave propagation its chance.
      skipChallengeVerification: true,
      challengeCreateFn: async (authz, challenge, keyAuthorization) => {
        const identifier = String(authz.identifier?.value || "").toLowerCase();
        const name = dnsRecordName(identifier);
        const result = await createDnsRecord(
          { name, type: "TXT", content: keyAuthorization, proxied: false, ttl: TXT_TTL },
          {}
        );
        if (!result.ok) {
          throw new Error(
            `Could not create the challenge record ${name}: ${cloudflareErrorMessage(result.code, result.detail)}`
          );
        }
        createdIds.push(result.value.id);
        await waitForTxt(name, keyAuthorization, ca);
      },
      challengeRemoveFn: async () => {
        // Called once per authorization, and again on failure paths; deleting an
        // already-deleted record is a no-op for the operator.
        for (const id of createdIds.splice(0)) {
          const removed = await deleteDnsRecord(id, {});
          if (!removed.ok && removed.code !== "not_found") {
            console.warn(`[acme] could not remove challenge record ${id}: ${removed.code}`);
          }
        }
      },
    });
  } catch (err) {
    // challengeRemoveFn runs inside auto()'s finally, but an error thrown before
    // any challenge was created still has to leave no records behind.
    for (const id of createdIds.splice(0)) {
      await deleteDnsRecord(id, {}).catch(() => undefined);
    }
    throw err;
  }

  return storeCertificate({
    identifiers: parsed.identifiers,
    privateKeyPem: key.toString(),
    certificate,
    ca,
    directory,
    method: "dns-cloudflare",
  });
}

/* --------------------------------------------------------------------------- *
 * The entry point the admin panel calls
 * ------------------------------------------------------------------------ */

export type IssueInput = {
  /** The domain field as typed: one name, or a bare domain and its wildcard. */
  domain: string;
  email: string;
  directory: DirectoryKey;
  method: ChallengeMethod;
  /** Which free CA issues it. Omitted reads as Let's Encrypt — see caOf(). */
  ca?: CertificateAuthority;
};

/**
 * Which authority an order goes to.
 *
 * Optional on the way in on purpose: a certificate issued before the choice
 * existed was issued by Let's Encrypt, and its renewal — which passes back what
 * meta.json recorded, not what a form said — has to keep working. So an absent
 * CA means Let's Encrypt, which for such a caller is the only thing it could
 * have meant.
 */
function caOf(input: IssueInput): CertificateAuthority {
  return input.ca ?? "letsencrypt";
}

/**
 * Run the full ACME flow for one request and publish the result as the active
 * certificate pair. Throws a readable error on any failure.
 */
export async function issueCertificate(input: IssueInput): Promise<CertInfo> {
  if (issuing) throw new Error("A certificate request is already in progress.");
  const parsed = parseIdentifiers(input.domain, input.method);
  if (!parsed.ok) throw new Error(parsed.error);
  if (input.method === "dns-manual") {
    // Refused rather than silently doing a two-phase flow the caller cannot
    // continue: the manual method is start/finish, by design.
    throw new Error(
      "DNS-01 with records you add yourself runs in two steps — start it, create the TXT record, then verify."
    );
  }

  const ca = caOf(input);
  issuing = true;
  try {
    const client = await clientFor(input.directory, ca);
    await ensureAccount(client, input.email);
    return input.method === "dns-cloudflare"
      ? await issueDns01Cloudflare(parsed, input.email, input.directory, ca)
      : await issueHttp01(parsed, input.email, input.directory, ca);
  } catch (err) {
    throw new Error(describeAcmeError(err, ca));
  } finally {
    issuing = false;
  }
}

/* --------------------------------------------------------------------------- *
 * dns-01 (manual) — two phases, with the order persisted between them
 * ------------------------------------------------------------------------ */

type PendingOrder = {
  /** The domain field as typed, for display. */
  domain: string;
  identifiers: string[];
  email: string;
  ca: CertificateAuthority;
  directory: DirectoryKey;
  orderUrl: string;
  csr: string;
  /** 0600, and never returned to the panel. */
  privateKey: string;
  entries: PendingEntry[];
  createdAt: string;
};

async function readPending(): Promise<PendingOrder | null> {
  try {
    const raw = JSON.parse(await fs.promises.readFile(pendingPath(), "utf8")) as PendingOrder;
    if (!raw?.orderUrl || !raw.csr || !raw.privateKey || !Array.isArray(raw.identifiers)) return null;
    if (raw.directory !== "staging" && raw.directory !== "production") return null;
    return {
      ...raw,
      // An order placed before the CA was a choice was placed at Let's Encrypt,
      // and has to keep finishing there — a wrong guess would send the
      // completion to an authority that never heard of this order.
      ca: certificateAuthority(raw.ca) ?? "letsencrypt",
      entries: Array.isArray(raw.entries) ? raw.entries : [],
    };
  } catch {
    return null;
  }
}

async function writePending(pending: PendingOrder): Promise<void> {
  await fs.promises.mkdir(acmeRoot(), { recursive: true });
  await writePrivateFile(pendingPath(), JSON.stringify(pending, null, 2));
}

async function clearPending(): Promise<void> {
  await fs.promises.rm(pendingPath(), { force: true });
}

function pendingView(pending: PendingOrder): PendingChallengeView {
  return {
    domain: pending.domain,
    identifiers: pending.identifiers,
    ca: pending.ca,
    directory: pending.directory,
    method: "dns-manual",
    recordName: pending.entries[0]?.recordName ?? dnsRecordName(pending.identifiers[0]),
    entries: pending.entries,
    createdAt: pending.createdAt,
    wildcard: pending.identifiers.some((i) => i.startsWith("*.")),
  };
}

/** The manual order waiting for a person, if any. */
export async function pendingChallenge(): Promise<PendingChallengeView | null> {
  const pending = await readPending();
  return pending ? pendingView(pending) : null;
}

/**
 * Phase 1: place the order and hand back the TXT record(s) to create.
 *
 * Everything that would need a private key later is persisted in
 * `pending.json` (0600): the CSR, the order URL and the key itself, so phase 2
 * can finish an order started minutes or days ago. The account key stays where
 * it always is, and is reused, so the key authorization computed now is still
 * the right one when phase 2 runs.
 */
export async function startManualOrder(input: IssueInput): Promise<PendingChallengeView> {
  if (issuing) throw new Error("A certificate request is already in progress.");
  const parsed = parseIdentifiers(input.domain, "dns-manual");
  if (!parsed.ok) throw new Error(parsed.error);
  if (await readPending()) {
    throw new Error("A DNS challenge is already waiting — verify or cancel it before starting another.");
  }

  const ca = caOf(input);
  issuing = true;
  try {
    const client = await clientFor(input.directory, ca);
    await ensureAccount(client, input.email);

    const [key, csr] = await acme.crypto.createCsr({
      commonName: parsed.identifiers[0],
      altNames: parsed.identifiers,
    });
    const order = await client.createOrder({
      identifiers: parsed.identifiers.map((value) => ({ type: "dns", value })),
    });
    const authorizations = await client.getAuthorizations(order);

    const entries: PendingEntry[] = [];
    for (const authz of authorizations) {
      // An authorization the CA still remembers as valid needs nothing.
      if (authz.status === "valid") continue;
      const identifier = String(authz.identifier?.value || "").toLowerCase();
      const challenge = (authz.challenges || []).find((c) => c.type === "dns-01");
      if (!challenge) {
        throw new Error(`${authorityDef(ca).label} offered no DNS challenge for ${identifier}.`);
      }
      // For dns-01 this is already the base64url digest that goes in the TXT
      // record (acme-client hashes the key authorization for this type).
      const value = await client.getChallengeKeyAuthorization(challenge);
      entries.push({ identifier, recordName: dnsRecordName(identifier), value });
    }

    const pending: PendingOrder = {
      domain: input.domain,
      identifiers: parsed.identifiers,
      email: input.email,
      ca,
      directory: input.directory,
      orderUrl: order.url,
      csr: csr.toString(),
      privateKey: key.toString(),
      entries,
      createdAt: new Date().toISOString(),
    };
    await writePending(pending);
    return pendingView(pending);
  } catch (err) {
    throw new Error(describeAcmeError(err, ca));
  } finally {
    issuing = false;
  }
}

/** Are the challenge values visible in DNS yet? One lookup per distinct name. */
export async function checkPendingDns(): Promise<DnsVisibility & { recordName: string }> {
  const pending = await readPending();
  if (!pending) throw new Error("No DNS challenge is waiting.");
  const expectedName = pending.entries[0]?.recordName ?? dnsRecordName(pending.identifiers[0]);
  const expected = pending.entries.map((e) => e.value);
  if (expected.length === 0) {
    return { visible: true, found: [], error: null, recordName: expectedName };
  }
  try {
    const answers = await dns.resolveTxt(expectedName);
    const found = answers.map((chunks) => chunks.join("").trim()).filter(Boolean);
    return {
      // Every value has to be present: a bare domain and its wildcard are two
      // challenges at the same record name.
      visible: expected.every((v) => found.includes(v)),
      found,
      error: null,
      recordName: expectedName,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code || "";
    return {
      visible: false,
      found: [],
      error: code === "ENOTFOUND" || code === "ENODATA" ? null : (err as Error).message,
      recordName: expectedName,
    };
  }
}

/**
 * How long one public resolver gets before it is dropped from the answer.
 *
 * c-ares would otherwise retry for tens of seconds, and a Check DNS button that
 * hangs because one resolver is unreachable is worse than one row that says so.
 * Every resolver is asked in parallel, so this bounds the whole check.
 */
const RESOLVER_TIMEOUT_MS = 5_000;

/** Ask one resolver's addresses for the TXT records at a name. */
function resolveTxtAt(servers: string[], name: string): Promise<string[][]> {
  return new Promise((resolve, reject) => {
    const resolver = new Resolver();
    resolver.setServers(servers);
    const timer = setTimeout(() => {
      resolver.cancel();
      const err = new Error(`no answer within ${RESOLVER_TIMEOUT_MS / 1000}s`) as NodeJS.ErrnoException;
      err.code = "ETIMEOUT";
      reject(err);
    }, RESOLVER_TIMEOUT_MS);
    resolver.resolveTxt(name, (err, records) => {
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(records);
    });
  });
}

/**
 * What do the *public* resolvers see? Cloudflare, Google and OpenDNS, asked in
 * parallel, each checked against the values this order needs.
 *
 * Deliberately separate from `checkPendingDns` (which uses this server's own
 * resolver): three extra lookups are worth paying for on the Check DNS button,
 * but not on every Verify. One resolver failing to answer must not blank out
 * the others — each reports its own result, so "Cloudflare sees it, OpenDNS is
 * unreachable" stays readable.
 */
export async function checkPendingDnsPublic(): Promise<
  DnsVisibility & { recordName: string; resolvers: PublicDnsEntry[] }
> {
  const local = await checkPendingDns();
  const pending = await readPending();
  const expected = (pending?.entries ?? []).map((e) => e.value);
  // Nothing to look for: the CA already holds a valid authorization for
  // these names, so there is no challenge record to watch — asking three
  // resolvers about a value that was never published would only produce noise.
  if (expected.length === 0) return { ...local, resolvers: [] };
  const resolvers = await Promise.all(
    PUBLIC_DNS_RESOLVERS.map(async (def) => {
      try {
        const answers = await resolveTxtAt(def.servers, local.recordName);
        return resolverAnswer(def, answers, expected);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code || "";
        // ENOTFOUND/ENODATA mean "that record does not exist yet", not "the
        // resolver is broken" — the same reading the local check uses.
        return resolverAnswer(
          def,
          null,
          expected,
          code === "ENOTFOUND" || code === "ENODATA" ? null : (err as Error).message
        );
      }
    })
  );
  return { ...local, resolvers };
}

/**
 * Phase 2: tell the CA the records exist, wait for the authorizations, finalize
 * the order and install the certificate.
 *
 * `force` skips the "we cannot see your TXT record yet" refusal — the CA's own
 * resolvers are the authority, and a split-horizon or lagging resolver here is
 * not a reason to block an operator who has just added the record.
 */
export async function finishManualOrder(opts: { force?: boolean } = {}): Promise<CertInfo> {
  if (issuing) throw new Error("A certificate request is already in progress.");
  const pending = await readPending();
  if (!pending) throw new Error("No DNS challenge is waiting — start one first.");

  if (!opts.force && pending.entries.length > 0) {
    const check = await checkPendingDns();
    if (!check.visible && !check.error) {
      throw new Error(
        `The TXT record at ${check.recordName} is not visible from this server yet${
          check.found.length > 0 ? ` (it currently holds ${check.found.length} other value(s))` : ""
        }. DNS can take a few minutes to propagate — check again, or continue anyway and let ${authorityDef(pending.ca).label} decide.`
      );
    }
  }

  issuing = true;
  try {
    // The order is completed at the authority that placed it, from the record
    // rather than from the form: the CA is part of the order, not a choice.
    const client = await clientFor(pending.directory, pending.ca);
    await ensureAccount(client, pending.email);

    let order = await client.getOrder(resumeOrder(pending.orderUrl));
    if (order.status === "invalid") {
      throw new Error(
        `${authorityDef(pending.ca).label} marked this order invalid — cancel it and start a new request.`
      );
    }

    const authorizations = await client.getAuthorizations(order);
    for (const authz of authorizations) {
      if (authz.status === "valid") continue;
      const challenge = (authz.challenges || []).find((c) => c.type === "dns-01");
      if (!challenge) {
        throw new Error(
          `${authorityDef(pending.ca).label} offered no DNS challenge for ${authz.identifier?.value}.`
        );
      }
      await client.completeChallenge(challenge);
      await client.waitForValidStatus(challenge);
    }

    // Re-read the order: completing an authorization is what moves it to ready.
    order = await client.getOrder(order);
    const finalized = await client.finalizeOrder(order, pending.csr);
    const certificate = await client.getCertificate(finalized);
    const info = await storeCertificate({
      identifiers: pending.identifiers,
      privateKeyPem: pending.privateKey,
      certificate,
      ca: pending.ca,
      directory: pending.directory,
      method: "dns-manual",
    });
    await clearPending();
    return info;
  } catch (err) {
    throw new Error(describeAcmeError(err, pending.ca));
  } finally {
    issuing = false;
  }
}

/** Give up on a waiting order: deactivate its authorizations and forget it. */
export async function cancelManualOrder(): Promise<void> {
  const pending = await readPending();
  await clearPending();
  if (!pending) return;
  try {
    const client = await clientFor(pending.directory, pending.ca);
    const order = await client.getOrder(resumeOrder(pending.orderUrl));
    const authorizations = await client.getAuthorizations(order);
    for (const authz of authorizations) {
      if (authz.status === "valid") continue;
      await client.deactivateAuthorization(authz).catch(() => undefined);
    }
  } catch (err) {
    // The local pending file is what matters; a stale authorization expires on
    // its own at the CA.
    console.warn("[acme] could not deactivate the abandoned order:", (err as Error).message);
  }
}

/* --------------------------------------------------------------------------- *
 * Preflight
 * ------------------------------------------------------------------------ */

/** Publish a probe token to the HTTP-01 directory and ask the public URL for it. */
export async function checkHttpReachability(
  domain: string,
  method: ChallengeMethod
): Promise<{ identifier: string; verdict: PreflightVerdict }[]> {
  const parsed = parseIdentifiers(domain, method);
  if (!parsed.ok) throw new Error(parsed.error);

  await fs.promises.mkdir(challengeDir(), { recursive: true });
  const results: { identifier: string; verdict: PreflightVerdict }[] = [];

  for (const identifier of parsed.identifiers) {
    if (identifier.startsWith("*.")) {
      results.push({
        identifier,
        verdict: {
          ok: false,
          status: "malformed",
          message: `${identifier} is a wildcard — it cannot be checked over HTTP and cannot be validated over HTTP-01 at all.`,
        },
      });
      continue;
    }

    const token = `preflight-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const expected = `letsstreamit-preflight.${token}`;
    const file = path.join(challengeDir(), token);
    const url = `http://${identifier}/.well-known/acme-challenge/${token}`;
    await fs.promises.writeFile(file, expected, "utf8");
    try {
      let status: number | null = null;
      let body: string | null = null;
      let error: string | null = null;
      let finalUrl: string | null = null;
      try {
        const res = await fetch(url, {
          redirect: "manual",
          cache: "no-store",
          signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS),
          headers: { "user-agent": "LetsStreamIt preflight" },
        });
        status = res.status;
        finalUrl = res.headers.get("location");
        if (status === 200) body = (await res.text()).slice(0, 200);
      } catch (err) {
        error = (err as Error).message;
      }
      results.push({
        identifier,
        verdict: httpChallengeVerdict({ url, status, body, expected, error, finalUrl }),
      });
    } finally {
      await fs.promises.rm(file, { force: true });
    }
  }
  return results;
}

/* --------------------------------------------------------------------------- *
 * Removal + renewal
 * ------------------------------------------------------------------------ */

/** Revert to the self-signed fallback by removing the active pair. */
export async function removeCertificate(): Promise<void> {
  // Stop the panel's own https first: a TLS listener with no certificate behind it
  // can only answer with a warning, and "nothing is listening on 443" is the
  // honest state once the certificate is gone.
  try {
    await stopPanelTls();
  } catch (err) {
    console.warn("[acme] stopping the panel's own https failed:", (err as Error).message);
  }
  await fs.promises.rm(currentPemPath(), { force: true });
  await fs.promises.rm(currentKeyPath(), { force: true });
  await fs.promises.rm(currentMetaPath(), { force: true });
  // Put the reverse proxy back to a plain-HTTP site: `ssl_certificate` naming a
  // file that is now gone makes nginx refuse to reload at all, which would take
  // the whole panel down with it.
  try {
    const site = await syncNginxSite();
    if (!site.ok) console.warn(`[acme] ${site.detail}`);
  } catch (err) {
    console.warn("[acme] reverting the nginx site failed:", (err as Error).message);
  }
  console.log("[acme] active certificate removed — falling back to self-signed");
}

/**
 * Called by the scheduler: re-issues the active certificate when it is within
 * 30 days of expiry, checked at most once every 12 hours, using the method it
 * was issued with.
 *
 * A certificate validated manually over DNS cannot be renewed here — nobody is
 * going to add a TXT record at 3am — so it is skipped with a warning that says
 * exactly that, rather than being retried until it quietly expires.
 */
export async function autoRenewIfNeeded(): Promise<void> {
  if (issuing || Date.now() - lastRenewCheck < RENEW_CHECK_MS) return;
  lastRenewCheck = Date.now();
  try {
    const cert = await getCertStatus();
    if (!cert || cert.daysRemaining > RENEW_BEFORE_DAYS) return;
    if (!renewsUnattended(cert.challenge)) {
      console.warn(
        `[acme] ${cert.domain} expires in ${cert.daysRemaining}d but was validated with DNS-01 records added by hand — renewal needs a person (Admin → Server settings → SSL).`
      );
      return;
    }
    const email = (await getSetting("acme_email")) || (await getSetting("admin_email"));
    if (!email) {
      console.warn(`[acme] ${cert.domain} expires in ${cert.daysRemaining}d — renewal skipped (no contact email)`);
      return;
    }
    const identifiers = cert.identifiers && cert.identifiers.length > 0 ? cert.identifiers : [cert.domain];
    console.log(`[acme] ${cert.domain} expires in ${cert.daysRemaining}d — renewing via ${cert.challenge}`);
    await issueCertificate({
      domain: identifiers.join(", "),
      email,
      directory: cert.directory,
      method: cert.challenge,
      ca: cert.ca ?? "letsencrypt",
    });
  } catch (err) {
    console.error("[acme] auto-renew failed:", (err as Error).message);
  }
}

/* --------------------------------------------------------------------------- *
 * Settings
 * ------------------------------------------------------------------------ */

export type AcmeDefaults = {
  email: string;
  directory: DirectoryKey;
  /** The CA the form is pointed at. */
  ca: CertificateAuthority;
  challenge: ChallengeMethod;
  suggestedDomain: string;
  /** True when the Cloudflare DNS method can even be offered. */
  cloudflareDnsAvailable: boolean;
  /** True when a manual DNS order is waiting for a person. */
  pendingManual: boolean;
  /**
   * Per CA: are the EAB credentials it needs in the environment? Let's Encrypt
   * needs none and is always true, so the panel can say "set these two
   * variables" instead of letting the operator find out from the CA. A ZeroSSL
   * API key counts, because the panel fetches that account's pair with it.
   */
  eabConfigured: Record<CertificateAuthority, boolean>;
  /**
   * Per CA: is that authority's own API key saved? Only ZeroSSL has such a
   * shortcut, so this is false everywhere else, and the page uses it to say
   * "API key saved" instead of asking for credentials it does not need.
   */
  apiKeyConfigured: Record<CertificateAuthority, boolean>;
};

/** Load the ACME form defaults (saved settings with sensible fallbacks). */
export async function acmeDefaults(): Promise<AcmeDefaults> {
  const savedDirectory = await getSetting("acme_directory");
  const savedMethod = challengeMethod(await getSetting("acme_challenge"));
  const savedCa = certificateAuthority(await getSetting("acme_ca"));
  const pending = await pendingChallenge();
  const eabByCa = {} as Record<CertificateAuthority, boolean>;
  const apiKeyByCa = {} as Record<CertificateAuthority, boolean>;
  for (const authority of CERTIFICATE_AUTHORITIES) {
    eabByCa[authority.id] = eabConfigured(authority.id);
    apiKeyByCa[authority.id] = apiKeyConfigured(authority.id);
  }
  return {
    email: (await getSetting("acme_email")) || (await getSetting("admin_email")) || "",
    directory: savedDirectory === "staging" ? "staging" : "production",
    ca: savedCa ?? "letsencrypt",
    challenge: savedMethod ?? (pending ? "dns-manual" : "http-01"),
    suggestedDomain: await getSetting("domain_name"),
    cloudflareDnsAvailable: cloudflareCredentials() !== null,
    pendingManual: pending !== null,
    eabConfigured: eabByCa,
    apiKeyConfigured: apiKeyByCa,
  };
}

export async function saveAcmeSettings(
  email: string,
  directory: DirectoryKey,
  challenge?: ChallengeMethod,
  ca?: CertificateAuthority
): Promise<void> {
  await setSetting("acme_email", email);
  await setSetting("acme_directory", directory);
  if (challenge) await setSetting("acme_challenge", challenge);
  if (ca) await setSetting("acme_ca", ca);
}

