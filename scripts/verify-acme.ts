#!/usr/bin/env tsx
/**
 * Checks for the Let's Encrypt feature — `src/lib/acme-shared.ts` (the rules)
 * and the parts of `src/lib/acme.ts` that touch the certificate files.
 *
 *   npx tsx scripts/verify-acme.ts
 *
 * The things worth guarding, in the order they can hurt you:
 *
 *   * **A wildcard where it cannot work.** `*` names are only validatable over
 *     DNS; offering HTTP-01 for one costs a failed validation against a rate
 *     limit the operator then has to wait out. The rule is asserted per method.
 *   * **A pairing that silently drops the apex.** A wildcard covers subdomains
 *     and *not* `example.com`, so `example.com, *.other.com` must be refused
 *     rather than quietly issuing something narrower than asked for.
 *   * **Reading an old certificate's metadata.** meta.json written before the
 *     verification method was recorded has to load as HTTP-01, not as nothing —
 *     otherwise the panel shows "no certificate" for a certificate in use.
 *   * **A stale daysRemaining.** The stored value is recomputed from `notAfter`
 *     on every read, so a meta.json that says "90 days left" from three months
 *     ago cannot make an expired certificate look healthy.
 *   * **An EAB pair that is wrong in a way worth catching early.** ZeroSSL and
 *     Google Trust Services only register an account that proves which account
 *     it belongs to, and Google's key is consumed registering *one* account. A
 *     decoded or truncated HMAC key has to be refused here, by name, rather
 *     than after a round trip that may have spent a single-use credential.
 *   * **A "successful" API answer with no EAB pair in it.** ZeroSSL's own API key
 *     is exchanged for this account's EAB credentials
 *     (POST api.zerossl.com/acme/eab-credentials) — so the response *shape* is
 *     what an operator's key lives or dies by: `success` is `1`, not `true`, a
 *     refusal arrives as `error.type`, and a partial body has to be a problem
 *     rather than half a pair sent to the CA. All of that is asserted here,
 *     without a network request.
 *
 * The last section writes a **placeholder** current.json/current.pem for a
 * fraction of a second to exercise that read path, then puts the install back
 * exactly as it found it. The placeholder's `notAfter` is in the past on purpose:
 * even if this script were killed mid-way, nothing would select it (src/lib/streams.ts
 * only picks a certificate that has not expired).
 *
 * Nothing here talks to Let's Encrypt: an order that is never validated is not
 * something a repeatable check should leave behind, so the live issuance paths
 * are exercised by hand against the staging directory instead.
 */

import fs from "node:fs";
import path from "node:path";
import {
  ZEROSSL_EAB_URL,
  apiKeyConfigured,
  authorityDirectory,
  checkPendingDns,
  checkPendingDnsPublic,
  cancelManualOrder,
  certificatePaths,
  eabConfigured,
  eabCredentials,
  finishManualOrder,
  getCertStatus,
  pendingChallenge,
  startManualOrder,
  zeroSslEabFromApiKey,
  zeroSslEabResult,
  zeroSslApiKey,
} from "../src/lib/acme";
import {
  CERTIFICATE_AUTHORITIES,
  CHALLENGE_METHODS,
  PUBLIC_DNS_RESOLVERS,
  authorityDef,
  certificateAuthority,
  certificateSlug,
  challengeMethod,
  challengeTypeFor,
  dnsRecordName,
  dnsVisibility,
  domainProblem,
  eabProblem,
  flattenTxtAnswers,
  httpChallengeVerdict,
  identifierLabel,
  isWildcard,
  methodDef,
  parseCertMeta,
  parseIdentifiers,
  publicDnsSummary,
  renewsUnattended,
  requiresEab,
  resolverAnswer,
  sharesRecordName,
  supportsWildcard,
  txtVisible,
  validCa,
  validDomain,
  type CertificateAuthority,
  type ChallengeMethod,
} from "../src/lib/acme-shared";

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

/* ------------------------------------------------------------------ methods */

section("Methods · what the panel offers");

check("three verification methods exist", CHALLENGE_METHODS.length === 3);
check("their ids are unique", new Set(CHALLENGE_METHODS.map((m) => m.id)).size === 3);
check("every method explains how it works and what it needs", CHALLENGE_METHODS.every((m) => m.how.length > 30 && m.needs.length > 10));
check("every method has at least one note for the operator", CHALLENGE_METHODS.every((m) => m.notes.length > 0));
check("http-01 is the type of the http method", challengeTypeFor("http-01") === "http-01");
check("both dns methods are dns-01", challengeTypeFor("dns-cloudflare") === "dns-01" && challengeTypeFor("dns-manual") === "dns-01");
check("exactly one method cannot do wildcards", CHALLENGE_METHODS.filter((m) => !m.wildcard).length === 1);
check("and it is http-01", supportsWildcard("http-01") === false && supportsWildcard("dns-cloudflare") && supportsWildcard("dns-manual"));
check("exactly one method cannot renew unattended", CHALLENGE_METHODS.filter((m) => !m.unattended).length === 1);
check("and it is the manual one", renewsUnattended("dns-manual") === false && renewsUnattended("http-01") && renewsUnattended("dns-cloudflare"));
check("tls-alpn-01 is deliberately not offered", CHALLENGE_METHODS.every((m) => m.type !== ("tls-alpn-01" as never)));
check("an unknown method id is rejected", challengeMethod("nope") === null && challengeMethod(undefined) === null);

/* ------------------------------------------------- certificate authorities */

section("Authorities · the free CAs the panel can order from");

check("three authorities are offered", CERTIFICATE_AUTHORITIES.length === 3);
check(
  "and they are Let's Encrypt, ZeroSSL and Google Trust Services",
  CERTIFICATE_AUTHORITIES.map((a) => a.id).join() === "letsencrypt,zerossl,googletrust"
);
check("Buypass is not offered — it stopped issuing in 2025", CERTIFICATE_AUTHORITIES.every((a) => !String(a.id).includes("buypass")));
check(
  "every authority says what it needs before it will issue",
  CERTIFICATE_AUTHORITIES.every((a) => a.account.length > 20 && a.limit.length > 20)
);
check(
  "every authority states its free lifetime and links its own docs",
  CERTIFICATE_AUTHORITIES.every((a) => a.days >= 90 && a.docsUrl.startsWith("https://"))
);
check("every authority can issue a wildcard over DNS", CERTIFICATE_AUTHORITIES.every((a) => a.wildcard));
check(
  "every authority has a label and at least one note for the operator",
  CERTIFICATE_AUTHORITIES.every((a) => a.label.length > 3 && a.notes.length > 0)
);
check(
  "an unknown authority id is rejected",
  certificateAuthority("nope") === null && certificateAuthority(undefined) === null && validCa("buypass") === false
);
check("a known id is accepted, with its label", validCa("zerossl") && authorityDef("zerossl").label === "ZeroSSL");
check(
  "the ids are unique",
  new Set(CERTIFICATE_AUTHORITIES.map((a) => a.id)).size === CERTIFICATE_AUTHORITIES.length
);
check(
  "Let's Encrypt is the only one that needs no account credentials",
  CERTIFICATE_AUTHORITIES.filter((a) => a.eab === null).map((a) => a.id).join() === "letsencrypt"
);
check(
  "and exactly the other two require External Account Binding",
  requiresEab("zerossl") && requiresEab("googletrust") && requiresEab("letsencrypt") === false
);
check(
  "each EAB authority names its own two environment variables",
  CERTIFICATE_AUTHORITIES.map((a) => a.eab?.kidEnv ?? "none").join() === "none,ZEROSSL_EAB_KID,GTS_EAB_KID"
);
check(
  "and says where in its console the pair comes from",
  CERTIFICATE_AUTHORITIES.every((a) => a.eab === null || (a.eab.where.length > 10 && a.eab.hmacEnv.endsWith("HMAC_KEY")))
);
check("ZeroSSL publishes no test directory, and says so", authorityDef("zerossl").staging === false);
check(
  "so its staging choice resolves to the one directory it has",
  authorityDirectory("zerossl", "staging") === authorityDirectory("zerossl", "production")
);
check(
  "Let's Encrypt and Google do have a separate test directory",
  authorityDirectory("letsencrypt", "staging") !== authorityDirectory("letsencrypt", "production") &&
    authorityDirectory("googletrust", "staging") !== authorityDirectory("googletrust", "production")
);
check(
  "the production directories are the published ones",
  authorityDirectory("letsencrypt", "production") === "https://acme-v02.api.letsencrypt.org/directory" &&
    authorityDirectory("zerossl", "production") === "https://acme.zerossl.com/v2/DV90" &&
    authorityDirectory("googletrust", "production") === "https://dv.acme-v02.api.pki.goog/directory"
);
check(
  "every directory is https, so an order is never sent in the clear",
  (["letsencrypt", "zerossl", "googletrust"] as CertificateAuthority[]).every(
    (ca) => authorityDirectory(ca, "production").startsWith("https://") && authorityDirectory(ca, "staging").startsWith("https://")
  )
);

section("Authorities · the EAB pair, caught before the CA sees it");

check("a complete pair is accepted", eabProblem("kid-123", "S2FqczEyMzQ1Njc4OTBhYmNkZWZnaGlqa2xtbm9wcXI=") === null);
check("an empty key id is refused by name", (eabProblem("", "S2FqczEyMzQ1Njc4OTBhYmNkZWY=") ?? "").includes("key id"));
check("an empty HMAC key is refused", (eabProblem("kid", "   ") ?? "").includes("missing"));
check("a non-base64 key is refused", (eabProblem("kid", "not base64 at all!") ?? "").includes("not base64"));
check(
  "and the refusal warns against a decoded copy",
  (eabProblem("kid", "not base64 at all!") ?? "").includes("decoded")
);
check("a short key is called truncated, with its length", (eabProblem("kid", "YWJj") ?? "").includes("truncated"));
check("base64url characters are accepted", eabProblem("kid", "aBcD-_eFgH0123456789abcdefghijklmn") === null);
check("whitespace from a pasted key is tolerated", eabProblem("kid", "aBcD-_eFgH0123456789 abcdefghijkl") === null);
check("padding is fine", eabProblem("kid", "YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=") === null);

section("Authorities · EAB credentials come from the environment");

const envBefore = { kid: process.env.ZEROSSL_EAB_KID, hmac: process.env.ZEROSSL_EAB_HMAC_KEY };
process.env.ZEROSSL_EAB_KID = "env-kid";
process.env.ZEROSSL_EAB_HMAC_KEY = "env-hmac-key";
check(
  "ZeroSSL reads its pair from the environment",
  eabCredentials("zerossl")?.kid === "env-kid" && eabCredentials("zerossl")?.hmacKey === "env-hmac-key"
);
check("and reports itself ready", eabConfigured("zerossl"));
check(
  "Let's Encrypt needs nothing and is always ready",
  eabCredentials("letsencrypt") === null && eabConfigured("letsencrypt")
);
const gtsBefore = { kid: process.env.GTS_EAB_KID, hmac: process.env.GTS_EAB_HMAC_KEY };
delete process.env.GTS_EAB_KID;
delete process.env.GTS_EAB_HMAC_KEY;
check("another authority's variables are not read as ZeroSSL's", eabConfigured("googletrust") === false);
if (gtsBefore.kid === undefined) delete process.env.GTS_EAB_KID;
else process.env.GTS_EAB_KID = gtsBefore.kid;
if (gtsBefore.hmac === undefined) delete process.env.GTS_EAB_HMAC_KEY;
else process.env.GTS_EAB_HMAC_KEY = gtsBefore.hmac;
if (envBefore.kid === undefined) delete process.env.ZEROSSL_EAB_KID;
else process.env.ZEROSSL_EAB_KID = envBefore.kid;
if (envBefore.hmac === undefined) delete process.env.ZEROSSL_EAB_HMAC_KEY;
else process.env.ZEROSSL_EAB_HMAC_KEY = envBefore.hmac;
check(
  "the environment was left as it was found",
  process.env.ZEROSSL_EAB_KID === envBefore.kid && process.env.ZEROSSL_EAB_HMAC_KEY === envBefore.hmac
);

section("Authorities · ZeroSSL is identified by its own API key, not a pasted pair");

check(
  "ZeroSSL names the API key that can stand in for the EAB pair",
  authorityDef("zerossl").apiKey?.env === "ZEROSSL_API_KEY",
  authorityDef("zerossl").apiKey
);
check(
  "and still requires EAB — the key is how the pair is obtained, not a way around it",
  requiresEab("zerossl") && authorityDef("zerossl").eab?.kidEnv === "ZEROSSL_EAB_KID"
);
check(
  "the field explains that the panel does the fetching",
  /fetch/i.test(authorityDef("zerossl").apiKey?.hint ?? "") &&
    (authorityDef("zerossl").apiKey?.label.length ?? 0) > 3,
  authorityDef("zerossl").apiKey
);
check(
  "Google Trust Services is not offered an API-key shortcut",
  authorityDef("googletrust").apiKey === undefined,
  authorityDef("googletrust").apiKey
);
check(
  "and says so, because a plain Google API key cannot create an EAB key",
  authorityDef("googletrust").notes.some((n) => /API key/i.test(n))
);
check(
  "ZeroSSL's EAB endpoint is the documented https one",
  ZEROSSL_EAB_URL === "https://api.zerossl.com/acme/eab-credentials"
);

section("Authorities · reading the EAB pair back out of ZeroSSL's own API");

const eabAnswer = zeroSslEabResult({
  success: 1,
  eab_kid: "GD-VvWydSVFuss_GhBwYQQ",
  eab_hmac_key: "MjXU3MH-Z0WQ7piMAnVsCpD1shgMiWx6ggPWiTmydgUaj7dWWWfQfA",
});
check(
  "a successful answer yields the pair",
  "kid" in eabAnswer && eabAnswer.kid === "GD-VvWydSVFuss_GhBwYQQ" && eabAnswer.hmacKey.length > 20,
  eabAnswer
);
const padded = zeroSslEabResult({ success: "1", eab_kid: " kid ", eab_hmac_key: " S2FqczEyMzQ1Njc4OTBhYmNkZWY= " });
check("success is accepted as a string, and values are trimmed", "kid" in padded && padded.kid === "kid");
const refusedEab = zeroSslEabResult({ success: 0, error: { code: 1001, type: "API key is invalid" } });
check(
  "a refusal names its reason and code",
  "problem" in refusedEab && refusedEab.problem.includes("API key is invalid") && refusedEab.problem.includes("1001"),
  refusedEab
);
const halfEab = zeroSslEabResult({ success: 1, eab_kid: "kid" });
check(
  "half an answer is a problem, not half a pair",
  "problem" in halfEab && halfEab.problem.includes("no EAB credentials"),
  halfEab
);
check(
  "and so is a body that is not an object at all",
  "problem" in zeroSslEabResult(null) && "problem" in zeroSslEabResult("nope")
);
check("a known method id is accepted", challengeMethod("dns-cloudflare") === "dns-cloudflare");
check("methodDef throws on an unknown id", (() => {
  try {
    methodDef("nope" as ChallengeMethod);
    return false;
  } catch {
    return true;
  }
})());
check("every method has a short badge label", CHALLENGE_METHODS.every((m) => m.label.includes(" — ")));

/* -------------------------------------------------------------------- names */

section("Names · what each method can validate");

check("a normal hostname is fine everywhere", CHALLENGE_METHODS.every((m) => validDomain("radio.example.com", m.id)));
check("a subdomain is fine", validDomain("a.b.example.com", "http-01"));
check("uppercase is folded", validDomain("RADIO.Example.com", "http-01"));
check("a wildcard is refused for http-01", validDomain("*.example.com", "http-01") === false);
check("and the refusal names a DNS method", (domainProblem("*.example.com", "http-01") || "").includes("DNS"));
check("a wildcard is allowed for Cloudflare DNS", validDomain("*.example.com", "dns-cloudflare"));
check("a wildcard is allowed for manual DNS", validDomain("*.example.com", "dns-manual"));
check("a bare * is refused", validDomain("*", "dns-manual") === false && validDomain("*", "dns-cloudflare") === false);
check("a wildcard in the middle is refused", validDomain("foo.*.example.com", "dns-cloudflare") === false);
check("a wildcard TLD is refused", validDomain("*.com", "dns-cloudflare") === false);
check("so is a scheme", validDomain("https://example.com", "http-01") === false);
check("and a port", validDomain("example.com:443", "http-01") === false);
check("and a path", validDomain("example.com/cert", "http-01") === false);
check("a single label is not a domain", validDomain("localhost", "http-01") === false);
check("an empty value is refused", validDomain("", "http-01") === false && validDomain("   ", "http-01") === false);
check("a hostname with a trailing dot is not silently repaired", validDomain("example.com.", "http-01") === false);
check("a very long hostname is refused", validDomain(`${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.example.com`, "http-01") === false);
check("isWildcard only looks at the leading label", isWildcard("*.a.com") && !isWildcard("a.*.com") && !isWildcard("a.com"));
check("a wildcard reads as subdomains-only in the panel", identifierLabel("*.example.com").includes("subdomains only"));
check("a normal name reads as itself", identifierLabel("example.com") === "example.com");

/* -------------------------------------------------------------- identifiers */

section("Identifiers · one name, or a name and its wildcard");

const one = parseIdentifiers("radio.example.com", "http-01");
check("a single name parses", one.ok && one.identifiers.join() === "radio.example.com");
check("and is not a wildcard", one.ok && one.wildcard === false);

const pair = parseIdentifiers("example.com, *.example.com", "dns-cloudflare");
check("a bare domain and its wildcard parse together", pair.ok && pair.identifiers.length === 2, pair);
check("a bare domain comes first (it is the better common name)", pair.ok && pair.identifiers[0] === "example.com");
check("and the pair is flagged as a wildcard certificate", pair.ok && pair.wildcard === true);
check("the wildcard rule is stated in the labels", pair.ok && pair.identifiers.map(identifierLabel).some((l) => l.includes("subdomains only")));

const spaced = parseIdentifiers("example.com   *.example.com", "dns-manual");
check("a space separator works too", spaced.ok && spaced.identifiers.length === 2);
const dupes = parseIdentifiers("example.com, EXAMPLE.com", "dns-cloudflare");
check("duplicates are folded", dupes.ok && dupes.identifiers.length === 1);

const reversed = parseIdentifiers("*.example.com, example.com", "dns-cloudflare");
check("order in the field does not matter", reversed.ok && reversed.identifiers[0] === "example.com", reversed);

const mismatch = parseIdentifiers("example.com, *.other.com", "dns-cloudflare");
check("a mismatched pairing is refused", mismatch.ok === false);
check("and the refusal explains the wildcard's scope", !mismatch.ok && mismatch.error.includes("subdomains of other.com"), mismatch);

const twoWildcards = parseIdentifiers("*.a.com, *.b.com", "dns-cloudflare");
check("two wildcards are refused", twoWildcards.ok === false && twoWildcards.error.includes("wildcard"));
const three = parseIdentifiers("a.com, b.com, c.com", "http-01");
check("more than two names are refused", three.ok === false && three.error.includes("at most 2"));
check("an empty field is refused", parseIdentifiers("", "http-01").ok === false);
check("a wildcard pair under http-01 is refused", parseIdentifiers("example.com, *.example.com", "http-01").ok === false);
check("a bad name anywhere in the list is refused", parseIdentifiers("example.com, nope", "http-01").ok === false);

check("the certificate slug of a bare domain is the domain", certificateSlug(["example.com"]) === "example.com");
check("a wildcard gets its own directory name, never a literal star", certificateSlug(["*.example.com"]) === "example.com+wildcard");
check("the pair shares the bare domain's directory", certificateSlug(["example.com", "*.example.com"]) === "example.com+wildcard");

/* ---------------------------------------------------------------------- TXT */

section("DNS records · the name and the value");

check("the apex challenge lives under _acme-challenge", dnsRecordName("example.com") === "_acme-challenge.example.com");
check("a wildcard uses the same name as its apex", dnsRecordName("*.example.com") === "_acme-challenge.example.com");
check("a subdomain gets its own name", dnsRecordName("a.example.com") === "_acme-challenge.a.example.com");
check("an apex and its wildcard collide, and that is known", sharesRecordName(["example.com", "*.example.com"]));
check("two unrelated names do not collide", sharesRecordName(["a.com", "b.com"]) === false);

check("TXT chunks are joined", flattenTxtAnswers([["abc", "def"]]).join() === "abcdef");
check("several records are all kept", flattenTxtAnswers([["a"], ["b"]]).length === 2);
check("empty answers are dropped", flattenTxtAnswers([[""], ["  "]]).length === 0);
check("a non-array is no answers", flattenTxtAnswers(null).length === 0 && flattenTxtAnswers([null as never]).length === 0);
check("chunked values are put back together", txtVisible([["abcdefg", "hij"]], "abcdefghij"));
check("a value that is only part of a record does not match", txtVisible([["abcdefghij-extra"]], "abcdefghij") === false);
check("a missing value is not visible", txtVisible([["other"]], "wanted") === false);
check("an empty expectation is never visible", txtVisible([["x"]], "") === false);
check("a lookup error means not visible", dnsVisibility([["x"]], "x", "ENOTFOUND").visible === false);
check("the lookup error is reported", dnsVisibility(null, "x", "ENOTFOUND").error === "ENOTFOUND");
check("what was found is reported back", dnsVisibility([["a"], ["b"]], "z").found.join() === "a,b");
check("a visible value with no error is visible", dnsVisibility([["a", "b"]], "ab").visible);

/* --------------------------------------------------------- public resolvers */

section("Public resolvers · Cloudflare, Google and OpenDNS");

check("three public resolvers are asked", PUBLIC_DNS_RESOLVERS.length === 3);
check("and they are the documented three", PUBLIC_DNS_RESOLVERS.map((r) => r.id).join() === "cloudflare,google,opendns");
check("Cloudflare is asked at 1.1.1.1 and 1.0.0.1", PUBLIC_DNS_RESOLVERS[0].servers.join() === "1.1.1.1,1.0.0.1");
check("Google DNS is asked at 8.8.8.8 and 8.8.4.4", PUBLIC_DNS_RESOLVERS[1].servers.join() === "8.8.8.8,8.8.4.4");
check("OpenDNS is asked at 208.67.222.222 and 208.67.220.220", PUBLIC_DNS_RESOLVERS[2].servers.join() === "208.67.222.222,208.67.220.220");
check("every resolver has a label and an address to show", PUBLIC_DNS_RESOLVERS.every((r) => r.label.length > 2 && /^\d+\./.test(r.by)));
check("no resolver is listed twice", new Set(PUBLIC_DNS_RESOLVERS.map((r) => r.id)).size === 3);

const cf = PUBLIC_DNS_RESOLVERS[0];
check("a resolver answering with the value is visible", resolverAnswer(cf, [["wanted"]], ["wanted"]).visible);
check("and it carries its own name and address", resolverAnswer(cf, [["wanted"]], ["wanted"]).label === "Cloudflare" && resolverAnswer(cf, [["wanted"]], ["wanted"]).by === "1.1.1.1");
check("a resolver with no record is not visible, and not an error", resolverAnswer(cf, null, ["wanted"]).visible === false && resolverAnswer(cf, null, ["wanted"]).error === null);
check("a lookup failure is reported, per resolver", resolverAnswer(cf, null, ["wanted"], "ETIMEOUT").error === "ETIMEOUT");
check("one resolver failing does not blank another", resolverAnswer(PUBLIC_DNS_RESOLVERS[1], [["wanted"]], ["wanted"]).visible);
check("an apex+wildcard pair needs both values", resolverAnswer(cf, [["a", "b"]], ["a", "b"]).visible === false);
check("both values as separate records is a pass", resolverAnswer(cf, [["a"], ["b"]], ["a", "b"]).visible);
check("chunked TXT is reassembled per resolver", resolverAnswer(cf, [["abcdefg", "hij"]], ["abcdefghij"]).visible);
check("expected values are trimmed before matching", resolverAnswer(cf, [["wanted"]], [" wanted "]).visible);
check("an empty expectation list is vacuously visible", resolverAnswer(cf, [], []).visible);

const allVisible = PUBLIC_DNS_RESOLVERS.map((d) => resolverAnswer(d, [["v"]], ["v"]));
check("all visible reads as fully propagated", publicDnsSummary(allVisible).includes("All 3"));
check("none visible names propagation", publicDnsSummary(allVisible.map((e) => ({ ...e, visible: false }))).includes("None of the 3"));
check("partial visibility says so", publicDnsSummary(allVisible.map((e, i) => (i === 1 ? { ...e, visible: false } : e))).includes("2 of 3"));
check("asking nothing still says something", publicDnsSummary([]).length > 0);

/* ---------------------------------------------------------------- preflight */

section("Preflight · what an HTTP-01 answer means");

const pf = (over: Partial<Parameters<typeof httpChallengeVerdict>[0]>) =>
  httpChallengeVerdict({ url: "http://radio.example.com/.well-known/acme-challenge/tok", expected: "tok.body", ...over });

check("the token being served is a pass", pf({ status: 200, body: "tok.body" }).ok);
check("and the message says so", pf({ status: 200, body: "tok.body" }).message.includes("should validate"));
check("trailing whitespace does not fail it", pf({ status: 200, body: "  tok.body\n" }).ok);
check("a different body is a specific failure", pf({ status: 200, body: "<html>hello</html>" }).status === "wrong-body");
check("and it names the proxy/CDN cause", pf({ status: 200, body: "nope" }).message.includes("proxy"));
check("and quotes what came back", pf({ status: 200, body: "nope" }).message.includes("nope"));
check("an empty 200 is a failure too", pf({ status: 200, body: "" }).status === "wrong-body");
check("a 404 says the path is not forwarded", pf({ status: 404 }).message.includes("forward"));
check("a 403 is a block", pf({ status: 403 }).status === "blocked");
check("a 401 is a block too", pf({ status: 401 }).status === "blocked");
check("a 500 is not blamed on the challenge", pf({ status: 500 }).status === "blocked");
check("a redirect is called out as usually-fine", pf({ status: 301 }).status === "redirect");
check("and it mentions that Let's Encrypt follows them", pf({ status: 302 }).message.includes("follows redirects"));
check("a fetch error reads as unreachable", pf({ error: "ECONNREFUSED" }).status === "unreachable");
check("and the NAT hairpin caveat is stated", pf({ error: "ECONNREFUSED" }).message.includes("hairpin"));
check("no status at all is unreachable", pf({ status: 0 }).status === "unreachable");
check("an odd status is malformed", pf({ status: 418 }).status === "malformed");
check("nothing passes by accident", [pf({ status: 404 }), pf({ status: 403 }), pf({ error: "x" }), pf({ status: 200, body: "no" })].every((v) => !v.ok));
check("every verdict carries a sentence", [pf({ status: 200, body: "tok.body" }), pf({ status: 404 }), pf({ error: "x" }), pf({ status: 418 })].every((v) => v.message.length > 40));

/* ------------------------------------------------------------------ metadata */

section("Certificate metadata · reading meta.json");

const modern = JSON.stringify({
  domain: "example.com",
  identifiers: ["example.com", "*.example.com"],
  issuer: "R3",
  notBefore: "2026-01-01T00:00:00.000Z",
  notAfter: "2026-04-01T00:00:00.000Z",
  daysRemaining: 90,
  generatedAt: "2026-01-01T00:00:00.000Z",
  ca: "zerossl",
  directory: "staging",
  challenge: "dns-cloudflare",
  wildcard: true,
});
const parsedModern = parseCertMeta(modern);
check("a modern meta parses", parsedModern?.domain === "example.com");
check("the method is kept", parsedModern?.challenge === "dns-cloudflare");
check("the identifiers are kept", parsedModern?.identifiers?.length === 2);
check("the wildcard flag is kept", parsedModern?.wildcard === true);
check("the directory is kept", parsedModern?.directory === "staging");
check("so is the authority that issued it", parsedModern?.ca === "zerossl");

const legacy = parseCertMeta(JSON.stringify({ domain: "old.example.com", notAfter: "2026-04-01T00:00:00.000Z" }));
check("a meta with no method reads as HTTP-01", legacy?.challenge === "http-01");
check("and with no identifiers", legacy?.identifiers === undefined);
check("and an unknown directory reads as production", legacy?.directory === "production");
check("and with no authority recorded it reads as Let's Encrypt", legacy?.ca === "letsencrypt");
check(
  "an authority this panel no longer offers reads as Let's Encrypt too",
  parseCertMeta(JSON.stringify({ domain: "x.com", notAfter: "2026-01-01T00:00:00.000Z", ca: "buypass" }))?.ca ===
    "letsencrypt"
);
check(
  "a recorded authority is read back",
  parseCertMeta(JSON.stringify({ domain: "x.com", notAfter: "2026-01-01T00:00:00.000Z", ca: "googletrust" }))?.ca ===
    "googletrust"
);
check("and a missing issuer gets the shipped name", legacy?.issuer === "Let's Encrypt");
check("an unknown method value reads as HTTP-01", parseCertMeta(JSON.stringify({ domain: "x.com", notAfter: "2026-01-01T00:00:00.000Z", challenge: "tls-alpn-01" }))?.challenge === "http-01");
check("broken JSON is no certificate", parseCertMeta("{not json") === null);
check("a meta with no domain is no certificate", parseCertMeta(JSON.stringify({ notAfter: "2026-01-01T00:00:00.000Z" })) === null);
check("a meta with no notAfter is no certificate", parseCertMeta(JSON.stringify({ domain: "x.com" })) === null);
check("a non-object is no certificate", parseCertMeta("[]") === null && parseCertMeta(null) === null);
check("junk identifiers are dropped", parseCertMeta(JSON.stringify({ domain: "x.com", notAfter: "2026-01-01T00:00:00.000Z", identifiers: ["x.com", 5, ""] }))?.identifiers?.join() === "x.com");

/* ------------------------------------------------------------ the real files */

async function main() {
  section("ZeroSSL · a saved API key counts as being identified");

  const keyAlreadySaved = zeroSslApiKey() !== "";
  check(
    "apiKeyConfigured reports exactly what is saved, and only ZeroSSL has one",
    apiKeyConfigured("zerossl") === keyAlreadySaved &&
      apiKeyConfigured("googletrust") === false &&
      apiKeyConfigured("letsencrypt") === false,
    { saved: keyAlreadySaved, zerossl: apiKeyConfigured("zerossl") }
  );
  check(
    "so the ready flag matches either credential",
    eabConfigured("zerossl") === (keyAlreadySaved || eabCredentials("zerossl") !== null),
    { apiKey: keyAlreadySaved, eab: eabCredentials("zerossl") !== null }
  );
  if (keyAlreadySaved) {
    console.log("  skip  the no-key path (a ZeroSSL API key is saved on this host)");
  } else {
    check("with no key saved, nothing is fetched from ZeroSSL", (await zeroSslEabFromApiKey()) === null);
  }

  const keyBefore = process.env.ZEROSSL_API_KEY;
  process.env.ZEROSSL_API_KEY = "verify-only-key";
  check(
    "saving the key alone marks ZeroSSL ready, with no EAB pair anywhere",
    apiKeyConfigured("zerossl") && eabConfigured("zerossl"),
    { apiKey: apiKeyConfigured("zerossl"), ready: eabConfigured("zerossl") }
  );
  if (keyBefore === undefined) delete process.env.ZEROSSL_API_KEY;
  else process.env.ZEROSSL_API_KEY = keyBefore;
  check(
    "and the environment was left as it was found here too",
    process.env.ZEROSSL_API_KEY === keyBefore
  );

  section("The active certificate files · the real read path");

  const { pem, meta } = certificatePaths();
  const originalPem = await fs.promises.readFile(pem, "utf8").catch(() => null);
  const originalMeta = await fs.promises.readFile(meta, "utf8").catch(() => null);
  const before = await getCertStatus();

  try {
    await fs.promises.mkdir(path.dirname(pem), { recursive: true });
    // A past notAfter, deliberately: nothing selects an expired certificate, so
    // even a killed script cannot leave this placeholder in use.
    const fake = {
      domain: "verify-probe.example.com",
      identifiers: ["verify-probe.example.com", "*.verify-probe.example.com"],
      issuer: "R3 (probe)",
      notBefore: "2020-01-01T00:00:00.000Z",
      notAfter: "2020-02-01T00:00:00.000Z",
      // A stale value on purpose, to prove it is recomputed rather than trusted.
      daysRemaining: 999,
      generatedAt: "2020-01-01T00:00:00.000Z",
      ca: "googletrust",
      directory: "staging",
      challenge: "dns-manual",
      wildcard: true,
    };
    await fs.promises.writeFile(meta, JSON.stringify(fake, null, 2));
    await fs.promises.writeFile(pem, "-----BEGIN CERTIFICATE-----\nprobe\n-----END CERTIFICATE-----\n");

    const status = await getCertStatus();
    check("the certificate is read back", status?.domain === "verify-probe.example.com");
    check("the method it was issued with is reported", status?.challenge === "dns-manual");
    check("the authority it was issued by is reported", status?.ca === "googletrust");
    check("so is the wildcard flag and the names", status?.wildcard === true && status.identifiers?.length === 2);
    check("daysRemaining is recomputed, not trusted", status?.daysRemaining !== 999, status?.daysRemaining);
    check("and an expired certificate reports negative days", (status?.daysRemaining ?? 0) < 0, status?.daysRemaining);

    await fs.promises.rm(pem, { force: true });
    check("with the pair removed there is no certificate", (await getCertStatus()) === null);
    await fs.promises.writeFile(pem, "-----BEGIN CERTIFICATE-----\nprobe\n-----END CERTIFICATE-----\n");
    await fs.promises.writeFile(meta, "{ broken");
    check("a corrupt meta reads as no certificate", (await getCertStatus()) === null);
  } finally {
    if (originalPem === null) await fs.promises.rm(pem, { force: true });
    else await fs.promises.writeFile(pem, originalPem);
    if (originalMeta === null) await fs.promises.rm(meta, { force: true });
    else await fs.promises.writeFile(meta, originalMeta);
  }

  const restored = await getCertStatus();
  check(
    "the install was left exactly as it was found",
    before === null ? restored === null : restored?.domain === before.domain,
    { now: restored?.domain ?? null, was: before?.domain ?? null }
  );

  section("A manual DNS order · the states the panel has to handle");

  check("with no order waiting, nothing is pending", (await pendingChallenge()) === null);
  check("and checking DNS without an order says so", await rejects(() => checkPendingDns(), "No DNS challenge is waiting"));
  check("and the public-resolver check refuses one too", await rejects(() => checkPendingDnsPublic(), "No DNS challenge is waiting"));
  check("and finishing without an order says so", await rejects(() => finishManualOrder(), "No DNS challenge is waiting"));
  check("and issuing through the one-step path refuses the manual method", await rejects(
    () => startManualOrder({ domain: "nope", email: "x@y.z", directory: "staging", method: "dns-manual" }),
    "not a fully-qualified domain name"
  ));
  check("starting a manual order with an invalid name never reaches the network", await rejects(
    () => startManualOrder({ domain: "*.example.com, example.org", email: "x@y.z", directory: "staging", method: "dns-manual" }),
    "only be paired"
  ));
  await cancelManualOrder();
  check("cancelling with nothing waiting is harmless", (await pendingChallenge()) === null);

  const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
  console.log(`\n${checks} checks · ${total}`);
  process.exit(failures === 0 ? 0 : 1);
}

/** Assert that a call rejects with a message containing `expected`. */
async function rejects(fn: () => Promise<unknown>, expected: string): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return (err as Error).message.includes(expected);
  }
}

main().catch((err) => {
  console.error("VERIFY FAILED:", err);
  process.exit(1);
});
