#!/usr/bin/env tsx
/**
 * Checks for the panel's security controls — the ones a later change could
 * quietly undo, in the order they can hurt you:
 *
 *   npx tsx scripts/verify-security.ts
 *
 *   * **Whose request is this.** Every rate limit in the panel is keyed by IP +
 *     user agent, so the address has to come from a header a proxy *overwrote*,
 *     never from one the caller typed (`clientIp` in src/lib/turnstile.ts).
 *     Checked as a pure function, including the attack: a forged
 *     `X-Forwarded-For` prefix, and a `CF-Connecting-IP` sent by someone who is
 *     not behind Cloudflare.
 *   * **Authorization.** Every `/api/admin` handler refuses a non-admin (read
 *     from the source, so a new route that forgets is caught), and a live
 *     non-admin session is refused by two of them.
 *   * **Cross-site requests.** A state-changing request carrying the session
 *     cookie is refused when the browser itself says it is cross-site, and is
 *     never touched when it is same-origin — including from a real browser.
 *   * **Sessions and one-time tokens.** Stored hashed, single-use, and a wrong
 *     password is indistinguishable from an unknown address.
 *   * **Outbound URLs.** The SSRF guard still refuses loopback, RFC1918,
 *     link-local (metadata), IPv6 and `user:pass@` URLs.
 *   * **Headers and secrets.** The hardened header set on every response (and
 *     the two deliberately framable routes), and an admin's integration screen
 *     never echoing a stored secret back.
 *
 * The live half talks only to this host (`PANEL_URL`, default
 * `http://127.0.0.1:3000`) and cleans up every row it creates. It emulates the
 * headers a browser sends (`Sec-Fetch-Site`, `Origin`) exactly, and drives one
 * real browser so the same-origin case is proven rather than assumed.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import {
  assertPublicHttpUrl,
  inAnyCidr,
  inCidr,
  parseHttpUrl,
} from "../src/lib/net-guard";
import { clientIp, normalizeClientAddress } from "../src/lib/turnstile";
import { consumeToken, hashPassword, issueToken, passwordIssues } from "../src/lib/auth";
import { verifyStripeSignature } from "../src/lib/tips";
import { checkAudioContent, extensionOf } from "../src/lib/media-guard";
import { csvSafe, toCsv } from "../src/lib/reports";
import { statusBadgeSvg } from "../src/lib/station-status";
import { RateWindow } from "../src/lib/rate-window";
import { readJsonBody, readTextBody } from "../src/lib/request-body";

const origin = process.env.PANEL_URL || "http://127.0.0.1:3000";

let checks = 0;
let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  PASS  ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  }
}

function skip(name: string, why: string): void {
  skipped += 1;
  console.log(`  skip  ${name} (${why})`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function read(file: string): string {
  return fs.readFileSync(file, "utf8");
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${entry.name}`;
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** One request against the running panel, with the headers a browser sends. */
async function call(
  path: string,
  init: {
    method?: string;
    cookie?: string | null;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...(init.cookie ? { cookie: init.cookie } : {}),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
}

async function main(): Promise<void> {
  let alive = false;
  try {
    alive = (await call("/api/health")).ok;
  } catch {
    alive = false;
  }
  if (!alive) {
    console.error(`\nThe panel is not answering on ${origin} — start it, then run this again.`);
    process.exit(1);
  }

  /* ------------------------------------------------------------------ *
   * The client's address
   * ------------------------------------------------------------------ */

  section("The client's address · one header, from the proxy that overwrote it");

  const headers = (input: Record<string, string>) => new Headers(input);

  check(
    "X-Real-IP is the address, when it is one",
    clientIp(headers({ "x-real-ip": "198.51.100.7", "x-forwarded-for": "10.0.0.1" })) === "198.51.100.7"
  );
  check(
    "a client-forged X-Forwarded-For prefix is ignored (the proxy's own entry wins)",
    clientIp(headers({ "x-forwarded-for": "1.2.3.4, 198.51.100.7" })) === "198.51.100.7",
    clientIp(headers({ "x-forwarded-for": "1.2.3.4, 198.51.100.7" }))
  );
  check(
    "several forged entries do not help either — the last is the peer",
    clientIp(headers({ "x-forwarded-for": "9.9.9.9, 8.8.8.8, 198.51.100.7" })) === "198.51.100.7"
  );
  check(
    "with only a forged chain, the one entry left is what it is",
    clientIp(headers({ "x-forwarded-for": "9.9.9.9" })) === "9.9.9.9"
  );
  check("no proxy headers at all is no address", clientIp(headers({})) === null);
  check(
    "a header that is not an address is ignored rather than hashed",
    clientIp(headers({ "x-real-ip": "not an ip", "x-forwarded-for": "junk, 198.51.100.7" })) ===
      "198.51.100.7"
  );
  check(
    "junk alone falls through to no address",
    clientIp(headers({ "x-real-ip": "php/7.4", "x-forwarded-for": "also junk" })) === null
  );

  section("The client's address · Cloudflare, only when Cloudflare is really in front");

  check(
    "a Cloudflare edge peer means CF-Connecting-IP is believed",
    clientIp(headers({ "x-real-ip": "172.71.0.1", "cf-connecting-ip": "203.0.113.9" })) ===
      "203.0.113.9"
  );
  check(
    "an IPv6 edge peer counts too",
    clientIp(headers({ "x-real-ip": "2606:4700::1", "cf-connecting-ip": "203.0.113.9" })) ===
      "203.0.113.9"
  );
  check(
    "a non-Cloudflare peer makes CF-Connecting-IP a client-supplied header",
    clientIp(headers({ "x-real-ip": "198.51.100.7", "cf-connecting-ip": "203.0.113.9" })) ===
      "198.51.100.7"
  );
  check(
    "so an attacker off Cloudflare cannot name their own address",
    clientIp(headers({ "x-real-ip": "198.51.100.7", "cf-connecting-ip": "10.0.0.1" })) !== "10.0.0.1"
  );
  check(
    "a junk CF-Connecting-IP keeps the edge address rather than inventing one",
    clientIp(headers({ "x-real-ip": "172.71.0.1", "cf-connecting-ip": "x" })) === "172.71.0.1"
  );

  section("The client's address · one address, one identity");

  const normal = [
    ["::ffff:198.51.100.7", "198.51.100.7"],
    ["[2001:DB8::1]:443", "2001:db8::1"],
    ["198.51.100.7:5678", "198.51.100.7"],
    ["2001:DB8::1", "2001:db8::1"],
  ] as const;
  for (const [input, expected] of normal) {
    check(`“${input}” normalises to ${expected}`, normalizeClientAddress(input) === expected);
  }
  for (const junk of ["", "  ", "1.2.3", "1.2.3.4.5", "999.1.1.1", "example.com", "::ffff:1.2.3"]) {
    check(`“${junk}” is not an address`, normalizeClientAddress(junk) === null);
  }
  check(
    "the mapped and plain spellings are one identity",
    normalizeClientAddress("::ffff:198.51.100.7") === normalizeClientAddress("198.51.100.7")
  );

  section("CIDR maths · the ranges the address policy leans on");

  check("a v4 address inside its network", inCidr("104.16.0.1", "104.16.0.0/13"));
  check("the first address of a network is inside it", inCidr("104.16.0.0", "104.16.0.0/13"));
  check("the last address of a network is inside it", inCidr("104.23.255.255", "104.16.0.0/13"));
  check("one address past it is not", !inCidr("104.24.0.0", "104.16.0.0/13"));
  check("one address before it is not", !inCidr("104.15.255.255", "104.16.0.0/13"));
  check("a v6 address inside its network", inCidr("2400:cb00::1", "2400:cb00::/32"));
  check("a neighbouring v6 network is outside", !inCidr("2400:cb01::1", "2400:cb00::/32"));
  check("an IPv4-mapped address is judged as its IPv4 self", inCidr("::ffff:104.16.0.1", "104.16.0.0/13"));
  check("a v4 address is not matched against a v6 network", !inCidr("104.16.0.1", "2400:cb00::/32"));
  check("a name is not an address", !inCidr("cloudflare.com", "104.16.0.0/13"));
  check("a nonsense network answers false", !inCidr("104.16.0.1", "104.16.0.0"));
  check("inAnyCidr is the any-of the same check", inAnyCidr("2400:cb00::1", ["10.0.0.0/8", "2400:cb00::/32"]));

  /* ------------------------------------------------------------------ *
   * Sessions and one-time tokens
   * ------------------------------------------------------------------ */

  section("Sessions and one-time tokens");

  const auth = read("src/lib/auth.ts");
  check(
    "the session cookie is httpOnly, and its attributes are shared",
    /httpOnly:\s*true/.test(auth) && /authCookieAttributes\(\)/.test(auth)
  );
  check(
    "the second-factor challenge cookie goes through the same attributes",
    /authCookieAttributes\(\)/.test(read("src/lib/totp-auth.ts"))
  );
  check(
    "session and token values are stored hashed, never raw",
    /tokenHash:\s*sha256\(raw\)/.test(auth) && /tokenHash:\s*hash\(raw\)/.test(read("src/lib/totp-auth.ts"))
  );
  check(
    "a one-time token is spent with a conditional update, so two callers cannot both win",
    /set\(\{ usedAt: new Date\(\) \}\)[\s\S]{0,200}isNull\(tokens\.usedAt\)/.test(auth)
  );
  check("passwords are hashed with bcrypt at cost 12", /bcrypt\.hash\(plain, 12\)/.test(auth));
  check(
    "a weak password is refused before anything is hashed",
    passwordIssues("short") !== null &&
      passwordIssues("alllettersonly") !== null &&
      passwordIssues("1234567890") !== null &&
      passwordIssues("a-strong-passphrase-1") === null
  );
  check(
    "the sign-in door is throttled before any credential work",
    /throttleAuth\("signin"/.test(read("src/app/api/auth/sign-in/route.ts"))
  );
  check(
    "the Stripe webhook verifies its signature against the raw body",
    verifyStripeSignature("body", null, "whsec_x") === false &&
      /readTextBody\(req, WEBHOOK_BODY_LIMIT\)/.test(read("src/app/api/webhooks/stripe/route.ts"))
  );
  const stripeSecret = "whsec_verify";
  const stripeBody = JSON.stringify({ id: "evt_1" });
  const stripeT = Math.floor(Date.now() / 1000);
  const stripeSig = (await import("node:crypto"))
    .createHmac("sha256", stripeSecret)
    .update(`${stripeT}.${stripeBody}`)
    .digest("hex");
  check(
    "a signature that matches is accepted",
    verifyStripeSignature(stripeBody, `t=${stripeT},v1=${stripeSig}`, stripeSecret)
  );
  check(
    "a tampered body is refused",
    !verifyStripeSignature(`${stripeBody} `, `t=${stripeT},v1=${stripeSig}`, stripeSecret)
  );
  check(
    "a replay older than five minutes is refused",
    !verifyStripeSignature(
      stripeBody,
      `t=${stripeT - 600},v1=${(await import("node:crypto")).createHmac("sha256", stripeSecret).update(`${stripeT - 600}.${stripeBody}`).digest("hex")}`,
      stripeSecret
    )
  );

  /* ------------------------------------------------------------------ *
   * Outbound URLs (SSRF)
   * ------------------------------------------------------------------ */

  section("Outbound URLs · the SSRF guard");

  for (const [value, label] of [
    ["http://127.0.0.1:8080/", "loopback"],
    ["http://169.254.169.254/latest/meta-data/", "the cloud metadata endpoint"],
    ["http://10.0.0.5/", "RFC1918"],
    ["http://192.168.1.10/", "a home network"],
    ["http://[::1]/", "IPv6 loopback"],
    ["http://[::ffff:127.0.0.1]/", "an IPv4-mapped loopback"],
    ["http://localhost/", "the name localhost"],
    ["http://metadata.google.internal/", "the metadata hostname"],
  ] as const) {
    const verdict = await assertPublicHttpUrl(value);
    check(`${label} is refused`, !verdict.ok, verdict.ok ? undefined : verdict.error);
  }
  check(
    "a public literal address is allowed",
    (await assertPublicHttpUrl("https://1.1.1.1/hook")).ok === true
  );
  check("a non-http scheme is refused", parseHttpUrl("ftp://example.com/").ok === false);
  check("a URL with a login is refused", parseHttpUrl("http://u:p@example.com/").ok === false);
  check("junk is refused", parseHttpUrl("not a url").ok === false);
  check("a URL with no host at all is refused", parseHttpUrl("http://").ok === false);

  for (const file of [
    "src/lib/relays.ts",
    "src/lib/webhooks.ts",
    "src/lib/storage.ts",
    "src/lib/transfer.ts",
    "src/lib/migrate-sources.ts",
  ]) {
    check(`${file} routes user-supplied hosts through the guard`, /net-guard/.test(read(file)));
  }
  check(
    "a private upload destination needs an explicit opt-in",
    /LSI_ALLOW_PRIVATE_UPLOAD/.test(read("src/lib/storage.ts"))
  );

  /* ------------------------------------------------------------------ *
   * Uploads and file paths
   * ------------------------------------------------------------------ */

  section("Uploads and file paths");

  const mp3Head = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  check(
    "an audio upload has to start with the container its name claims",
    checkAudioContent("track.mp3", mp3Head).ok &&
      !checkAudioContent("track.mp3", Buffer.from("#!/bin/sh\n")).ok
  );
  const phpVerdict = checkAudioContent("payload.php", Buffer.from("<?php ?>"));
  check(
    "a non-audio name is not judged by its content, so the extension allow-list has to be enforced",
    phpVerdict.ok === true && phpVerdict.format === null && extensionOf("track.FLAC") === ".flac"
  );
  check(
    "…and it is: an upload outside the audio extensions is refused, in the library and in downloads",
    /if \(!AUDIO_EXTENSION_SET\.has\(ext\)\)/.test(read("src/app/api/stations/[id]/media/route.ts")) &&
      /if \(!AUDIO_EXTENSION_SET\.has\(ext\)\)/.test(read("src/lib/downloads.ts"))
  );
  const ftp = read("src/lib/ftp.ts");
  check(
    "the FTP tree is contained: a resolved path has to stay inside its base",
    /path\.resolve\(base, rest\)/.test(ftp) && /startsWith\(base \+ path\.sep\)/.test(ftp)
  );
  check(
    "an uploaded library file is named from a sanitised basename, not the request",
    /basename\(file\.name, ext\)[\s\S]{0,140}replace\(\/\[\^a-zA-Z0-9 _\.-\]\/g, ""\)/.test(
      read("src/app/api/stations/[id]/media/route.ts")
    )
  );
  const mediaRoute = read("src/app/api/stations/[id]/media/route.ts");
  check(
    "the media upload streams its body instead of buffering it in memory",
    /readMultipartFile\(req\.body/.test(mediaRoute) &&
      !/req\.formData\(\)|file\.arrayBuffer\(\)|req\.arrayBuffer\(\)|req\.blob\(\)/.test(mediaRoute) &&
      /checkMediaBudget/.test(mediaRoute)
  );
  check(
    "an uploaded download is stored under a generated name",
    /stored = `\$\{randomUUID\(\)\}\$\{ext\}`/.test(read("src/lib/downloads.ts"))
  );
  check(
    "a hidden download is only served to its owner or an admin",
    /row\.status !== "visible"/.test(
      read("src/app/api/stations/[id]/downloads/[downloadId]/file/route.ts")
    )
  );

  /* ------------------------------------------------------------------ *
   * Outputs a stranger's text ends up in: CSV and SVG
   * ------------------------------------------------------------------ */

  section("Exports and badges · text is data, not code");

  // Track titles and artist names come from uploaded files. An operator opening
  // the reports CSV must never run a formula a tagger put there.
  check("a CSV cell starting with = is neutralised", csvSafe('=HYPERLINK("http://e","x")').startsWith("'="));
  check("a CSV cell starting with + is neutralised", csvSafe("+1+1").startsWith("'+"));
  check("a CSV cell starting with @ is neutralised", csvSafe("@SUM(A1)").startsWith("'@"));
  check("a cell with leading spaces then = is neutralised", csvSafe("  =1+1").startsWith("'"));
  const exportCsv = toCsv(["Title", "Plays"], [["=cmd|' /C calc'!A0", 12], ["-12", -12]]);
  check("the export prefixes the dangerous cell", exportCsv.includes("'=cmd"), exportCsv);
  check("…but a numeric cell is still a number", exportCsv.includes(",-12"), exportCsv);
  const quoted = toCsv([], [[`=A1,"b"`]]);
  check("quoting still works around the prefix", quoted.includes("'=A1") && quoted.includes('""b""'), quoted);

  // The status badge carries a station name, which an owner controls.
  const hostileBadge = statusBadgeSvg({ name: '<script>alert("x")</script>', live: true, listeners: 1 });
  check("a station name cannot open a tag in the badge", !/<script/i.test(hostileBadge));
  check("it is escaped exactly once", hostileBadge.includes("&lt;script&gt;") && !hostileBadge.includes("&amp;lt;"));
  const longBadge = statusBadgeSvg({ name: "&" + "x".repeat(200), live: false });
  check("a truncated name cannot cut an entity in half", !/&(amp|lt|gt|quot)$/.test(longBadge.replace(/<[^>]*>/g, "")));
  check("the badge only uses a whitelisted accent", !statusBadgeSvg({ live: true, accent: '"><script>' }).includes("<script"));

  // The public tune-out endpoint has no session to limit; this is its budget.
  const window = new RateWindow(1_000, 3, 4);
  const allowed = [0, 1, 2, 3].map((i) => window.hit("1.2.3.4", 1_000 + i));
  check("a rate window allows its budget then refuses", allowed.join() === "true,true,true,false", allowed);
  check("another key has its own budget", window.hit("5.6.7.8", 1_050));
  check("the window resets after its time", window.hit("1.2.3.4", 3_000));
  const small = new RateWindow(1_000, 5, 4);
  for (let i = 0; i < 50; i += 1) small.hit(`key-${i}`, 1_000);
  check("a flood of distinct keys cannot grow the map without bound", small.size <= 4, small.size);

  // Public request bodies are bounded before they are parsed (src/lib/request-body.ts).
  const postJson = (value: unknown, limit?: number) =>
    readJsonBody(
      new Request("http://panel.test/api/public", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
      }),
      limit
    );

  const okBody = await postJson({ email: "listener@example.com" });
  check("a normal public body reads", okBody.ok && (okBody.body as { email?: string }).email === "listener@example.com");
  const oversize = await postJson({ email: `${"x".repeat(20_000)}@example.com` });
  check("an oversized public body is refused before parsing", !oversize.ok && oversize.response.status === 413);
  const malformed = await readJsonBody(
    new Request("http://panel.test/api/public", { method: "POST", body: "{not json" })
  );
  check("malformed JSON is still a 400, not a crash", !malformed.ok && malformed.response.status === 400);
  const exactText = "x".repeat(100);
  const exact = await readTextBody(
    new Request("http://panel.test/api/public", { method: "POST", body: exactText }),
    100
  );
  check("a body exactly at the cap is accepted", exact.ok && exact.body === exactText);
  const empty = await readTextBody(new Request("http://panel.test/api/setup", { method: "POST" }));
  check("an empty body reads as empty text, which setup relies on", empty.ok && empty.body === "");
  const declaredBig = await readTextBody(
    new Request("http://panel.test/api/public", {
      method: "POST",
      headers: { "content-length": "999999999" },
      body: "{}",
    })
  );
  check("a declared oversized length is refused up front", !declaredBig.ok && declaredBig.response.status === 413);

  // Every public route that reads a body must go through that helper. Listed
  // explicitly so a new route is a deliberate, visible addition.
  const boundedBodies = [
    "src/app/api/auth/forgot-password/route.ts",
    "src/app/api/auth/reset-password/route.ts",
    "src/app/api/auth/sign-in/route.ts",
    "src/app/api/auth/sign-up/route.ts",
    "src/app/api/auth/totp/route.ts",
    "src/app/api/auth/verify/route.ts",
    "src/app/api/install/route.ts",
    "src/app/api/newsletter/route.ts",
    "src/app/api/setup/route.ts",
    "src/app/api/support/route.ts",
    "src/app/api/stations/[id]/requests/route.ts",
    "src/app/api/stations/[id]/tips/route.ts",
    "src/app/api/stations/[id]/tune-out/route.ts",
    "src/app/api/webhooks/callin/route.ts",
    "src/app/api/webhooks/stripe/route.ts",
  ];
  const unbounded = boundedBodies.filter((file) => !/readJsonBody|readTextBody/.test(read(file)));
  check(`all ${boundedBodies.length} public write routes read a bounded body`, unbounded.length === 0, unbounded);
  const plainParses = boundedBodies.filter((file) => /await req\.json\(\)|await req\.text\(\)/.test(read(file)));
  check("none of them buffers the body itself", plainParses.length === 0, plainParses);
  const budgeted = [
    "src/app/api/stations/[id]/tips/route.ts",
    "src/app/api/stations/[id]/requests/[reqId]/vote/route.ts",
    "src/app/api/install/route.ts",
    "src/app/api/setup/route.ts",
  ];
  check(
    "the public writes that cost money or rows carry a rate window",
    budgeted.every((file) => /new RateWindow/.test(read(file))),
    budgeted.filter((file) => !/new RateWindow/.test(read(file)))
  );

  /* ------------------------------------------------------------------ *
   * Authorization, from the source
   * ------------------------------------------------------------------ */

  section("Authorization · every admin handler has a guard");

  const adminRoutes = walk("src/app/api/admin").filter((f) => f.endsWith("/route.ts"));
  const unguarded = adminRoutes.filter((file) => {
    const source = read(file);
    return !/role !== "admin"/.test(source) && !/requireAdmin/.test(source);
  });
  check(
    `all ${adminRoutes.length} admin API handlers refuse a non-admin`,
    unguarded.length === 0,
    unguarded
  );

  const v1Routes = walk("src/app/api/v1").filter((f) => f.endsWith("/route.ts"));
  const unauthenticated = v1Routes.filter(
    (file) => !/resolveApiKey|pushCaller/.test(read(file)) && !/PUSH_EVENTS/.test(read(file))
  );
  check(
    `all ${v1Routes.length} public-API handlers resolve a caller`,
    unauthenticated.length === 0,
    unauthenticated
  );

  // Pages do not all guard themselves: the admin *layout* is the guard for the
  // whole subtree, so that is where the refusal has to live (and it is checked
  // live below, with a real non-admin session).
  const adminLayout = read("src/app/admin/layout.tsx");
  check(
    "the admin layout refuses a signed-out and a non-admin visitor",
    /if \(!user\) redirect\("\/auth\/sign-in/.test(adminLayout) && /user\.role !== "admin"\) redirect\("\/dashboard"\)/.test(adminLayout)
  );
  check(
    "the dashboard layout refuses a signed-out visitor",
    /if \(!user\) redirect\("\/auth\/sign-in/.test(read("src/app/dashboard/layout.tsx"))
  );
  const adminPages = walk("src/app/admin").filter((f) => f.endsWith("/page.tsx"));
  check(
    `all ${adminPages.length} admin pages indeed live inside the guarded admin subtree`,
    adminPages.every((f) => f.startsWith("src/app/admin/"))
  );

  /* ------------------------------------------------------------------ *
   * One implementation of "whose request is this"
   * ------------------------------------------------------------------ */

  section("Proxy headers are read in exactly one place");

  // `turnstile.ts` owns the rule. `panel-listener.ts` and `nginx.ts` *write* the
  // header — one is the panel's own proxy, the other renders a vhost — rather
  // than reading it.
  const writers = new Set(["src/lib/turnstile.ts", "src/lib/panel-listener.ts", "src/lib/nginx.ts"]);
  const readers = walk("src")
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
    .filter((f) => /x-forwarded-for/i.test(read(f)) && !writers.has(f));
  check("no route or module parses X-Forwarded-For on its own", readers.length === 0, readers);

  const listener = read("src/lib/panel-listener.ts");
  check(
    "the panel's own listener appends the peer to X-Forwarded-For, so the last entry is the one it saw",
    /headers\["x-forwarded-for"\] = \[headers\["x-forwarded-for"\], client\]/.test(listener) &&
      /req\.socket\.remoteAddress/.test(listener)
  );

  /* ------------------------------------------------------------------ *
   * The cross-site gate, live
   * ------------------------------------------------------------------ */

  section("Cross-site requests · the gate, live");

  const gate = read("src/proxy.ts");
  const originGate = read("src/lib/api-origin.ts");
  check(
    "the proxy matcher covers the API except the streaming upload route",
    gate.includes('"/api/((?!stations/[^/]+/media$).*)"')
  );
  check(
    "the streaming upload route runs the same cross-site check itself",
    /isCrossSiteCookieRequest\(req, req\.nextUrl\.pathname\)/.test(read("src/app/api/stations/[id]/media/route.ts"))
  );
  check(
    "only state-changing methods are gated",
    /STATE_CHANGING = new Set\(\["POST", "PUT", "PATCH", "DELETE"\]\)/.test(originGate)
  );

  const forgedCookie = "lss_session=verify-security-not-a-real-session";
  const crossSite = {
    "sec-fetch-site": "cross-site",
    origin: "https://attacker.example",
  };

  const refuse = await call("/api/favorites", {
    method: "POST",
    cookie: forgedCookie,
    headers: crossSite,
    body: {},
  });
  check("a cross-site POST carrying the session cookie is refused", refuse.status === 403, refuse.status);

  const uploadGate = await call(`/api/stations/${randomUUID()}/media`, {
    method: "POST",
    cookie: forgedCookie,
    headers: crossSite,
    body: {},
  });
  check(
    "the streaming upload route refuses a cross-site POST before reading it",
    uploadGate.status === 403,
    uploadGate.status
  );
  const uploadSameSite = await call(`/api/stations/${randomUUID()}/media`, {
    method: "POST",
    cookie: forgedCookie,
    headers: { "sec-fetch-site": "same-origin", origin },
    body: {},
  });
  check(
    "a same-origin upload reaches the route's own auth check",
    uploadSameSite.status === 401,
    uploadSameSite.status
  );

  const sameSite = await call("/api/favorites", {
    method: "POST",
    cookie: forgedCookie,
    headers: { "sec-fetch-site": "same-origin", origin },
    body: {},
  });
  check("a same-origin POST is left to the route's own checks", sameSite.status === 401, sameSite.status);

  const noCookie = await call("/api/favorites", {
    method: "POST",
    headers: crossSite,
    body: {},
  });
  check("a cross-site POST without a cookie is not a forgery", noCookie.status === 401, noCookie.status);

  const readOnly = await call("/api/favorites", { cookie: forgedCookie, headers: crossSite });
  check("a read is never touched", readOnly.status === 401, readOnly.status);

  const webhook = await call("/api/webhooks/callin", {
    method: "POST",
    cookie: forgedCookie,
    headers: crossSite,
    body: {},
  });
  check(
    "a provider webhook is left to its own token/signature",
    webhook.status !== 403,
    webhook.status
  );

  const oauth = await call("/api/auth/oauth/apple/callback", {
    method: "POST",
    cookie: forgedCookie,
    headers: { "sec-fetch-site": "cross-site", origin: "https://appleid.apple.com" },
    body: {},
  });
  check(
    "a provider's cross-site callback is left to its own state check",
    oauth.status !== 403,
    oauth.status
  );

  const keyed = await call("/api/v1/me", {
    method: "POST",
    cookie: forgedCookie,
    headers: { ...crossSite, authorization: "Bearer lsi_abcdef_deadbeefdeadbeefdeadbeef" },
    body: {},
  });
  check("a request carrying an API key is not a cookie forgery", keyed.status !== 403, keyed.status);

  /* ------------------------------------------------------------------ *
   * Headers
   * ------------------------------------------------------------------ */

  section("Response headers");

  const home = await call("/");
  const headerOf = (res: Response, name: string) => res.headers.get(name) ?? "";
  check("X-Content-Type-Options: nosniff", headerOf(home, "x-content-type-options") === "nosniff");
  check("Strict-Transport-Security is set", /max-age=\d+/.test(headerOf(home, "strict-transport-security")));
  check("a referrer policy is set", headerOf(home, "referrer-policy").length > 0);
  check("a permissions policy is set", /camera=\(\)/.test(headerOf(home, "permissions-policy")));
  const csp = headerOf(home, "content-security-policy");
  for (const directive of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'"]) {
    check(`the CSP carries ${directive}`, csp.includes(directive), csp.slice(0, 120));
  }
  check("the frame is refused for a panel page", headerOf(home, "x-frame-options") === "SAMEORIGIN");
  check("the framework is not advertised", headerOf(home, "x-powered-by") === "");

  const embed = await call("/embed/00000000-0000-0000-0000-000000000000");
  check(
    "the embeddable player is framable, and only via CSP",
    embed.headers.get("content-security-policy")?.includes("frame-ancestors *") === true &&
      embed.headers.get("x-frame-options") === null
  );

  const source = await call("/source");
  check(
    "the source archive is served as a download",
    source.ok && (source.headers.get("content-type") || "").includes("gzip"),
    source.status
  );
  const sourceRoute = read("src/app/source/route.ts");
  check(
    "…and its allow-list cannot reach secrets or data",
    ["src", "public"].every((entry) => sourceRoute.includes(`"${entry}"`)) &&
      !/ENTRIES[\s\S]{0,400}\.env/.test(sourceRoute) &&
      !sourceRoute.includes("integrations.env")
  );

  /* ------------------------------------------------------------------ *
   * Live authorization and "secrets are never echoed"
   * ------------------------------------------------------------------ */

  section("Live authorization · a real session, and no secret echoed back");

  await ensureMigrations();
  const pool = getPool();
  const admin = { id: randomUUID(), token: randomBytes(24).toString("base64url") };
  const plain = { id: randomUUID(), token: randomBytes(24).toString("base64url") };
  const account = { id: randomUUID(), email: `security-${randomUUID()}@example.invalid` };

  try {
    for (const user of [admin, plain]) {
      await pool.query(
        "INSERT INTO users(id,email,name,password_hash,role,email_verified) VALUES($1,$2,$3,'test-no-login',$4,true)",
        [user.id, `${user.id}@example.invalid`, `Security verify ${user.id}`, user === admin ? "admin" : "user"]
      );
      await pool.query(
        "INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '15 minutes')",
        [user.id, createHash("sha256").update(user.token).digest("hex")]
      );
    }
    await pool.query(
      "INSERT INTO users(id,email,name,password_hash,role,email_verified) VALUES($1,$2,'Security verify account',$3,'user',true)",
      [account.id, account.email, await hashPassword("verify-security-pass-1")]
    );

    const adminCookie = `lss_session=${admin.token}`;
    const plainCookie = `lss_session=${plain.token}`;

    const anonOverview = await call("/api/admin/health");
    check("the admin overview refuses a signed-out caller", anonOverview.status === 401, anonOverview.status);
    const plainOverview = await call("/api/admin/health", { cookie: plainCookie });
    check("and a signed-in non-admin", plainOverview.status === 403, plainOverview.status);
    const adminOverview = await call("/api/admin/health", { cookie: adminCookie });
    check("while an admin gets the answer", adminOverview.status === 200, adminOverview.status);

    const adminAnon = await call("/admin");
    const adminAnonTo = new URL(adminAnon.headers.get("location") || "/", "http://panel.invalid");
    check(
      "the admin console sends a signed-out visitor to sign in, remembering where they were going",
      adminAnon.status === 307 &&
        adminAnonTo.pathname === "/auth/sign-in" &&
        adminAnonTo.searchParams.get("next") === "/admin",
      { status: adminAnon.status, location: adminAnon.headers.get("location") }
    );
    const adminPlain = await call("/admin", { cookie: plainCookie });
    check(
      "and a signed-in non-admin to their own dashboard",
      adminPlain.status === 307 && (adminPlain.headers.get("location") || "").endsWith("/dashboard"),
      { status: adminPlain.status, location: adminPlain.headers.get("location") }
    );
    const adminPage = await call("/admin", { cookie: adminCookie });
    check("while an admin sees it", adminPage.status === 200, adminPage.status);

    const plainIntegrations = await call("/api/admin/integrations", { cookie: plainCookie });
    check(
      "the integration credentials screen is admin-only",
      plainIntegrations.status === 403,
      plainIntegrations.status
    );

    const integrations = await call("/api/admin/integrations", { cookie: adminCookie });
    const payload = (await integrations.json().catch(() => ({}))) as {
      keys?: { env: string; secret: boolean; value: string; set: boolean }[];
    };
    const keys = Array.isArray(payload.keys) ? payload.keys : [];
    const echoed = keys.filter((k) => k.secret && (k.value || "").length > 0);
    check(`no secret is echoed back (${keys.length} keys in the catalogue)`, echoed.length === 0, echoed.map((k) => k.env));
    check(
      "each key reports only whether a value is in force",
      keys.every((k) => typeof k.set === "boolean")
    );

    section("Live authorization · a wrong password is not an oracle");

    const unknown = await call("/api/auth/sign-in", {
      method: "POST",
      body: { email: `nobody-${randomUUID()}@example.invalid`, password: "not-the-password-1" },
    });
    const wrongPassword = await call("/api/auth/sign-in", {
      method: "POST",
      body: { email: account.email, password: "not-the-password-1" },
    });
    const unknownBody = (await unknown.json().catch(() => ({}))) as { error?: string };
    const wrongBody = (await wrongPassword.json().catch(() => ({}))) as { error?: string };
    check("an unknown address and a wrong password answer with the same status", unknown.status === wrongPassword.status, {
      unknown: unknown.status,
      wrong: wrongPassword.status,
    });
    check(
      "…and the same sentence",
      !!unknownBody.error && unknownBody.error === wrongBody.error,
      { unknown: unknownBody.error, wrong: wrongBody.error }
    );

    const token = await issueToken(account.id, "reset", 1);
    const first = await consumeToken(token, "reset");
    const second = await consumeToken(token, "reset");
    check("a one-time token resolves to its account once", first === account.id, first);
    check("and is refused the second time", second === null, second);

    const rows = await pool.query("SELECT * FROM sessions WHERE user_id=$1", [admin.id]);
    check(
      "the database holds no raw session value",
      rows.rows.length === 1 && !JSON.stringify(rows.rows[0]).includes(admin.token)
    );

    /* ---------------------------------------------------------------- *
     * The gate, from a real browser
     * ---------------------------------------------------------------- */

    section("Cross-site requests · a real browser's own POST is not refused");

    const browserName = "a real browser's own POST reaches its route (404, not 403)";
    let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
    try {
      browser = await chromium.launch();
    } catch (err) {
      browser = null;
      skip(browserName, `no browser on this host: ${(err as Error).message.split("\n")[0]}`);
    }
    if (browser) {
      try {
        const context = await browser.newContext();
        await context.addCookies([
          { name: "lss_session", value: admin.token, url: origin },
        ]);
        const page = await context.newPage();
        await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 45_000 });
        const status = await page.evaluate(async () => {
          const res = await fetch(`/api/stations/${crypto.randomUUID()}/stop`, { method: "POST" });
          return res.status;
        });
        check(browserName, status === 404, status);
        await context.close();
      } catch (err) {
        check(browserName, false, (err as Error).message);
      } finally {
        await browser.close();
      }
    }
  } finally {
    await pool
      .query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[admin.id, plain.id, account.id]])
      .catch(() => {});
    await pool.end().catch(() => {});
  }

  console.log(
    `\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}${
      skipped ? ` · ${skipped} skipped` : ""
    }`
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("verify-security failed:", err);
  process.exit(1);
});
