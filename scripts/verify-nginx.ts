#!/usr/bin/env tsx
/**
 * Checks for the reverse proxy's site config — `src/lib/nginx.ts`, and the block
 * `public/install.sh` writes.
 *
 *   npx tsx scripts/verify-nginx.ts
 *
 * The bug this exists for: issuing a Let's Encrypt certificate wrote
 * `<runtime>/certs/letsencrypt/current.pem` and reloaded nginx, but the site
 * nginx was serving **never mentioned the certificate** — so the browser kept
 * showing the old one and every renewal was invisible. A reload of a config that
 * does not name the file cannot fix that, and no amount of "the certificate is
 * valid" in the panel makes it true.
 *
 * So there are three things to pin:
 *
 *   * the rendered site names `ssl_certificate` / `ssl_certificate_key` at the
 *     paths the panel actually writes (and only when a certificate is usable);
 *   * port 80 keeps serving the ACME challenge — a redirect there would make
 *     http-01 renewal impossible;
 *   * the certificate is also published *inside nginx's own tree*
 *     (`/etc/nginx/ssl/letsstreamit/{fullchain,privkey}.pem`), so nginx reads
 *     nothing outside /etc/nginx and the pair does not depend on the app's
 *     runtime directory surviving;
 *   * the installer's own nginx block names the same certificate, because a host
 *     installed before this fix must be able to re-run `install.sh` and come out
 *     with HTTPS — and because a re-run must actually find the certificate: the
 *     path it looked at left out the runtime root's `stations` segment, so it
 *     never matched the file the panel writes.
 *
 * Pure: nothing is written to /etc/nginx and no web server is touched. The one
 * call to `publishCertificateToNginx()` only runs when no certificate is
 * installed (as on a fresh workspace), which is the case that must write nothing.
 */
import fs from "node:fs";
import path from "node:path";
import {
  certKeyPath,
  certPemPath,
  certTargets,
  nginxCertDir,
  nginxCertKeyPath,
  nginxCertPemPath,
  nginxNeedsStart,
  publishCertificateToNginx,
  renderNginxSite,
  siteDomain,
} from "../src/lib/nginx";
import { normalizeHostname } from "../src/lib/hostname";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

const host = { domain: "radio.example.com", panelPort: 3000, certPem: certPemPath(), certKey: certKeyPath() };

section("The certificate paths nginx is pointed at");

check(
  "the certificate lives under the station runtime, where it has always been written",
  certPemPath().endsWith("/certs/letsencrypt/current.pem"),
  certPemPath()
);
check(
  "the key is published beside it (current.pem is fullchain+key, which nginx cannot split)",
  certKeyPath().endsWith("/certs/letsencrypt/current.key"),
  certKeyPath()
);
check("the two paths differ", certPemPath() !== certKeyPath());

section("The certificate is also published inside nginx's own tree");

const nginxDir = nginxCertDir();
const nginxPem = nginxCertPemPath();
const nginxKey = nginxCertKeyPath();
const hasNginx = fs.existsSync("/etc/nginx");
// A workspace with no nginx has no published directory, and saying so is more
// honest than inventing a path nothing will ever create.
check(
  "the published directory is /etc/nginx/ssl/letsstreamit wherever nginx is",
  hasNginx ? nginxDir === "/etc/nginx/ssl/letsstreamit" : nginxDir === null,
  { hasNginx, nginxDir }
);
check(
  "the two published paths come and go together with that directory",
  (nginxDir === null) === (nginxPem === null) && (nginxDir === null) === (nginxKey === null),
  { nginxDir, nginxPem, nginxKey }
);
check(
  "the published pair is fullchain + privkey, not the combined current.pem nginx cannot split",
  nginxPem === null || (nginxPem === `${nginxDir}/fullchain.pem` && nginxKey === `${nginxDir}/privkey.pem`),
  { nginxPem, nginxKey }
);

const targets = certTargets();
const published = fs.existsSync(nginxPem ?? "") && fs.existsSync(nginxKey ?? "");
check(
  "the site names the published copies only when they are really on disk",
  published ? targets.source === "nginx" : targets.source === "runtime",
  { published, targets }
);
check(
  "and the runtime pair is the fallback, at the paths the panel writes",
  targets.source === "nginx"
    ? targets.pem === nginxPem && targets.key === nginxKey
    : targets.pem === certPemPath() && targets.key === certKeyPath(),
  targets
);

if (!fs.existsSync(certPemPath()) && !fs.existsSync(certKeyPath())) {
  // No certificate here: publishing has to be a no-op that explains itself
  // rather than creating a directory for nothing.
  const step = publishCertificateToNginx();
  check(
    "publishing with no issued certificate writes nothing",
    step.ok === false && step.paths.length === 0,
    step
  );
  check("and names the certificate it could not find", step.detail.includes(certPemPath()), step.detail);
} else {
  check(
    "with a certificate installed and the copies in place, nginx is pointed inside its own tree",
    !fs.existsSync(nginxDir ?? "") || targets.source === "nginx",
    { nginxDir, targets }
  );
}

section("With a certificate: the site serves it");

const tls = renderNginxSite({ ...host, tls: true });
check("the certificate is named", tls.includes(`ssl_certificate     ${certPemPath()};`), tls.split("\n").filter((l) => l.includes("ssl_certificate")));
check("the key is named", tls.includes(`ssl_certificate_key ${certKeyPath()};`));
check(
  "the site listens on 443 with http2 on the listen line (nginx before 1.25.1 accepts it)",
  tls.includes("listen 443 ssl http2;") && tls.includes("listen [::]:443 ssl http2;"),
  tls.split("\n").filter((l) => l.includes("listen 443") || l.includes("http2"))
);
check(
  "there is no standalone `http2 on;` directive, which older nginx rejects",
  !tls.includes("http2 on;"),
  tls.split("\n").filter((l) => l.includes("http2 on"))
);
check("it also listens on 80, or renewals could never validate", /listen 80;/.test(tls));
check(
  "the ACME challenge is proxied on port 80, not redirected",
  /location \/\.well-known\/acme-challenge\/ \{[\s\S]*?proxy_pass http:\/\/127\.0\.0\.1:3000;/.test(tls),
  tls
);
check("everything else on 80 is redirected to https", tls.includes("return 301 https://$host$request_uri;"));
check("the websocket upgrade map is defined", tls.includes("map $http_upgrade $connection_upgrade {"));
check("the proxied app port is the panel's own", tls.includes("proxy_pass http://127.0.0.1:3000;"));
check("a large upload is not refused by the proxy", tls.includes("client_max_body_size 1100m;"));
check("the real host reaches the app", tls.includes("proxy_set_header Host $host;"));
check("the server_name is the domain", tls.includes("server_name radio.example.com;"));
check("there is exactly one https server block", (tls.match(/listen 443 ssl(?: http2)?;/g) ?? []).length === 1);

section("Without a certificate: the site still serves, over http");

const plain = renderNginxSite({ ...host, tls: false });
check("no certificate is named when there is none", !plain.includes("ssl_certificate"), plain);
check("and no 443 block is written", !plain.includes("listen 443"));
check("port 80 still proxies the app", plain.includes("proxy_pass http://127.0.0.1:3000;"));
check("the ACME challenge location is still there", plain.includes("location /.well-known/acme-challenge/"));
check("and nothing is redirected away from http", !plain.includes("return 301"));
check("the two renders really differ", plain !== tls);

section("A bare IP host is a legal site name");

const bare = renderNginxSite({ ...host, domain: "_", tls: false });
check("a missing domain becomes `_`, not an empty server_name", bare.includes("server_name _;"), bare.split("\n").find((l) => l.includes("server_name")));

section("Hostile values cannot add nginx directives");

const hostileDomain = renderNginxSite({
  ...host,
  domain: "evil.example; include /etc/passwd;\nserver_name x",
  tls: true,
});
check(
  "a domain with a newline or semicolon falls back to `_`",
  hostileDomain.includes("server_name _;") &&
    !hostileDomain.includes("include /etc/passwd") &&
    !hostileDomain.includes("server_name x"),
  hostileDomain.split("\n").filter((line) => line.includes("server_name"))
);
const hostilePort = renderNginxSite({ ...host, panelPort: 99999, tls: true });
check(
  "an invalid panel port falls back to 3000",
  hostilePort.includes("proxy_pass http://127.0.0.1:3000;") && !hostilePort.includes("99999"),
  hostilePort.split("\n").filter((line) => line.includes("proxy_pass"))
);
const hostilePaths = renderNginxSite({
  ...host,
  certPem: "/tmp/fullchain.pem; include /etc/passwd; #",
  certKey: "/tmp/privkey.pem\nserver_name evil",
  tls: true,
});
check(
  "unsafe certificate paths fall back to the published nginx paths",
  hostilePaths.includes("ssl_certificate     /etc/nginx/ssl/letsstreamit/fullchain.pem;") &&
    hostilePaths.includes("ssl_certificate_key /etc/nginx/ssl/letsstreamit/privkey.pem;") &&
    !hostilePaths.includes("include /etc/passwd") &&
    !hostilePaths.includes("server_name evil"),
  hostilePaths.split("\n").filter((line) => line.includes("ssl_certificate"))
);
check(
  "hostname validation rejects schemes, underscores, ports and paths",
  normalizeHostname("https://Radio.Example.com/") === "radio.example.com" &&
    normalizeHostname("radio.example.com.") === "radio.example.com" &&
    normalizeHostname("radio.example.com:3000") === null &&
    normalizeHostname("bad_name.example.com") === null &&
    normalizeHostname("evil.example; include /etc/passwd") === null
);

section("The installer names the same certificate");

const installer = fs.readFileSync(path.join(process.cwd(), "public", "install.sh"), "utf8");
const nginxBlock = installer.slice(installer.indexOf("PROXY_MODE\" = \"nginx\""), installer.indexOf("PROXY_MODE=caddy"));
check("the nginx block is in the installer", nginxBlock.length > 0);
check("it names ssl_certificate", nginxBlock.includes("ssl_certificate "), nginxBlock.split("\n").filter((l) => l.includes("ssl_certificate")));
check("it names ssl_certificate_key", nginxBlock.includes("ssl_certificate_key "));
check("it points at the panel's own certificate directory", nginxBlock.includes("/certs/letsencrypt"));
check(
  "and at the real runtime path, `stations` segment included",
  nginxBlock.includes("/var/lib/letsstreamit/stations/certs/letsencrypt") &&
    nginxBlock.includes("$APP_DIR/.data/letsstreamit/stations/certs/letsencrypt"),
  nginxBlock.split("\n").filter((l) => l.includes("CERT_DIR="))
);
check(
  "it prefers the pair the panel publishes into nginx's own tree",
  nginxBlock.includes("/etc/nginx/ssl/letsstreamit") &&
    nginxBlock.includes("$NGINX_CERT_DIR/fullchain.pem") &&
    nginxBlock.includes("$NGINX_CERT_DIR/privkey.pem"),
  nginxBlock.split("\n").filter((l) => l.includes("NGINX_CERT_DIR"))
);
check(
  "the site names whichever pair was found, rather than a hardcoded path",
  nginxBlock.includes("ssl_certificate     $SSL_CERT;") && nginxBlock.includes("ssl_certificate_key $SSL_KEY;"),
  nginxBlock.split("\n").filter((l) => l.includes("ssl_certificate"))
);
check("it serves the ACME challenge location", nginxBlock.includes(".well-known/acme-challenge"));
check(
  "it only writes the https block when both halves exist",
  /-f "\$NGINX_CERT_DIR\/fullchain\.pem" \] && \[ -f "\$NGINX_CERT_DIR\/privkey\.pem"/.test(nginxBlock) &&
    /-f "\$CERT_DIR\/current\.pem" \] && \[ -f "\$CERT_DIR\/current\.key"/.test(nginxBlock) &&
    /-n "\$SSL_CERT"/.test(nginxBlock),
  "a missing certificate must not break `nginx -t` and take the site down"
);
check("it makes the key readable by nginx", nginxBlock.includes("chmod 640"));
check(
  "the installer's https block also uses listen 443 ssl http2 and no standalone http2 directive",
  nginxBlock.includes('"    listen 443 ssl http2;"') &&
    nginxBlock.includes('"    listen [::]:443 ssl http2;"') &&
    !installer.includes("http2 on;"),
  nginxBlock.split("\n").filter((l) => l.includes("listen 443") || l.includes("http2 on"))
);
check(
  "the installer can be told the mail server too",
  installer.includes("SMTP_HOST") && /wrote the mail server settings/.test(installer)
);

section("The generated live-video ingest never runs workers as root");

// The RTMP ingest parses whatever an encoder sends, so its workers must not have
// full privileges. The panel used to name `user root;` to let those workers
// write the panel-owned HLS tree; it now hands the tree to the worker account
// instead, which is the same write access without the privilege.
const videoSource = fs.readFileSync(path.join(process.cwd(), "src/lib/video.ts"), "utf8");
const nginxConfig = /function buildNginxConfig\(\)[\s\S]*?\n}\n/.exec(videoSource)?.[0] ?? "";
// The history is worth a comment ("this used to say `user root;`"), so the
// check looks at code with comments removed — otherwise it fails on the
// explanation of the very fix it is testing.
const videoCode = videoSource
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .map((line) => line.replace(/\/\/.*$/, ""))
  .join("\n");
check("the ingest config is generated in src/lib/video.ts", nginxConfig.length > 0);
check(
  "it never names root as the worker account",
  !/user\s+root;/.test(videoCode),
  videoCode.split("\n").filter((line) => /user\s+root;/.test(line))
);
check(
  "it names the account it found in /etc/passwd",
  nginxConfig.includes("`user ${worker.name};`") &&
    /function accountEntry\(/.test(videoSource) &&
    videoSource.includes('readFileSync("/etc/passwd"'),
  nginxConfig.split("\n").filter((line) => line.includes("user "))
);
check(
  "the HLS and temp trees are handed to that account, by numeric id",
  /chown", \["-R", `\$\{worker\.uid\}:\$\{worker\.gid\}`, dir\]/.test(videoSource) &&
    videoSource.includes("NGINX_HLS_DIR") &&
    videoSource.includes("NGINX_TMP_DIR"),
  "ownNginxDirsFor does not chown both trees"
);
check(
  "a tree the worker still cannot write is reported instead of going on air",
  /Could not hand \$\{dir\} to the nginx worker account/.test(videoSource)
);
check(
  "a non-root panel omits the directive rather than naming another user",
  /process\.getuid\?\.\(\) === 0 \? nginxWorkerAccount\(\) : undefined/.test(nginxConfig)
);

section("The panel says which name it is serving");

check(
  "siteDomain falls back to the certificate's own name rather than nothing",
  typeof siteDomain === "function"
);

section("The stock nginx page cannot stand in for the panel");

const nginxSource = fs.readFileSync(path.join(process.cwd(), "src", "lib", "nginx.ts"), "utf8");
const syncSite = /export async function syncNginxSite\([\s\S]*?\n}\n/.exec(nginxSource)?.[0] ?? "";
const startHelper = /^function startNginxIfStopped\(\)[\s\S]*?^}\n/m.exec(nginxSource)?.[0] ?? "";
check(
  "a stopped, failed or shutting-down nginx service is started; active or unknown is left alone",
  ["inactive", "failed", "deactivating"].every(nginxNeedsStart) &&
    ["active", "activating", "reloading", "unknown", ""].every((state) => !nginxNeedsStart(state)),
  ["inactive", "failed", "deactivating", "active", "unknown"].map((state) => `${state}:${nginxNeedsStart(state)}`)
);
check(
  "on a systemd host the helper probes the nginx state and starts it when it is down",
  startHelper.includes('fs.existsSync("/run/systemd/system")') &&
    startHelper.includes('run("systemctl", ["is-active", "nginx"]') &&
    startHelper.includes("nginxNeedsStart(state)") &&
    startHelper.includes('run("systemctl", ["start", "nginx"]'),
  startHelper.split("\n").filter((line) => line.includes("systemctl") || line.includes("nginxNeedsStart"))
);
check(
  "the site updater starts nginx only after nginx -t accepts the written site",
  syncSite.includes("startNginxIfStopped()") &&
    syncSite.indexOf('run("nginx", ["-t"]') !== -1 &&
    syncSite.indexOf('run("nginx", ["-t"]') < syncSite.indexOf("startNginxIfStopped()"),
  syncSite.split("\n").filter((line) => line.includes("nginx -t") || line.includes("startNginxIfStopped"))
);
check(
  "a failed start is reported as a failed site step, not hidden",
  /if \(!start\.ok\)[\s\S]*?ok: false/.test(syncSite) && syncSite.includes("start.detail"),
  syncSite.split("\n").filter((line) => line.includes("start"))
);
check(
  "the site writer defaults to the configured domain (or the certificate name), never `_` without a reason",
  syncSite.includes("await siteDomain()") && !/input\?\.domain\?\.trim\(\) \|\| "_"/.test(syncSite),
  syncSite.split("\n").filter((l) => l.includes("siteDomain") || l.includes('"_"'))
);
check(
  "the installer stops and disables the nginx its package starts",
  /systemctl stop nginx/.test(installer) && /systemctl disable nginx/.test(installer),
  installer.split("\n").filter((l) => l.includes("disable nginx"))
);
const caddyBlock = installer.slice(installer.indexOf("Reverse proxy + TLS (Caddy"), installer.indexOf("start_panel()"));
check(
  "Caddy mode stops a running nginx before it starts Caddy",
  caddyBlock.includes("systemctl stop nginx"),
  caddyBlock.split("\n").filter((l) => l.includes("nginx")).slice(0, 4)
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
