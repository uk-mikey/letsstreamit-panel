# Security audit

An audit of this panel's own code and dependencies: what was reviewed, what was
found, what was changed, and what is knowingly left as-is with the reason. It is
written to be re-checked rather than believed — every claim that can be is
covered by `scripts/verify-security.ts`, and the rest names the file to read.

Run it any time:

```bash
npx tsx scripts/verify-security.ts     # or: npm run verify:security
```

142 checks, split between the pure rules (imported and called directly) and the
live panel (real HTTP, a real admin session, and one real browser). Anything that
cannot run on the host is **skipped and reported as skipped**, never counted as a
pass.

## Scope and method

- **In scope:** the panel's own attack surface — authentication, session and
  token handling, authorization on every route, file and upload handling,
  outbound requests, generated configuration, the headers every response
  carries, and the third-party dependencies that ship with it.
- **Out of scope:** the operator's own infrastructure (firewall, reverse proxy
  hardening, database permissions, OS patching), the billing platform modules
  under `billing/`, and the engines themselves (Icecast/Liquidsoap) beyond how
  the panel drives them.
- **Method:** reading the security-relevant paths of all 411 source files,
  tracing every `fs`/`child_process`/`fetch` call reachable from a request,
  tracing every `process.env`/settings read that ends up in a response, checking
  each route handler's guard, and running the live suites plus a manual header
  matrix against a running panel. Dynamic probes were aimed at what the code
  review flagged; the dependency check is `npm audit --omit=dev`.

## Findings

### F1 · Client-supplied header chose the rate-limit identity — **fixed** (medium)

*Where:* `clientIp` (`src/lib/turnstile.ts`) and five call sites that parsed the
header themselves (`newsletter`, `support`, `stations/[id]/requests`,
`requests/[reqId]/vote`).

Every abuse limit in the panel is keyed by a hash of IP + user agent: the sign-in
throttle (10 failed attempts / 10 min), the TOTP throttle, sign-up,
password-reset and verification mail limits, song requests, tips, the
newsletter form, and the one-vote-per-visitor rule. The address came from the
**first** entry of `X-Forwarded-For`, which is the entry a client can type:

- this panel's own TLS listener appends the peer it saw
  (`forwardHeaders` in `src/lib/panel-listener.ts`:
  `[existing, client].join(", ")`), so a client-typed prefix stays in front;
- the nginx vhost install.sh writes does the same with
  `$proxy_add_x_forwarded_for`.

A caller sending `X-Forwarded-For: <random>` therefore got a **fresh budget on
every request**, behind either proxy — enough to make the sign-in throttle
pointless and to fill `abuse_flags` with unreadable noise.

*Fix:* one implementation, reading only a value a proxy rewrote
(`clientIp` in `src/lib/turnstile.ts`), in this order:

1. `X-Real-IP` — the install's own vhost sets it to `$remote_addr`, which
   replaces whatever the client sent;
2. `CF-Connecting-IP`, **only when the peer from (1) is inside Cloudflare's
   published edge ranges** (they are listed in the module, with their source
   URL) — Cloudflare writes that header itself and strips an incoming
   `X-Real-IP`, so on a proxied zone the peer really is the edge. Believing it
   unconditionally is the classic mistake: any caller can send the header;
3. the **last** valid entry of `X-Forwarded-For` — the one the nearest proxy
   appended, and the one the panel's own listener appends.

Addresses are normalised (`::ffff:1.2.3.4` → `1.2.3.4`, `[::1]:443` → `::1`,
`1.2.3.4:5678` → `1.2.3.4`, IPv6 lower-cased) so one caller cannot hold several
identities by spelling its address differently, and a value that is not an
address is ignored rather than hashed. `inCidr`/`inAnyCidr` in
`src/lib/net-guard.ts` do the range maths (IPv4-mapped addresses are judged as
the IPv4 address they carry).

The five duplicated parsers were deleted, and the suite now asserts that
`x-forwarded-for` is read in exactly one place.

### F2 · No origin check on cookie-authenticated state-changing requests — **fixed** (medium)

*Where:* every `/api/*` POST/PUT/PATCH/DELETE handler; the session cookie's
attributes (`authCookieAttributes` in `src/lib/auth.ts`); the proxy matcher
(`src/proxy.ts`).

`authCookieAttributes` deliberately hands out `SameSite=None; Partitioned` when
the panel is embedded in a different site over HTTPS (an iframe's own requests
would otherwise drop a `Lax` cookie and the user could never sign in). In that
one configuration the browser *does* attach the session cookie to a request
another site started, and nothing in the panel looked at `Origin` or
`Sec-Fetch-Site` — `/api/*` was not even inside the proxy matcher. A page on
any other site could therefore have posted to `/api/stations/<id>/stop`,
`/api/account/api-keys` or an admin endpoint **as the visitor**.

*Fix:* a gate in `src/proxy.ts`, applied to `/api/*`. A request is refused with
403 only when all of these hold:

- it changes state (POST/PUT/PATCH/DELETE),
- it presents the session cookie (without one there is nothing to borrow),
- it carries no `Authorization` header (a key- or signature-authenticated
  request cannot be replayed by a page),
- it does not target a path that authenticates with its own credential:
  `/api/webhooks/*` (provider signature or token), `/api/provisioning*`
  (billing key), `/api/auth/oauth/*` (Apple's `form_post` callback, verified by
  its `state` row), `/api/v1/*` (API key), `/api/transfer/*`, `/api/plugins/*`,
- and the browser itself says the request is `cross-site` or `same-site` with an
  `Origin` that is not the site we were addressed as.

Reads, same-origin requests and non-browser clients are untouched — proven live,
including from a real Chromium page.

### F3 · One caller, several identities, by address spelling — **fixed** (low)

`::ffff:1.2.3.4`, `[::1]:443`, `1.2.3.4:5678` and upper-case IPv6 were hashed as
distinct visitors. Folded into the normalisation described in F1.

### F4 · `node-forge` ≤ 1.4.0 — RSA PKCS#1 v1.5 signature forgery — **accepted, not reachable** (high per advisory)

`npm audit --omit=dev` reports 2 high-severity advisories for one transitive
package: `node-forge@1.4.0` via `acme-client@5.4.0`
([CVE-2026-85393 / GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv)).
The advisory states **no patched version exists**, so the suggested
`npm audit fix --force` only *downgrades* `acme-client` to 2.1.0 — a much larger
change that would not remove `node-forge`.

The vulnerable behaviour is in **signature verification** (nested
`DigestAlgorithm` elements accepted when verifying RSA PKCS#1 v1.5). Checked what
this panel uses: `acme-client` reaches `node-forge` only through
`src/crypto/forge.js`, whose exports are `createPrivateKey`, `createPublicKey`,
`getModulus`, `getPublicExponent`, `readCsrDomains`, `readCertificateInfo` and
`createCsr` — key/CSR *creation* and certificate/CSR *reading*. There is no
verify path, and the panel never asks it to validate a signature an attacker
supplies (`grep -n "forge" src/lib/acme*.ts` finds none). ACME responses are
authenticated by the TLS connection to the CA, and the JWS is signed by us.

So: leave it, re-check when `node-forge` ships a fix (or when `acme-client`
drops the dependency), and treat "the advisory has no patch" as a reason to read
the code path rather than to accept the CVSS number.

### F5 · Exported CSV ran cell text as a spreadsheet formula — **fixed** (medium)

*Where:* `toCsv` (`src/lib/reports.ts`), used by the play log, sponsor report
and the new rights export; `src/app/api/stations/<id>/reports`,
`src/app/api/sponsor/<token>`.

Track titles and artist names come from the files an operator uploads, so the
value in a CSV cell is attacker-influenced text. A tag reading
`=HYPERLINK("http://evil","open me")` (or `+`, `-`, `@`, tab, CR) is executed as
a formula when the export is opened in Excel, LibreOffice or Sheets — the
classic CSV-injection path from file upload to an operator's desktop.

*Fix:* `csvSafe` prefixes a leading apostrophe to any string cell that a
spreadsheet would treat as a formula (after skipping leading whitespace), and
`toCsv` applies it to every string while leaving numeric cells numeric so a
negative number is still a number. Covered by three checks in
`verify-security.ts` plus a round-trip quoting case.

### F6 · New public endpoints: address identity and write budgets — **fixed** (low)

*Where:* `src/app/api/stations/<id>/tune-out/route.ts`,
`src/lib/rate-window.ts`.

The listener player reports an ended session to a public POST, which means an
unauthenticated write path. Two problems in the first cut: it parsed
`X-Forwarded-For` itself (exactly the F1 mistake, caught by this suite's
"read in exactly one place" check) and it had only a per-caller budget, so a
caller rotating addresses could fill one station's table.

*Fix:* `clientIp` is the only reader of proxy headers again; the endpoint now
has a per-caller window (120/min) **and** a per-station window (600/min), both
on a bounded `RateWindow` that prunes expired keys and evicts the oldest rather
than growing (a flood of distinct addresses cannot turn the limiter into a
memory leak). Sessions are pruned after 180 days by the scheduler, on an index
of their own (migration 0042). The row itself carries no address, account or
user agent.

The badge endpoint (`/api/stations/<id>/badge`), which serves an SVG built from
a station name, is now served with `default-src 'none'`, `nosniff`,
`no-referrer` and `Cross-Origin-Resource-Policy: cross-origin`, and its escaping
happens after truncation so a long name cannot cut an entity in half. Sponsor
links are hashed at rest, expire, can be revoked, are counted atomically, and
the report page is `noindex`/`no-referrer` so the token cannot leak in a
`Referer`.

### F7 · Public request bodies were unbounded, and two public writes had no budget — **fixed** (low)

*Where:* every unauthenticated `POST` under `src/app/api`, plus
`src/lib/request-body.ts`.

Next's App Router applies no body limit: `await req.json()` buffers whatever is
sent. On the public forms that was the only thing between an anonymous caller
and the panel's memory, because the per-visitor guards (`guardAbuse`,
`throttleAuth`) run *after* the parse. Two of those endpoints had a second
problem: tip checkout creation calls Stripe and request voting touches the
database, and neither had any write budget — a script could mint Checkout
sessions indefinitely or walk every request id on a station (three queries per
attempt, the unique index only turning repeats into a 409).

*Fix:* one bounded reader (`readJsonBody` / `readTextBody`) checks
`Content-Length` first, caps the buffered text, and only then parses; the public
routes all go through it. Tips and votes gained `RateWindow` budgets, and setup
and install — public exactly while no admin exists — gained both a cap and a
per-source budget. The Stripe webhook now caps the raw body it verifies the HMAC
against, rather than buffering first and rejecting after.

| Public endpoint | Body cap | Write budget | Action |
| --- | --- | --- | --- |
| `POST /api/auth/sign-in`, `sign-up` | 4 KB | `throttleAuth` (per visitor, before bcrypt) | capped |
| `POST /api/auth/reset-password`, `verify` | 4 KB | single-use token | capped |
| `POST /api/auth/forgot-password` | 4 KB | `throttleAuth("password_reset")` | capped |
| `POST /api/auth/totp` | 2 KB | `throttleAuth("totp")` | capped |
| `POST /api/newsletter` | 16 KB | `guardAbuse` 6/visitor | capped |
| `POST /api/support` | 16 KB | `guardAbuse` 8/visitor | capped |
| `POST /api/stations/<id>/requests` | 16 KB | `guardAbuse` 15/visitor | capped |
| `POST /api/stations/<id>/requests/<reqId>/vote` | no body | 30/min visitor + 300/min station | budget added |
| `POST /api/stations/<id>/tips` | 16 KB | 10/min caller + 30/min station | cap + budget added |
| `POST /api/stations/<id>/tune-out` | 8 KB | 120/min caller + 600/min station | moved onto the shared helper |
| `POST /api/setup` | 16 KB | 10/min caller | cap + budget added |
| `POST /api/install` | 16 KB | 20/min caller | cap + budget added |
| `POST /api/webhooks/callin` | 256 KB | constant-time token, checked first | capped |
| `POST /api/webhooks/stripe` | 256 KB | HMAC over the capped raw body | capped |

Left as they were, deliberately: `POST /api/auth/sign-out` reads no body and
only clears a cookie; `resend-verification` builds its payload from the session;
`POST /api/stations/<id>/shazam` reads no body and is already bounded by the
recogniser's per-station cooldown; `POST /api/stations/<id>/reactions` is
signed-in only with its own per-account `hype-limit`; `GET /api/transfer/<token>`
and the sponsor report are GET-only and token-gated; `/api/v1/push/*` resolves a
session or app key (`pushCaller`) before it reads anything. Authenticated admin
and station routes still parse bodies unbounded — a signed-in operator is a
different trust level, and an installer-visible per-route cap there is a
follow-up, not a gap an anonymous caller can reach.

### F8 · OBS overlay inline script could be broken out of by a station name — **fixed** (high)

*Where:* `src/app/overlay/[id]/page.tsx`.

The overlay placed an inline `<script>` through `dangerouslySetInnerHTML` and
interpolated `JSON.stringify(\`${st.name} — off air\`)` and the station id into
it. A station name containing `</script><script>…` closed the tag and ran as
script in the overlay page. The station id was also placed in the fetch URL
without encoding.

*Fix:* the inline script is now a static string. The station id and offline
label are passed in `data-station-id` and `data-offline-label` attributes on
`#np-root` (React escapes them), and the script reads those values and encodes
the id with `encodeURIComponent`. No station data is placed in the script.

### F9 · Unvalidated domain and certificate paths reached generated nginx config — **fixed** (high)

*Where:* `src/lib/nginx.ts`, `src/app/api/setup/route.ts`,
`src/app/api/install/route.ts`, new `src/lib/hostname.ts`.

`domain_name` came from operator input with only a prefix/path strip, then was
interpolated into `server_name` and the nginx site file. A newline or semicolon
could add nginx directives. The panel port and certificate paths were
interpolated without checks too.

*Fix:* one pure hostname parser (`normalizeHostname`) accepts only hostnames,
IPv4 addresses and leading `*.` wildcards; setup and install return 400 for an
invalid domain. `renderNginxSite` uses `safeNginxHost`, `safePort`,
`safeNginxPath` and `isSafeNginxPath`; `syncNginxSite` refuses unsafe
certificate target paths, and the site file is always written `0644`.
`scripts/verify-nginx.ts` now feeds hostile domains, ports and paths to the
renderer and checks the fallbacks.

### F10 · Private keys, passwords and backups could be world-readable — **fixed** (medium)

*Where:* `src/lib/acme.ts`, `src/lib/streams.ts`, `src/lib/video.ts`,
`src/lib/backups.ts`, `public/install.sh`.

`current.pem` (full chain plus private key) and the combined self-signed
Icecast `server.pem` were written `0644`; `current.key` was `0640`; Icecast,
Shoutcast and Liquidsoap configs and Red5/ingest configs contained passwords or
hook secrets and used the default mode; database backups and `.env.local` were
not explicitly private. `writeFile` modes also do not tighten files left by an
older release.

*Fix:* one private-write helper in each module writes `0600` and then calls
`chmod 0600`, so existing files are tightened too. This covers ACME account
key/EAB/pending/current files, Icecast/Shoutcast/Liquidsoap configs, merged TLS
PEMs, Red5 and ingest configs, hook secret files, and database backups (backup
directory `0700`). The installer writes `.env.local` and its temp file `0600`
and chmods the result; the panel updater writes its state and log `0600` and
sets `umask 077` in the updater shell. The nginx copy of the key remains `0640`
with nginx's group.

### F11 · Root installer and updater took shell strings and plain-http URLs — **fixed** (high)

*Where:* `public/install.sh`, `public/update.sh`, `src/lib/panel-update.ts`,
`src/lib/web-services.ts`.

`x() { sh -c "$*"; }` ran strings containing environment values
(`DOMAIN`, `SOURCE_URL`, `MANIFEST_URL`, engine URLs, `APP_DIR`, SMTP values,
`NODE_OPTIONS`), and a manifest could supply any source URL. SMTP values could
write extra lines into `.env.local`. The updater accepted `http://` installers
and followed redirects to other schemes; it also built `command -v` through
`sh -c`. Source downloads used the predictable `/tmp/lss-src.tar.gz` path.

*Fix:*

- Installer input validation rejects unsafe values before use: https URLs
  (except loopback http), plain hostnames for `DOMAIN`/`SERVER_IP`, numeric
  ports, safe paths, safe release tokens, tunnel-token characters,
  `NODE_OPTIONS` characters, and control characters in SMTP values.
- Downloads use `fetch_https` (curl with `--proto '=https'`,
  `--proto-redir '=https'`, `--tlsv1.2`) and pass the URL as one argument.
  Manifest source URLs and versions are validated; the source tarball is
  downloaded into a private `mktemp -d` directory on install and update.
- The panel updater accepts only `https://` installer URLs with no embedded
  credentials, passes the URL as an environment variable, and runs curl with
  the same protocol locks. The updater shell sets `umask 077`.
- `web-services.ts` finds binaries by scanning `PATH` with `fs.statSync` and
  `fs.accessSync` instead of running `sh -c "command -v …"`.
- No sudoers file or `NOPASSWD` rule exists in this repository, so none was
  added or changed. The panel service still runs as root because it manages
  systemd units and engine processes directly; the updater stays root-only and
  now rejects unsafe input.

### F12 · Manifest and updater input checks — **fixed** (medium)

*Where:* `scripts/verify-manifest.ts`, `scripts/verify-update.ts`,
`scripts/verify-installer.ts`.

The regression tests now cover http and shell-character manifest source URLs,
http and credentialed updater URLs, updater mode checks and private updater
files, hostile installer environment values, and hostile nginx render inputs.

## Verified sound (with the evidence)

| Area | What was checked | Evidence |
| --- | --- | --- |
| Authorization | every `/api/admin` handler refuses a non-admin; the admin layout guards the page subtree; live 401 (anon) / 403 (non-admin) / 200 (admin) on `/api/admin/health`; `/admin` redirects anon → `/auth/sign-in?next=/admin`, non-admin → `/dashboard` | `verify-security.ts`, source scan of 19 handlers + 20 pages |
| Public API | all `/api/v1` handlers resolve a key or a session (`resolveApiKey`/`pushCaller`), and a station-scoped key is bounded by `keyMayAccessStation` + scopes | source scan; `verify-api.ts` |
| Request bodies | every public write reads through `readJsonBody`/`readTextBody` (declared length, then buffered cap, then parse); an oversize body is a 413 before parsing | source scan of 16 routes plus behavioural checks (oversize, malformed, at-cap, empty, declared-length) in `verify-security.ts` |
| Sessions | cookie `httpOnly`, attributes decided per request, `SameSite=None` only when embedded and over HTTPS; `token_hash` only, never the raw value; sliding expiry; suspended accounts refused everywhere | `verify-security.ts` (live DB row contains no raw token) |
| One-time tokens | verify/reset/sso/totp tokens are single-use via a conditional `UPDATE … WHERE used_at IS NULL`; the TOTP challenge is single-use, 5-minute, and replaced on a new sign-in | live: first `consumeToken` returns the account, second returns `null`; `verify-totp.ts` |
| Passwords | bcrypt cost 12; 10-character minimum with letter + digit; no user enumeration — an unknown address and a wrong password give the same status **and the same sentence** | live check in `verify-security.ts` |
| Throttling | the auth doors check the guard *before* bcrypt, Turnstile or mail; failures counted, never successes; per visitor, never per account | `src/lib/auth-throttle.ts`, `verify-turnstile.ts` |
| Second factor | HMAC-based TOTP with the accepted step persisted (a code cannot be reused), recovery codes hashed and consumed one at a time, challenge invalidated on disable, OAuth cannot bypass 2FA | `src/lib/totp-auth.ts`, `verify-totp.ts` |
| OAuth | `state` single-use and matched against a cookie, PKCE verifier + nonce kept server-side, Apple `id_token` verified against Apple's JWKS (with a refresh on key rotation), linking to an existing account refused unless the provider says the address is verified | `src/lib/oauth-store.ts`, `verify-oauth.ts` |
| SSRF | one guard (`src/lib/net-guard.ts`) used by webhooks, relays, uploads, transfers and migration sources; refuses loopback, RFC1918/CGNAT, link-local (incl. `169.254.169.254`), IPv6 ULA/link-local, IPv4-mapped forms, `user:pass@`, non-http schemes, and any hostname with *one* private answer; re-checked before each request; a private upload destination needs `LSI_ALLOW_PRIVATE_UPLOAD=1` | live checks in `verify-security.ts` |
| SQL | all query values are parameters; the only interpolation is identifier quoting for names taken from `information_schema` (`src/lib/backup-restore.ts`, `src/lib/db.ts`), each wrapped in `"…"` with `"` doubled | source review |
| Command execution | `execFile`/`spawn` with an argv array everywhere (`nginx`, `streams`, `port-probe`, `musicbrainz`, `video`, `web-services` PATH scan); no shell string is built from user input; installer/updater values are validated and downloads pass URLs as one argument without a shell; the one `new Function` is the documented ESM import of an operator-installed plugin entry | source review; `verify-update.ts`, `verify-manifest.ts`, `verify-installer.ts` |
| File paths | FTP access is contained (`path.resolve` + `startsWith(base + path.sep)`), library uploads are named from a sanitised basename, downloads are stored under a generated UUID name, the audio extension allow-list is enforced on both, audio content is sniffed, and installer downloads use a private `mktemp -d` directory instead of a predictable `/tmp` path | `verify-security.ts`, source review |
| Secrets at rest | API keys stored as SHA-256 (plaintext shown once), sessions/tokens hashed, integration credentials in a `0600` file that `/source` cannot reach, TLS keys/combined PEMs/configs/backups/.env.local/updater state `0600` (existing files chmodded), backup directory `0700`, integration values overridden by the server's own environment | live: the 83-key catalogue returns no secret value; `verify-security.ts`, `verify-nginx.ts`, `verify-update.ts` |
| Provider webhooks | Stripe HMAC verified against the *raw* body with a 5-minute replay window and `timingSafeEqual`; the call-in webhook compares its token in constant time | `verify-security.ts` (accept/tamper/replay) |
| Headers | `nosniff`, HSTS, referrer and permissions policies, a CSP with `object-src 'none'` / `base-uri 'self'` / `form-action 'self'` / `frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`, no `X-Powered-By`; `/embed` and `/overlay` are framable by CSP only | live header checks |
| XSS | no listener-, owner- or request-supplied string reaches `dangerouslySetInnerHTML`; the overlay inline script is static and reads station id/label from escaped data attributes; the theme inline script is a constant | `src/app/overlay/[id]/page.tsx`, `src/app/layout.tsx`, `src/app/features/page.tsx` |
| Exports & badges | CSV cells are formula-neutralised; the badge escapes once, after truncation, uses a whitelisted accent only, and is served with `default-src 'none'`/`nosniff`/`no-referrer` | `verify-security.ts` |
| Public write paths | the tune-out report is validated, keyed by `clientIp`, budgeted per caller *and* per station, and its table is pruned (migration 0042) | `verify-security.ts`, `verify-insights.ts` |

## Knowingly left alone

1. **A panel reachable without a header-rewriting proxy.** `clientIp` cannot tell
   a forged header from a real one when nothing overwrites it (Node hands a Next
   route handler no peer address). Directly exposing the Next port, or pointing
   clients at the panel's own listener, leaves `X-Real-IP`/`X-Forwarded-For`
   client-controlled for the *first* hop. The fix that is worth doing if this
   matters to you is a trusted-proxy setting; the mitigation today is to put the
   install.sh vhost (or any proxy that overwrites `X-Real-IP`) in front, and not
   to publish the application port. Both header paths are documented in
   `src/lib/turnstile.ts`.
2. **`/source` serves the panel's own source tree to anonymous callers** — the
   one-line installer needs it (`curl … /source | tar -xz`). The route is an
   explicit allow-list of source paths, so no `.env`, `.data` directory or
   `integrations.env` can be in the archive; the archive is the same code the
   operator is running. Block the path at the proxy if you would rather not
   publish it.
3. **API keys may travel as `?api_key=`** (documented for convenience). A key in
   a URL reaches proxy logs and `Referer` headers; the `Authorization: Bearer`
   form is the recommended one.
4. **Request voting is one per IP-hash, with no account.** A caller with many
   addresses (or a spoofed header on an unproxied install, see 1) adds more
   votes. Requiring a session to vote would close it, at the cost of a lower
   barrier for listeners.
6. **Plugin entries run in-process with the panel's privileges.** That is the
   plugin contract, and `/plugins` says so; install only sources you trust.
7. **Setup and install re-open when no active admin exists** — the documented
   recovery path for a deleted or suspended admin. While open, whoever reaches
   the panel can claim the admin account, so keep at least one active admin and
   close the port when the wizard is not in use.
8. **HSTS is `max-age` without `includeSubDomains`/`preload`**, deliberately: a
   self-hosted panel usually owns one subdomain and its siblings may still be
   plain HTTP. Raise it if you own the whole domain.

## Re-checking after a change

`npx tsx scripts/verify-security.ts` is the regression net for everything above
that can be asserted automatically. The neighbouring suites cover the features
these controls sit in and are worth running together:

```bash
npx tsx scripts/verify-security.ts    # this audit: addresses, gate, guards, headers, secrets
npx tsx scripts/verify-api.ts         # API keys, scopes, station access
npx tsx scripts/verify-oauth.ts       # social sign-in: state, PKCE, linking rules
npx tsx scripts/verify-totp.ts        # the second factor
npx tsx scripts/verify-turnstile.ts   # the anti-bot check and its key precedence
npx tsx scripts/verify-site.ts        # public pages: what a listener may write
npx tsx scripts/verify-nginx.ts       # what a generated vhost says
```

`npm audit --omit=dev` is the dependency half; read a finding against the code
path it names (as F4 does) rather than against its severity score.
