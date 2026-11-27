/**
 * ACME certificates — the pure half: which free certificate authorities the
 * panel can order from, which challenge methods it offers, what a name is
 * allowed to look like under each, the DNS record a dns-01 challenge needs, how
 * to read the answers, and what a preflight result means.
 *
 * Kept apart from src/lib/acme.ts (which owns acme-client, the network and the
 * certificate files) because the admin panel needs exactly the same vocabulary
 * as the server: which methods can even be selected for this domain, whether a
 * `*` is allowed here, what TXT record to show the operator, and what to say
 * when the preflight comes back wrong. Importing the ACME client into a client
 * component would drag the whole flow into the browser bundle.
 *
 * Three methods exist, and the difference between them is *who can prove the
 * name*:
 *
 *   * **http-01** — the CA fetches a token over port 80 from this panel. Cannot
 *     validate a wildcard (a `*` is not a name anyone can fetch), and needs the
 *     world to reach that port.
 *   * **dns-01 with Cloudflare** — the panel writes a `_acme-challenge` TXT
 *     record through the Cloudflare API. Works with port 80 closed (tunnels,
 *     proxies, NAT), validates wildcards, and renews unattended.
 *   * **dns-01 manually** — the panel shows the TXT record and a person adds it
 *     at whatever provider they use. Works anywhere, validates wildcards, but
 *     every issuance needs a human — including renewal, which is why the panel
 *     and the scheduler both say so out loud.
 *
 * TLS-ALPN-01 is deliberately not offered: it needs the panel itself to bind
 * port 443 and answer with a throwaway certificate, and on every install this
 * app targets that port belongs to a reverse proxy, Cloudflare or a tunnel.
 * Offering a method that cannot work here would be worse than not offering it.
 */

export type DirectoryKey = "production" | "staging";

export function validDirectory(key: unknown): key is DirectoryKey {
  return key === "production" || key === "staging";
}

export type ChallengeMethod = "http-01" | "dns-cloudflare" | "dns-manual";
export type ChallengeType = "http-01" | "dns-01";

/** Most names in one certificate: a bare domain and its wildcard. */
export const MAX_IDENTIFIERS = 2;

export const DNS_RECORD_PREFIX = "_acme-challenge";

/**
 * TTL for the challenge TXT record. Short, because it only has to live for the
 * minute or two the CA is looking at it.
 */
export const TXT_TTL = 120;

export type MethodDef = {
  id: ChallengeMethod;
  type: ChallengeType;
  label: string;
  /** How the CA proves the name is yours, in one sentence. */
  how: string;
  /** What has to be true before it can work. */
  needs: string;
  /** A `*` name can only be validated by a DNS method. */
  wildcard: boolean;
  /** True when the panel can renew it with nobody watching. */
  unattended: boolean;
  /** Extra sentences shown in the panel and the docs. */
  notes: string[];
};

export const CHALLENGE_METHODS: MethodDef[] = [
  {
    id: "http-01",
    type: "http-01",
    label: "HTTP-01 — the panel's own web server",
    how: "The certificate authority fetches a token from http://<domain>/.well-known/acme-challenge/<token>, which this panel serves itself.",
    needs: "Port 80 reachable from the internet, or a proxy forwarding that path to the panel.",
    wildcard: false,
    unattended: true,
    notes: [
      "Nothing to configure beyond the DNS record pointing here — this is the method that needs no extra credentials.",
      "Fails behind a Cloudflare Tunnel, on a host whose port 80 is closed, or when something else (a CDN, another vhost) answers for the domain with a 404 or a cached page.",
      "A wildcard name cannot be validated this way — pick a DNS method for *.example.com.",
    ],
  },
  {
    id: "dns-cloudflare",
    type: "dns-01",
    label: "DNS-01 — records the panel creates in Cloudflare",
    how: "The panel adds a _acme-challenge TXT record through the Cloudflare API, waits for it to be visible, and removes it again afterwards.",
    needs: "CLOUDFLARE_API_TOKEN with Zone → DNS → Edit for the zone, plus CLOUDFLARE_ZONE_ID.",
    wildcard: true,
    unattended: true,
    notes: [
      "Works with port 80 closed — tunnels, proxies and NAT are all fine, because the proof goes in DNS instead.",
      "Validates wildcard names, so one certificate can cover a whole subdomain tree.",
      "The token can already read the zone (the Cloudflare tab uses it); editing DNS needs the extra scope.",
    ],
  },
  {
    id: "dns-manual",
    type: "dns-01",
    label: "DNS-01 — TXT records you add yourself",
    how: "The panel shows the exact TXT record to create; you add it at your DNS provider and press Verify.",
    needs: "A person, for every issuance — there is no automation to renew it for you.",
    wildcard: true,
    unattended: false,
    notes: [
      "Works with any DNS provider, including ones with no API — and with port 80 closed.",
      "Validates wildcard names.",
      "Because nobody is watching at 3am, renewal cannot happen on its own: the panel keeps a warning until an automated method is chosen.",
    ],
  },
];

export function challengeMethod(id: unknown): ChallengeMethod | null {
  return CHALLENGE_METHODS.some((m) => m.id === id) ? (id as ChallengeMethod) : null;
}

export function methodDef(id: ChallengeMethod): MethodDef {
  const found = CHALLENGE_METHODS.find((m) => m.id === id);
  if (!found) throw new Error(`Unknown challenge method: ${id}`);
  return found;
}

export function challengeTypeFor(id: ChallengeMethod): ChallengeType {
  return methodDef(id).type;
}

export function supportsWildcard(id: ChallengeMethod): boolean {
  return methodDef(id).wildcard;
}

export function renewsUnattended(id: ChallengeMethod): boolean {
  return methodDef(id).unattended;
}

/* --------------------------------------------------------------------------- *
 * Which free certificate authority issues it
 * ------------------------------------------------------------------------ */

/**
 * The panel speaks ACME, and several certificate authorities hand out
 * certificates over it for free. Which one is worth offering is a question about
 * what each one asks for in return:
 *
 *   * **Let's Encrypt** needs nothing set up at all — the panel registers its own
 *     account on first use, and the certificate lives 90 days. Wildcards are
 *     allowed over DNS-01.
 *   * **ZeroSSL** issues free 90-day certificates too (multi-domain and
 *     wildcards included), but only for a ZeroSSL *account*, and the panel has
 *     to prove which account it is acting for: **External Account Binding**,
 *     a key id plus an HMAC key generated in the account's Developer section.
 *     Its ACME service has no separate test directory.
 *   * **Google Trust Services** is free as well, and also wants EAB — created
 *     from a Google Cloud project with the Public CA API enabled and the
 *     `publicca.externalAccountKeyCreator` role. One EAB key registers one ACME
 *     account and is then consumed, so it is a paste-once credential.
 *
 * All three can issue a wildcard, and all three can only *validate* one over
 * DNS-01 — a `*` is not a name anybody can fetch over HTTP.
 *
 * **Buypass Go SSL is deliberately absent.** It was the other well-known free
 * ACME authority and it stopped issuing: Buypass closed free Go SSL to new
 * orders in October 2025, and those certificates all expired in October 2026.
 * A third button that can only fail is worse than two that work — so the panel
 * offers the three that still issue, and says why in the docs.
 *
 * The rules here are pure (no network, no filesystem) because the admin panel
 * needs exactly the same vocabulary as the server: which CAs exist, what each
 * one needs before it will issue, and which environment variables carry its EAB
 * pair.
 */
export type CertificateAuthority = "letsencrypt" | "zerossl" | "googletrust";

export type EabSpec = {
  /** Environment variable holding the EAB key id. */
  kidEnv: string;
  /** Environment variable holding the EAB HMAC key (base64). */
  hmacEnv: string;
  /** Where in the CA's own console the pair comes from. */
  where: string;
};

export type AuthorityDef = {
  id: CertificateAuthority;
  label: string;
  /** What has to exist before this CA will issue anything. */
  account: string;
  /** The free certificate's lifetime, in days. */
  days: number;
  /** Is a wildcard allowed (over DNS-01)? */
  wildcard: boolean;
  /** The issuance limit worth knowing before you find it the hard way. */
  limit: string;
  /** External Account Binding credentials, when this CA requires them. */
  eab: EabSpec | null;
  /**
   * The authority's *own* API key, when that is enough for an operator to be
   * identified — which is not the same thing as the CA dropping EAB.
   *
   * ZeroSSL still requires External Account Binding, but it hands the pair out
   * over its REST API to whoever holds the account's API key, so one key is
   * everything a person has to paste. Google Trust Services has no such
   * shortcut: its EAB key is created inside a Google Cloud project
   * (`gcloud publicca external-account-keys create`), and a plain Google API
   * key cannot register an ACME account at all. So this is optional, and only
   * set where a key really is sufficient.
   */
  apiKey?: {
    env: string;
    label: string;
    hint: string;
  };
  /** A test directory exists to rehearse against. */
  staging: boolean;
  notes: string[];
  docsUrl: string;
};

export const CERTIFICATE_AUTHORITIES: AuthorityDef[] = [
  {
    id: "letsencrypt",
    label: "Let's Encrypt",
    account: "Nothing — the panel registers its own account on first use.",
    days: 90,
    wildcard: true,
    limit: "5 certificates per exact name set per week, and 5 failed validations per account per hour.",
    eab: null,
    staging: true,
    notes: [
      "The default, and the only one that needs no account and no credentials at all.",
      "Its staging directory issues untrusted certificates, which is what makes it safe to rehearse a new setup with.",
    ],
    docsUrl: "https://letsencrypt.org/docs/",
  },
  {
    id: "zerossl",
    label: "ZeroSSL",
    account: "A free ZeroSSL account and the API key from its Developer section — the panel fetches that account's EAB credentials with it.",
    days: 90,
    wildcard: true,
    limit: "Free ACME certificates are rate-limited per account per day.",
    eab: {
      kidEnv: "ZEROSSL_EAB_KID",
      hmacEnv: "ZEROSSL_EAB_HMAC_KEY",
      where: "ZeroSSL dashboard → Developer → EAB credentials (or fetched with the API key below)",
    },
    apiKey: {
      env: "ZEROSSL_API_KEY",
      label: "ZeroSSL API key",
      hint: "ZeroSSL → Developer → API key. Save this and the panel fetches this account's ACME EAB credentials for you, so no EAB pair has to be pasted.",
    },
    staging: false,
    notes: [
      "Certificates and renewals are free on the ACME service, wildcards included.",
      "ZeroSSL publishes no test directory, so a request is always a real one — rehearse against Let's Encrypt's staging instead.",
      "Save the ZeroSSL API key on the TLS certificates card in Admin → Integrations: ZeroSSL still requires EAB, but the panel asks ZeroSSL's own API for this account's pair (POST api.zerossl.com/acme/eab-credentials) before it registers, so nothing has to be copied out of the dashboard by hand.",
      "A pasted ZEROSSL_EAB_KID / ZEROSSL_EAB_HMAC_KEY pair is still honoured and wins over the API key, for an account whose key you would rather not store.",
    ],
    docsUrl: "https://zerossl.com/documentation/acme",
  },
  {
    id: "googletrust",
    label: "Google Trust Services",
    account: "A Google Cloud project with the Public CA API enabled and an EAB key created with gcloud.",
    days: 90,
    wildcard: true,
    limit: "One EAB key registers one ACME account; the account has no expiry of its own.",
    eab: {
      kidEnv: "GTS_EAB_KID",
      hmacEnv: "GTS_EAB_HMAC_KEY",
      where: "`gcloud publicca external-account-keys create` (needs the roles/publicca.externalAccountKeyCreator role)",
    },
    staging: true,
    notes: [
      "Certificate requests are free; the account is not — a Google Cloud project is required.",
      "The EAB key is single-use: it registers this panel's ACME account once, then Google consumes it.",
      "An API key is not enough here — unlike ZeroSSL, Google's EAB keys only come out of a Google Cloud project, so the gcloud command above is the way in.",
      "A test directory exists, and the panel refuses EAB values that are missing or plainly not base64 before spending one.",
    ],
    docsUrl: "https://docs.cloud.google.com/certificate-manager/docs/public-ca-tutorial",
  },
];

/** An id read back from a form, a file or the database — or null. */
export function certificateAuthority(value: unknown): CertificateAuthority | null {
  return CERTIFICATE_AUTHORITIES.some((a) => a.id === value) ? (value as CertificateAuthority) : null;
}

export function validCa(value: unknown): value is CertificateAuthority {
  return certificateAuthority(value) !== null;
}

export function authorityDef(id: CertificateAuthority): AuthorityDef {
  const found = CERTIFICATE_AUTHORITIES.find((a) => a.id === id);
  if (!found) throw new Error(`Unknown certificate authority: ${id}`);
  return found;
}

/** How it is named in a sentence: "Let's Encrypt", "ZeroSSL", … */
export function authorityLabel(id: CertificateAuthority): string {
  return authorityDef(id).label;
}

/** Does this CA require External Account Binding before it will register us? */
export function requiresEab(id: CertificateAuthority): boolean {
  return authorityDef(id).eab !== null;
}

/**
 * Is this a usable EAB pair?
 *
 * The HMAC key is **base64 of raw bytes** and acme-client decodes it before
 * signing the binding. So the two mistakes worth catching are pasting the
 * decoded value and pasting something truncated — either one comes back as a
 * malformed external account binding from the CA a minute later, with no hint
 * about which of the two fields is wrong. Both are caught here instead, with the
 * field and the reason named.
 */
export function eabProblem(kid: string, hmacKey: string): string | null {
  const id = String(kid ?? "").trim();
  const key = String(hmacKey ?? "").trim();
  if (!id) return "the EAB key id is missing.";
  if (!key) return "the EAB HMAC key is missing.";
  const compact = key.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_=-]+$/.test(compact)) {
    return "the EAB HMAC key is not base64 — paste the value the CA showed you, not a decoded or re-encoded copy of it.";
  }
  const body = compact.replace(/=+$/, "");
  if (body.length < 20) {
    return `the EAB HMAC key looks truncated (${body.length} base64 characters) — these are usually 40 characters or more.`;
  }
  return null;
}

/* --------------------------------------------------------------------------- *
 * Names
 * ------------------------------------------------------------------------ */

export function isWildcard(domain: string): boolean {
  return String(domain ?? "").trim().toLowerCase().startsWith("*.");
}

/** The name a wildcard stands for; the name itself for anything else. */
export function baseDomain(domain: string): string {
  const d = String(domain ?? "").trim().toLowerCase();
  return d.startsWith("*.") ? d.slice(2) : d;
}

function hostnameProblem(domain: string): string | null {
  const d = String(domain ?? "").trim().toLowerCase();
  if (!d) return "Enter a domain name.";
  if (d.length > 253) return "That domain name is too long.";
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) {
    return `${d} is not a fully-qualified domain name — use something like radio.example.com (no scheme, port or path).`;
  }
  return null;
}

/**
 * Why this name cannot be used with this method, or null when it can.
 *
 * A `*` is only ever the **whole first label** (`*.example.com`): LE refuses
 * `foo.*.example.com`, and a wildcard covers subdomains only — it does not cover
 * the bare domain, which is why both can be requested together instead.
 */
export function domainProblem(domain: string, method: ChallengeMethod): string | null {
  const raw = String(domain ?? "").trim().toLowerCase();
  if (!raw) return "Enter a domain name.";
  if (raw.includes("/") || raw.includes(":")) {
    return `${raw} is not a hostname — no scheme, port or path.`;
  }
  if (!raw.includes("*")) return hostnameProblem(raw);

  const base = baseDomain(raw);
  if (raw !== `*.${base}`) return `A wildcard must be the whole first label — write *.${base}, not ${raw}.`;
  const baseProblem = hostnameProblem(base);
  if (baseProblem) return baseProblem;
  if (!supportsWildcard(method)) {
    return `${raw} cannot be validated with ${methodDef(method).label.split(" — ")[0]} — a wildcard needs a DNS method.`;
  }
  return null;
}

export function validDomain(domain: string, method: ChallengeMethod): boolean {
  return domainProblem(domain, method) === null;
}

/**
 * How a name reads in the panel. A wildcard is spelled out, because "*.example.com"
 * quietly does not cover "example.com" and that is the mistake this label exists
 * to prevent.
 */
export function identifierLabel(identifier: string): string {
  return isWildcard(identifier) ? `${identifier} (subdomains only)` : identifier;
}

/** The record name a dns-01 challenge for this domain lives at. */
export function dnsRecordName(domain: string): string {
  return `${DNS_RECORD_PREFIX}.${baseDomain(domain)}`;
}

/** True when the challenge for these names collides on one DNS record name. */
export function sharesRecordName(identifiers: string[]): boolean {
  const names = new Set(identifiers.map((i) => dnsRecordName(i)));
  return names.size < identifiers.length;
}

export type ParsedIdentifiers =
  | { ok: true; identifiers: string[]; wildcard: boolean; base: string }
  | { ok: false; error: string };

/**
 * Read the domain field: one name, or a bare domain and its wildcard separated
 * by a comma or space. Both are common enough to deserve one field, and a
 * wildcard certificate that does **not** cover the apex is the usual surprise,
 * so they can be requested together in one order.
 */
export function parseIdentifiers(input: string, method: ChallengeMethod): ParsedIdentifiers {
  const parts = String(input ?? "")
    .split(/[,\s]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return { ok: false, error: "Enter a domain name (e.g. radio.example.com)." };
  if (parts.length > MAX_IDENTIFIERS) {
    return {
      ok: false,
      error: `Enter at most ${MAX_IDENTIFIERS} names — a bare domain and its wildcard (e.g. example.com, *.example.com).`,
    };
  }

  const identifiers: string[] = [];
  for (const part of parts) {
    if (identifiers.includes(part)) continue;
    const problem = domainProblem(part, method);
    if (problem) return { ok: false, error: problem };
    identifiers.push(part);
  }

  const wildcards = identifiers.filter(isWildcard);
  if (wildcards.length > 1) return { ok: false, error: "Only one wildcard name is supported per certificate." };
  if (wildcards.length === 1 && identifiers.length > 1) {
    const bare = identifiers.find((i) => !isWildcard(i));
    const base = baseDomain(wildcards[0]);
    if (bare !== base) {
      return {
        ok: false,
        error: `${wildcards[0]} covers subdomains of ${base}, so it can only be paired with ${base} — not ${bare}.`,
      };
    }
  }

  // The common name goes first, and a bare domain is the better common name.
  identifiers.sort((a, b) => (isWildcard(a) ? 1 : 0) - (isWildcard(b) ? 1 : 0));
  return { ok: true, identifiers, wildcard: wildcards.length === 1, base: baseDomain(identifiers[0]) };
}

/** A file/directory name for the identifier list (`example.com` or `example.com+wildcard`). */
export function certificateSlug(identifiers: string[]): string {
  const bare = identifiers.filter((i) => !isWildcard(i));
  const wild = identifiers.some(isWildcard);
  const name = baseDomain(bare[0] ?? identifiers[0])
    .replace(/[^a-z0-9.-]/g, "")
    .replace(/^\.+|\.+$/g, "");
  return wild ? `${name}+wildcard` : name;
}

/* --------------------------------------------------------------------------- *
 * A waiting manual order
 * ------------------------------------------------------------------------ */

export type PendingEntry = { identifier: string; recordName: string; value: string };

/**
 * What the panel is allowed to see of a waiting DNS order: the records to
 * create, and nothing else. The CSR and the private key stay in
 * `pending.json` (0600) on the server — they are never sent to a browser.
 */
export type PendingChallengeView = {
  domain: string;
  identifiers: string[];
  /** The CA that placed this order, so the panel can name it back. */
  ca: CertificateAuthority;
  directory: DirectoryKey;
  method: "dns-manual";
  /** The record name every entry shares in the common apex+wildcard case. */
  recordName: string;
  entries: PendingEntry[];
  createdAt: string;
  wildcard: boolean;
};

/* --------------------------------------------------------------------------- *
 * Reading DNS answers
 * ------------------------------------------------------------------------ */

/**
 * `dns.promises.resolveTxt` returns one array of **chunks** per record (a TXT
 * value longer than 255 bytes arrives split), and a name may hold several
 * records at once — which is exactly the case when a bare domain and its
 * wildcard are validated in one order.
 */
export function flattenTxtAnswers(answers: string[][] | null | undefined): string[] {
  if (!Array.isArray(answers)) return [];
  return answers
    .filter((record): record is string[] => Array.isArray(record))
    .map((chunks) => chunks.join("").trim())
    .filter((value) => value !== "");
}

/** Is the value we published actually visible in the answers? */
export function txtVisible(answers: string[][] | null | undefined, expected: string): boolean {
  const want = String(expected ?? "").trim();
  if (!want) return false;
  return flattenTxtAnswers(answers).includes(want);
}

export type DnsVisibility = {
  visible: boolean;
  /** Every value found at the name, for the operator to compare against. */
  found: string[];
  /** Set when the lookup itself failed (NXDOMAIN, SERVFAIL, no resolver). */
  error: string | null;
};

export function dnsVisibility(
  answers: string[][] | null | undefined,
  expected: string,
  error?: string | null
): DnsVisibility {
  return {
    visible: !error && txtVisible(answers, expected),
    found: flattenTxtAnswers(answers),
    error: error ? String(error) : null,
  };
}

/* --------------------------------------------------------------------------- *
 * Public resolvers
 * ------------------------------------------------------------------------ */

/**
 * The public resolvers the panel asks about a challenge record, in the order
 * they are shown.
 *
 * `dns.resolveTxt` answers with whatever resolver *this server* was given —
 * often a local stub, and sometimes one that lags or is split-horizon. The
 * CA's resolvers are none of those, so "invisible here" is not the same as
 * "not propagated". Asking Cloudflare, Google and OpenDNS directly, by their
 * published addresses, is the closest thing to what the world sees.
 */
export type PublicResolverDef = {
  id: "cloudflare" | "google" | "opendns";
  label: string;
  /** The address that names the operator, shown under the label. */
  by: string;
  /** The resolvers to ask, tried in order. */
  servers: string[];
};

export const PUBLIC_DNS_RESOLVERS: PublicResolverDef[] = [
  { id: "cloudflare", label: "Cloudflare", by: "1.1.1.1", servers: ["1.1.1.1", "1.0.0.1"] },
  { id: "google", label: "Google", by: "8.8.8.8", servers: ["8.8.8.8", "8.8.4.4"] },
  { id: "opendns", label: "OpenDNS", by: "208.67.222.222", servers: ["208.67.222.222", "208.67.220.220"] },
];

/** What one public resolver said about the challenge record. */
export type PublicDnsEntry = DnsVisibility & {
  id: PublicResolverDef["id"];
  label: string;
  by: string;
  /** The resolver addresses actually asked. */
  servers: string[];
};

/**
 * Read one resolver's answer against the values this order needs. Every value
 * has to be present — an apex and its wildcard are two challenges sharing one
 * record name, so one visible value is not a pass.
 */
export function resolverAnswer(
  def: PublicResolverDef,
  answers: string[][] | null | undefined,
  expected: string[],
  error?: string | null
): PublicDnsEntry {
  const found = flattenTxtAnswers(answers);
  const want = expected.map((v) => String(v ?? "").trim()).filter(Boolean);
  return {
    id: def.id,
    label: def.label,
    by: def.by,
    servers: def.servers,
    visible: !error && want.every((v) => found.includes(v)),
    found,
    error: error ? String(error) : null,
  };
}

/** A short sentence the panel can show instead of a wall of per-resolver rows. */
export function publicDnsSummary(entries: PublicDnsEntry[]): string {
  if (entries.length === 0) return "No public resolvers were asked.";
  const visible = entries.filter((e) => e.visible).length;
  if (visible === entries.length) {
    return `All ${entries.length} public resolvers already answer with this order's value.`;
  }
  if (visible === 0) {
    return `None of the ${entries.length} public resolvers answer with this order's value yet — DNS propagation can take a few minutes.`;
  }
  return `${visible} of ${entries.length} public resolvers answer with this order's value — propagation is under way, but not finished.`;
}

/* --------------------------------------------------------------------------- *
 * Preflight
 * ------------------------------------------------------------------------ */

export type PreflightStatus =
  | "ok"
  | "wrong-body"
  | "not-found"
  | "redirect"
  | "blocked"
  | "unreachable"
  | "malformed";

export type PreflightVerdict = {
  ok: boolean;
  status: PreflightStatus;
  message: string;
};

/**
 * What an HTTP-01 preflight answer means.
 *
 * The panel asks its own public URL for a token it just published, so a `200`
 * carrying that exact token is the only full pass. Everything else is a
 * specific, actionable failure — which is the whole point of the preflight,
 * because a bare "unauthorized" from the CA says none of this.
 *
 * One honest caveat is built in: a server behind NAT often cannot reach its own
 * public address even when the internet can, so `unreachable` says that instead
 * of announcing a broken setup.
 */
export function httpChallengeVerdict(input: {
  url: string;
  status?: number | null;
  body?: string | null;
  expected: string;
  error?: string | null;
  finalUrl?: string | null;
}): PreflightVerdict {
  const { url, expected } = input;

  if (input.error) {
    return {
      ok: false,
      status: "unreachable",
      message: `Could not reach ${url} from this server (${input.error}). If the internet can reach it, this is the usual NAT hairpin problem — and a Cloudflare proxy or tunnel would also cause it. Port 80 has to work from outside for HTTP-01; a DNS method does not need it at all.`,
    };
  }

  const status = Number(input.status ?? 0);
  const body = (input.body ?? "").trim();

  if (status === 200) {
    if (body === expected) {
      return {
        ok: true,
        status: "ok",
        message: `Port 80 reaches this panel and the challenge path is being served — HTTP-01 should validate.`,
      };
    }
    const seen = body ? ` It answered with “${body.slice(0, 60)}${body.length > 60 ? "…" : ""}”.` : " It answered with an empty body.";
    return {
      ok: false,
      status: "wrong-body",
      message: `Something answered at ${url}, but not this panel's challenge file.${seen} A proxy, CDN or another vhost is handling that hostname — forward /.well-known/acme-challenge/ to the panel, or use a DNS method.`,
    };
  }

  if (status >= 300 && status < 400) {
    return {
      ok: false,
      status: "redirect",
      message: `${url} redirects${input.finalUrl && input.finalUrl !== url ? ` to ${input.finalUrl}` : ""} (HTTP ${status}). The certificate authority follows redirects, so this usually still works — but the target must serve the token too. Redirecting to HTTPS is fine when the certificate in use already covers this name.`,
    };
  }

  if (status === 404) {
    return {
      ok: false,
      status: "not-found",
      message: `Nothing at ${url} serves the challenge path (HTTP 404). Either port 80 does not reach this panel, or a web server in front of it does not forward /.well-known/acme-challenge/ here. A DNS method avoids the question altogether.`,
    };
  }

  if (status === 403 || status === 401) {
    return {
      ok: false,
      status: "blocked",
      message: `${url} refused the request (HTTP ${status}) — a proxy, WAF or CDN rule is in the way. A certificate authority has to fetch this URL unauthenticated.`,
    };
  }

  if (status >= 500) {
    return {
      ok: false,
      status: "blocked",
      message: `${url} answered HTTP ${status}. That is a server-side problem in front of the panel, not a challenge problem — fix that first, or use a DNS method.`,
    };
  }

  if (status === 0) {
    return {
      ok: false,
      status: "unreachable",
      message: `${url} did not answer at all. Check that the domain's A/AAAA record points at this server and port 80 is open.`,
    };
  }

  return {
    ok: false,
    status: "malformed",
    message: `${url} answered HTTP ${status}, which is not something a certificate authority will accept for this challenge.`,
  };
}

/* --------------------------------------------------------------------------- *
 * Certificate metadata
 * ------------------------------------------------------------------------ */

export type CertInfo = {
  domain: string;
  /** Every name on the certificate, wildcards included. */
  identifiers?: string[];
  issuer: string;
  notBefore: string;
  notAfter: string;
  daysRemaining: number;
  generatedAt: string;
  /** The CA that issued it, so a renewal can be pointed at the same one. */
  ca: CertificateAuthority;
  directory: DirectoryKey;
  /** The method used to validate it — recorded so the panel can warn later. */
  challenge: ChallengeMethod;
  wildcard?: boolean;
};

/**
 * Read `<domain>/meta.json`. Tolerant on purpose: a certificate issued before
 * this file recorded the challenge method still has to load, and it reads as
 * HTTP-01 — which is what the panel used before there was a choice. The same
 * goes for the CA: anything without a recorded authority was issued by
 * Let's Encrypt, because that was the only one this panel could talk to.
 */
export function parseCertMeta(raw: unknown): CertInfo | null {
  let json: Partial<CertInfo> | null = null;
  try {
    json = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<CertInfo> | null;
  } catch {
    return null;
  }
  if (!json || typeof json !== "object" || !json.domain || !json.notAfter) return null;
  const method = challengeMethod(json.challenge) ?? "http-01";
  const identifiers = Array.isArray(json.identifiers)
    ? json.identifiers.filter((i): i is string => typeof i === "string" && i !== "")
    : undefined;
  return {
    domain: String(json.domain),
    ...(identifiers && identifiers.length > 0 ? { identifiers } : {}),
    issuer: json.issuer || "Let's Encrypt",
    notBefore: json.notBefore || "",
    notAfter: String(json.notAfter),
    daysRemaining: Number(json.daysRemaining) || 0,
    generatedAt: json.generatedAt || "",
    ca: certificateAuthority(json.ca) ?? "letsencrypt",
    directory: json.directory === "staging" ? "staging" : "production",
    challenge: method,
    ...(json.wildcard ? { wildcard: true } : {}),
  };
}
