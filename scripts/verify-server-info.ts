#!/usr/bin/env tsx
/**
 * Checks for the server-load and server-information surface:
 *
 *   - `src/lib/server-load.ts` — the pure half: what a percentage, a band, a
 *     byte count, an uptime and a load average mean, and how they are worded.
 *   - `src/lib/server-info.ts` — the measured half: this machine's load,
 *     memory, data volume and identity, read from `node:os` and `statfs`.
 *
 *   npx tsx scripts/verify-server-info.ts
 *
 * The pure checks pin the arithmetic and the wording, which is what keeps the
 * admin's Server card, the disk-free tile and a station's AutoDJ storage panel
 * from disagreeing about the same number. The live checks then run against the
 * host this script is executed on, because that is where a wrong `statfs` field
 * (`bfree` instead of `bavail` promises reserved blocks to an upload that cannot
 * have them) or a `loadavg` that is not an array actually shows up.
 *
 * The panel's own answer — `/api/admin/health` returning the `server` block, and
 * the station page that draws the AutoDJ storage card — is asserted end to end,
 * with a real admin session, by `scripts/verify-operations.ts`. The last section
 * here checks that those two call sites still exist, so a refactor that quietly
 * drops the block is caught without a panel running.
 */

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import {
  CRITICAL_FREE_BYTES,
  CRITICAL_USED_PERCENT,
  LOW_USED_PERCENT,
  buildDisk,
  buildLoad,
  diskBand,
  diskTone,
  formatBytes,
  formatLoad,
  formatUptime,
  loadBand,
  loadBandLabel,
  loadPercent,
  loadTone,
  percent,
  usageTone,
} from "../src/lib/server-load";
import { diskUsage, distributionName, serverInfo, serverLoad } from "../src/lib/server-info";

let checks = 0;
let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${extra === undefined ? "" : `  ${JSON.stringify(extra)}`}`);
  }
}

function skip(name: string, why: string): void {
  skipped += 1;
  console.log(`  SKIP  ${name} — ${why}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function read(file: string): string {
  try {
    return fs.readFileSync(path.join(process.cwd(), file), "utf8");
  } catch {
    return "";
  }
}

/** A literal for a RegExp built out of a measured value (a kernel, a byte count). */
function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const GB = 1024 ** 3;

async function main(): Promise<void> {
  /* ---------------------------------------------------------------------
   * Bytes, uptime, load averages as text
   * ------------------------------------------------------------------ */
  section("Formatting — how a byte count, an uptime and a load average read");
  check("nothing is zero bytes, not an empty cell", formatBytes(0) === "0 B", formatBytes(0));
  check("bytes below a kilobyte stay in bytes", formatBytes(512) === "512 B", formatBytes(512));
  check("a kilobyte is a kilobyte (1024)", formatBytes(1024) === "1 KB", formatBytes(1024));
  check("kilobytes are rounded, not truncated", formatBytes(1536) === "2 KB", formatBytes(1536));
  check("megabytes carry one decimal", formatBytes(1024 ** 2) === "1.0 MB", formatBytes(1024 ** 2));
  check("gigabytes carry two", formatBytes(5 * GB) === "5.00 GB", formatBytes(5 * GB));
  check("terabytes carry two", formatBytes(1024 ** 4) === "1.00 TB", formatBytes(1024 ** 4));
  check("a negative size is reported as zero, never as \"-1 B\"", formatBytes(-5) === "0 B", formatBytes(-5));
  check("and a broken number is too", formatBytes(Number.NaN) === "0 B", formatBytes(Number.NaN));

  check("an uptime under a minute is seconds", formatUptime(45) === "45s", formatUptime(45));
  check("exactly a minute is a minute", formatUptime(60) === "1m", formatUptime(60));
  check("minutes do not carry a redundant \"0s\"", formatUptime(3599) === "59m", formatUptime(3599));
  check("an hour is hours and minutes", formatUptime(3600 + 12 * 60) === "1h 12m", formatUptime(3600 + 12 * 60));
  check("a day is days and hours", formatUptime(12 * 86400 + 4 * 3600) === "12d 4h", formatUptime(12 * 86400 + 4 * 3600));
  check("a fresh panel reads 0s rather than nothing", formatUptime(0) === "0s", formatUptime(0));
  check("a negative uptime is clamped, not printed", formatUptime(-9) === "0s", formatUptime(-9));

  check(
    "the three load averages print two decimals apart",
    formatLoad({ load1: 0.42, load5: 0.5123, load15: 1 }) === "0.42 · 0.51 · 1.00",
    formatLoad({ load1: 0.42, load5: 0.5123, load15: 1 })
  );
  check(
    "a platform without a load average prints zeros",
    formatLoad({ load1: Number.NaN, load5: -1, load15: 0 }) === "0.00 · 0.00 · 0.00",
    formatLoad({ load1: Number.NaN, load5: -1, load15: 0 })
  );

  /* ---------------------------------------------------------------------
   * The arithmetic and the bands
   * ------------------------------------------------------------------ */
  section("Percentages — clamped, rounded, and never a denominator of zero");
  check("half of a hundred is fifty", percent(50, 100) === 50, percent(50, 100));
  check("a third is one decimal", percent(1, 3) === 33.3, percent(1, 3));
  check("more than the total is 100%, not 250%", percent(250, 100) === 100, percent(250, 100));
  check("a negative part is 0%", percent(-5, 100) === 0, percent(-5, 100));
  check("an empty total is 0%, not Infinity", percent(10, 0) === 0, percent(10, 0));
  check("a broken part is 0%", percent(Number.NaN, 100) === 0, percent(Number.NaN, 100));

  check("a fully busy four-core box is 100%", loadPercent(4, 4) === 100, loadPercent(4, 4));
  check("and half-busy is 50%", loadPercent(2, 4) === 50, loadPercent(2, 4));
  check("a load past the core count is clamped at 100%", loadPercent(8, 4) === 100, loadPercent(8, 4));
  check("a core count of zero still has a denominator", loadPercent(1, 0) === 100, loadPercent(1, 0));
  check("a broken load is 0%", loadPercent(Number.NaN, 2) === 0, loadPercent(Number.NaN, 2));

  check("under 10% is idle", loadBand(9.9) === "idle", loadBand(9.9));
  check("10% is steady", loadBand(10) === "steady", loadBand(10));
  check("just under 60% is still steady", loadBand(59.9) === "steady", loadBand(59.9));
  check("60% is busy", loadBand(60) === "busy", loadBand(60));
  check("99.9% is still busy, not overloaded", loadBand(99.9) === "busy", loadBand(99.9));
  check("100% means every core is queuing", loadBand(100) === "overloaded", loadBand(100));
  check("a broken load reads as idle rather than alarming", loadBand(Number.NaN) === "idle", loadBand(Number.NaN));
  check(
    "each band has the word an operator reads",
    [loadBandLabel("idle"), loadBandLabel("steady"), loadBandLabel("busy"), loadBandLabel("overloaded")].join(",") ===
      "Idle,Steady,Busy,Overloaded"
  );
  check("idle and steady are green", loadTone("idle") === "ok" && loadTone("steady") === "ok");
  check("busy is amber", loadTone("busy") === "busy");
  check("overloaded is red", loadTone("overloaded") === "critical");

  section("Volume bands — free space first, then the proportion");
  check("an unreadable volume is not a warning", diskBand(null) === "ok", diskBand(null));
  check("nor is an empty one", diskBand({ totalBytes: 0, freeBytes: 0 }) === "ok", diskBand({ totalBytes: 0, freeBytes: 0 }));
  check(
    "a big volume with almost nothing left is critical",
    diskBand({ totalBytes: 100 * GB, freeBytes: 5 * GB }) === "critical",
    diskBand({ totalBytes: 100 * GB, freeBytes: 5 * GB })
  );
  check(
    "80% used is worth watching",
    diskBand({ totalBytes: 100 * GB, freeBytes: 20 * GB }) === "low",
    diskBand({ totalBytes: 100 * GB, freeBytes: 20 * GB })
  );
  check(
    "60% used is fine",
    diskBand({ totalBytes: 100 * GB, freeBytes: 40 * GB }) === "ok",
    diskBand({ totalBytes: 100 * GB, freeBytes: 40 * GB })
  );
  check(
    "a small but busy volume is flagged on its free space alone",
    diskBand({ totalBytes: 10 * GB, freeBytes: CRITICAL_FREE_BYTES }) === "critical",
    diskBand({ totalBytes: 10 * GB, freeBytes: CRITICAL_FREE_BYTES })
  );
  check(
    "a byte above that floor, on a volume with room to spare, is fine again",
    diskBand({ totalBytes: 2 * GB, freeBytes: CRITICAL_FREE_BYTES + 1 }) === "ok",
    diskBand({ totalBytes: 2 * GB, freeBytes: CRITICAL_FREE_BYTES + 1 })
  );
  check("ok is green on a volume too", diskTone("ok") === "ok" && diskTone("low") === "busy" && diskTone("critical") === "critical");
  check(`usage below ${LOW_USED_PERCENT}% is green`, usageTone(LOW_USED_PERCENT - 0.1) === "ok");
  check(`${LOW_USED_PERCENT}% is amber`, usageTone(LOW_USED_PERCENT) === "busy");
  check(`${CRITICAL_USED_PERCENT}% is red`, usageTone(CRITICAL_USED_PERCENT) === "critical");
  check("and a broken percentage is not a scare", usageTone(Number.NaN) === "ok");

  /* ---------------------------------------------------------------------
   * buildDisk / buildLoad — the boundary to the operating system
   * ------------------------------------------------------------------ */
  section("buildDisk — a measurement, clamped");
  check("nothing measured is nothing reported", buildDisk(null) === null);
  check("a volume of zero bytes is not a volume", buildDisk({ totalBytes: 0, freeBytes: 0 }) === null);
  check(
    "used is derived from total and free when the caller has no better number",
    (() => {
      const disk = buildDisk({ totalBytes: 1000, freeBytes: 200 });
      return disk !== null && disk.usedBytes === 800 && disk.usedPercent === 80;
    })()
  );
  check(
    "a caller's own used figure wins (filesystems keep a root-reserved slice)",
    (() => {
      const disk = buildDisk({ totalBytes: 1000, freeBytes: 200, usedBytes: 150 });
      return disk !== null && disk.usedBytes === 150 && disk.usedPercent === 15;
    })()
  );
  check(
    "free space larger than the volume is clamped to the volume",
    (() => {
      const disk = buildDisk({ totalBytes: 1000, freeBytes: 5000 });
      return disk !== null && disk.freeBytes === 1000 && disk.usedBytes === 0 && disk.usedPercent === 0;
    })()
  );

  section("buildLoad — a machine's raw numbers, made safe to draw");
  check(
    "a broken core count becomes one core",
    buildLoad({ cpuCount: 0, loadavg: [], memTotalBytes: 0, memFreeBytes: 0 }).cpuCount === 1 &&
      buildLoad({ cpuCount: Number.NaN, loadavg: [], memTotalBytes: 0, memFreeBytes: 0 }).cpuCount === 1
  );
  check(
    "memory used is the complement of free",
    (() => {
      const load = buildLoad({ cpuCount: 4, loadavg: [1, 1, 1], memTotalBytes: 1000, memFreeBytes: 250 });
      return load.memory.usedBytes === 750 && load.memory.freeBytes === 250 && load.memory.usedPercent === 75;
    })()
  );
  check(
    "free memory larger than the total is clamped",
    (() => {
      const load = buildLoad({ cpuCount: 4, loadavg: [0, 0, 0], memTotalBytes: 1000, memFreeBytes: 2000 });
      return load.memory.freeBytes === 1000 && load.memory.usedBytes === 0;
    })()
  );
  check(
    "an empty load average is three zeros, not a hole in the table",
    (() => {
      const load = buildLoad({ cpuCount: 2, loadavg: [], memTotalBytes: 1, memFreeBytes: 0 });
      return load.load1 === 0 && load.load5 === 0 && load.load15 === 0;
    })()
  );
  check(
    "the load averages are rounded to two decimals and the band follows the one-minute figure",
    (() => {
      const load = buildLoad({ cpuCount: 4, loadavg: [2.5, 2.4444, 9], memTotalBytes: 1, memFreeBytes: 0 });
      return load.load1 === 2.5 && load.load5 === 2.44 && load.loadPercent === 62.5 && load.band === loadBand(62.5);
    })()
  );
  check(
    "a volume measured by the caller is carried through",
    (() => {
      const load = buildLoad({ cpuCount: 1, loadavg: [0, 0, 0], memTotalBytes: 1, memFreeBytes: 1, disk: { totalBytes: 100, freeBytes: 10 } });
      return load.disk !== null && load.disk.usedPercent === 90;
    })()
  );
  check(
    "and no volume stays no volume",
    buildLoad({ cpuCount: 1, loadavg: [0, 0, 0], memTotalBytes: 1, memFreeBytes: 1 }).disk === null
  );

  /* ---------------------------------------------------------------------
   * This machine
   * ------------------------------------------------------------------ */
  section("This machine — the figures the panel would report for this host");
  const dir = process.cwd();
  const load = serverLoad(dir);
  check("the core count is the host's own", load.cpuCount === os.cpus().length, { reported: load.cpuCount, os: os.cpus().length });
  check("total memory is the host's own", load.memory.totalBytes === Math.round(os.totalmem()), {
    reported: load.memory.totalBytes,
    os: Math.round(os.totalmem()),
  });
  check("the one-minute load matches os.loadavg()", load.load1 === Math.round(os.loadavg()[0] * 100) / 100, {
    reported: load.load1,
    os: os.loadavg()[0],
  });
  check("used and free memory add up to the total", load.memory.usedBytes + load.memory.freeBytes === load.memory.totalBytes);
  check("the load percentage is a percentage", load.loadPercent >= 0 && load.loadPercent <= 100, load.loadPercent);
  check("and it is banded", ["idle", "steady", "busy", "overloaded"].includes(load.band), load.band);

  const volume = diskUsage(dir);
  if (volume) {
    check("the volume this script runs on is measurable", volume.totalBytes > 0, volume);
    check("with free space inside it", volume.freeBytes >= 0 && volume.freeBytes <= volume.totalBytes, volume);
    check("and used space that never exceeds it", volume.usedBytes >= 0 && volume.usedBytes <= volume.totalBytes, volume);
    const stat = fs.statfsSync(dir);
    check(
      "free space is the *writable* figure (Avail), not the reserved-inclusive one",
      volume.freeBytes === Math.round(Number(stat.bavail) * Number(stat.bsize)),
      { reported: volume.freeBytes, avail: Math.round(Number(stat.bavail) * Number(stat.bsize)), bfree: Math.round(Number(stat.bfree) * Number(stat.bsize)) }
    );
    check(
      "used space comes from the unreserved block count, like df",
      volume.usedBytes === Math.round((Number(stat.blocks) - Number(stat.bfree)) * Number(stat.bsize)),
      { reported: volume.usedBytes }
    );
    check("used plus free is at most the volume (the reserve is the gap)", volume.usedBytes + volume.freeBytes <= volume.totalBytes);
  } else {
    skip("the volume this script runs on", "the platform refused to report it (that is the null path the panels handle)");
  }
  check("a directory that does not exist is measured as nothing, not created", diskUsage("/definitely/not/a/real/directory") === null);

  const dataDir = fs.existsSync("/var/lib/letsstreamit") ? "/var/lib/letsstreamit" : dir;
  const installed = diskUsage("/var/lib/letsstreamit");
  if (installed) {
    check("the panel's own data volume is measurable too", installed.totalBytes > 0, installed);
  } else {
    skip("the panel's own data volume", "this host has no /var/lib/letsstreamit (the panel falls back to ./.data)");
  }

  const info = serverInfo(dataDir);
  check("the host has a name", info.host.length > 0, info.host);
  check("the kernel is the one node reports", info.kernel === os.release(), { reported: info.kernel, os: os.release() });
  check("the architecture is the one node runs on", info.arch === process.arch, info.arch);
  check("the node release is this process's own", info.node === process.version, info.node);
  check("the CPU count matches os.cpus()", info.cpuCount === os.cpus().length, info.cpuCount);
  check("the CPU model is named, not left blank", info.cpuModel.length > 0 && info.cpuModel !== "Unknown CPU", info.cpuModel);
  check("the CPU model drops the (R)/(TM) noise", !/\((?:R|TM|C)\)/i.test(info.cpuModel), info.cpuModel);
  check("the panel's uptime is a sane number of seconds", info.uptimeSec >= 0 && info.uptimeSec < 60 * 60 * 24 * 365 * 10, info.uptimeSec);
  check("the data directory is the one asked about", info.dataDir === dataDir, info.dataDir);
  check("the load block travels with the identity", info.load.cpuCount === info.cpuCount && info.load.memory.totalBytes === load.memory.totalBytes);
  check("the platform is reported", info.platform === process.platform, info.platform);

  const distro = distributionName();
  if (fs.existsSync("/etc/os-release")) {
    check("the distribution is named from /etc/os-release", distro.length > 0 && !/^"/.test(distro), distro);
    check("and the name is the one the panel reports", info.os === distro, info.os);
  } else {
    skip("the distribution name", "this host has no /etc/os-release (the field reads \"\" by design)");
  }

  /* ---------------------------------------------------------------------
   * The call sites
   * ------------------------------------------------------------------ */
  section("Wiring — the panels that read these numbers");
  const route = read("src/app/api/admin/health/route.ts");
  check("the admin health route answers with a server block", /server:\s*serverInfo\(BASE_DIR\)/.test(route), route.match(/server:.{0,30}/)?.[0]);
  check("and it measures the panel's own data volume", /import \{ serverInfo \} from "@\/lib\/server-info"/.test(route) && /BASE_DIR/.test(route));

  const admin = read("src/components/admin-health.tsx");
  check("the admin overview draws a Server card", admin.includes(">Server<") && admin.includes("Load average"));
  check("with the load band, memory and the data volume", /loadBandLabel\(/.test(admin) && /label="Memory"/.test(admin) && /label="Data volume"/.test(admin));
  check("and the identifying facts", ["Hostname", "Operating system", "Kernel", "CPU", "Node", "Panel uptime", "Data directory"].every((f) => admin.includes(f)));
  check("the tiles carry the load and the free space", admin.includes('label: "Server load"') && admin.includes('label: "Disk free"'));

  const stationPage = read("src/app/dashboard/stations/[id]/page.tsx");
  check("a station's overview measures its library and volume", /mediaBudget\(mediaDir\(st\.id\), st\.diskQuotaMb\)/.test(stationPage) && /diskUsage\(mediaDir\(st\.id\)\)/.test(stationPage));
  check("and renders the AutoDJ storage card with those numbers", /<AutoDjStorage/.test(stationPage) && /ownQuota=\{hasOwnQuota\(st\.diskQuotaMb\)\}/.test(stationPage));

  const card = read("src/components/autodj-storage.tsx");
  check("the card is titled for what it is", card.includes("AutoDJ storage"));
  check("and names both limits", card.includes("Music library") && card.includes("Server disk"));
  check("pointing at the right thing to raise when it is full", card.includes("Settings tab (Disk allocation)") && card.includes("Admin → Server settings"));

  const pkg = read("package.json");
  check("and the check itself is a saved script", /"verify:server":\s*"tsx scripts\/verify-server-info\.ts"/.test(pkg));
  check("the README documents the surface", read("README.md").includes("verify-server-info.ts"));

  /* ---------------------------------------------------------------------
   * The admin card, as a browser renders it
   * ------------------------------------------------------------------ */
  section("Admin → System overview, rendered by a real browser");
  // The Server card is drawn by a client component that fetches
  // `/api/admin/health` on mount, so its numbers cannot be seen in the
  // server-rendered HTML of /admin — a browser is the only way to prove the
  // card appears with this machine's own figures and without a client-side
  // error. Signed in with a session minted here, exactly as the panel stores
  // one. Skipped (never failed) when there is no panel or no chromium: an
  // empty sandbox is not a bug in the card.
  const base = process.env.PANEL_URL || "http://127.0.0.1:3000";
  const panelUp = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) })
    .then((res) => res.ok)
    .catch(() => false);
  if (!panelUp) {
    skip("the Server card renders with this server's numbers", `no panel answering on ${base} — run one, or set PANEL_URL`);
  } else {
    const pool = getPool();
    const admin = { id: randomUUID(), token: randomBytes(32).toString("hex") };
    let ready = true;
    try {
      await ensureMigrations();
      await pool.query(
        "INSERT INTO users(id,email,password_hash,name,role,email_verified) VALUES ($1,$2,'no-login-password','Server info checker','admin',true)",
        [admin.id, `verify-server-info-${admin.id}@example.invalid`]
      );
      await pool.query(
        "INSERT INTO sessions(user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')",
        [admin.id, createHash("sha256").update(admin.token).digest("hex")]
      );
    } catch (err) {
      ready = false;
      skip(
        "the Server card renders with this server's numbers",
        `the panel's database is not reachable from this script (${(err as Error).message})`
      );
    }

    if (ready) {
      try {
        const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] }).catch(() => null);
        if (!browser) {
          skip("the Server card renders with this server's numbers", "chromium is not installed for this workspace");
        } else {
          try {
            const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
            await context.addCookies([{ name: "lss_session", value: admin.token, url: base }]);
            const tab = await context.newPage();
            const errors: string[] = [];
            tab.on("pageerror", (err) => errors.push(err.message));

            // What the API says, to compare the card against — the same block
            // scripts/verify-operations.ts asserts field by field.
            const api = (await (
              await fetch(`${base}/api/admin/health`, {
                headers: { Cookie: `lss_session=${admin.token}` },
                signal: AbortSignal.timeout(20_000),
              })
            ).json()) as {
              server: {
                host: string;
                kernel: string;
                arch: string;
                dataDir: string;
                load: {
                  band: string;
                  memory: { totalBytes: number };
                  disk: { totalBytes: number; freeBytes: number } | null;
                };
              };
            };

            await tab.goto(`${base}/admin`, { waitUntil: "domcontentloaded", timeout: 45_000 });
            await tab.getByRole("heading", { name: "Server", exact: true }).first().waitFor({ timeout: 60_000 });
            check("the overview draws the Server card", true);
            check(
              "with the load average, read per core",
              await tab.getByText("Load average (1 · 5 · 15 min)").first().isVisible()
            );
            const badge = tab.getByText(/^(Idle|Steady|Busy|Overloaded) · \d+(\.\d+)?%$/).first();
            const badgeText = ((await badge.textContent()) ?? "").trim();
            check(
              "and the load band with its percentage",
              /^(Idle|Steady|Busy|Overloaded) · \d+(\.\d+)?%$/.test(badgeText),
              badgeText
            );
            check(
              "and that band is the one the API reported",
              badgeText.startsWith(loadBandLabel(api.server.load.band as Parameters<typeof loadBandLabel>[0])),
              { shown: badgeText, api: api.server.load.band }
            );
            check(
              "the hostname, kernel and data directory are named on the page",
              (await tab.getByText(api.server.host, { exact: true }).first().isVisible()) &&
                (await tab.getByText(`${api.server.kernel} · ${api.server.arch}`, { exact: true }).first().isVisible()) &&
                (await tab.getByText(api.server.dataDir, { exact: true }).first().isVisible())
            );
            const memory = tab.getByRole("progressbar", { name: "Memory" });
            check("the memory meter is drawn", await memory.isVisible());
            const memoryValue = Number(await memory.getAttribute("aria-valuenow"));
            check("with a percentage a meter can fill", memoryValue >= 0 && memoryValue <= 100, memoryValue);
            check(
              "and the machine's real total memory beside it",
              await tab
                .getByText(new RegExp(`of ${escapeRegex(formatBytes(api.server.load.memory.totalBytes))} · `))
                .first()
                .isVisible()
            );
            check(
              "the tiles carry the server load and the free space",
              (await tab.getByText("Server load", { exact: true }).first().isVisible()) &&
                (await tab.getByText("Disk free", { exact: true }).first().isVisible())
            );
            if (api.server.load.disk) {
              const volume = tab.getByRole("progressbar", { name: "Data volume" });
              check("and the data volume is metered", await volume.isVisible());
              const volumeValue = Number(await volume.getAttribute("aria-valuenow"));
              check("with a percentage a meter can fill", volumeValue >= 0 && volumeValue <= 100, volumeValue);
            } else {
              check(
                "the unmeasurable volume is explained instead of drawn",
                await tab.getByText(/could not be read on this\s+platform/).first().isVisible()
              );
            }
            check("the card raises no client-side error", errors.length === 0, errors);
          } catch (err) {
            check("the Server card renders with this server's numbers", false, (err as Error).message);
          } finally {
            await browser.close();
          }
        }
      } finally {
        await pool.query("DELETE FROM users WHERE id=$1", [admin.id]).catch(() => {});
        await pool.end().catch(() => {});
      }
    }
  }
}

main()
  .catch((err) => {
    console.error("verify-server-info failed unexpectedly:", err);
    failures += 1;
  })
  .finally(() => {
    const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
    console.log(`\n${checks} checks${skipped ? ` · ${skipped} skipped` : ""} · ${total}`);
    process.exit(failures === 0 ? 0 : 1);
  });
