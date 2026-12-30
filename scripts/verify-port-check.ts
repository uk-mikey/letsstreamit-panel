#!/usr/bin/env tsx
/**
 * Checks for the port check the setup wizard shows — the answer to "are all the
 * ports this install needs actually open?":
 *
 *   - `src/lib/port-check.ts` — the pure half: how `ufw status` and
 *     `firewall-cmd` are read, and the state, sentence and fix each combination
 *     of facts and probes produces.
 *   - `src/lib/port-probe.ts` — the measured half: a TCP connect to a port, the
 *     bounded sweep of the station range, and the two firewall commands.
 *   - the three places it is shown: the setup wizard, Admin → Server settings, and
 *     the route the wizard asks (`GET /api/setup/ports`).
 *
 *   npx tsx scripts/verify-port-check.ts
 *
 * The bug this exists for: a fresh install can be unreachable in four different
 * ways — the host firewall, the provider's security group, another service
 * already holding the port, or nothing listening yet — and every one of them
 * looks identical from inside the panel unless the reading is right. So the
 * parsing of two firewalls and the verdict for each combination are asserted
 * rather than trusted, including the sentences an operator acts on.
 *
 * The live half binds real sockets on loopback and probes them, so
 * `probeListening` and the sweep are proved against a listener that really
 * answers and against a port that really refuses — no panel, no database, no
 * privilege needed.
 */

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  PORT_STATE_LABEL,
  applyBrowserResults,
  buildPortChecks,
  firewallAllows,
  firewallFix,
  firewallLabel,
  firewallRangeFix,
  FTP_PASSIVE_SCAN_CAP,
  parseFirewalld,
  parseUfwStatus,
  passivePortsBlocked,
  portStateTone,
  portsRangeLabel,
  summarisePortChecks,
  type FirewallState,
  type PortCheckInput,
  type PortCheckRow,
} from "../src/lib/port-check";
import { SWEEP_CAP, firewallState, probeListening, sweepPorts } from "../src/lib/port-probe";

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

/** A firewall state, so each verdict is read against a known one. */
function firewall(over: Partial<FirewallState> = {}): FirewallState {
  return { kind: "ufw", allowed: [], ranges: [], source: "test", ...over };
}

/** The rows for a measured host, with everything healthy unless overridden. */
function rows(input: Partial<PortCheckInput> = {}): PortCheckRow[] {
  return buildPortChecks({
    panel: [{ port: 3000, internal: true, listening: true }],
    stations: { min: 8000, max: 8100, probed: 101, busy: [], capped: false },
    ftp: null,
    video: [],
    firewall: firewall({ allowed: [3000, 8000, 2121, 1935, 1936, 1937] }),
    ...input,
  });
}

/* ------------------------------------------------------------ ufw status */

section("Reading `ufw status`");

const ufwActive = [
  "Status: active",
  "",
  "To                         Action      From",
  "--                         ------      ----",
  "3000/tcp                   ALLOW       Anywhere",
  "1935/tcp                   ALLOW       Anywhere",
  "2121/tcp                   ALLOW       Anywhere",
  "8000:8999/tcp              ALLOW       Anywhere",
  "Anywhere on eth0           ALLOW FWD   Anywhere",
  "22/tcp                     DENY        Anywhere",
  "80/tcp (v6)                ALLOW       Anywhere (v6)",
].join("\n");

const parsed = parseUfwStatus(ufwActive);
check("an active firewall is read as active", parsed.active);
check("a per-port ALLOW line is a port", parsed.allowed.includes(3000), parsed.allowed);
check("every ALLOW line is kept, not just the first", parsed.allowed.includes(1935) && parsed.allowed.includes(2121), parsed.allowed);
check("a line that is not about a tcp port is not read as one", !parsed.allowed.includes(22), parsed.allowed);
check("a DENY line is not a permission", !parsed.allowed.includes(22), parsed.allowed);
check("a v6 line still names its port", parsed.allowed.includes(80), parsed.allowed);
check(
  "a forwarding rule is not a permission to reach a listener",
  !parseUfwStatus("Status: active\n3000/tcp ALLOW FWD Anywhere\n").allowed.includes(3000),
  parseUfwStatus("Status: active\n3000/tcp ALLOW FWD Anywhere\n").allowed
);
check(
  "a range is kept as a range, not split into its ends",
  parsed.ranges.length === 1 && parsed.ranges[0][0] === 8000 && parsed.ranges[0][1] === 8999,
  parsed.ranges
);
check("a range does not also appear as a single port", !parsed.allowed.includes(8000), parsed.allowed);

const ufwInactive = parseUfwStatus("Status: inactive\n");
check("an installed-but-off firewall is not read as active", !ufwInactive.active);
check("and nothing is read out of it", ufwInactive.allowed.length === 0 && ufwInactive.ranges.length === 0);
check(
  "an unreadable output (no status line) is not active either",
  !parseUfwStatus("ERROR: You need to be root to run this script\n").active
);

/* --------------------------------------------------------- firewalld */

section("Reading `firewall-cmd`");

const firewalld = parseFirewalld({
  ports: "3000/tcp 8000-8999/tcp 2121/tcp",
  services: "ssh http dhcpv6-client",
  running: true,
});
check("a per-port rule is a port", firewalld.allowed.includes(3000) && firewalld.allowed.includes(2121), firewalld.allowed);
check("a port range is kept as a range", firewalld.ranges.some((r) => r[0] === 8000 && r[1] === 8999), firewalld.ranges);
check("the `http` service means port 80", firewalld.allowed.includes(80), firewalld.allowed);
check("a service that is not a port this panel needs is ignored", !firewalld.allowed.includes(22), firewalld.allowed);
check("a udp rule is not read as tcp", parseFirewalld({ ports: "3000/udp", services: "", running: true }).allowed.length === 0);
check("the running flag is carried through", firewalld.running);

/* ---------------------------------------------- the firewall's verdict */

section("What the firewall says about one port");

check("a listed port is allowed", firewallAllows(firewall({ allowed: [3000] }), 3000) === "allowed");
check("a port inside a listed range is allowed", firewallAllows(firewall({ ranges: [[8000, 8999]] }), 8050) === "allowed");
check("a port just outside a range is not", firewallAllows(firewall({ ranges: [[8000, 8999]] }), 9000) === "blocked");
check("a port nobody listed is blocked", firewallAllows(firewall({ allowed: [3000] }), 2121) === "blocked");
check(
  "no firewall is its own verdict, not a pass",
  firewallAllows(firewall({ kind: "none" }), 3000) === "no-firewall"
);
check(
  "a firewall that could not be read says unknown",
  firewallAllows(firewall({ kind: "unreadable" }), 3000) === "unknown"
);
check("the label names ufw", firewallLabel(firewall()) === "ufw");
check("the label names firewalld", firewallLabel(firewall({ kind: "firewalld" })) === "firewalld");
check("the label is honest about none being found", /no host firewall/.test(firewallLabel(firewall({ kind: "none" }))));
check("and about one that could not be read", /could not be read/.test(firewallLabel(firewall({ kind: "unreadable" }))));

check("the ufw fix is the ufw command", firewallFix(firewall(), 3000).includes("sudo ufw allow 3000/tcp"));
check(
  "the firewalld fix is the firewalld command, permanent",
  firewallFix(firewall({ kind: "firewalld" }), 1935).includes("--permanent --add-port=1935/tcp"),
  firewallFix(firewall({ kind: "firewalld" }), 1935)
);
check(
  "with no firewall the fix points at the provider instead of a command that would do nothing",
  !firewallFix(firewall({ kind: "none" }), 3000).includes("sudo") &&
    /provider/.test(firewallFix(firewall({ kind: "none" }), 3000))
);
check(
  "an unreadable firewall is given the same honest answer",
  /provider/.test(firewallFix(firewall({ kind: "unreadable" }), 3000))
);

/* ------------------------------------------------------------- rows */

section("The rows, from a healthy host");

const healthy = rows();
check("the panel row comes first", healthy[0].id === "panel-3000" && healthy[0].label === "Panel", healthy.map((r) => r.id));
check(
  "the station row is next, over the whole range",
  healthy[1].id === "stations" && healthy[1].ports === "8000–8100",
  healthy[1]
);
check("the panel row carries the port the browser can probe", healthy[0].browserPorts.join() === "3000", healthy[0].browserPorts);
check("the station row has nothing for a browser to probe", healthy[1].browserPorts.length === 0);
check(
  "a listening panel with no browser answer yet reads as open, and says which half is missing",
  healthy[0].state === "open" && /listening on this machine/.test(healthy[0].detail),
  healthy[0]
);
check("an allowed port needs no fix", healthy[0].fix === "");
check(
  "a free range is open and says how much of it was checked",
  healthy[1].state === "open" && /All 101 ports in 8000–8100 are free/.test(healthy[1].detail),
  healthy[1].detail
);
check("FTP and video rows are absent when those services are off", healthy.length === 2, healthy.length);

section("Optional rows, when they exist");

const withOptional = rows({
  ftp: { enabled: false, port: 2121, passiveMin: 21100, passiveMax: 21110, listening: false },
  video: [{ port: 1935, label: "MediaMTX RTMP", listening: false }],
});
check("an FTP row appears when the install knows about FTP", withOptional.some((r) => r.id === "ftp"));
check("a video row appears when the install knows about it", withOptional.some((r) => r.id === "video-1935"));
const ftpOff = withOptional.find((r) => r.id === "ftp")!;
check(
  "FTP off reads as off, not as a fault",
  ftpOff.state === "off" && /FTP uploads are off/.test(ftpOff.detail),
  ftpOff
);
check("and offers the way to turn it on", /Turn FTP on/.test(ftpOff.fix));
const videoWaiting = withOptional.find((r) => r.id === "video-1935")!;
check(
  "a video ingest that is not listening yet reads as nothing listening, and explains when it starts",
  videoWaiting.state === "closed" && /starts when a video station/.test(videoWaiting.detail),
  videoWaiting
);
check("nothing to do about it, so no fix", videoWaiting.fix === "");
check(
  "the FTP range is written as an operator reads it",
  withOptional.find((r) => r.id === "ftp")!.ports === "2121 + 21100–21110",
  withOptional.find((r) => r.id === "ftp")!.ports
);

section("A port something else already has");

const held = rows({ panel: [{ port: 3000, internal: true, listening: false, failure: "Port 3000 is held by nginx." }] });
check(
  "the listener's own failure sentence is what the row shows",
  held[0].state === "taken" && held[0].detail === "Port 3000 is held by nginx.",
  held[0]
);
check("and the fix says to free it", /Free port 3000/.test(held[0].fix));

const answeredBySomethingElse = applyBrowserResults(rows({ panel: [{ port: 3000, internal: true, listening: false }] }), {
  3000: "reachable",
});
check(
  "something answering where the panel is not listening is reported as taken, not open",
  answeredBySomethingElse[0].state === "taken",
  answeredBySomethingElse[0]
);
check(
  "and names the usual culprits",
  /nginx and Apache/.test(answeredBySomethingElse[0].fix),
  answeredBySomethingElse[0].fix
);

const notStarted = rows({ panel: [{ port: 3000, internal: true, listening: false }] });
check(
  "a panel that has not started yet reads as closed, not as blocked",
  notStarted[0].state === "closed" && /running setup starts a listener/.test(notStarted[0].detail),
  notStarted[0]
);

section("A blocked port");

const blockedPanel = rows({
  panel: [{ port: 3000, internal: true, listening: true }],
  firewall: firewall({ allowed: [] }),
});
check("a port the firewall refuses is blocked even while listening", blockedPanel[0].state === "blocked", blockedPanel[0]);
check("and the fix is that firewall's own command", blockedPanel[0].fix.includes("sudo ufw allow 3000/tcp"), blockedPanel[0].fix);

const unreachableFromBrowser = applyBrowserResults(rows(), { 3000: "unreachable" });
check(
  "listening here but unreachable from the browser is blocked, and says what is in between",
  unreachableFromBrowser[0].state === "blocked" && /provider's security group/.test(unreachableFromBrowser[0].detail),
  unreachableFromBrowser[0]
);
check(
  "with the provider as the fix rather than a firewall command",
  /provider/.test(unreachableFromBrowser[0].fix) && !unreachableFromBrowser[0].fix.includes("sudo"),
  unreachableFromBrowser[0].fix
);

const untestedFromBrowser = applyBrowserResults(rows(), { 3000: "untested" });
check(
  "an untested probe leaves the row open and says the browser half may be missing",
  untestedFromBrowser[0].state === "open" && /may be missing here/.test(untestedFromBrowser[0].detail),
  untestedFromBrowser[0]
);

const reachableAndListening = applyBrowserResults(rows(), { 3000: "reachable" });
check(
  "listening here and reached from the browser is open, with no fix",
  reachableAndListening[0].state === "open" && reachableAndListening[0].fix === "",
  reachableAndListening[0]
);
check(
  "and the sentence says both halves agreed",
  /listening, and this browser reached it/.test(reachableAndListening[0].detail)
);

const reachedOnAnotherPort = applyBrowserResults(rows(), { 3000: "mapped" });
check(
  "a browser on the panel through another port (proxy or Docker mapping) reads as open, not blocked",
  reachedOnAnotherPort[0].state === "open" &&
    /another port/.test(reachedOnAnotherPort[0].detail) &&
    reachedOnAnotherPort[0].fix === "",
  reachedOnAnotherPort[0]
);

section("The station range");

const busyRange = rows({ stations: { min: 8000, max: 8999, probed: 512, busy: [8000, 8010, 8020], capped: true } });
const busyRow = busyRange[1];
check("a busy port in the range is in use, not a fault", busyRow.state === "taken", busyRow);
check("the count is of the ports that were checked", /3 of the ports checked/.test(busyRow.detail), busyRow.detail);
check("the busy ports are named", /8000, 8010, 8020/.test(busyRow.detail), busyRow.detail);
const cappedRange = rows({ stations: { min: 8000, max: 9999, probed: 512, busy: [], capped: true } });
check(
  "a capped sweep says it only checked part of the range",
  /The first 512 of 2000 ports/.test(cappedRange[1].detail),
  cappedRange[1].detail
);
check(
  "and the fix offers the other real answer, a different range",
  /different station range/.test(busyRow.fix),
  busyRow.fix
);

const blockedRange = rows({ firewall: firewall({ allowed: [] }) });
check("a range the firewall refuses is blocked", blockedRange[1].state === "blocked", blockedRange[1]);
check(
  "and the fix is a range command, in ufw's own colon syntax",
  blockedRange[1].fix.includes("sudo ufw allow 8000:8100/tcp"),
  blockedRange[1].fix
);
check(
  "not the single-port command that would open the wrong thing",
  !/\ballow 8000\/tcp\b/.test(blockedRange[1].fix),
  blockedRange[1].fix
);
check(
  "firewalld gets a dash, not a colon",
  firewallRangeFix("firewalld", 8000, 8100).includes("--add-port=8000-8100/tcp"),
  firewallRangeFix("firewalld", 8000, 8100)
);
check(
  "with no firewall the range fix points at the provider",
  /ports 8000–8100/.test(firewallRangeFix("none", 8000, 8100)) && !firewallRangeFix("none", 8000, 8100).includes("sudo"),
  firewallRangeFix("none", 8000, 8100)
);
check(
  "an unreadable firewall gets the same range sentence",
  /ports 8000–8100/.test(firewallRangeFix("unreadable", 8000, 8100))
);

section("FTP and the passive ports");

const ftpOpen = rows({
  ftp: { enabled: true, port: 2121, passiveMin: 21100, passiveMax: 21110, listening: true },
  firewall: firewall({ allowed: [3000, 8000, 2121] }),
});
const ftpRow = ftpOpen.find((r) => r.id === "ftp")!;
check("a listening FTP with its control port allowed is open", ftpRow.state === "open", ftpRow);
check("and says what it is listening on", /listening on 2121/.test(ftpRow.detail), ftpRow.detail);
check(
  "with the passive range in the detail, because transfers need it too",
  /21100–21110/.test(ftpRow.detail),
  ftpRow.detail
);
check(
  "and the ports the firewall would refuse for a transfer counted, not assumed",
  /11 of the passive ports 21100–21110 are not allowed/.test(ftpRow.detail),
  ftpRow.detail
);
check(
  "with the range command to open them, in the right syntax for that firewall",
  ftpRow.fix.includes("sudo ufw allow 21100:21110/tcp"),
  ftpRow.fix
);

const ftpAllAllowed = rows({
  ftp: { enabled: true, port: 2121, passiveMin: 21100, passiveMax: 21110, listening: true },
  firewall: firewall({ allowed: [3000, 8000, 2121], ranges: [[21100, 21110]] }),
});
check(
  "with the whole passive range allowed, nothing is asked for",
  ftpAllAllowed.find((r) => r.id === "ftp")!.fix === "" &&
    !/not allowed/.test(ftpAllAllowed.find((r) => r.id === "ftp")!.detail),
  ftpAllAllowed.find((r) => r.id === "ftp")
);
const ftpNoFirewall = rows({
  ftp: { enabled: true, port: 2121, passiveMin: 21100, passiveMax: 21110, listening: true },
  firewall: firewall({ kind: "none" }),
});
check(
  "and with no host firewall there is nothing to warn about",
  ftpNoFirewall.find((r) => r.id === "ftp")!.fix === "",
  ftpNoFirewall.find((r) => r.id === "ftp")!.fix
);
check(
  "a passive range is read port by port, so one rule per port counts as open",
  passivePortsBlocked(firewall({ allowed: [21100, 21101, 21102] }), 21100, 21102).blocked.length === 0,
  passivePortsBlocked(firewall({ allowed: [21100, 21101, 21102] }), 21100, 21102)
);
check(
  "and a range rule counts for every port in it",
  passivePortsBlocked(firewall({ ranges: [[21100, 21110]] }), 21100, 21110).blocked.length === 0
);
check(
  "the scan is bounded, so a hand-written 1-65535 cannot walk the whole range",
  passivePortsBlocked(firewall(), 1, 65535).blocked.length === Math.min(FTP_PASSIVE_SCAN_CAP, 65535) &&
    passivePortsBlocked(firewall(), 1, 65535).capped === true,
  { cap: FTP_PASSIVE_SCAN_CAP, blocked: passivePortsBlocked(firewall(), 1, 65535).blocked.length }
);

const ftpBlocked = rows({
  ftp: { enabled: true, port: 2121, passiveMin: 21100, passiveMax: 21110, listening: true },
  firewall: firewall({ allowed: [] }),
});
check(
  "a refused FTP port is blocked, with the firewall command",
  ftpBlocked.find((r) => r.id === "ftp")!.state === "blocked" &&
    ftpBlocked.find((r) => r.id === "ftp")!.fix.includes("sudo ufw allow 2121/tcp"),
  ftpBlocked.find((r) => r.id === "ftp")
);

const ftpEnabledNotListening = rows({
  ftp: { enabled: true, port: 2121, passiveMin: 21100, passiveMax: 21110, listening: false },
  firewall: firewall({ allowed: [3000, 8000, 2121, 1935, 1936, 1937] }),
});
check(
  "FTP on but nothing listening reads as nothing listening, and says who starts it",
  ftpEnabledNotListening.find((r) => r.id === "ftp")!.state === "closed" &&
    /listener starts with the panel/.test(ftpEnabledNotListening.find((r) => r.id === "ftp")!.detail),
  ftpEnabledNotListening.find((r) => r.id === "ftp")
);

section("The live-video ingest");

const videoOpen = applyBrowserResults(
  rows({ video: [{ port: 1935, label: "MediaMTX RTMP", listening: true }] }),
  {}
);

check(
  "a listening ingest is open and names RTMP",
  videoOpen.find((r) => r.id === "video-1935")!.state === "open" &&
    /RTMP from OBS/.test(videoOpen.find((r) => r.id === "video-1935")!.detail),
  videoOpen.find((r) => r.id === "video-1935")
);
const videoBlocked = rows({
  video: [{ port: 1935, label: "MediaMTX RTMP", listening: true }],
  firewall: firewall({ allowed: [] }),
});
check(
  "a refused ingest port is blocked, and names OBS",
  videoBlocked.find((r) => r.id === "video-1935")!.state === "blocked" &&
    /OBS/.test(videoBlocked.find((r) => r.id === "video-1935")!.detail),
  videoBlocked.find((r) => r.id === "video-1935")
);
const bothVideo = rows({
  video: [
    { port: 1935, label: "MediaMTX RTMP", listening: true },
    { port: 1936, label: "SRS RTMP", listening: false },
    { port: 1937, label: "Red5 Pro RTMP", listening: true },
    { port: 1938, label: "NGINX RTMP", listening: true },
  ],
  firewall: firewall({ allowed: [3000, 8000, 1935, 1936, 1937, 1938] }),
});
check(
  "each video ingest gets its own row and port",
  bothVideo.some((r) => r.id === "video-1935") &&
    bothVideo.some((r) => r.id === "video-1936") &&
    bothVideo.some((r) => r.id === "video-1937") &&
    bothVideo.some((r) => r.id === "video-1938") &&
    /SRS RTMP/i.test(bothVideo.find((r) => r.id === "video-1936")!.detail) &&
    /Red5 Pro RTMP/i.test(bothVideo.find((r) => r.id === "video-1937")!.detail) &&
    /NGINX RTMP/i.test(bothVideo.find((r) => r.id === "video-1938")!.detail) &&
    bothVideo.find((r) => r.id === "video-1936")!.ports === "1936" &&
    bothVideo.find((r) => r.id === "video-1937")!.ports === "1937" &&
    bothVideo.find((r) => r.id === "video-1938")!.ports === "1938",
  bothVideo.filter((r) => r.facts.kind === "video")
);

section("An extra panel port");

const withExtra = rows({
  panel: [
    { port: 3000, internal: true, listening: true },
    { port: 80, internal: false, listening: false, failure: "Port 80 needs root." },
  ],
  firewall: firewall({ allowed: [3000, 80] }),
});
check("each panel port gets its own row", withExtra.filter((r) => r.id.startsWith("panel")).length === 2, withExtra.map((r) => r.id));
check(
  "the extra port is labelled as such, and reads the listener's own failure",
  withExtra[1].label === "Panel (extra port)" && withExtra[1].state === "taken" && withExtra[1].detail === "Port 80 needs root.",
  withExtra[1]
);
check("the extra port is one the browser probes too", withExtra[1].browserPorts.join() === "80", withExtra[1].browserPorts);
check(
  "a privileged-port failure points at Server settings",
  /Admin → Server settings/.test(withExtra[1].fix),
  withExtra[1].fix
);

/* ------------------------------------------------- the panel's own https */

// Port 443 is the port the panel serves https on itself (src/lib/panel-ports.ts),
// and it is the row an operator reads after issuing a certificate for their
// domain: the certificate reached the streams (Icecast) and nothing answered
// https for the panel. So the row has to name https and the certificate rather
// than reading like every other plain-HTTP port.
section("The panel's own https port");

const httpsListening = rows({
  panel: [
    { port: 3000, internal: true, listening: true },
    { port: 443, internal: false, listening: true },
  ],
  firewall: firewall({ allowed: [3000, 443] }),
});
const httpsRow = httpsListening.find((r) => r.id === "panel-extra-443")!;
check("443 gets a row of its own, labelled as https rather than as an extra port", httpsRow.label === "Panel (https)" && httpsRow.ports === "443 (https)", httpsRow);
check("and the browser is asked about it over https", httpsRow.browserPorts.join() === "443", httpsRow.browserPorts);
check(
  "a listening 443 with no browser answer yet names the certificate, not a plain-HTTP port",
  /certificate issued in Admin → SSL/.test(httpsRow.detail) && !/plain-HTTP port cannot/.test(httpsRow.detail),
  httpsRow.detail
);

const httpsReached = applyBrowserResults(httpsListening, { 3000: "reachable", 443: "reachable" });
const httpsReachedRow = httpsReached.find((r) => r.id === "panel-extra-443")!;
check(
  "and once this browser reached it, the row says https is served with that certificate",
  httpsReachedRow.state === "open" && /serving https with the certificate issued in Admin → SSL/.test(httpsReachedRow.detail),
  httpsReachedRow.detail
);

const httpsClosed = rows({
  panel: [
    { port: 3000, internal: true, listening: true },
    { port: 443, internal: false, listening: false },
  ],
  firewall: firewall({ allowed: [3000, 443] }),
}).find((r) => r.id === "panel-extra-443")!;
check(
  "a 443 that is not up yet points at the certificate rather than at setup",
  httpsClosed.state === "closed" && /Admin → SSL/.test(httpsClosed.detail),
  httpsClosed.detail
);

const httpsBlocked = rows({
  panel: [
    { port: 3000, internal: true, listening: true },
    { port: 443, internal: false, listening: true },
  ],
  firewall: firewall({ allowed: [] }),
}).find((r) => r.id === "panel-extra-443")!;
check(
  "a firewall-blocked 443 still names the port as the https one",
  httpsBlocked.state === "blocked" && /Port 443 \(https\)/.test(httpsBlocked.detail),
  httpsBlocked.detail
);

const httpsTaken = rows({
  panel: [
    { port: 3000, internal: true, listening: true },
    { port: 443, internal: false, listening: false },
  ],
  firewall: firewall({ allowed: [3000, 443] }),
}).find((r) => r.id === "panel-extra-443")!;
check(
  "and a 443 another service holds suggests stopping it, or keeping that proxy",
  /nginx and Apache are the usual ones/.test(applyBrowserResults([httpsTaken], { 443: "reachable" })[0].fix),
  applyBrowserResults([httpsTaken], { 443: "reachable" })[0].fix
);

section("The summary");

const allOpen = summarisePortChecks(rows({ firewall: firewall({ kind: "none" }) }));
check("every row open reads as all open", allOpen.ok && allOpen.sentence === "All 2 checks are open.", allOpen);
check("and counts them", allOpen.open === 2 && allOpen.total === 2, allOpen);

const withBlocked = summarisePortChecks(rows({ firewall: firewall({ allowed: [] }) }));
check("a blocked port makes the summary not ok", !withBlocked.ok, withBlocked);
check("and the sentence says how many", /0 of 2 checks are open/.test(withBlocked.sentence), withBlocked.sentence);
check("and what is wrong with them", /blocked by the firewall or the provider/.test(withBlocked.sentence), withBlocked.sentence);

const withTaken = summarisePortChecks(
  rows({ stations: { min: 8000, max: 8100, probed: 101, busy: [8000], capped: false } })
);
check("a taken port is named as taken by something else", /already used by something else/.test(withTaken.sentence), withTaken.sentence);

const withClosed = summarisePortChecks(rows({ panel: [{ port: 3000, internal: true, listening: false }] }));
check("and one with nothing listening is named as such", /nothing listening yet/.test(withClosed.sentence), withClosed.sentence);

const withOff = summarisePortChecks(
  rows({ ftp: { enabled: false, port: 2121, passiveMin: 21100, passiveMax: 21110, listening: false } })
);
check(
  "a service that is simply off is not in the list of what is wrong",
  /2 of 3 checks are open/.test(withOff.sentence) && !/nothing listening/.test(withOff.sentence),
  withOff.sentence
);
check("an empty report has nothing to say", summarisePortChecks([]).sentence === "Nothing to check yet.");

section("The wording a row carries");

check("open reads as Open", PORT_STATE_LABEL.open === "Open");
check("blocked reads as Blocked", PORT_STATE_LABEL.blocked === "Blocked");
check("in use reads as In use", PORT_STATE_LABEL.taken === "In use");
check("nothing listening reads as Nothing listening", PORT_STATE_LABEL.closed === "Nothing listening");
check("off reads as Off", PORT_STATE_LABEL.off === "Off");
check("open is a good tone", portStateTone("open") === "ok");
check("in use is a problem", portStateTone("taken") === "critical");
check("blocked is a problem", portStateTone("blocked") === "critical");
check("nothing listening is a warning", portStateTone("closed") === "busy");
check("off has no tone to shout with", portStateTone("off") === "none");
check("a single port is written as itself", portsRangeLabel([3000]) === "3000");
check("a range is written from its lowest to its highest", portsRangeLabel([8100, 8000]) === "8000–8100");
check("no ports is an empty string, not `undefined`", portsRangeLabel([]) === "");
check(
  "every state a row can be in has a label and a tone",
  (["open", "blocked", "taken", "closed", "off"] as const).every(
    (state) => typeof PORT_STATE_LABEL[state] === "string" && typeof portStateTone(state) === "string"
  )
);

/* -------------------------------------------------------- the probes */

section("Probing a port on this host");

async function liveProbes() {
  // A listener of our own on loopback: what probeListening must say yes about.
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  check("a bound port is found listening", await probeListening(port));

  // The sweep runs while the listener is still bound, so at least one port in it
  // must really be found busy — which is the whole point of the sweep.
  const swept = await sweepPorts(port, port + 20, { concurrency: 8 });
  check("a sweep finds the port that is really listening", swept.busy.includes(port), swept);

  await new Promise<void>((resolve) => server.close(() => resolve()));
  check(
    "and once closed, the same port is neither listening nor found by a sweep",
    !(await probeListening(port)) && !(await sweepPorts(port, port)).busy.includes(port),
    { port }
  );
  check("the sweep reports how many ports it covered", swept.probed === 21, swept);
  check("a range that fits under the cap is not reported as capped", swept.capped === false, swept);
  const capped = await sweepPorts(1, 65535, { cap: 16, concurrency: 4 });
  check("a range bigger than the cap is capped, and says so", capped.capped === true && capped.probed === 16, capped);
  check("the default cap is the documented one", SWEEP_CAP === 512, SWEEP_CAP);
  check("a range with nothing in it sweeps nothing", (await sweepPorts(9000, 8000)).probed === 0);
  check("and reports no busy ports rather than throwing", (await sweepPorts(9000, 8000)).busy.length === 0);

  const state = firewallState();
  check(
    "the firewall is read as one of the four known kinds",
    ["ufw", "firewalld", "none", "unreadable"].includes(state.kind),
    state
  );
  check("and it names the command it read, or nothing at all", typeof state.source === "string");
  check(
    "a firewall reporting no tooling at all is `unreadable`, not a pass",
    state.kind === "unreadable" ? state.source === "" : true,
    state
  );
  // The ports that matter to a real install, so the verdict on each is exercised
  // against whatever this host really has.
  for (const one of [3000, 80, 8000, 1935]) {
    const verdict = firewallAllows(state, one);
    check(
      `port ${one} gets a verdict (${verdict}) from this host's firewall`,
      ["allowed", "blocked", "unknown", "no-firewall"].includes(verdict),
      { port: one, verdict, kind: state.kind }
    );
  }
}

/* --------------------------------------------------- where it is shown */

section("The check is wired where an operator meets it");

const root = process.cwd();
const setupPage = fs.readFileSync(path.join(root, "src", "app", "setup", "page.tsx"), "utf8");
const serverSettings = fs.readFileSync(path.join(root, "src", "components", "server-settings.tsx"), "utf8");
const route = fs.readFileSync(path.join(root, "src", "app", "api", "setup", "ports", "route.ts"), "utf8");
const component = fs.readFileSync(path.join(root, "src", "components", "setup-port-check.tsx"), "utf8");
const e2e = fs.readFileSync(path.join(root, "scripts", "verify-ports.ts"), "utf8");

check("the setup wizard shows the card", /<SetupPortCheck\b/.test(setupPage), setupPage.match(/SetupPortCheck[^\n]*/)?.[0]);
check(
  "and hands it the choice the operator is looking at, not the saved one",
  /<SetupPortCheck choice=\{panelPorts\}/.test(setupPage),
  setupPage.match(/<SetupPortCheck[^\n]*/)?.[0]
);
check("Admin → Server settings shows it too, for a finished install", /<SetupPortCheck\b/.test(serverSettings));
check("the card is a client component", /^"use client";/.test(component));
check("the card asks the route the server provides", component.includes("/api/setup/ports"));
check("a re-check asks for a fresh reading", component.includes("fresh=1"));
check(
  "the card folds its own browser probes into the server's rows",
  component.includes("applyBrowserResults"),
  "the browser half is what makes the provider's security group visible"
);
check("the card probes with no-cors, and says why", /mode: "no-cors"/.test(component));
check("and never probes an https page's plain-HTTP port", component.includes("window.location.protocol"));
check(
  "and reports the panel's own port as mapped when the page itself is on another port",
  component.includes('return "mapped"') && component.includes("internalPort") && component.includes("window.location.port"),
  component.split("\n").filter((line) => line.includes("mapped") || line.includes("internalPort"))
);
check(
  "the panel's own https port is probed over https, and only on the name the certificate was issued for",
  component.includes("isTlsPort(port)") &&
    component.includes("tlsDomain") &&
    /tlsDomain/.test(component) &&
    component.includes("certificate?.domain") &&
    !/port !== 443/.test(component),
  component.split("\n").filter((line) => line.includes("isTlsPort") || line.includes("tlsDomain"))
);
check("the card can be re-checked by hand", /Check again/.test(component) && component.includes("recheck"));

check("the route refuses a caller that names a port of its own choosing", !/searchParams\.get\("port"\)/.test(route));
check(
  "the one parameter it takes is the panel-port choice, normalised before use",
  route.includes("normalizePanelPortChoice") && route.includes('searchParams.get("choice")'),
  route.match(/searchParams\.get\([^)]*\)/g)
);
check("and closes once setup has run, to admins only", route.includes("setupState") && route.includes('role !== "admin"'));
check(
  "results are reused so re-rendering the wizard cannot sweep the range again",
  /TTL_MS = 10_000/.test(route) && route.includes("inFlight"),
  route.match(/TTL_MS[^\n]*/)?.[0]
);
check(
  "and the forced re-check has a floor of its own",
  /FRESH_GAP_MS = 2_000/.test(route),
  route.match(/FRESH_GAP_MS[^\n]*/)?.[0]
);
check("the cache cannot grow without bound", /cache\.size > 8/.test(route));
check("the route is never cached by the browser either", route.includes('"cache-control": "no-store"'));
check(
  "the wizard's own e2e check knows about the card's route",
  e2e.includes("api/setup/ports") || e2e.includes("port check"),
  "scripts/verify-ports.ts"
);

// The live half runs last, over real sockets, so the checks above are reported
// even if a probe cannot run on this host at all.
liveProbes()
  .then(() => {
    console.log(
      `\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error("\nlive probes could not run:", err);
    process.exit(1);
  });
