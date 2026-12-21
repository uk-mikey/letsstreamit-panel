/**
 * Minimal in-process FTP server (RFC 959 + RFC 4217 subset) for music uploads.
 *
 * - Login uses the panel's own accounts (email + password, bcrypt check).
 * - Root "/" lists the caller's stations; each station folder maps to its
 *   AutoDJ media directory on disk, so files dropped in via FileZilla show up
 *   in the dashboard media library and get played by AutoDJ.
 * - Passive mode (PASV/EPSV) over a configurable port range, protected with
 *   TLS (PROT P) when the control channel is.
 *
 * This is an upload box's side door, so everything about reach is an opt-in
 * rather than a default a fresh install gets for free:
 *
 *   ftp_enabled (setting)  admin toggle — off by default
 *   FTP_BIND               listen address — all interfaces by default; set
 *                          127.0.0.1 to keep it on the server itself
 *   FTP_ALLOW_PLAINTEXT    accept USER/PASS without AUTH TLS — off by default,
 *                          because FTP otherwise sends the account password
 *                          over the wire in the clear
 *   FTP_PASV_HOST          public IP advertised in PASV replies; falls back to
 *                          the public_ip setting, then the server's own address
 *
 * Failed logins are counted per address and locked out with a growing delay,
 * and a single address may only hold a handful of connections at once, so the
 * password cannot be guessed at line rate.
 *
 * Started from instrumentation.ts; admin can toggle it in Server settings.
 */
import net from "node:net";
import tls from "node:tls";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles, stations, users } from "./schema";
import { ensureTlsCerts, mediaDir } from "./streams";
import { getSetting } from "./settings";
import { serverAddress } from "./server-address";
import { slugify } from "./slug";
import {
  AUDIO_EXTENSION_SET,
  MAX_UPLOAD_BYTES,
  SNIFF_BYTES,
  checkAudioContent,
  formatBytes,
  mediaWriteCeiling,
} from "./media-guard";

type FtpUser = { id: string; email: string; admin: boolean };

type Session = {
  sock: net.Socket;
  pendingUser: string | null;
  user: FtpUser | null;
  cwd: string[]; // virtual segments; [0] = station folder
  renameFrom: string | null;
  restOffset: number;
  dataType: "a" | "i";
  dataServer: net.Server | null;
  dataConn: Promise<net.Socket> | null;
  dataPort: number;
  peerHost: string;
  buffer: string;
  chain: Promise<void>;
  closing: boolean;
  /** Control channel has been upgraded with AUTH TLS. */
  secure: boolean;
  /** PROT P — data connections are wrapped in TLS as well. */
  dataProtected: boolean;
};

type StationFolder = {
  key: string;
  stationId: string;
  name: string;
  /** The station's own disk allocation in MB; null = the server-wide quota. */
  diskQuotaMb: number | null;
};

type FtpGlobal = { server?: net.Server; port?: number; running?: boolean; host?: string };
const g = globalThis as unknown as { __lsiFtp?: FtpGlobal };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A real bcrypt hash of a throwaway string — see the PASS handler. */
const DUMMY_HASH = "$2b$12$T0RMP.HeTA.5U/XNkcdo2uZv.Y41rujnh1GoNK7u90ziYVheO/NHK";

/* ---------------------------------------------------------------------------
 * Hardening: listen address, TLS requirement, brute-force lockout
 * ------------------------------------------------------------------------ */

/**
 * Where the control and passive listeners bind. All interfaces by default so a
 * station owner on another machine can reach the upload box; `FTP_BIND` pins it
 * to one address, and `FTP_BIND=127.0.0.1` keeps it on the server itself.
 */
function bindHost(): string {
  return (process.env.FTP_BIND || "").trim() || "0.0.0.0";
}

/** An address as a session compares it: IPv4-mapped IPv6 (`::ffff:1.2.3.4`) is IPv4. */
function normalizeIp(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/^::ffff:/i, "");
}

/** Whether `text` is a dotted-quad IPv4 literal — the only form a 227 reply carries. */
function isIPv4(text: string): boolean {
  const parts = text.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/**
 * The address a PASV reply can name: the configured public address, else the
 * interface the client reached. A 227 reply carries four decimal octets, so a
 * hostname, `0.0.0.0` or an IPv6 address cannot be advertised at all, and a
 * remote client must never be pointed at its own loopback. Null means no
 * usable address: the caller then tells the client to use EPSV rather than
 * handing it a connection to itself.
 *
 * Exported for scripts/verify-ftp.ts: the PASV command sits behind the login
 * gate, which needs a database, so the rule is checked where it lives.
 */
export function pasvListingHost(candidates: (string | null | undefined)[], peerHost: string): string | null {
  const remote = !isLoopback(peerHost);
  for (const candidate of candidates) {
    const host = normalizeIp(candidate);
    if (!isIPv4(host) || host === "0.0.0.0") continue;
    if (remote && isLoopback(host)) continue;
    return host;
  }
  return null;
}

/** Plain FTP leaks the account password, so it has to be asked for. */
function plaintextAllowed(): boolean {
  return /^(1|true|yes)$/i.test((process.env.FTP_ALLOW_PLAINTEXT || "").trim());
}

type Attempts = { fails: number; lockedUntil: number; lastAt: number };
type FtpGuard = { byIp: Map<string, Attempts>; open: Map<string, number> };
const gg = globalThis as unknown as { __lsiFtpGuard?: FtpGuard };

function guard(): FtpGuard {
  if (!gg.__lsiFtpGuard) gg.__lsiFtpGuard = { byIp: new Map(), open: new Map() };
  return gg.__lsiFtpGuard;
}

const MAX_FAILS = 5; // failures before a lockout starts
const BASE_LOCK_MS = 30_000; // first lockout, doubling from there
const MAX_LOCK_MS = 15 * 60_000; // ceiling
const FAIL_WINDOW_MS = 15 * 60_000; // quiet for this long and the count resets
const MAX_OPEN_PER_IP = 10; // simultaneous connections from one address

/** Seconds a locked-out address must wait; 0 when it may try again. */
function lockoutSeconds(ip: string): number {
  const a = guard().byIp.get(ip);
  if (!a) return 0;
  const left = a.lockedUntil - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

/** Record a failed login; returns the lockout it triggered, in seconds (0 = none). */
function noteFailure(ip: string): number {
  const state = guard();
  const now = Date.now();
  const prev = state.byIp.get(ip);
  // A quiet address (or a first sighting) starts from zero, but a lockout that
  // is still running is not cleared by the window expiring.
  const a: Attempts =
    !prev || now - prev.lastAt > FAIL_WINDOW_MS
      ? { fails: 0, lockedUntil: prev && prev.lockedUntil > now ? prev.lockedUntil : 0, lastAt: now }
      : prev;
  a.fails += 1;
  a.lastAt = now;
  if (a.fails < MAX_FAILS) {
    a.lockedUntil = 0;
  } else {
    a.lockedUntil = now + Math.min(BASE_LOCK_MS * 2 ** (a.fails - MAX_FAILS), MAX_LOCK_MS);
  }
  state.byIp.set(ip, a);
  // Bounded memory even under a spray of source addresses.
  if (state.byIp.size > 5000) {
    for (const [key, value] of state.byIp) {
      if (now - value.lastAt > FAIL_WINDOW_MS) state.byIp.delete(key);
    }
  }
  return a.lockedUntil > now ? Math.ceil((a.lockedUntil - now) / 1000) : 0;
}

/** A good password clears the record for that address. */
function noteSuccess(ip: string): void {
  guard().byIp.delete(ip);
}

/** Admission control for connections held open by one address. */
function countOpen(ip: string, delta: number): number {
  const state = guard();
  const next = Math.max(0, (state.open.get(ip) ?? 0) + delta);
  if (next === 0) state.open.delete(ip);
  else state.open.set(ip, next);
  return next;
}

let ftpTlsContext: tls.SecureContext | null = null;

/**
 * Split the combined certificate+key PEM that `ensureTlsCerts()` hands out
 * (fullchain followed by the private key) into the two separate strings
 * `tls.createSecureContext()` expects. Node's key decoder rejects a PEM that
 * also carries certificate blocks ("DECODER routines::unsupported"), so the
 * combined file cannot be passed as `key` — doing that made every AUTH TLS
 * answer 431 and left FTPS clients without a usable session. Exported for
 * scripts/verify-ftp.ts.
 */
export function splitCombinedPem(pem: string): { cert: string; key: string } | null {
  const keyAt = pem.search(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/);
  if (keyAt < 0) return null;
  const cert = pem.slice(0, keyAt).trim();
  const key = pem.slice(keyAt).trim();
  if (!/-----BEGIN CERTIFICATE-----/.test(cert)) return null;
  if (!/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(key)) return null;
  return { cert, key };
}

/**
 * Server credential for AUTH TLS, reusing the certificate pair the panel
already keeps for its Icecast HTTPS listener. `certs.pem` is the combined
cert+key file, so the chain and the key are read out of it separately.
 */
function ftpSecureContext(): tls.SecureContext | null {
  if (ftpTlsContext) return ftpTlsContext;
  try {
    const certs = ensureTlsCerts();
    if (!certs) return null;
    const pem = fs.readFileSync(certs.pem, "utf8");
    const pair =
      splitCombinedPem(pem) ??
      (certs.cert !== certs.key
        ? { cert: fs.readFileSync(certs.cert, "utf8"), key: fs.readFileSync(certs.key, "utf8") }
        : null);
    if (!pair) throw new Error(`no certificate and private key in ${certs.pem}`);
    ftpTlsContext = tls.createSecureContext(pair);
    return ftpTlsContext;
  } catch (err) {
    console.error("[ftp] TLS context unavailable:", (err as Error).message);
    return null;
  }
}

function reply(sock: net.Socket, code: number, msg: string): void {
  if (sock.destroyed) return;
  sock.write(`${code} ${msg}\r\n`);
}

function replyMulti(sock: net.Socket, code: number, lines: string[]): void {
  if (sock.destroyed) return;
  const body = lines.map((l) => `${code}-${l}\r\n`).join("");
  sock.write(`${body}${code} End\r\n`);
}

/** Station folders visible to this user. */
async function foldersFor(user: FtpUser): Promise<StationFolder[]> {
  const shape = {
    id: stations.id,
    name: stations.name,
    slug: stations.slug,
    // FTP is the cheapest way to fill a station's allocation, so the guard needs
    // the number that belongs to this station rather than the server default.
    diskQuotaMb: stations.diskQuotaMb,
  };
  const rows = user.admin
    ? await db().select(shape).from(stations)
    : await db().select(shape).from(stations).where(eq(stations.userId, user.id));
  const used = new Set<string>();
  return rows.map((r) => {
    let key = slugify(r.slug || r.name);
    if (used.has(key)) key = `${key}-${r.id.slice(0, 6)}`;
    used.add(key);
    return { key, stationId: r.id, name: r.name, diskQuotaMb: r.diskQuotaMb };
  });
}

/**
 * Resolve a virtual path to a real filesystem path.
 * Returns null when the path escapes the station media directory or the
 * first segment is not one of the caller's station folders.
 */
function resolvePath(
  folders: StationFolder[],
  cwd: string[],
  arg: string
): { dir: string; abs: string; stationId: string | null } | null {
  const parts = arg.startsWith("/")
    ? arg.split("/").filter(Boolean)
    : [...cwd, ...arg.split("/").filter(Boolean)];
  const stack: string[] = [];
  for (const p of parts) {
    if (p === ".") continue;
    if (p === "..") {
      stack.pop();
      continue;
    }
    stack.push(p);
  }
  if (stack.length === 0) return { dir: "/", abs: "/", stationId: null };

  const folder = folders.find((f) => f.key === stack[0]);
  if (!folder) return null;
  const base = mediaDir(folder.stationId);
  const rest = stack.slice(1).join(path.sep);
  const abs = path.resolve(base, rest);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null; // containment
  return { dir: `/${stack.join("/")}`, abs, stationId: folder.stationId };
}

function listLine(name: string, stat: fs.Stats): string {
  const perms = stat.isDirectory() ? "drwxr-xr-x" : "-rw-r--r--";
  const size = stat.isDirectory() ? 4096 : stat.size;
  const d = new Date(stat.mtime);
  const stamp = `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, " ")} ${String(
    d.getHours()
  ).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${perms} 1 owner group ${size} ${stamp} ${name}\r\n`;
}

/**
 * Try to open a passive listener somewhere in [min, max]. It binds the same
 * address as the control listener, so a loopback-only panel never leaves data
 * ports open to the network.
 */
async function openPassive(s: Session, min: number, max: number): Promise<number | null> {
  const host = bindHost();
  for (let port = min; port <= max; port++) {
    const server = net.createServer();
    const ok = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, host, () => resolve(true));
    });
    if (!ok) {
      try {
        server.close();
      } catch {
        /* ignore */
      }
      continue;
    }
    const connPromise = new Promise<net.Socket>((res, rej) => {
      const t = setTimeout(() => {
        server.removeListener("connection", accept);
        rej(new Error("data connect timeout"));
      }, 30_000);
      const accept = (sock: net.Socket) => {
        // Only the client that opened the control connection may use its
        // passive port. The port answers anyone who reaches it, so accepting
        // the first connection would let a third party receive the download or
        // supply the bytes for an upload.
        if (normalizeIp(sock.remoteAddress) !== s.peerHost) {
          sock.destroy();
          return;
        }
        clearTimeout(t);
        server.removeListener("connection", accept);
        sock.setTimeout(60_000);
        // PROT P: the file itself is protected, not just the password.
        if (s.dataProtected) {
          const ctx = ftpSecureContext();
          if (!ctx) {
            sock.destroy();
            rej(new Error("TLS unavailable for data channel"));
            return;
          }
          try {
            res(new tls.TLSSocket(sock, { isServer: true, secureContext: ctx }));
          } catch (err) {
            sock.destroy();
            rej(err as Error);
          }
          return;
        }
        res(sock);
      };
      server.on("connection", accept);
      server.once("error", (e) => {
        clearTimeout(t);
        server.removeListener("connection", accept);
        rej(e);
      });
    });
    connPromise.catch(() => {}); // pre-attach to avoid unhandled rejection
    server.once("close", () => {
      if (s.dataServer === server) {
        s.dataServer = null;
        s.dataConn = null;
      }
    });
    s.dataServer = server;
    s.dataConn = connPromise;
    s.dataPort = port;
    return port;
  }
  return null;
}

function closePassive(s: Session): void {
  try {
    s.dataServer?.close();
  } catch {
    /* ignore */
  }
  s.dataServer = null;
  s.dataConn = null;
}

async function withDataSocket(s: Session, timeoutMs = 20_000): Promise<net.Socket | null> {
  if (!s.dataConn) return null;
  return Promise.race([
    s.dataConn,
    new Promise<null>((res) => setTimeout(() => res(null), timeoutMs)),
  ]);
}

async function registerUpload(stationId: string, abs: string): Promise<void> {
  try {
    const ext = path.extname(abs).toLowerCase();
    if (!AUDIO_EXTENSION_SET.has(ext)) return;
    const exists = await db()
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .where(eq(mediaFiles.path, abs))
      .limit(1);
    if (exists[0]) return;
    let title: string | null = path.basename(abs, ext);
    let artist: string | null = null;
    let duration: number | null = null;
    try {
      const mm = await import("music-metadata");
      const meta = await mm.parseFile(abs, { duration: true });
      title = meta.common.title || title;
      artist = meta.common.artist ?? null;
      duration = meta.format.duration ? Math.round(meta.format.duration) : null;
    } catch {
      /* metadata optional */
    }
    await db()
      .insert(mediaFiles)
      .values({ stationId, path: abs, title, artist, duration, sizeBytes: null });
  } catch (err) {
    console.error("[ftp] register upload failed:", (err as Error).message);
  }
}

async function handleCommand(s: Session, rawLine: string): Promise<void> {
  const line = rawLine.replace(/\r/g, "");
  const space = line.indexOf(" ");
  const cmd = (space === -1 ? line : line.slice(0, space)).toUpperCase();
  const arg = space === -1 ? "" : line.slice(space + 1).trim();

  if (s.closing) return;

  // Auth gate: only these commands are allowed before login. PBSZ/PROT belong
  // here too — FTPS clients send them with the handshake, before USER.
  if (
    !s.user &&
    !["USER", "PASS", "QUIT", "FEAT", "SYST", "NOOP", "OPTS", "AUTH", "PBSZ", "PROT"].includes(cmd)
  ) {
    reply(s.sock, 530, "Please log in with USER and PASS.");
    return;
  }

  switch (cmd) {
    case "USER": {
      s.pendingUser = arg;
      reply(s.sock, 331, `Password required for ${arg || "?"}`);
      return;
    }
    case "PASS": {
      if (!s.pendingUser) {
        reply(s.sock, 503, "Login with USER first.");
        return;
      }
      // The panel password never crosses a cleartext channel by default.
      if (!s.secure && !plaintextAllowed()) {
        reply(
          s.sock,
          534,
          "Password refused over plain FTP. Connect with explicit FTPS (AUTH TLS), or set FTP_ALLOW_PLAINTEXT=1 on a trusted network."
        );
        return;
      }
      const wait = lockoutSeconds(s.peerHost);
      if (wait > 0) {
        reply(s.sock, 421, `Too many failed logins from this address. Try again in ${wait}s.`);
        return;
      }
      try {
        const rows = await db()
          .select()
          .from(users)
          .where(eq(users.email, s.pendingUser.toLowerCase()))
          .limit(1);
        const u = rows[0];
        // One bcrypt comparison either way, so a wrong password and an account
        // that does not exist cost the same and cannot be told apart by timing.
        const known = !!u && !u.suspended;
        const ok = await bcrypt.compare(arg, u && !u.suspended ? u.passwordHash : DUMMY_HASH);
        if (!known || !ok) {
          const lockedFor = noteFailure(s.peerHost);
          console.warn(
            `[ftp] failed login for ${s.pendingUser} from ${s.peerHost}${lockedFor > 0 ? ` — locked ${lockedFor}s` : ""}`
          );
          await new Promise((r) => setTimeout(r, 250));
          reply(s.sock, 530, lockedFor > 0 ? `Login incorrect. Locked for ${lockedFor}s.` : "Login incorrect.");
          return;
        }
        noteSuccess(s.peerHost);
        s.user = { id: u.id, email: u.email, admin: u.role === "admin" };
        s.cwd = [];
        reply(s.sock, 230, `User ${u.email} logged in.`);
      } catch (err) {
        console.error("[ftp] login failed:", (err as Error).message);
        reply(s.sock, 421, "Service unavailable.");
      }
      return;
    }
    case "SYST":
      reply(s.sock, 215, "UNIX Type: L8");
      return;
    case "FEAT":
      replyMulti(s.sock, 211, [
        "Features:",
        "UTF8",
        "AUTH TLS",
        "PBSZ",
        "PROT",
        "EPSV",
        "REST STREAM",
        "SIZE",
        "MDTM",
        "TVFS",
      ]);
      return;
    case "OPTS":
      reply(s.sock, 200, "OK");
      return;
    case "AUTH": {
      const mech = arg.toUpperCase();
      if (mech !== "TLS" && mech !== "SSL") {
        reply(s.sock, 504, "Only AUTH TLS is supported.");
        return;
      }
      if (s.secure) {
        reply(s.sock, 503, "Already using TLS.");
        return;
      }
      const ctx = ftpSecureContext();
      if (!ctx) {
        reply(s.sock, 431, "TLS is not available on this server.");
        return;
      }
      upgradeControlToTls(s, ctx);
      return;
    }
    case "PBSZ": {
      // RFC 4217: the buffer size is meaningless here, but the command must be
      // answered before the client will send PROT.
      reply(s.sock, 200, "PBSZ=0");
      return;
    }
    case "PROT": {
      const level = arg.toUpperCase();
      if (level === "P") {
        s.dataProtected = true;
        reply(s.sock, 200, "Protection level set to Private.");
        return;
      }
      if (level === "C" && plaintextAllowed()) {
        s.dataProtected = false;
        reply(s.sock, 200, "Protection level set to Clear.");
        return;
      }
      reply(s.sock, 534, "Data channel must be protected — send PROT P.");
      return;
    }
    case "NOOP":
      reply(s.sock, 200, "OK");
      return;
    case "QUIT": {
      reply(s.sock, 221, "Goodbye.");
      s.closing = true;
      closePassive(s);
      s.sock.end();
      return;
    }
    case "PWD":
    case "XPWD": {
      reply(s.sock, 257, `"/${s.cwd.join("/")}" is the current directory.`);
      return;
    }
    case "TYPE":
      s.dataType = arg.toUpperCase().startsWith("A") ? "a" : "i";
      reply(s.sock, 200, `Type set to ${arg.toUpperCase()}`);
      return;
    case "STRU":
    case "MODE":
      reply(s.sock, 200, "OK");
      return;
    case "CWD": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target) return reply(s.sock, 550, "No such directory.");
      if (target.stationId === null) {
        s.cwd = [];
        return reply(s.sock, 250, "Directory changed.");
      }
      try {
        if (!fs.existsSync(target.abs) || !fs.statSync(target.abs).isDirectory()) {
          return reply(s.sock, 550, "No such directory.");
        }
      } catch {
        return reply(s.sock, 550, "No such directory.");
      }
      s.cwd = target.dir.replace(/^\//, "").split("/").filter(Boolean);
      reply(s.sock, 250, "Directory changed.");
      return;
    }
    case "CDUP": {
      s.cwd.pop();
      reply(s.sock, 250, "Directory changed.");
      return;
    }
    case "PASV": {
      // A PASV reply must name *this server*: the configured public address,
      // then the interface the client reached. Resolved before the port opens,
      // so a refusal cannot leave a listener behind.
      const host = pasvListingHost(
        [process.env.FTP_PASV_HOST, await getSetting("public_ip"), s.sock.localAddress],
        s.peerHost
      );
      if (!host) {
        return reply(s.sock, 425, "No IPv4 address to advertise for passive mode — use EPSV.");
      }
      const min = Number(await getSetting("ftp_passive_min")) || 21100;
      const max = Number(await getSetting("ftp_passive_max")) || 21110;
      const port = await openPassive(s, min, max);
      if (!port) return reply(s.sock, 425, "Cannot open passive connection.");
      reply(
        s.sock,
        227,
        `Entering Passive Mode (${host.split(".").join(",")},${Math.floor(port / 256)},${port % 256})`
      );
      return;
    }
    case "EPSV": {
      const min = Number(await getSetting("ftp_passive_min")) || 21100;
      const max = Number(await getSetting("ftp_passive_max")) || 21110;
      const port = await openPassive(s, min, max);
      if (!port) return reply(s.sock, 425, "Cannot open passive connection.");
      reply(s.sock, 229, `Entering Extended Passive Mode (|||${port}|)`);
      return;
    }
    case "LIST":
    case "NLST": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target) return reply(s.sock, 550, "No such directory.");
      if (!s.dataConn) return reply(s.sock, 425, "Use PASV first.");
      reply(s.sock, 150, "Opening data connection.");
      const data = await withDataSocket(s);
      if (!data) {
        reply(s.sock, 425, "Data connection failed.");
        closePassive(s);
        return;
      }
      try {
        let lines = "";
        if (target.stationId === null) {
          // root: list station folders only (never the host filesystem). NLST
          // means bare names, which is what scripted clients parse.
          for (const f of folders) {
            lines +=
              cmd === "NLST"
                ? `${f.key}\r\n`
                : `drwxr-xr-x 2 owner group 4096 Jan 01 00:00 ${f.key}\r\n`;
          }
        } else {
          const entries = fs.readdirSync(target.abs, { withFileTypes: true });
          for (const e of entries) {
            try {
              const st = fs.statSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ target.abs, e.name));
              lines += cmd === "NLST" ? `${e.name}\r\n` : listLine(e.name, st);
            } catch {
              /* skip vanished entry */
            }
          }
        }
        data.write(lines);
      } catch (err) {
        reply(s.sock, 550, (err as Error).message || "Cannot list directory.");
        data.destroy();
        closePassive(s);
        return;
      }
      data.end();
      closePassive(s);
      reply(s.sock, 226, "Transfer complete.");
      return;
    }
    case "SIZE": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || !fs.existsSync(target.abs)) return reply(s.sock, 550, "No such file.");
      const st = fs.statSync(target.abs);
      if (!st.isFile()) return reply(s.sock, 550, "Not a regular file.");
      reply(s.sock, 213, String(st.size));
      return;
    }
    case "MDTM": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || !fs.existsSync(target.abs)) return reply(s.sock, 550, "No such file.");
      const d = new Date(fs.statSync(target.abs).mtime);
      const ts =
        d.getUTCFullYear().toString() +
        String(d.getUTCMonth() + 1).padStart(2, "0") +
        String(d.getUTCDate()).padStart(2, "0") +
        String(d.getUTCHours()).padStart(2, "0") +
        String(d.getUTCMinutes()).padStart(2, "0") +
        String(d.getUTCSeconds()).padStart(2, "0");
      reply(s.sock, 213, ts);
      return;
    }
    case "REST": {
      const n = parseInt(arg, 10);
      s.restOffset = Number.isFinite(n) && n >= 0 ? n : 0;
      reply(s.sock, 350, `Restarting at ${s.restOffset}.`);
      return;
    }
    case "RETR": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || !fs.existsSync(target.abs) || !fs.statSync(target.abs).isFile()) {
        return reply(s.sock, 550, "No such file.");
      }
      if (!s.dataConn) return reply(s.sock, 425, "Use PASV first.");
      reply(s.sock, 150, "Opening data connection for download.");
      const data = await withDataSocket(s);
      if (!data) {
        reply(s.sock, 425, "Data connection failed.");
        closePassive(s);
        return;
      }
      const start = s.restOffset;
      s.restOffset = 0;
      const rs = fs.createReadStream(target.abs, { start });
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        rs.destroy();
        closePassive(s);
        reply(s.sock, ok ? 226 : 426, ok ? "Transfer complete." : "Transfer aborted.");
      };
      rs.on("error", () => {
        data.destroy();
        finish(false);
      });
      data.on("error", () => finish(false));
      data.on("close", () => finish(true));
      rs.pipe(data);
      return;
    }
    case "STOR":
    case "APPE": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || !target.stationId) return reply(s.sock, 550, "Cannot write here.");
      if (!s.dataConn) return reply(s.sock, 425, "Use PASV first.");

      // FTP is the cheapest way to push data at the media directory, so the
      // allowance (per-file cap, station quota, free space) is worked out before
      // the transfer opens and enforced as the bytes arrive.
      const allowDir = mediaDir(target.stationId);
      const allowance = await mediaWriteCeiling(
        allowDir,
        folders.find((f) => f.stationId === target.stationId)?.diskQuotaMb
      );
      if (allowance <= 0) {
        reply(s.sock, 552, "No room left in this station's library (quota or disk full).");
        closePassive(s);
        return;
      }

      reply(s.sock, 150, "Opening data connection for upload.");
      const data = await withDataSocket(s);
      if (!data) {
        reply(s.sock, 425, "Data connection failed.");
        closePassive(s);
        return;
      }
      const offset =
        cmd === "APPE"
          ? fs.existsSync(target.abs)
            ? fs.statSync(target.abs).size
            : 0
          : s.restOffset;
      // A resume or an append continues a file whose header was already checked.
      const resuming = cmd === "APPE" || offset > 0;
      s.restOffset = 0;
      try {
        fs.mkdirSync(path.dirname(target.abs), { recursive: true });
      } catch {
        /* ignore */
      }
      const flags = cmd === "APPE" ? "a" : offset > 0 ? "r+" : "w";
      if (flags === "r+" && !fs.existsSync(target.abs)) {
        reply(s.sock, 550, "No such file for resume.");
        data.destroy();
        closePassive(s);
        return;
      }
      let fd: number;
      try {
        fd = fs.openSync(target.abs, flags);
      } catch (err) {
        reply(s.sock, 550, `Cannot open file: ${(err as Error).message}`);
        data.destroy();
        closePassive(s);
        return;
      }
      let position: number | undefined = flags === "a" ? undefined : offset;
      let written = 0;
      let rejection: { code: number; message: string } | null = null;
      // Only a brand-new file gets sniffed: a resume or append continues bytes
      // that were accepted earlier.
      const sniff = !resuming && AUDIO_EXTENSION_SET.has(path.extname(target.abs).toLowerCase());
      let head = Buffer.alloc(0);
      const reject = (code: number, message: string) => {
        rejection = { code, message };
        try {
          data.destroy();
        } catch {
          /* ignore */
        }
      };

      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        data.on("data", (chunk: Buffer) => {
          if (rejection) return;
          if (written + chunk.length > allowance) {
            reject(
              552,
              allowance >= MAX_UPLOAD_BYTES
                ? `File exceeds the ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB limit.`
                : `Not enough room: this station's library allows ${formatBytes(allowance)} more right now.`
            );
            finish();
            return;
          }
          if (sniff && head.length < SNIFF_BYTES) {
            head = Buffer.concat([head, chunk.subarray(0, SNIFF_BYTES - head.length)]);
            if (head.length >= SNIFF_BYTES) {
              const verdict = checkAudioContent(path.basename(target.abs), head);
              if (!verdict.ok) {
                reject(550, verdict.error);
                finish();
                return;
              }
            }
          }
          try {
            if (position === undefined) fs.writeSync(fd, chunk);
            else {
              fs.writeSync(fd, chunk, 0, chunk.length, position);
              position += chunk.length;
            }
            written += chunk.length;
          } catch (err) {
            console.error("[ftp] write failed:", (err as Error).message);
          }
        });
        data.on("end", finish);
        data.on("error", finish);
        data.on("close", finish);
      });

      // A file too short to identify is not audio either.
      if (!rejection && sniff && head.length > 0) {
        const verdict = checkAudioContent(path.basename(target.abs), head);
        if (!verdict.ok) rejection = { code: 550, message: verdict.error };
      }
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }

      const refused: { code: number; message: string } | null = rejection;
      if (refused) {
        // A refused upload leaves nothing behind: no partial file, and no row
        // for the disk synchroniser to pick up later.
        try {
          fs.rmSync(target.abs, { force: true });
        } catch {
          /* ignore */
        }
        closePassive(s);
        console.warn(`[ftp] rejected upload ${path.basename(target.abs)}: ${refused.message}`);
        reply(s.sock, refused.code, refused.message);
        return;
      }

      closePassive(s);
      reply(s.sock, 226, `Transfer complete (${written} bytes).`);
      if (written > 0 && target.stationId) void registerUpload(target.stationId, target.abs);
      return;
    }
    case "DELE": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || !fs.existsSync(target.abs) || !fs.statSync(target.abs).isFile()) {
        return reply(s.sock, 550, "No such file.");
      }
      try {
        fs.rmSync(target.abs, { force: true });
        await db().delete(mediaFiles).where(eq(mediaFiles.path, target.abs));
        reply(s.sock, 250, "File deleted.");
      } catch (err) {
        reply(s.sock, 550, (err as Error).message);
      }
      return;
    }
    case "MKD":
    case "XMKD": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || target.stationId === null) return reply(s.sock, 550, "Cannot create directory.");
      try {
        fs.mkdirSync(target.abs, { recursive: false });
        reply(s.sock, 257, `"${target.dir}" created.`);
      } catch (err) {
        reply(s.sock, 550, (err as Error).message);
      }
      return;
    }
    case "RMD":
    case "XRMD": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || !fs.existsSync(target.abs)) return reply(s.sock, 550, "No such directory.");
      try {
        fs.rmdirSync(target.abs);
        reply(s.sock, 250, "Directory removed.");
      } catch (err) {
        reply(s.sock, 550, (err as Error).message);
      }
      return;
    }
    case "RNFR": {
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      if (!target || !fs.existsSync(target.abs)) return reply(s.sock, 550, "No such file.");
      s.renameFrom = target.abs;
      reply(s.sock, 350, "Ready for RNTO.");
      return;
    }
    case "RNTO": {
      if (!s.renameFrom) return reply(s.sock, 503, "RNFR required first.");
      const folders = await foldersFor(s.user!);
      const target = resolvePath(folders, s.cwd, arg);
      const from = s.renameFrom;
      s.renameFrom = null;
      if (!target || target.stationId === null) return reply(s.sock, 550, "Cannot rename here.");
      try {
        fs.renameSync(from, target.abs);
        await db().update(mediaFiles).set({ path: target.abs }).where(eq(mediaFiles.path, from));
        reply(s.sock, 250, "Rename successful.");
      } catch (err) {
        reply(s.sock, 550, (err as Error).message);
      }
      return;
    }
    default:
      reply(s.sock, 502, `Command ${cmd} not implemented.`);
  }
}

/** Stop listening on `sock` without closing it — used before a TLS upgrade. */
function detachSocket(sock: net.Socket): void {
  sock.removeAllListeners("data");
  sock.removeAllListeners("timeout");
  sock.removeAllListeners("error");
  sock.removeAllListeners("close");
}

/** Wire the command parser and teardown to the session's current channel. */
function attachSocket(s: Session): void {
  const sock = s.sock;
  sock.setTimeout(600_000);
  sock.on("data", (chunk: Buffer) => {
    s.buffer += chunk.toString("utf8");
    let idx: number;
    while ((idx = s.buffer.search(/\r?\n/)) !== -1) {
      const line = s.buffer.slice(0, idx);
      const skip = s.buffer[idx + 1] === "\n" ? 2 : 1;
      s.buffer = s.buffer.slice(idx + skip);
      if (!line.trim()) continue;
      s.chain = s.chain.then(() => handleCommand(s, line)).catch((err) => {
        console.error("[ftp] command error:", (err as Error).message);
        reply(s.sock, 451, "Local error in processing.");
      });
    }
  });

  let torn = false;
  const teardown = () => {
    if (torn) return;
    torn = true;
    s.closing = true;
    countOpen(s.peerHost, -1);
    closePassive(s);
    try {
      sock.destroy();
    } catch {
      /* ignore */
    }
  };
  sock.on("timeout", teardown);
  sock.on("error", teardown);
  sock.on("close", teardown);
}

/**
 * Answer AUTH TLS and hand the session over to a TLS-wrapped socket.
 *
 * The cleartext parser has to be detached first: left in place it would read the
 * TLS records as if they were commands. The upgrade wraps the same TCP socket,
 * so everything downstream (peer address, timeouts, teardown) stays as it was.
 */
function upgradeControlToTls(s: Session, ctx: tls.SecureContext): void {
  const raw = s.sock;
  reply(raw, 234, "AUTH TLS successful — starting TLS negotiation.");
  detachSocket(raw);
  raw.pause();

  let secure: tls.TLSSocket;
  try {
    secure = new tls.TLSSocket(raw, { isServer: true, secureContext: ctx });
  } catch (err) {
    console.error("[ftp] TLS upgrade failed:", (err as Error).message);
    countOpen(s.peerHost, -1);
    try {
      raw.destroy();
    } catch {
      /* ignore */
    }
    return;
  }

  s.sock = secure;
  s.secure = true;
  s.buffer = "";

  // A handshake that never completes must not hold the socket for the full
  // session timeout.
  let settled = false;
  const guardTimer = setTimeout(() => {
    if (!settled) {
      try {
        secure.destroy();
      } catch {
        /* ignore */
      }
    }
  }, 15_000);
  secure.once("secure", () => {
    settled = true;
    clearTimeout(guardTimer);
    console.log(`[ftp] TLS channel established for ${s.peerHost}`);
  });
  secure.once("close", () => clearTimeout(guardTimer));

  attachSocket(s);
}

function onConnection(sock: net.Socket): void {
  const peerHost = normalizeIp(sock.remoteAddress) || "127.0.0.1";
  if (countOpen(peerHost, 1) > MAX_OPEN_PER_IP) {
    countOpen(peerHost, -1);
    console.warn(`[ftp] refusing extra connection from ${peerHost}`);
    sock.on("error", () => {
      /* the client may reset before reading the reply */
    });
    try {
      sock.end("421 Too many connections from this address.\r\n");
    } catch {
      /* ignore */
    }
    return;
  }

  const s: Session = {
    sock,
    pendingUser: null,
    user: null,
    cwd: [],
    renameFrom: null,
    restOffset: 0,
    dataType: "i",
    dataServer: null,
    dataConn: null,
    dataPort: 0,
    peerHost,
    buffer: "",
    chain: Promise.resolve(),
    closing: false,
    secure: false,
    dataProtected: false,
  };
  reply(
    sock,
    220,
    plaintextAllowed()
      ? "LetsStreamIt FTP server ready."
      : "LetsStreamIt FTP server ready — explicit FTPS (AUTH TLS) required."
  );
  attachSocket(s);
}

export type FtpStatus = {
  running: boolean;
  port: number | null;
  /** Address the listeners bind; all interfaces unless FTP_BIND pins one. */
  host: string;
  /** True when a password is refused unless the channel is TLS-protected. */
  tlsRequired: boolean;
};

export function ftpStatus(): FtpStatus {
  const st = g.__lsiFtp;
  return {
    running: !!st?.running,
    port: st?.port ?? null,
    host: st?.host ?? bindHost(),
    tlsRequired: !plaintextAllowed(),
  };
}

/**
 * What one station's upload folder looks like from outside, for the station's
 * own DJ connection assistant.
 *
 * The folder key is not always the station's slug: when two of the caller's
 * stations slugify to the same name the second one is suffixed, so the folder
 * is read back out of `foldersFor` — the same list the FTP server itself
 * resolves `CWD`/`STOR` against — rather than guessed from the station row.
 * That is the difference between "drop files here" and a login that fails.
 */
export type FtpStationInfo = {
  /** Address the listeners bind — all interfaces unless FTP_BIND pins one. */
  bind: string;
  /** Address a client should enter (public IP/domain, never 0.0.0.0). */
  address: string;
  /** The account to enter in the FTP client — the panel email. */
  username: string;
  port: number | null;
  running: boolean;
  /** True when `bind` is loopback, so only this machine can reach the server. */
  localOnly: boolean;
  /** The folder this station's music lives in, as a client sees it. */
  folder: string;
  /** Whether an unencrypted login is refused (it is, unless FTP_ALLOW_PLAINTEXT=1). */
  tlsRequired: boolean;
};

/**
 * The address clients should enter: the public IP/domain the operator
 * configured, else the address FTP_BIND pins the listeners to, else the same
 * server address the status page uses (the public_ip setting, then the box's
 * globally routable IPv4). `0.0.0.0` and `::` are listen addresses, not
 * destinations, so an unpinned listener must not be reported as loopback when
 * a remote client can dial the box's own address.
 *
 * Loopback remains the last resort, where nothing can be reached from another
 * machine anyway.
 */
export async function ftpAddress(): Promise<string> {
  const [ip, domain] = await Promise.all([getSetting("public_ip"), getSetting("domain_name")]);
  const configured = ip.trim() || domain.trim();
  if (configured) return configured;
  const bound = ftpStatus().host;
  if (bound !== "0.0.0.0" && bound !== "::") return bound;
  return serverAddress("127.0.0.1");
}

/** Whether an address only answers on this machine. */
function isLoopback(host: string): boolean {
  const text = host.trim().toLowerCase();
  return text === "localhost" || text === "::1" || text === "[::1]" || text.startsWith("127.");
}

/**
 * The FTP connection details for one station, or null when this account cannot
 * reach it: the FTP root lists the caller's own stations, so a station they
 * merely follow has no folder to point at.
 */
export async function ftpStationInfo(
  user: { id: string; email: string; admin: boolean },
  stationId: string
): Promise<FtpStationInfo | null> {
  const folders = await foldersFor(user);
  const folder = folders.find((f) => f.stationId === stationId);
  if (!folder) return null;
  const status = ftpStatus();
  return {
    bind: status.host,
    address: await ftpAddress(),
    username: user.email,
    port: status.port,
    running: status.running,
    localOnly: isLoopback(status.host),
    folder: `/${folder.key}`,
    tlsRequired: status.tlsRequired,
  };
}

/** Start the FTP server (idempotent). Honors the ftp_enabled setting (off by default). */
export async function startFtp(): Promise<void> {
  if (g.__lsiFtp?.running) return;
  let enabled = "0";
  let port = 2121;
  try {
    enabled = await getSetting("ftp_enabled");
    port = Number(await getSetting("ftp_port")) || 2121;
  } catch (err) {
    console.error("[ftp] settings read failed:", (err as Error).message);
  }
  if (enabled !== "1" || port < 1 || port > 65535) return;

  const host = bindHost();
  const server = net.createServer(onConnection);
  const state: FtpGlobal = { server, port, running: false, host };
  g.__lsiFtp = state;

  server.once("error", (err: NodeJS.ErrnoException) => {
    state.running = false;
    console.error(`[ftp] failed to listen on ${host}:${port} —`, err.message);
  });
  server.listen(port, host, async () => {
    state.running = true;
    // Best effort: the address is for the log line, so a settings read that
    // fails must not take the listener's callback down with it.
    const address = await ftpAddress().catch(() => "");
    console.log(
      `[ftp] listening on ${host}:${port}${address ? ` — clients connect to ${address}:${port}` : ""}${plaintextAllowed() ? " (plaintext allowed)" : " (explicit FTPS required)"}`
    );
  });
}

/** Restart after an admin settings change. */
export async function restartFtp(): Promise<void> {
  const st = g.__lsiFtp;
  if (st?.server) {
    st.running = false;
    try {
      st.server.close();
    } catch {
      /* ignore */
    }
  }
  g.__lsiFtp = undefined;
  await startFtp();
}
