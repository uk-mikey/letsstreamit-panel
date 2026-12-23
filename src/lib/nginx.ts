/**
 * The reverse proxy's site config — written *by the panel*, so a certificate
 * issued in Admin → SSL is actually served.
 *
 * The bug this module exists to fix: issuing a Let's Encrypt certificate only
 * writes files under `<runtime>/certs/letsencrypt/` (see src/lib/acme.ts). The
 * installer's nginx site (public/install.sh) proxied port 80 to the app and
 * **never mentioned the certificate at all**, so no matter how many times a
 * certificate was issued or renewed, nginx answered with its own self-signed
 * (or no) TLS and the browser kept reporting the old one. Reloading nginx —
 * which src/lib/web-services.ts did — only re-reads a config that never pointed
 * at the certificate in the first place.
 *
 * So there are three halves to "install the certificate into nginx":
 *
 *   1. the pair itself, published *inside nginx's own tree* —
 *      `publishCertificateToNginx()` copies the issued `current.pem` /
 *      `current.key` to `/etc/nginx/ssl/letsstreamit/{fullchain.pem,privkey.pem}`,
 *      so nginx reads nothing outside `/etc/nginx` (a runtime directory that an
 *      operator may move, prune or mount elsewhere, and which the installer's own
 *      site config also named a *different* path under),
 *   2. a site config that names those published paths as `ssl_certificate` /
 *      `ssl_certificate_key` (also this file), and
 *   3. a reload, so nginx re-reads it (web-services.ts) — or a start, when the
 *      service is stopped or failed and the written site passes `nginx -t`.
 *
 * `syncNginxSite()` does the first and is called from
 * {@link applyCertificateToServices} — after an issuance, a renewal and the
 * explicit Admin → SSL *Apply to services* button — and from certificate
 * removal, which puts the HTTP-only site back.
 *
 * Server-only, best effort, and never throws: a panel that may not write
 * `/etc/nginx` still has to be able to issue certificates, and the returned
 * sentence says what to paste by hand instead. The rendered config is exposed
 * for the admin page and for `scripts/verify-nginx.ts`.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { RUNTIME_ROOT } from "./streams";
import { isSafeNginxPath, safeNginxHost, safeNginxPath, safePort } from "./hostname";
import { getSetting } from "./settings";
import { resolvePanelPorts } from "./panel-ports";

export type NginxSiteHost = {
  /** The name the site answers for (`server_name`), or `_` for a bare IP. */
  domain: string;
  /** The port the Next app listens on. */
  panelPort: number;
  /** Absolute path of the combined certificate nginx should serve. */
  certPem: string;
  /** Absolute path of the private key that goes with it. */
  certKey: string;
};

/** Where the panel's own site config lives, in order of preference. */
export const SITE_DIRS = ["/etc/nginx/conf.d", "/etc/nginx/sites-available"] as const;

export function certDir(): string {
  return path.join(RUNTIME_ROOT, "certs", "letsencrypt");
}

export function certPemPath(): string {
  return path.join(certDir(), "current.pem");
}

/**
 * The private key on its own. `current.pem` is fullchain+key concatenated
 * because Icecast 2.4.4 reads *both* from one file; nginx wants them apart, so
 * acme.ts writes this second copy beside it.
 */
export function certKeyPath(): string {
  return path.join(certDir(), "current.key");
}

/**
 * Where the issued pair is published inside nginx's own tree.
 *
 * The runtime directory above is the panel's own storage: it can be relocated
 * with BASE_DIR, pruned, or mounted from elsewhere, and the installer used to
 * point `ssl_certificate` at a path under it (with a `stations` segment
 * missing, so it named a file the panel never wrote). Copying the pair into
 * `/etc/nginx/ssl/letsstreamit` instead means the web server is configured from
 * its own tree — the same place an operator looks for a certificate, and the
 * one directory a backup of `/etc` alone would still carry.
 */
export const NGINX_CERT_DIR = "/etc/nginx/ssl/letsstreamit";

/** That directory, or null when nginx is not installed on this host. */
export function nginxCertDir(): string | null {
  try {
    return fs.statSync("/etc/nginx").isDirectory() ? NGINX_CERT_DIR : null;
  } catch {
    return null;
  }
}

/** The published chain, or null when nginx is not installed on this host. */
export function nginxCertPemPath(): string | null {
  return nginxCertDir() ? path.join(NGINX_CERT_DIR, "fullchain.pem") : null;
}

/** The published key, or null when nginx is not installed on this host. */
export function nginxCertKeyPath(): string | null {
  return nginxCertDir() ? path.join(NGINX_CERT_DIR, "privkey.pem") : null;
}

/**
 * The pair nginx should be pointed at, and where it came from: the published
 * copies when they are on disk, the runtime pair otherwise.
 *
 * A pure read — it decides nothing and writes nothing, so the site config can be
 * rendered and asserted in a test (scripts/verify-nginx.ts).
 */
export function certTargets(): { pem: string; key: string; source: "nginx" | "runtime" } {
  const pem = nginxCertPemPath();
  const key = nginxCertKeyPath();
  if (pem && key && fs.existsSync(pem) && fs.existsSync(key)) return { pem, key, source: "nginx" };
  return { pem: certPemPath(), key: certKeyPath(), source: "runtime" };
}

/**
 * Copy the active certificate into nginx's directory, so the web server is
 * configured from its own tree rather than from the panel's runtime storage.
 *
 * Never throws: publishing is best effort, and a host where `/etc/nginx` cannot
 * be written still has a certificate the operator can point nginx at by hand —
 * which is what the returned sentence says.
 */
export function publishCertificateToNginx(): { ok: boolean; detail: string; paths: string[] } {
  const dir = nginxCertDir();
  if (!dir) {
    return {
      ok: false,
      detail: "No /etc/nginx on this host, so the certificate was not published into a web server's own tree.",
      paths: [],
    };
  }

  const sourcePem = certPemPath();
  const sourceKey = certKeyPath();
  if (!fs.existsSync(sourcePem) || !fs.existsSync(sourceKey)) {
    return {
      ok: false,
      detail: `No certificate at ${sourcePem} yet, so there is nothing to publish into ${dir}.`,
      paths: [],
    };
  }

  const pem = path.join(dir, "fullchain.pem");
  const key = path.join(dir, "privkey.pem");
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(sourcePem, pem);
    fs.chmodSync(pem, 0o644);
    fs.copyFileSync(sourceKey, key);
    // 0640 + nginx's group, not 0644: the workers read this file on a reload,
    // and nothing else on the host has any business reading it.
    fs.chmodSync(key, 0o640);
    const note = allowNginxToReadKey(key);
    return {
      ok: true,
      detail: `published the certificate to ${dir} (fullchain.pem + privkey.pem)${note}`,
      paths: [pem, key],
    };
  } catch (err) {
    return {
      ok: false,
      detail:
        `Could not write ${dir} (${(err as Error).message}). The certificate itself is installed — point ` +
        `ssl_certificate at ${sourcePem} and ssl_certificate_key at ${sourceKey} instead.`,
      paths: [],
    };
  }
}

/** The domain to serve: the configured one, else the certificate's own name. */
export async function siteDomain(): Promise<string> {
  const configured = (await getSetting("domain_name")).trim();
  if (configured) return configured;
  const meta = certMeta();
  return meta?.domain ?? "_";
}

export function panelPort(): number {
  const fromEnv = Number(process.env.PORT);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 3000;
}

/** The active certificate's metadata, read directly (no acme.ts import — that
 *  module already imports web-services, and a cycle would be the price). */
export function certMeta(): { domain?: string; identifiers?: string[]; notAfter?: string } | null {
  try {
    const raw = fs.readFileSync(path.join(certDir(), "current.json"), "utf8");
    const parsed = JSON.parse(raw) as { domain?: string; identifiers?: string[]; notAfter?: string };
    return parsed;
  } catch {
    return null;
  }
}

/** True when an unexpired certificate plus its key are on disk right now. */
export function certificateUsable(now = Date.now()): boolean {
  const meta = certMeta();
  if (!meta?.notAfter || Date.parse(meta.notAfter) <= now) return false;
  return fs.existsSync(certPemPath()) && fs.existsSync(certKeyPath());
}

/**
 * The site config, as a string.
 *
 * Kept as a pure function of its inputs so the shape can be asserted in a test
 * rather than only reasoned about — `scripts/verify-nginx.ts` renders it with
 * and without a certificate and checks the paths and the redirect.
 */
export function renderNginxSite(host: NginxSiteHost & { tls: boolean }): string {
  // Every value below lands in an nginx directive. Validate each one so a
  // hostile or mistyped setting cannot add a newline, semicolon or directive.
  const domain = safeNginxHost(host.domain);
  const panelPort = safePort(host.panelPort);
  const certPem = safeNginxPath(host.certPem, "/etc/nginx/ssl/letsstreamit/fullchain.pem");
  const certKey = safeNginxPath(host.certKey, "/etc/nginx/ssl/letsstreamit/privkey.pem");
  const proxy = [
    `        proxy_pass http://127.0.0.1:${panelPort};`,
    `        proxy_http_version 1.1;`,
    `        proxy_set_header Host $host;`,
    `        proxy_set_header X-Real-IP $remote_addr;`,
    `        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`,
    `        proxy_set_header X-Forwarded-Proto $scheme;`,
    `        proxy_set_header X-Forwarded-Host $host;`,
    `        proxy_set_header Upgrade $http_upgrade;`,
    `        proxy_set_header Connection $connection_upgrade;`,
    `        proxy_buffering off;`,
    `        client_max_body_size 1100m;`,
    `        proxy_read_timeout 300s;`,
    `        proxy_send_timeout 300s;`,
  ].join("\n");

  const header = [
    "# LetsStreamIt reverse proxy — generated by the panel (Admin → SSL).",
    "# Re-written on every issuance; edit it in Admin → Server settings → SSL, not here.",
    "map $http_upgrade $connection_upgrade {",
    "    default upgrade;",
    "    ''      close;",
    "}",
    "",
  ].join("\n");

  // Port 80 always stays up: Let's Encrypt's http-01 challenge, and any legacy
  // client, arrive there. With a certificate the rest is sent to https; the
  // challenge path is proxied rather than redirected because the app serves it.
  const port80 = [
    "server {",
    "    listen 80;",
    "    listen [::]:80;",
    `    server_name ${domain};`,
    "",
    "    location /.well-known/acme-challenge/ {",
    "        proxy_pass " + `http://127.0.0.1:${panelPort};`,
    "        proxy_set_header Host $host;",
    "    }",
    "",
  ];

  if (!host.tls) {
    port80.push("    location / {");
    port80.push(proxy);
    port80.push("    }");
    port80.push("}");
    return `${header}${port80.join("\n")}\n`;
  }

  port80.push("    location / {");
  port80.push("        return 301 https://$host$request_uri;");
  port80.push("    }");
  port80.push("}");

  const port443 = [
    "server {",
    // HTTP/2 belongs on the listen line: the separate `http2 on;` directive
    // only exists in nginx 1.25.1 and newer, while older nginx (1.18 on Ubuntu
    // 20.04, for example) refuses it with `unknown directive "http2"` and the
    // service fails to start. The listen parameter works on both.
    "    listen 443 ssl http2;",
    "    listen [::]:443 ssl http2;",
    `    server_name ${domain};`,
    "",
    `    ssl_certificate     ${certPem};`,
    `    ssl_certificate_key ${certKey};`, 
    "    ssl_protocols TLSv1.2 TLSv1.3;",
    "    ssl_prefer_server_ciphers off;",
    "    ssl_session_cache shared:SSL:10m;",
    "    ssl_session_timeout 1d;",
    "",
    "    location / {",
    proxy,
    "    }",
    "}",
  ];

  return `${header}${port80.join("\n")}\n\n${port443.join("\n")}\n`;
}

/** Where the site config should be written, or null when nginx is not here. */
export function nginxSiteDir(): string | null {
  for (const dir of SITE_DIRS) {
    try {
      if (fs.statSync(/* turbopackIgnore: true */ dir).isDirectory()) return dir;
    } catch {
      /* not this layout */
    }
  }
  return null;
}

export function nginxSitePath(): string | null {
  const dir = nginxSiteDir();
  return dir ? path.join(dir, "letsstreamit.conf") : null;
}

function run(bin: string, args: string[], timeoutMs = 10_000): { ok: boolean; out: string } {
  try {
    const out = execFileSync(bin, args, { timeout: timeoutMs, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, out: String(out).trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
    return { ok: false, out: out || e.message || `${bin} ${args.join(" ")} failed` };
  }
}

/**
 * Let nginx's worker processes read the private key.
 *
 * nginx's master (root) loads the certificate, but on a reload the workers read
 * the files themselves, and acme.ts writes the key `0600` for the panel's own
 * user. `0640` plus nginx's group is the smallest change that works; a host
 * without that group is left alone rather than made world-readable.
 */
function allowNginxToReadKey(keyPath: string): string {
  for (const group of ["www-data", "nginx"]) {
    const probe = run("id", ["-gn", group], 3000);
    if (!probe.ok) continue;
    const gid = run("id", ["-g", group], 3000);
    if (!gid.ok) continue;
    run("chgrp", [String(Number(gid.out)), keyPath], 5000);
    run("chmod", ["640", keyPath], 5000);
    return ` (readable by the ${group} group)`;
  }
  return "";
}

export type NginxSyncStep = { service: string; ok: boolean; detail: string };

/**
 * True when the *panel itself* is the thing answering on the two ports a browser
 * reaches — 80 and 443 — which is the case for the `80, 443 and 3000` ports choice
 * (src/lib/panel-ports.ts).
 *
 * Read from the saved choice rather than from the live listeners on purpose: this
 * decides whether writing an nginx site is sensible at all, and a site written
 * while the panel holds those ports is a config whose `listen` lines could never
 * be bound (nginx would fail to start, or take the ports from the panel).
 */
async function panelOwnsWebPorts(): Promise<boolean> {
  try {
    const resolved = resolvePanelPorts({ choice: await getSetting("panel_ports"), internalPort: panelPort() });
    return [80, 443].every((port) => resolved.desired.includes(port));
  } catch {
    return false;
  }
}

/**
 * True when `systemctl is-active` names a state that means nginx is not serving:
 * stopped (`inactive`), failed after a bad config, or shutting down. `unknown`
 * (no such unit) and empty output are not stopped services and are left alone.
 */
export function nginxNeedsStart(activeState: string): boolean {
  return activeState === "inactive" || activeState === "failed" || activeState === "deactivating";
}

/**
 * Start nginx when it is installed, the newly written site passed `nginx -t`,
 * and the service is stopped or failed. Best effort: a host without systemd is
 * left alone, and a start failure is returned as a sentence instead of thrown.
 */
function startNginxIfStopped(): { ok: boolean; detail: string } {
  if (!fs.existsSync("/run/systemd/system")) return { ok: true, detail: "" };
  const probe = run("systemctl", ["is-active", "nginx"], 4000);
  const state = probe.out.split("\n")[0]?.trim() ?? "";
  if (!nginxNeedsStart(state)) return { ok: true, detail: "" };
  const started = run("systemctl", ["start", "nginx"], 20_000);
  if (started.ok) {
    console.log(`[nginx] started nginx (it was ${state}) after the site config passed nginx -t.`);
    return { ok: true, detail: " nginx was not running, so the panel started it." };
  }
  return {
    ok: false,
    detail: `nginx was not running and could not be started: ${started.out.split("\n").slice(-3).join(" ").slice(0, 300)}`,
  };
}

/**
 * Write (or refresh) the panel's nginx site so it serves the current
 * certificate, and report what happened as a sentence.
 *
 * Never throws. A read-only `/etc/nginx` is reported with the path the operator
 * can write by hand instead of failing the certificate flow. Nothing is written
 * when the panel is the thing holding 80 and 443 — see {@link panelOwnsWebPorts}.
 * After `nginx -t` accepts the written site, a stopped or failed nginx service
 * is started so the domain comes back without a manual systemctl restart.
 */
export async function syncNginxSite(input?: { domain?: string; panelPort?: number }): Promise<NginxSyncStep> {
  const file = nginxSitePath();
  if (!file) {
    return {
      service: "nginx site",
      ok: true,
      detail: "No /etc/nginx/conf.d or sites-available on this host — nginx is not managing the site here.",
    };
  }
  if (await panelOwnsWebPorts()) {
    return {
      service: "nginx site",
      ok: true,
      detail:
        "The panel answers on 80 and 443 itself, so nginx was left alone — a site naming those ports could not be bound while the panel holds them, and the panel's own HTTPS listener already serves the certificate.",
    };
  }

  const tls = certificateUsable();
  // The site is for the operator's own domain (or the name on the active
  // certificate) unless the caller names one. It used to fall back to `_`,
  // which only matches nginx's default server: the written site was valid, but
  // requests for radio.example.com fell through to the stock "Welcome to
  // nginx!" page. That is what the Admin → SSL *Apply* button did — it calls
  // this with no domain — and what a certificate removal did as well.
  let domain = input?.domain?.trim() ?? "";
  if (!domain) {
    try {
      domain = await siteDomain();
    } catch {
      domain = certMeta()?.domain ?? "_";
    }
  }
  if (!domain) domain = "_";
  const port = input?.panelPort ?? panelPort();
  // Publish before writing the site: the config below names the copy inside
  // nginx's own tree, so it has to exist first (and a failure here is reported
  // rather than silently leaving the site pointing at a missing file).
  const published = tls ? publishCertificateToNginx() : null;
  if (published && !published.ok) console.warn(`[nginx] ${published.detail}`);
  const target = certTargets();
  if (tls && (!isSafeNginxPath(target.pem) || !isSafeNginxPath(target.key))) {
    return {
      service: "nginx site",
      ok: false,
      detail:
        `Could not write ${file}: the certificate path contains characters nginx cannot take safely. ` +
        `Move the panel data directory to a path with only letters, numbers, dots, dashes, underscores and slashes.`,
    };
  }
  const body = renderNginxSite({
    domain,
    panelPort: port,
    certPem: target.pem,
    certKey: target.key,
    tls,
  });

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, { mode: 0o644 });
    try {
      fs.chmodSync(file, 0o644);
    } catch {
      /* a filesystem without POSIX modes */
    }
  } catch (err) {
    return {
      service: "nginx site",
      ok: false,
      detail:
        `Could not write ${file} (${(err as Error).message}). The certificate itself is installed — ` +
        `write the site config shown in Admin → SSL to ${file} by hand, then reload nginx.`,
    };
  }

  let note = "";
  if (tls) note = allowNginxToReadKey(target.key);

  // Debian-style layouts need the enabled symlink as well as the file.
  if (nginxSiteDir() === "/etc/nginx/sites-available") {
    try {
      fs.symlinkSync(file, "/etc/nginx/sites-enabled/letsstreamit.conf");
    } catch {
      /* already linked, or sites-enabled does not exist */
    }
  }

  const test = run("nginx", ["-t"], 15_000);
  if (!test.ok) {
    return {
      service: "nginx site",
      ok: false,
      detail: `Wrote ${file}, but \`nginx -t\` refused it — nginx was not reloaded: ${test.out.split("\n").slice(-3).join(" ").slice(0, 300)}`,
    };
  }

  const start = startNginxIfStopped();
  if (!start.ok) {
    return {
      service: "nginx site",
      ok: false,
      detail: `Wrote ${file} and \`nginx -t\` accepted it, but ${start.detail}`,
    };
  }

  return {
    service: "nginx site",
    ok: true,
    detail:
      (tls
        ? `${file} now serves https://${safeNginxHost(domain)} with the certificate at ${target.pem}${note}.`
        : `${file} written for http://${safeNginxHost(domain)} — it will name the certificate on the next issuance.`) + start.detail,
  };
}
