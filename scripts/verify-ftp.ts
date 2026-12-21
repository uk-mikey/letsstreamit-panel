#!/usr/bin/env tsx
/**
 * FTP · the listener's address and the PASV reply.
 *
 * Enabling FTP now listens on every interface, so two rules have to stay put:
 *
 *   - the listener binds 0.0.0.0 by default and FTP_BIND still pins it, so a
 *     loopback bind stays a deliberate choice rather than an accident; and
 *   - a PASV reply names *this server* — the configured public address, then
 *     the interface the client reached. It must never echo the client's own
 *     address, advertise 0.0.0.0, carry a hostname into a 227 reply, or send a
 *     remote client to its own loopback.
 *
 * Pure checks on purpose: PASV itself sits behind the login gate, which needs a
 * database, so the rule is exercised where it lives and the command is checked
 * for still using it.
 *
 *   npx tsx scripts/verify-ftp.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ftpStatus, pasvListingHost, splitCombinedPem } from "../src/lib/ftp";

const REMOTE = "203.0.113.5";
const LOCAL = "127.0.0.1";

/* ---------------------------------------------------------------------------
 * Listen address
 * ------------------------------------------------------------------------ */

const savedBind = process.env.FTP_BIND;
try {
  delete process.env.FTP_BIND;
  assert.equal(ftpStatus().host, "0.0.0.0", "FTP must bind all interfaces by default");
  process.env.FTP_BIND = "   ";
  assert.equal(ftpStatus().host, "0.0.0.0", "a blank FTP_BIND keeps the default");
  process.env.FTP_BIND = " 10.1.2.3 ";
  assert.equal(ftpStatus().host, "10.1.2.3", "FTP_BIND pins the listeners");
  process.env.FTP_BIND = LOCAL;
  assert.equal(ftpStatus().host, LOCAL, "loopback is still an explicit choice");
} finally {
  if (savedBind === undefined) delete process.env.FTP_BIND;
  else process.env.FTP_BIND = savedBind;
}
console.log("  PASS  bind defaults to 0.0.0.0 and FTP_BIND overrides it");

/* ---------------------------------------------------------------------------
 * The PASV address
 * ------------------------------------------------------------------------ */

assert.equal(
  pasvListingHost(["198.51.100.7", "10.0.0.5"], REMOTE),
  "198.51.100.7",
  "the configured public address wins over the interface the client reached"
);
assert.equal(
  pasvListingHost(["", undefined, "10.0.0.5"], REMOTE),
  "10.0.0.5",
  "with nothing configured, the interface the client reached is advertised"
);
assert.equal(
  pasvListingHost([], REMOTE),
  null,
  "with no server address PASV must refuse — there is nothing to advertise, and the client's address is not it"
);
assert.equal(
  pasvListingHost(["0.0.0.0", "10.0.0.5"], REMOTE),
  "10.0.0.5",
  "0.0.0.0 is a listen address, not a destination"
);
assert.equal(
  pasvListingHost(["ftp.example.com", "10.0.0.5"], REMOTE),
  "10.0.0.5",
  "a 227 reply carries four octets, so a hostname cannot be advertised"
);
assert.equal(
  pasvListingHost(["127.0.0.1"], REMOTE),
  null,
  "a remote client is never sent to its own loopback"
);
assert.equal(pasvListingHost(["127.0.0.1"], LOCAL), LOCAL, "a local client may be sent to loopback");
assert.equal(
  pasvListingHost(["::ffff:10.0.0.5"], REMOTE),
  "10.0.0.5",
  "an IPv4-mapped IPv6 address is advertised as IPv4"
);
console.log("  PASS  PASV advertises the server, never the client");

/* ---------------------------------------------------------------------------
 * The TLS certificate pair
 * ------------------------------------------------------------------------ */

// AUTH TLS was answering 431 because the combined cert+key PEM from
// ensureTlsCerts() was passed to createSecureContext as both cert and key, and
// Node's key decoder refuses a PEM that carries certificate blocks too.
const combined = [
  "-----BEGIN CERTIFICATE-----",
  "TUlJQ2VydEFB",
  "-----END CERTIFICATE-----",
  "-----BEGIN CERTIFICATE-----",
  "TUlJQ2VydEJC",
  "-----END CERTIFICATE-----",
  "-----BEGIN PRIVATE KEY-----",
  "TUlJS2V5QUE",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");
const pair = splitCombinedPem(combined);
assert.ok(pair, "a combined cert+key PEM is split for tls.createSecureContext");
assert.ok(pair.cert.includes("BEGIN CERTIFICATE") && !pair.cert.includes("PRIVATE KEY"), "the cert half holds only certificates");
assert.ok(pair.key.startsWith("-----BEGIN PRIVATE KEY-----"), "the key half starts at the private key block");
assert.ok(pair.key.includes("END PRIVATE KEY") && !pair.key.includes("CERTIFICATE"), "the key half holds only the key");
assert.equal(
  splitCombinedPem("-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----\n"),
  null,
  "a cert-only PEM has no key to split out"
);
const rsa = splitCombinedPem(
  "-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----\n-----BEGIN RSA PRIVATE KEY-----\nBB\n-----END RSA PRIVATE KEY-----\n"
);
assert.ok(rsa && rsa.key.startsWith("-----BEGIN RSA PRIVATE KEY-----"), "an RSA key block is split too");
console.log("  PASS  the combined cert+key PEM is split into cert and key");

/* ---------------------------------------------------------------------------
 * Wiring
 * ------------------------------------------------------------------------ */

// The rule above only holds while the command uses it: the regression this
// pins was `PASV` falling back to `s.peerHost`.
const source = fs.readFileSync(path.join(process.cwd(), "src", "lib", "ftp.ts"), "utf8");
const pasv = /case "PASV": \{[\s\S]*?case "EPSV":/.exec(source)?.[0] ?? "";
assert.ok(pasv, "the PASV command is still in src/lib/ftp.ts");
assert.ok(pasv.includes("pasvListingHost("), "PASV resolves its address through pasvListingHost");
assert.ok(!/\|\|\s*s\.peerHost/.test(pasv), "PASV must not fall back to the client's address");
console.log("  PASS  the PASV command uses that rule");

const tlsFn = /function ftpSecureContext\(\)[\s\S]*?\n}\n/.exec(source)?.[0] ?? "";
assert.ok(tlsFn, "the TLS context builder is still in src/lib/ftp.ts");
assert.ok(tlsFn.includes("splitCombinedPem("), "AUTH TLS splits the combined PEM before building the context");
assert.ok(
  !/createSecureContext\(\{\s*cert:\s*pem,\s*key:\s*pem\s*\}\)/.test(source),
  "the combined PEM is never handed to createSecureContext as the key"
);
console.log("  PASS  AUTH TLS builds its context from a separate cert and key");

console.log("\nFTP checks passed");
