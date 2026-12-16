#!/usr/bin/env tsx
/**
 * Checks for the panel-ports surface — the answer to "my provider blocks port
 * 3000":
 *
 *   - `src/lib/panel-ports.ts` — the pure half: which choices exist, what a
 *     hand-written `PANEL_PORTS` means, which ports a choice resolves to against
 *     the port this process really binds, and the wording an operator reads.
 *   - `src/lib/panel-listener.ts` — the measured half: one real listener per
 *     extra port, proxying to the panel.
 *   - the three places an operator meets the choice: the setup wizard, Admin →
 *     Server settings (and the Server card on Admin → System overview), and
 *     `install.sh`.
 *
 *   npx tsx scripts/verify-ports.ts
 *
 * The pure checks pin what the choice *means*, which is what keeps the wizard,
 * the admin control, the installer and the run-time listener from disagreeing
 * about the same two ports. The live checks then bind a listener for real — on a
 * spare port pointed at a stand-in server, so the proxying, the `Host` header and
 * a request body are proved without a panel running — and through
 * `applyPanelPorts` against the port the choice actually asks for, and drive the
 * wizard's option group in a real browser.
 *
 * The port check the wizard and Admin → Server settings show sits beside the
 * choice — *is anything outside this machine able to reach these ports* — and is
 * driven here too, against the real route with a real admin session: the answer,
 * the rows, the summary, the unsaved choice it can be asked about, and the refusal
 * an anonymous caller gets. Its pure half and its own probes are checked in
 * `npx tsx scripts/verify-port-check.ts`.
 *
 * Port 80 on the test host decides which outcome the live half asserts: bound by
 * this process (root, or a host with nothing on 80), or refused — by the
 * privilege check, or by something already listening there. All three are real
 * outcomes an operator meets, and each is checked as itself rather than assumed.
 *
 * Everything that needs the panel or chromium **skips** rather than failing: an
 * empty sandbox is not a bug in the option.
 */

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { certKeyPath, certMeta, certPemPath } from "../src/lib/nginx";
import { chromium } from "@playwright/test";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import {
  DEFAULT_INTERNAL_PORT,
  DEFAULT_PANEL_PORT_CHOICE,
  PANEL_PORT_OPTIONS,
  PANEL_TLS_PORTS,
  isTlsPort,
  needsPrivilegedPort,
  normalizePanelPortChoice,
  panelPortChoiceLabel,
  panelPortOption,
  panelPortsSentence,
  portsLabel,
  privilegedPortNote,
  resolvePanelPorts,
} from "../src/lib/panel-ports";
// The panel half of the firewall wording: the command its port check prints for a
// blocked range is asserted below to be the one the installer runs, and the rules
// the panel adds itself are the same list again (src/lib/firewall.ts).
import { firewallRangeFix } from "../src/lib/port-check";
import { firewallCommands, firewallRuleLabel, firewallRules } from "../src/lib/firewall";
import {
  applyPanelPorts,
  closePanelListener,
  internalPanelPort,
  openPanelListener,
  panelCertificate,
  panelPortsReport,
  panelTlsReport,
  reloadPanelTls,
  stopPanelListeners,
  stopPanelTls,
} from "../src/lib/panel-listener";

let checks = 0;
let failures = 0;
let skipped = 0;

function check(name: string, ok: boolean, extra?: unknown): void {
  checks += 1;
  if (ok) console.log(`  PASS  ${name}`);
  else {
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

/* ---------------------------------------------------------------------- pure */

section("The choices — which ports exist, and what they are called");

check(
  "the default is the panel's own port and nothing else",
  DEFAULT_PANEL_PORT_CHOICE === "3000" &&
    panelPortOption(DEFAULT_PANEL_PORT_CHOICE).extraPorts.length === 0
);
check(
  "three choices, and the ids are the ones the wizard posts",
  PANEL_PORT_OPTIONS.map((option) => option.id).join(",") === "3000,80+3000,80+443+3000" &&
    PANEL_PORT_OPTIONS.every((option) => option.id === normalizePanelPortChoice(option.id)),
  PANEL_PORT_OPTIONS.map((option) => option.id)
);
check(
  "the second one adds port 80 — and only port 80",
  JSON.stringify(panelPortOption("80+3000").extraPorts) === JSON.stringify([80])
);
check(
  "and is labelled with the two ports an operator knows",
  panelPortChoiceLabel("80+3000") === "80 and 3000" && panelPortChoiceLabel("3000") === "3000 only",
  [panelPortChoiceLabel("80+3000"), panelPortChoiceLabel("3000")]
);
// The third choice is the one the user's own report was about: streams answered
// over https (Icecast had the certificate) while the panel's domain did not,
// because nothing on the host was listening on 443 at all.
check(
  "the third adds 443 beside 80, so the panel itself serves https",
  JSON.stringify(panelPortOption("80+443+3000").extraPorts) === JSON.stringify([80, 443]) &&
    PANEL_TLS_PORTS.join(",") === "443" &&
    isTlsPort(443) &&
    !isTlsPort(80),
  panelPortOption("80+443+3000").extraPorts
);
check(
  "and says it needs a certificate first, rather than promising https outright",
  /Admin \u2192 SSL/.test(panelPortOption("80+443+3000").detail) &&
    /certificate/.test(panelPortOption("80+443+3000").detail) &&
    panelPortChoiceLabel("80+443+3000") === "80, 443 and 3000",
  panelPortOption("80+443+3000").detail
);
check(
  "the sentence for the choice names the https port and where the certificate comes from",
  panelPortsSentence(resolvePanelPorts({ choice: "80+443+3000", internalPort: 3000 })).includes("https on 443") &&
    panelPortsSentence(resolvePanelPorts({ choice: "80+443+3000", internalPort: 3000 })).includes("443"),
  panelPortsSentence(resolvePanelPorts({ choice: "80+443+3000", internalPort: 3000 }))
);
check(
  "every option says what it does in a sentence",
  PANEL_PORT_OPTIONS.every((option) => option.detail.length > 40 && option.label.length > 0),
  PANEL_PORT_OPTIONS.map((option) => option.detail.length)
);
check(
  "the option to pick when 3000 is blocked names port 80 and the reason",
  /port 80/.test(panelPortOption("80+3000").detail) && /block/.test(panelPortOption("80+3000").detail),
  panelPortOption("80+3000").detail
);

section("Reading a choice — what a hand-written PANEL_PORTS means");

const accepted: Array<[unknown, string]> = [
  ["3000", "3000"],
  ["3000 ", "3000"],
  ["80+3000", "80+3000"],
  ["80,3000", "80+3000"],
  ["80, 3000", "80+3000"],
  ["3000 80", "80+3000"],
  ["3000+80", "80+3000"],
  ["both", "80+3000"],
  ["ALL", "80+3000"],
  // A bare 80 means "and port 80 too": the panel cannot stop serving the port
  // its process was started on, and saying otherwise would be a lie.
  ["80", "80+3000"],
  ["80 only", "80+3000"],
  ["PORT 80", "80+3000"],
  [":80", "80+3000"],
  // A mention of 443 means "serve https from the panel itself", and brings 80
  // with it: an http request that gets redirected to https has to land somewhere.
  ["443", "80+443+3000"],
  ["443+3000", "80+443+3000"],
  ["80,443,3000", "80+443+3000"],
  ["3000 80 443", "80+443+3000"],
  ["443 only", "80+443+3000"],
];
for (const [input, expected] of accepted) {
  check(
    `${JSON.stringify(input)} reads as ${expected}`,
    normalizePanelPortChoice(input) === expected,
    normalizePanelPortChoice(input)
  );
}

const refused: unknown[] = ["", "   ", "3000 only", "8080", "8000", "8443", "yes", null, undefined, 80, 3000, {}];
for (const input of refused) {
  check(
    `${JSON.stringify(input)} becomes the default rather than an error`,
    normalizePanelPortChoice(input) === DEFAULT_PANEL_PORT_CHOICE,
    normalizePanelPortChoice(input)
  );
}
check(
  "a port that merely contains 80 (8080, 8000) is not mistaken for port 80",
  normalizePanelPortChoice("8080") === "3000" && normalizePanelPortChoice("8000") === "3000"
);
check(
  "nor is 8443 mistaken for 443, so nothing binds a port nobody asked for",
  normalizePanelPortChoice("8443") === "3000" && normalizePanelPortChoice("14430") === "3000"
);

section("Resolving a choice — against the port this process really binds");

const own = resolvePanelPorts({ choice: "3000", internalPort: 3000 });
check(
  "the default opens nothing extra",
  own.internalPort === 3000 && JSON.stringify(own.extra) === "[]" && JSON.stringify(own.desired) === "[3000]",
  own
);

const both = resolvePanelPorts({ choice: "80+3000", internalPort: 3000 });
check(
  "on the installer's port, the choice adds exactly port 80",
  JSON.stringify(both.extra) === "[80]" && both.desired.includes(3000) && both.desired.includes(80),
  both
);
check("and the panel's own port is always the first it answers on", both.desired[0] === 3000, both.desired);

const moved = resolvePanelPorts({ choice: "80+3000", internalPort: 8080 });
check(
  "an install on another PANEL_PORT still gets port 80, and keeps its own",
  JSON.stringify(moved.extra) === "[80]" && moved.desired.includes(8080),
  moved
);

const already = resolvePanelPorts({ choice: "80+3000", internalPort: 80 });
check(
  "a process already on port 80 binds nothing twice",
  JSON.stringify(already.extra) === "[]" && JSON.stringify(already.desired) === "[80]",
  already
);

check(
  "a nonsense internal port falls back to 3000 instead of inventing one",
  resolvePanelPorts({ choice: "80+3000", internalPort: 0 }).internalPort === DEFAULT_INTERNAL_PORT &&
    resolvePanelPorts({ choice: "80+3000", internalPort: Number.NaN }).internalPort === DEFAULT_INTERNAL_PORT &&
    resolvePanelPorts({ choice: "80+3000", internalPort: 70000 }).internalPort === DEFAULT_INTERNAL_PORT &&
    resolvePanelPorts({ choice: "80+3000", internalPort: null }).internalPort === DEFAULT_INTERNAL_PORT
);
check(
  "no input at all is the default choice on the default port",
  JSON.stringify(resolvePanelPorts()) ===
    JSON.stringify({ choice: "3000", internalPort: 3000, desired: [3000], extra: [] }),
  resolvePanelPorts()
);

section("The wording — ports, privileges and the sentence about them");

check("two ports read as a pair", portsLabel([80, 3000]) === "80 and 3000", portsLabel([80, 3000]));
check("one port reads as itself", portsLabel([3000]) === "3000");
check("three are a list, not an and-chain of nothing", portsLabel([80, 443, 3000]) === "80, 443 and 3000");
check("no ports reads as nothing, not as \"undefined\"", portsLabel([]) === "" && portsLabel([Number.NaN, 0, -1]) === "");

check(
  "a privileged port carries an explanation",
  privilegedPortNote(80).includes("privileged") && privilegedPortNote(80).includes("root"),
  privilegedPortNote(80)
);
check("an ordinary port carries none", privilegedPortNote(3000) === "" && privilegedPortNote(8080) === "");
check(
  "and the wizard only shows it for a choice that needs one",
  needsPrivilegedPort("80+3000") && !needsPrivilegedPort("3000") && !needsPrivilegedPort("nonsense")
);
check(
  "the sentence names the ports the panel is on, and that the extra one is a second listener",
  panelPortsSentence(both).includes("80") &&
    panelPortsSentence(both).includes("3000") &&
    panelPortsSentence(both).includes("second listener"),
  panelPortsSentence(both)
);
check(
  "with nothing extra it is one short sentence",
  panelPortsSentence(own) === "The panel answers on 3000.",
  panelPortsSentence(own)
);

/* ------------------------------------------------------------------- wiring */

section("Wiring — where an operator meets the choice");

const settings = read("src/lib/settings.ts");
check(
  "the choice is a stored setting, seeded from PANEL_PORTS",
  /panel_ports:\s*PANEL_PORTS_DEFAULT/.test(settings) &&
    /normalizePanelPortChoice\(process\.env\.PANEL_PORTS\)/.test(settings)
);

const instrumentation = read("src/instrumentation.ts");
check(
  "the saved choice is applied at boot",
  /applySavedPanelPorts/.test(instrumentation) && /panel-listener/.test(instrumentation)
);

const setupRoute = read("src/app/api/setup/route.ts");
check(
  "GET /api/setup answers with the current choice, so the wizard opens on it",
  /panelPorts:\s*normalizePanelPortChoice/.test(setupRoute) && /getSettings\(\["panel_ports"\]\)/.test(setupRoute)
);
check(
  "POST /api/setup saves and applies the chosen ports, and returns the outcome",
  /body\.panelPorts/.test(setupRoute) &&
    /setSetting\("panel_ports", choice\)/.test(setupRoute) &&
    /applyPanelPorts\(choice\)/.test(setupRoute) &&
    /^\s*panelPorts,\s*$/m.test(setupRoute)
);

const wizard = read("src/app/setup/page.tsx");
check(
  "the wizard draws the option group from the same table",
  /PANEL_PORT_OPTIONS\.map/.test(wizard) && /name="panel-ports"/.test(wizard)
);
check("and always sends the selected choice with the setup request", /payload\.panelPorts = panelPorts/.test(wizard));
check(
  "the done screen reports the ports, and says so when one could not be opened",
  /Panel ports/.test(wizard) && /portOutcome\.ok/.test(wizard) && /portsLabel\(portOutcome/.test(wizard)
);

const healthRoute = read("src/app/api/admin/health/route.ts");
check(
  "the admin health route reports the live ports and re-asserts them",
  /applyPanelPorts\(await getSetting\("panel_ports"\)\)/.test(healthRoute) && /^\s*panel,\s*$/m.test(healthRoute)
);

const adminCard = read("src/components/admin-health.tsx");
check(
  "the Server card names the ports the panel answers on",
  /label="Panel ports"/.test(adminCard) && /portsLabel\(health\.panel\.answering\)/.test(adminCard)
);
check(
  "and explains a chosen port that is not up — only when it really failed",
  /one\.state === "failed" && !health\.panel\.answering\.includes\(one\.port\)/.test(adminCard) &&
    !/one\.state !== "listening"/.test(adminCard),
  adminCard.slice(adminCard.indexOf("portProblems = "), adminCard.indexOf("portProblems = ") + 120)
);
// The overview is the first screen an operator sees, so it must not carry a
// failure that has stopped being true: a port that answers this panel's own
// /api/health is up whether or not this process owns the socket.
const listenerSource = read("src/lib/panel-listener.ts");
check(
  "a recorded bind failure is re-checked before it is printed",
  /if \(await panelAnswersOn\(port, isTlsPort\(port\)\)\)/.test(listenerSource) &&
    /state\.failures\.delete\(port\);\s*\n\s*state\.servedElsewhere\.set\(port, servedSentence\(port\)\)/.test(
      listenerSource
    ),
  listenerSource.slice(listenerSource.indexOf("The bind answer was recorded"), listenerSource.indexOf("The bind answer was recorded") + 120)
);

const settingsRoute = read("src/app/api/admin/settings/route.ts");
check(
  "Admin → Server settings can change the choice afterwards",
  /panelPorts\?: string/.test(settingsRoute) && /await applyPanelPorts\(choice\)/.test(settingsRoute)
);
const serverSettings = read("src/components/server-settings.tsx");
// A port another process holds is not this panel's failure to report. nginx in
// front of the panel is an ordinary deployment, and the old sentence ("Stop that
// service (or move it)") put a red "Port 80 is not open" on the overview of a
// panel whose proxy was doing its job — the operator's words were "false error".
check(
  "a port another service holds is a fact about the host, not a failure",
  /kind: "elsewhere"/.test(listenerSource) &&
    /state: "elsewhere"/.test(listenerSource) &&
    !/Stop that service/.test(listenerSource) &&
    /state === "elsewhere"/.test(serverSettings) &&
    !/one\.state !== "listening"\s*\n\s*\.map/.test(serverSettings),
  listenerSource.slice(listenerSource.indexOf("Something else owns the socket"), listenerSource.indexOf("Something else owns the socket") + 160)
);
// The overview keeps naming a port that really failed, however: a privileged port
// this process may not bind, or a TLS port with no certificate, is still worth a
// sentence and a way to the fix.
check(
  "a port that is not open is named on the overview with the reason it failed",
  /one\.detail/.test(adminCard) &&
    /privilegedPortNote\(one\.port\)/.test(adminCard) &&
    /href="\/admin\/settings#panel-ports"/.test(adminCard) &&
    /id="panel-ports"/.test(serverSettings) &&
    /one\.detail/.test(serverSettings),
  adminCard.slice(adminCard.indexOf("portProblems.length > 0"), adminCard.indexOf("portProblems.length > 0") + 160)
);
check(
  "and the card says the saved choice is retried without a restart",
  /tries the port again on every check/.test(serverSettings), 
);
check(
  "with a control that says the change applies immediately",
  /savePanelPorts/.test(serverSettings) &&
    /PANEL_PORT_OPTIONS\.map/.test(serverSettings) &&
    /Applies immediately/.test(serverSettings)
);
// The privilege note is a fact about this process, not about the choice: on the
// installer's service (root, or holding CAP_NET_BIND_SERVICE) port 80 opens fine
// and the note was simply wrong, so both screens ask the server first.
const setupWizard = read("src/app/setup/page.tsx");
check(
  "the privileged-port note is shown only when the panel really cannot bind one",
  /needsPrivilegedPort\(panelChoice\) && panelReport\?\.privileged === false/.test(serverSettings) &&
    /needsPrivilegedPort\(panelPorts\) && !canBindPrivileged/.test(setupWizard) &&
    /privileged: canBindLowPorts\(\)/.test(listenerSource),
  {
    settings: serverSettings.slice(serverSettings.indexOf("privileged === false") - 60, serverSettings.indexOf("privileged === false") + 20),
    wizard: setupWizard.slice(setupWizard.indexOf("canBindPrivileged") - 60, setupWizard.indexOf("canBindPrivileged") + 20),
  }
);

check(
  "a chosen 80/443 held by the distribution's nginx stops it and tries again",
  /function stopSystemNginx\(\)/.test(listenerSource) &&
    /wanted === 80 \|\| wanted === 443/.test(listenerSource) &&
    /portHolder\(wanted\) === "nginx"/.test(listenerSource) &&
    /stopSystemNginx\(\)\) outcome = await startListener/.test(listenerSource),
  listenerSource.split("\n").filter((line) => line.includes("stopSystemNginx")).slice(0, 4)
);
check(
  "and boot refreshes an existing nginx site that has a usable certificate",
  /nginxSitePath/.test(instrumentation) && /certificateUsable\(\)/.test(instrumentation) && /syncNginxSite\(\)/.test(instrumentation),
  instrumentation.split("\n").filter((line) => line.includes("syncNginxSite")).slice(0, 4)
);

/* -------------------------------------------- what is serving https, and where */

// The user-facing half of the fix: a certificate that reached the streams and
// nothing else has to be visible as exactly that. Four places an operator looks —
// the SSL page, the Panel ports card, Admin → System overview and the wizard's
// done screen — and each one reads the report from src/lib/panel-listener.ts
// rather than deciding for itself.
const sslRoute = read("src/app/api/admin/ssl/route.ts");
const sslPage = read("src/components/ssl-manager.tsx");
check(
  "the SSL page is told what the panel's own https is doing",
  /panelTls:\s*panelTlsReport\(\)/.test(sslRoute),
  sslRoute.split("\n").filter((line) => line.includes("panelTls"))
);
check(
  "and says it in the page body, not only in the JSON",
  /status\??\.panelTls/.test(sslPage) && /serving/.test(sslPage) && /sentence/.test(sslPage),
  sslPage.split("\n").filter((line) => line.includes("panelTls")).slice(0, 6)
);
check(
  "with the way to fix it: the Panel ports card and Admin → SSL linked together",
  /href="\/admin\/settings"/.test(sslPage) && /href="\/admin\/ssl"/.test(serverSettings),
  { ssl: sslPage.match(/href="[^"]*"/g)?.slice(0, 4), settings: serverSettings.match(/href="[^"]*"/g)?.slice(0, 4) }
);
check(
  "the Panel ports card says whether the panel is serving https for the domain",
  /panelReport\.tls/.test(serverSettings) && /tls\.sentence/.test(serverSettings),
  serverSettings.split("\n").filter((line) => line.includes("panelReport.tls"))
);
check(
  "Admin → System overview does too",
  /label="HTTPS"/.test(adminCard) && /health\.panel\.tls\?\.serving/.test(adminCard),
  adminCard.split("\n").filter((line) => line.includes("HTTPS"))
);
check(
  "and the wizard's done screen reports the https half of the choice",
  /portOutcome\??\.tls\??\.serving/.test(wizard),
  wizard.split("\n").filter((line) => line.includes("portOutcome"))
);
check(
  "Admin → Server settings answers the card with the same report type",
  /panelPorts:\s*\{[\s\S]{0,120}?report:\s*panelPortsReport\(\)/.test(settingsRoute),
  settingsRoute.split("\n").filter((line) => line.includes("report:"))
);

const installer = read("public/install.sh");
// The panel-ports half of the installer as one block: the checks below are about
// what those functions decide (which port is opened, which service is stopped),
// so a mention of "443" anywhere else in a 2000-line installer must not count.
const panelPortsDirectSection = (() => {
  const from = installer.indexOf("panel_port_80_wanted()");
  const to = installer.indexOf("# The ports that must be reachable from the internet");
  return from >= 0 && to > from ? installer.slice(from, to) : "";
})();
check(
  "the installer documents and accepts PANEL_PORTS",
  /PANEL_PORTS=3000/.test(installer) && /PANEL_PORTS="\$\{PANEL_PORTS:-3000\}"/.test(installer)
);
check(
  "and hands it to the panel it starts",
  /Environment=PANEL_PORTS=\$PANEL_PORTS/.test(installer) && /PANEL_PORTS="\$PANEL_PORTS" nohup/.test(installer)
);
check(
  "a host that asks for port 80 has that port opened on the firewall too",
  /panel_port_80_wanted\(\)/.test(installer) &&
    /panel_ports_direct\(\)/.test(installer) &&
    /none\)\s+printf '%s(?: %s)*' "\$\(panel_ports_direct\)"/.test(installer),
  installer.split("\n").filter((line) => line.includes("panel_ports_direct"))
);
check(
  "and a blocked-3000 host is what PANEL_PORTS=80+3000 is offered for",
  /Provider blocks port \$PANEL_PORT\? Re-run with PANEL_PORTS=80\+3000/.test(installer),
  installer.split("\n").filter((line) => line.includes("Re-run with"))
);
check(
  "the stock nginx that squats on port 80 is stopped so the panel can have it",
  /^release_web_ports\(\) \{/m.test(installer) &&
    /^\s*release_web_ports$/m.test(installer) &&
    /systemctl stop nginx/.test(installer),
  installer.split("\n").filter((line) => line.includes("release_web_ports"))
);
check(
  "port 443 is asked for the same way port 80 is, so a domain can answer over https",
  /^panel_port_443_wanted\(\) \{/m.test(installer) &&
    /\*",443,"\*\) return 0/.test(installer) &&
    panelPortsDirectSection.includes("443"),
  panelPortsDirectSection.split("\n")
);
check(
  "and the nginx holding 443 is what the panel's own https listener needs freed",
  /panel_port_443_wanted/.test(installer) &&
    /the panel answers on \$held itself, so nginx is stopped/.test(installer),
  installer.split("\n").filter((line) => line.includes("stopped"))
);

const pkg = read("package.json");
check("the check is a saved script", /"verify:ports":\s*"tsx scripts\/verify-ports\.ts"/.test(pkg));
check("and the README documents the feature", /PANEL_PORTS=80\+3000/.test(read("README.md")));

/* ---------------------------------------------------------------------------
 * The installer's own port-80 logic, run rather than read
 * ------------------------------------------------------------------------ */
section("The installer's port-80 logic — the shell, executed");

// `install.sh` is a script that installs a server, so it cannot be *run* here —
// but the three small functions the feature rests on can be lifted out (the same
// trick scripts/verify-manifest.ts uses) and executed with stubbed side effects.
// That is the difference between "the words are there" and "the right command is
// issued in each state": a host that already has a proxy on port 80, or a panel
// that is already on 80, must not have its nginx stopped by us.
function lift(name: string): string {
  const match = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(installer);
  if (!match) throw new Error(`public/install.sh has no ${name}() function`);
  return match[0];
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "lsi-ports-"));
// Removed by the section's own `finally` (and by the firewall section's, which
// makes its own directory): nothing this file writes outlives the run.
try {
  const functionsFile = path.join(work, "functions.sh");
  fs.writeFileSync(
    functionsFile,
    `${["panel_port_80_wanted", "panel_port_443_wanted", "panel_ports_direct", "release_web_ports"]
      .map(lift)
      .join("\n\n")}\n`
  );
  const harness = path.join(work, "harness.sh");
  fs.writeFileSync(
    harness,
    `#!/bin/sh
set -eu
# Nothing is installed or stopped for real: \`x\` is the installer's own
# run-or-print wrapper, and here it prints, so what it *would* run is the output.
say() { :; }
info() { :; }
warn() { printf 'WARN %s\\n' "$*" >&2; }
x() { printf 'RUN %s\\n' "$*" ; }
# Stand-ins for the host's service manager: systemd exists, and nginx is active.
systemctl() { return 0; }
command -v systemctl >/dev/null 2>&1
. "${functionsFile}"
PROXY_MODE="$1"
PANEL_PORTS="$2"
PANEL_PORT="$3"
SUDO=""
DRY_RUN="0"
release_web_ports
printf 'DIRECT %s\\n' "$(panel_ports_direct)"
`
  );

  /** What the installer would do, given the mode, PANEL_PORTS and PANEL_PORT. */
  function installerRun(proxyMode: string, ports: string, panelPort: string): { stopped: boolean; direct: string } {
    const out = execFileSync("sh", [harness, proxyMode, ports, panelPort], { encoding: "utf8" });
    return {
      stopped: /RUN .*systemctl stop nginx/.test(out),
      direct: out.split("\n").find((line) => line.startsWith("DIRECT "))?.slice("DIRECT ".length) ?? "",
    };
  }

  const stock = installerRun("none", "3000", "3000");
  check(
    "a default install leaves nginx alone, and opens only the panel's port",
    !stock.stopped && stock.direct === "3000",
    stock
  );
  const asking = installerRun("none", "80+3000", "3000");
  check(
    "an install that asks for port 80 stops the stock nginx to free it",
    asking.stopped && asking.direct === "3000 80",
    asking
  );
  const moved = installerRun("none", "80+3000", "8080");
  check(
    "and does so from another PANEL_PORT too",
    moved.stopped && moved.direct === "8080 80",
    moved
  );
  const proxied = installerRun("nginx", "80+3000", "3000");
  check(
    "behind a proxy it does not fight the proxy for port 80",
    !proxied.stopped,
    proxied
  );
  const onEighty = installerRun("none", "80+3000", "80");
  check(
    "and a panel already on port 80 does not have nginx stopped for it",
    !onEighty.stopped && onEighty.direct === "80",
    onEighty
  );

  // Port 443 is the port the user's own complaint was about: the certificate was
  // issued for the streams and nothing on the host answered https for the panel's
  // domain. So the installer has to open it, free it from nginx, and — when the
  // host already has a proxy — leave the proxy alone.
  const https = installerRun("none", "80+443+3000", "3000");
  check(
    "an install that asks for https stops nginx and opens 3000, 80 and 443",
    https.stopped && https.direct === "3000 80 443",
    https
  );
  const httpsAlone = installerRun("none", "443", "3000");
  check(
    "and `443` on its own means the same, exactly as `80` does",
    httpsAlone.stopped && httpsAlone.direct === "3000 443",
    httpsAlone
  );
  const httpsOtherPort = installerRun("none", "80+443+3000", "8080");
  check(
    "both privileged ports are named beside a moved panel port",
    httpsOtherPort.stopped && httpsOtherPort.direct === "8080 80 443",
    httpsOtherPort
  );
  const httpsBehindProxy = installerRun("nginx", "80+443+3000", "3000");
  check(
    "and behind a proxy the installer does not fight it for 443 either",
    !httpsBehindProxy.stopped,
    httpsBehindProxy
  );
  const onEightyWithHttps = installerRun("none", "80+443+3000", "80");
  check(
    "a panel already on 80 still has nginx stopped when it wants 443 too",
    onEightyWithHttps.stopped && onEightyWithHttps.direct === "80 443",
    onEightyWithHttps
  );
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

/* ---------------------------------------------------------------------------
 * The installer's firewall step, run rather than read
 * ------------------------------------------------------------------------ */
section("The installer's firewall rules — the shell, executed");

// `open_firewall` is the installer half of the panel's port check: it has to open
// the same ports the check measures (the panel's own, the station range, FTP's
// control and passive ports, the RTMP ingest), in the syntax each firewall really
// wants. Run against stubbed ufw/firewall-cmd binaries so what it *would* run is
// the evidence — and so this never touches the machine it runs on.
const fwWork = fs.mkdtempSync(path.join(os.tmpdir(), "lsi-firewall-"));
try {
  const funcs = [
    "panel_port_80_wanted",
    "panel_port_443_wanted",
    "panel_ports_direct",
    "panel_exposure_ports",
    "public_ports",
    "valid_port",
    "firewall_single_ports",
    "firewall_ranges",
    "firewall_list",
    "open_firewall",
  ];
  const functionsFile = path.join(fwWork, "firewall-functions.sh");
  fs.writeFileSync(functionsFile, `${funcs.map(lift).join("\n\n")}\n`);

  // Stand-ins for the two firewalls. `open_firewall` runs its queries (not via
  // `x`), so these are what decide which branch it takes.
  const binUfw = path.join(fwWork, "bin-ufw");
  const binFirewalld = path.join(fwWork, "bin-firewalld");
  const binNone = path.join(fwWork, "bin-none");
  for (const dir of [binUfw, binFirewalld, binNone]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(binUfw, "ufw"),
    `#!/bin/sh\n# A stand-in for ufw: the only query the installer makes is \`ufw status\`.\ncase "$1" in status) printf 'Status: %s\\n' "\${UFW_STATUS:-active}" ;; *) : ;; esac\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(binFirewalld, "firewall-cmd"),
    `#!/bin/sh\ncase "$1" in --state) printf 'running\\n' ;; *) : ;; esac\n`,
    { mode: 0o755 }
  );

  const harness = path.join(fwWork, "firewall-harness.sh");
  fs.writeFileSync(
    harness,
    `#!/bin/sh
set -eu
say() { :; }
info() { printf 'INFO %s\\n' "$*"; }
warn() { printf 'WARN %s\\n' "$*" >&2; }
# The installer's own run-or-print wrapper: printing is what makes the rules it
# would add the output of this harness.
x() { printf 'RUN %s\\n' "$*" ; }
. "${functionsFile}"
PROXY_MODE="$1"
PANEL_PORTS="$2"
PANEL_PORT="$3"
VIDEO_RTMP_PORT="$4"
SRS_RTMP_PORT="1936"
RED5_RTMP_PORT="1937"
RED5_FREE_RTMP_PORT="1939"
NGINX_RTMP_PORT="1938"
STATION_PORT_MIN="$5"
STATION_PORT_MAX="$6"
FTP_PORT="$7"
FTP_PASSIVE_MIN="$8"
FTP_PASSIVE_MAX="$9"
OPEN_FTP="\${10}"
OPEN_FIREWALL="\${11}"
SUDO=""
DRY_RUN="0"
FIREWALL_LINE=""
open_firewall
printf 'LIST %s\\n' "$(firewall_list)"
printf 'LINE %s\\n' "$FIREWALL_LINE"
printf 'EXPOSURE %s\\n' "$(panel_exposure_ports)"
`
  );

  /** One run of the installer's firewall step, with stubbed firewalls. */
  function firewallRun(
    kind: "ufw" | "firewalld" | "none",
    over: Partial<{
      proxyMode: string;
      panelPorts: string;
      panelPort: string;
      rtmp: string;
      min: string;
      max: string;
      ftpPort: string;
      ftpMin: string;
      ftpMax: string;
      openFtp: string;
      openFirewall: string;
    }> = {}
  ) {
    const args = {
      proxyMode: "none",
      panelPorts: "3000",
      panelPort: "3000",
      rtmp: "1935",
      min: "8000",
      max: "8999",
      ftpPort: "2121",
      ftpMin: "21100",
      ftpMax: "21110",
      openFtp: "1",
      openFirewall: "1",
      ...over,
    };
    const bin = kind === "ufw" ? binUfw : kind === "firewalld" ? binFirewalld : binNone;
    const out = execFileSync(
      "sh",
      [harness, args.proxyMode, args.panelPorts, args.panelPort, args.rtmp, args.min, args.max, args.ftpPort, args.ftpMin, args.ftpMax, args.openFtp, args.openFirewall],
      // PATH is replaced (not extended) so the stubs are the only firewalls this
      // harness can find; the rest of the environment is not inherited, so nothing
      // in it can change which branch the installer takes.
      { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: fwWork } as unknown as NodeJS.ProcessEnv }
    );
    // `x` prints the installer's own command string, which starts with SUDO —
    // empty here, so the line comes back with a leading space to trim.
    const runs = out
      .split("\n")
      .filter((line) => line.startsWith("RUN "))
      .map((line) => line.slice(4).trim());
    return {
      runs,
      list: out.split("\n").find((line) => line.startsWith("LIST "))?.slice(5) ?? "",
      line: out.split("\n").find((line) => line.startsWith("LINE "))?.slice(5) ?? "",
      exposure: out.split("\n").find((line) => line.startsWith("EXPOSURE "))?.slice(9) ?? "",
    };
  }

  const ufwRun = firewallRun("ufw");
  check(
    "a default install opens the panel port, all RTMP ingests and FTP's control port in ufw",
    ["ufw allow 3000/tcp", "ufw allow 1935/tcp", "ufw allow 1936/tcp", "ufw allow 1937/tcp", "ufw allow 1939/tcp", "ufw allow 1938/tcp", "ufw allow 2121/tcp"].every((rule) => ufwRun.runs.includes(rule)),
    ufwRun.runs
  );
  check(
    "and opens the station range and FTP's passive range as ranges, in ufw's own colon syntax",
    ufwRun.runs.includes("ufw allow 8000:8999/tcp") && ufwRun.runs.includes("ufw allow 21100:21110/tcp"),
    ufwRun.runs
  );
  check(
    "one rule per port or range — no rule is issued twice",
    new Set(ufwRun.runs).size === ufwRun.runs.length,
    ufwRun.runs
  );
  check(
    "and the range rules are not also written one port at a time",
    !ufwRun.runs.some((rule) => /ufw allow 80\d\d\/tcp/.test(rule)),
    ufwRun.runs
  );
  check(
    "the summary names every port and range it opened",
    ufwRun.line === "ufw: allowed 3000 1935 1936 1937 1939 1938 2121 8000:8999 21100:21110/tcp",
    ufwRun.line
  );

  // firewalld writes a range with a dash where ufw writes a colon — the one
  // substitution that has to be right, because the wrong one adds no rule at all.
  const fwdRun = firewallRun("firewalld");
  check(
    "firewalld gets the same ports, with `--permanent`",
    fwdRun.runs.includes("firewall-cmd --permanent --add-port=3000/tcp") &&
      fwdRun.runs.includes("firewall-cmd --permanent --add-port=1935/tcp") &&
      fwdRun.runs.includes("firewall-cmd --permanent --add-port=1936/tcp") &&
      fwdRun.runs.includes("firewall-cmd --permanent --add-port=1937/tcp") &&
      fwdRun.runs.includes("firewall-cmd --permanent --add-port=1939/tcp") &&
      fwdRun.runs.includes("firewall-cmd --permanent --add-port=1938/tcp") &&
      fwdRun.runs.includes("firewall-cmd --permanent --add-port=2121/tcp"),
    fwdRun.runs
  );
  check(
    "and its ranges with a dash, never ufw's colon",
    fwdRun.runs.includes("firewall-cmd --permanent --add-port=8000-8999/tcp") &&
      fwdRun.runs.includes("firewall-cmd --permanent --add-port=21100-21110/tcp") &&
      !fwdRun.runs.some((rule) => rule.includes("8000:8999")),
    fwdRun.runs
  );
  check("and is reloaded once the rules are in", fwdRun.runs.filter((r) => r.endsWith("--reload")).length === 1, fwdRun.runs);
  check(
    "the rules are added before the reload, or they would not take effect",
    fwdRun.runs.indexOf("firewall-cmd --reload") === fwdRun.runs.length - 1,
    fwdRun.runs
  );

  // With no host firewall the installer must not claim anything was opened: the
  // provider's security group is then the only thing in the way, which is exactly
  // what the panel's own rows say.
  const noneRun = firewallRun("none");
  check("with no ufw or firewalld, no rule is attempted", noneRun.runs.length === 0, noneRun.runs);
  check(
    "and the summary sends the operator to the provider with the list",
    noneRun.line.includes("no ufw or firewalld active here") && noneRun.line.includes("8000:8999"),
    noneRun.line
  );

  // Exposure: the panel's own ports depend on the mode; everything else does not.
  check(
    "behind nginx the panel's own rule is port 80, not 3000",
    firewallRun("ufw", { proxyMode: "nginx" }).runs.includes("ufw allow 80/tcp") &&
      !firewallRun("ufw", { proxyMode: "nginx" }).runs.includes("ufw allow 3000/tcp"),
    firewallRun("ufw", { proxyMode: "nginx" }).runs
  );
  check(
    "behind Caddy it is 80 and 443",
    ["ufw allow 80/tcp", "ufw allow 443/tcp"].every((rule) => firewallRun("ufw", { proxyMode: "caddy" }).runs.includes(rule)),
    firewallRun("ufw", { proxyMode: "caddy" }).runs
  );
  check(
    "a tunnel opens no port for the panel, but still opens the station range",
    !firewallRun("ufw", { proxyMode: "tunnel" }).runs.some((rule) => /ufw allow (3000|80|443)\/tcp/.test(rule)) &&
      firewallRun("ufw", { proxyMode: "tunnel" }).runs.includes("ufw allow 8000:8999/tcp"),
    firewallRun("ufw", { proxyMode: "tunnel" }).runs
  );
  check(
    "a host that asked for port 80 has it opened beside its own port",
    ["ufw allow 3000/tcp", "ufw allow 80/tcp"].every((rule) => firewallRun("ufw", { panelPorts: "80+3000" }).runs.includes(rule)),
    firewallRun("ufw", { panelPorts: "80+3000" }).runs
  );
  check(
    "and the summary says where the panel answers in each mode",
    firewallRun("ufw", { proxyMode: "caddy" }).exposure === "80/443" &&
      firewallRun("ufw", { proxyMode: "tunnel" }).exposure === "none" &&
      firewallRun("ufw", { panelPorts: "80+3000" }).exposure === "3000/80" &&
      firewallRun("ufw").exposure === "3000",
    [
      firewallRun("ufw", { proxyMode: "caddy" }).exposure,
      firewallRun("ufw", { proxyMode: "tunnel" }).exposure,
      firewallRun("ufw", { panelPorts: "80+3000" }).exposure,
      firewallRun("ufw").exposure,
    ]
  );

  // FTP is a panel setting that is off by default, and its listener binds
  // loopback until FTP_BIND is set — so opening (or not opening) its ports is the
  // operator's call, and skipping them must really skip both port and range.
  const noFtp = firewallRun("ufw", { openFtp: "0" });
  check(
    "OPEN_FTP=0 opens neither FTP's control port nor its passive range",
    !noFtp.runs.some((rule) => rule.includes("2121")) && !noFtp.runs.some((rule) => rule.includes("21100")),
    noFtp.runs
  );
  check(
    "while the station range and every RTMP ingest are opened either way",
    noFtp.runs.includes("ufw allow 8000:8999/tcp") &&
      noFtp.runs.includes("ufw allow 1935/tcp") &&
      noFtp.runs.includes("ufw allow 1936/tcp") &&
      noFtp.runs.includes("ufw allow 1937/tcp") &&
      noFtp.runs.includes("ufw allow 1939/tcp") &&
      noFtp.runs.includes("ufw allow 1938/tcp"),
    noFtp.list
  );
  check(
    "and the summary then does not promise FTP's ports",
    noFtp.list === "3000 1935 1936 1937 1939 1938 8000:8999",
    noFtp.list
  );

  // A host that manages its own rules must be able to say so and be believed.
  const selfManaged = firewallRun("ufw", { openFirewall: "0" });
  check("OPEN_FIREWALL=0 issues no rule at all", selfManaged.runs.length === 0, selfManaged.runs);
  check(
    "but still names every port that has to be opened by hand",
    selfManaged.line.includes("OPEN_FIREWALL=0") &&
      ["3000", "1935", "1936", "1937", "1939", "1938", "2121", "8000:8999", "21100:21110"].every((one) => selfManaged.line.includes(one)),
    selfManaged.line
  );

  // A typo must fail its own rule loudly, not be handed to ufw as-is (which would
  // add nothing and leave the rest of the install looking healthy).
  const badRange = firewallRun("ufw", { max: "90000" });
  check(
    "an impossible station range is refused, while the rules that are fine are still added",
    !badRange.runs.some((rule) => rule.includes("90000")) &&
      badRange.runs.includes("ufw allow 3000/tcp") &&
      badRange.runs.includes("ufw allow 21100:21110/tcp"),
    badRange.runs
  );
  check(
    "and the station range is missing from the summary rather than wrong in it",
    !badRange.line.includes("8000"),
    badRange.line
  );
  const inverted = firewallRun("ufw", { min: "9000", max: "8000" });
  check(
    "a reversed range opens nothing either",
    !inverted.runs.some((rule) => rule.includes("9000:8000")) && !inverted.line.includes("9000"),
    { runs: inverted.runs, line: inverted.line }
  );
  const badFtp = firewallRun("ufw", { ftpPort: "2121x" });
  check(
    "a non-numeric FTP port is left out instead of becoming a broken rule",
    !badFtp.runs.some((rule) => rule.includes("2121x")),
    badFtp.runs
  );
  check(
    "and the passive range and the station range are still opened around it",
    badFtp.runs.includes("ufw allow 21100:21110/tcp") && badFtp.runs.includes("ufw allow 8000:8999/tcp"),
    badFtp.runs
  );

  // The values are the panel's own, so the first install opens the ports the
  // panel's port check will measure. Drift here is a row that reads "not allowed
  // through the host firewall" on a host the installer claimed to have opened.
  const panelSettings = fs.readFileSync(path.join(process.cwd(), "src", "lib", "settings.ts"), "utf8");
  const panelDefault = (key: string): string =>
    new RegExp(`\\b${key}:\\s*"(\\d+)"`).exec(panelSettings)?.[1] ?? "";
  // The installer's `VAR="${VAR:-default}"` line: the default is what this reads.
  const installerDefault = (name: string): string =>
    new RegExp(`${name}="\\$\\{${name}:-([^}]*)\\}"`).exec(installer)?.[1] ?? "";
  check(
    "the installer's station range is the panel's own default",
    installerDefault("STATION_PORT_MIN") === panelDefault("port_min") &&
      installerDefault("STATION_PORT_MAX") === panelDefault("port_max"),
    { installer: [installerDefault("STATION_PORT_MIN"), installerDefault("STATION_PORT_MAX")], panel: [panelDefault("port_min"), panelDefault("port_max")] }
  );
  check(
    "and so are its FTP port and passive range",
    installerDefault("FTP_PORT") === panelDefault("ftp_port") &&
      installerDefault("FTP_PASSIVE_MIN") === panelDefault("ftp_passive_min") &&
      installerDefault("FTP_PASSIVE_MAX") === panelDefault("ftp_passive_max"),
    {
      installer: [installerDefault("FTP_PORT"), installerDefault("FTP_PASSIVE_MIN"), installerDefault("FTP_PASSIVE_MAX")],
      panel: [panelDefault("ftp_port"), panelDefault("ftp_passive_min"), panelDefault("ftp_passive_max")],
    }
  );

  check(
    "the summary's port list is built from those values, not typed out again",
    /OTHER_PORTS="\$STATION_PORT_MIN-\$STATION_PORT_MAX/.test(installer) &&
      !/8000-8999 \(stations\)/.test(installer),
    installer.split("\n").filter((line) => line.includes("OTHER_PORTS="))
  );
  check(
    "and the FTP note follows OPEN_FTP, so no promise is made for a skipped port",
    /if \[ "\$OPEN_FTP" = "1" \]; then\n  OTHER_PORTS=/.test(installer),
    installer.split("\n").filter((line) => line.includes("OTHER_PORTS"))
  );
  check(
    "the summary says where the firewall rules ended up",
    /Firewall   : \$FIREWALL_LINE/.test(installer) && /FIREWALL_LINE=""/.test(installer),
    "the line open_firewall() sets"
  );
  // The two halves have to name the *same* command: the installer runs a rule, and
  // the panel's port check prints the rule to run when one is missing. A range in
  // the wrong syntax is a rule that does nothing, in either place.
  check(
    "the command the port check prints for a blocked range is the one the installer ran",
    ufwRun.runs.includes("ufw allow 8000:8999/tcp") &&
      firewallRangeFix("ufw", 8000, 8999).includes("sudo ufw allow 8000:8999/tcp") &&
      firewallRangeFix("firewalld", 8000, 8999).includes("--add-port=8000-8999/tcp"),
    {
      installer: ufwRun.runs,
      panelUfw: firewallRangeFix("ufw", 8000, 8999),
      panelFirewalld: firewallRangeFix("firewalld", 8000, 8999),
    }
  );
  check(
    "both firewall steps are called on the fresh install and the update path",
    (installer.match(/^\s*open_firewall$/gm) ?? []).length === 2 &&
      (installer.match(/^\s*release_web_ports$/gm) ?? []).length === 1,
    (installer.match(/^\s*open_firewall$/gm) ?? []).length
  );
  check(
    "and a host that asked for 443 has it opened as well as 80",
    ["ufw allow 3000/tcp", "ufw allow 80/tcp", "ufw allow 443/tcp"].every((rule) =>
      firewallRun("ufw", { panelPorts: "80+443+3000" }).runs.includes(rule)
    ) &&
      firewallRun("ufw", { panelPorts: "80+443+3000" }).exposure === "3000/80/443",
    {
      runs: firewallRun("ufw", { panelPorts: "80+443+3000" }).runs,
      exposure: firewallRun("ufw", { panelPorts: "80+443+3000" }).exposure,
    }
  );
} finally {
  fs.rmSync(fwWork, { recursive: true, force: true });
}

/* --------------------------------------------- the panel's own firewall step */

// Admin → Server settings → Port check has a button next to "Check again", and
// the panel runs the same pass at boot (src/instrumentation.ts). Both go through
// `openHostFirewall` in src/lib/firewall.ts, whose rule list and commands are the
// panel half of the installer rules above: same ports, same syntax, so a host the
// installer opened and a host the panel opened are the same host.
section("The panel's firewall step — every port, in each firewall's own syntax");

const firewallFixture = firewallRules({
  panelPorts: [3000, 80, 443],
  stationMin: 8000,
  stationMax: 8999,
  ftp: { port: 2121, passiveMin: 21100, passiveMax: 21110 },
  videoPorts: [1935, 1936, 1937, 1939, 1938],
});
check(
  "the rule list is the installer's list: the panel's ports, every RTMP ingest, FTP and both ranges",
  firewallFixture.map(firewallRuleLabel).join(" ") ===
    "80/tcp 443/tcp 1935/tcp 1936/tcp 1937/tcp 1938/tcp 1939/tcp 2121/tcp 3000/tcp 8000–8999/tcp 21100–21110/tcp",
  firewallFixture.map(firewallRuleLabel)
);
check(
  "a panel port that falls inside the station range is listed once, not twice",
  firewallRules({ panelPorts: [8000, 3000], stationMin: 8000, stationMax: 8999, ftp: null, videoPorts: [] })
    .map(firewallRuleLabel)
    .join(" ") === "3000/tcp 8000–8999/tcp",
  firewallRules({ panelPorts: [8000, 3000], stationMin: 8000, stationMax: 8999, ftp: null, videoPorts: [] })
);
check(
  "FTP off and no station range leaves only what is really needed",
  firewallRules({ panelPorts: [3000], stationMin: 0, stationMax: 0, ftp: null, videoPorts: [] })
    .map(firewallRuleLabel)
    .join(" ") === "3000/tcp",
  firewallRules({ panelPorts: [3000], stationMin: 0, stationMax: 0, ftp: null, videoPorts: [] })
);

const ufwCommands = firewallCommands("ufw", firewallFixture);
check(
  "ufw gets `allow 3000/tcp` and its ranges with a colon",
  ufwCommands.some((one) => one.bin === "ufw" && one.args.join(" ") === "allow 3000/tcp") &&
    ufwCommands.some((one) => one.args.join(" ") === "allow 8000:8999/tcp") &&
    ufwCommands.some((one) => one.args.join(" ") === "allow 21100:21110/tcp"),
  ufwCommands.map((one) => `${one.bin} ${one.args.join(" ")}`)
);
check(
  "and no reload, because ufw applies a rule when it is added",
  !ufwCommands.some((one) => one.args.includes("--reload")),
  ufwCommands.map((one) => one.args.join(" "))
);

const fwdCommands = firewallCommands("firewalld", firewallFixture);
check(
  "firewalld gets `--permanent --add-port=…` with a dash in its ranges, never ufw's colon",
  fwdCommands.some((one) => one.args.join(" ") === "--permanent --add-port=8000-8999/tcp") &&
    fwdCommands.some((one) => one.args.join(" ") === "--permanent --add-port=80/tcp") &&
    !fwdCommands.some((one) => one.args.some((arg) => arg.includes("8000:8999"))),
  fwdCommands.map((one) => one.args.join(" "))
);
check(
  "and is reloaded exactly once, after the rules",
  fwdCommands.filter((one) => one.args.includes("--reload")).length === 1 &&
    fwdCommands[fwdCommands.length - 1].args.join(" ") === "--reload",
  fwdCommands.map((one) => one.args.join(" "))
);
check(
  "one command per rule — nothing is issued twice",
  new Set(ufwCommands.map((one) => one.args.join(" "))).size === ufwCommands.length,
  ufwCommands.map((one) => one.args.join(" "))
);
// Ports and rules are two doors: binding 80 and never telling ufw about it is
// the state the earlier "nothing was opened on port 80" reports came from. So
// every place that can change the panel's ports opens the firewall with them —
// the admin settings save, the setup wizard, and the boot pass — behind the one
// `firewallAuto()` guard, so `FIREWALL_AUTO=0` still means "leave my rules alone".
const portsSettings = read("src/app/api/admin/settings/route.ts");
check(
  "a saved ports choice opens the host firewall for it, not just the listeners",
  /openHostFirewall/.test(portsSettings) &&
    /firewallAuto\(\)/.test(portsSettings) &&
    portsSettings.indexOf("applyPanelPorts(choice)") < portsSettings.indexOf("openHostFirewall()"),
  portsSettings.slice(portsSettings.indexOf("applyPanelPorts(choice)"), portsSettings.indexOf("openHostFirewall()") + 20)
);
check(
  "the setup wizard opens it too, so a first install on 80 is reachable immediately",
  /openHostFirewall/.test(setupRoute) && /firewallAuto\(\)/.test(setupRoute),
  setupRoute.slice(setupRoute.indexOf("firewallAuto()"), setupRoute.indexOf("firewallAuto()") + 40)
);
check(
  "and the boot pass uses the same guard, so the three cannot disagree",
  /firewallAuto\(\)/.test(read("src/instrumentation.ts")) &&
    /export function firewallAuto\(\): boolean/.test(read("src/lib/firewall.ts")),
  read("src/instrumentation.ts").slice(0, 0) || "firewallAuto()"
);

/* ------------------------------------------------------------- the live half */

/** A free port on this host, asked of the kernel rather than guessed. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** Where the panel under test is. */
const BASE = process.env.PANEL_URL || `http://127.0.0.1:${DEFAULT_INTERNAL_PORT}`;

async function panelIsUp(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * A request made with `node:http` rather than `fetch`, because `Host` is a
 * forbidden header name in the Fetch standard — and a test that checks the Host
 * header is passed through has to be able to set one.
 */
function request(
  port: number,
  options: { path: string; method?: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string; failed: boolean }> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: options.path,
        method: options.method ?? "GET",
        headers: options.headers,
        timeout: 10_000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body, failed: false }));
      }
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ status: 0, headers: {}, body: "", failed: true }));
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

async function listenerChecks(): Promise<void> {
  section("Live · a listener, proxying to a stand-in server");

  // The stand-in plays the panel's part: it records what it received, so the
  // things that must pass through untouched (the Host header most of all) can be
  // asserted without a panel that keeps its own state.
  const seen: Array<{ host: string; url: string; method: string; proto: string; forHeader: string; body: string }> = [];
  const target = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      seen.push({
        host: String(req.headers.host ?? ""),
        url: req.url ?? "",
        method: req.method ?? "",
        proto: String(req.headers["x-forwarded-proto"] ?? ""),
        forHeader: String(req.headers["x-forwarded-for"] ?? ""),
        body,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ seen: seen[seen.length - 1] }));
    });
  });

  const targetPort = await freePort();
  await new Promise<void>((resolve) => target.listen(targetPort, "127.0.0.1", resolve));
  let proxyPort = await freePort();
  if (proxyPort === targetPort) proxyPort = await freePort();

  try {
    const opened = await openPanelListener(proxyPort, targetPort);
    check("a listener binds the port it is given", opened.state === "listening", opened);
    check(
      "and says what it is doing in a sentence",
      opened.detail.includes(String(proxyPort)) && opened.detail.includes(String(targetPort)),
      opened.detail
    );

    // The request is made with a Host the stand-in can recognise: the whole point
    // of the passthrough is that the panel sees the name a visitor typed, not the
    // loopback address it is proxied to.
    const answered = await request(proxyPort, {
      path: "/s/kiosk-fm?x=1",
      headers: { Host: "radio.example.com" },
    });
    check("the request reaches the target and the response comes back", answered.status === 200, answered.status);
    const got = JSON.parse(answered.body || "{}") as { seen?: { host?: string; url?: string; proto?: string } };
    check(
      "the visitor's Host is passed through untouched (stream links, OAuth callbacks)",
      got.seen?.host === "radio.example.com",
      got.seen?.host
    );
    check("with the path and query intact", got.seen?.url === "/s/kiosk-fm?x=1", got.seen?.url);
    check("and the scheme it arrived on recorded", got.seen?.proto === "http", got.seen?.proto);
    check("and the client address recorded for the app's own logs", (seen[0]?.forHeader ?? "").length > 0, seen[0]?.forHeader);

    const payload = JSON.stringify({ name: "Kiosk FM" });
    const posted = await request(proxyPort, {
      path: "/api/account",
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), Host: "radio.example.com" },
      body: payload,
    });
    check("a request body is forwarded, not dropped", posted.status === 200, posted.status);
    check("whole and unchanged", seen[seen.length - 1]?.body === payload, seen[seen.length - 1]?.body);

    const counted = await openPanelListener(proxyPort, targetPort);
    check("the listener counts what it has forwarded", counted.requests >= 2, counted.requests);

    await closePanelListener(proxyPort);
    check("closing it really closes the port", (await request(proxyPort, { path: "/api/health" })).failed);
    check(
      "and it is gone from the report",
      !panelPortsReport().extra.some((one) => one.port === proxyPort)
    );
  } finally {
    await stopPanelListeners();
    await new Promise<void>((resolve) => target.close(() => resolve()));
  }
}

/** The first free port below 1024 — the range that needs a privilege at all. */
async function freePrivilegedPort(): Promise<number | null> {
  for (const port of [81, 82, 83, 84, 85]) {
    const free = await new Promise<boolean>((resolve) => {
      const probe = net.createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, "0.0.0.0", () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  return null;
}

async function appliedChecks(): Promise<void> {
  section("Live · the choice applied for real");

  const chosen = await applyPanelPorts("80+3000");
  check(
    "the choice resolves against the port this process binds",
    chosen.choice === "80+3000" && chosen.internalPort === internalPanelPort(),
    { choice: chosen.choice, internalPort: chosen.internalPort }
  );
  check("port 80 is the one it tries to add", chosen.extra.length === 1 && chosen.extra[0].port === 80, chosen.extra);
  check(
    "the panel's own port is answered on either way",
    chosen.answering[0] === chosen.internalPort,
    chosen.answering
  );

  const through80 = await request(80, { path: "/api/health" });
  if (chosen.ok) {
    // This host let the process bind port 80 — the feature, end to end.
    check("port 80 is bound and a request on it is answered by the panel", through80.status === 200, through80.status);
    check(
      "with the panel's own answer, not a placeholder page",
      /"ok"\s*:\s*true/.test(through80.body),
      through80.body.slice(0, 120)
    );
    const direct = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(15_000) });
    check("while the panel's own port keeps working", direct.status === 200, direct.status);
  } else {
    // Port 80 is not ours: either the process may not bind it (not root), or
    // something else — nginx on a stock host — already holds it. Both are states
    // an operator meets, and both must come back as a sentence.
    check(
      "a port 80 that cannot be taken is reported as a sentence, not a crash",
      /privileged|permission denied|already listening/.test(chosen.extra[0].detail),
      chosen.extra[0].detail
    );
    check(
      "the panel is unaffected: it still answers on its own port and says so",
      chosen.answering.join(",") === String(chosen.internalPort) && (await panelIsUp()),
      { answering: chosen.answering, up: await panelIsUp() }
    );
  }

  // Port 80 may be held by something else on the test host (nginx, on a stock
  // host), so the very same listener is also pointed at the panel itself on a
  // spare port: that proves an extra port really serves *this* panel — its JSON
  // and its pages — without depending on port 80 being free here.
  const spare = await freePort();
  try {
    await openPanelListener(spare, internalPanelPort());
    const api = await request(spare, { path: "/api/health", headers: { Host: `127.0.0.1:${spare}` } });
    check(
      "an extra port pointed at the panel answers with the panel's own reply",
      api.status === 200 && /"ok"\s*:\s*true/.test(api.body),
      api.body.slice(0, 120)
    );
    const page = await request(spare, { path: "/", headers: { Host: "radio.example.com" } });
    check(
      "and serves its pages, not a placeholder",
      page.status === 200 && /LetsStreamIt/.test(page.body),
      { status: page.status, head: page.body.slice(0, 60) }
    );
  } finally {
    await closePanelListener(spare);
  }

  // The capability the whole feature rests on is binding a *privileged* port. On
  // a stock test host port 80 is already spoken for (nginx), so the same thing is
  // tried on another port below 1024: with the privilege it serves the panel, and
  // without it the panel still needs the sentence rather than a crash. Either way
  // the environment decides, so neither outcome is a bug in this code.
  const privileged = await freePrivilegedPort();
  if (privileged === null) {
    skip("a privileged port serves the panel just as port 80 would", "no port below 1024 is free on this host");
  } else {
    const opened = await openPanelListener(privileged, internalPanelPort());
    if (opened.state !== "listening") {
      skip(
        "a privileged port serves the panel just as port 80 would",
        `this host would not let the process bind :${privileged} — ${opened.detail}`
      );
    } else {
      const answer = await request(privileged, { path: "/api/health" });
      check(
        `a privileged port (:${privileged}) is bound and serves the panel`,
        answer.status === 200 && /"ok"\s*:\s*true/.test(answer.body),
        { status: answer.status, head: answer.body.slice(0, 80) }
      );
    }
    await closePanelListener(privileged);
    // The socket-level half of "closed": a port only this process ever served
    // stops answering the moment its listener goes.
    check(
      `and :${privileged} stops answering once it is closed`,
      (await request(privileged, { path: "/api/health" })).failed
    );
  }

  const back = await applyPanelPorts("3000");
  check(
    "choosing the default again takes the extra port away",
    back.extra.length === 0 && back.ok && JSON.stringify(back.desired) === JSON.stringify([back.internalPort]),
    back
  );
  // Not a socket probe on 80: when the panel already answers there — its own
  // earlier process, a proxy in front, or this install's saved choice, which a
  // running panel applies at boot — a request still succeeds after *this*
  // listener is closed, and the old assertion called that a failure. "Released"
  // is a fact about what the panel wants, so it is read from the report; the
  // privileged port above is where the socket itself is watched.
  check(
    "and the panel stops wanting it",
    !panelPortsReport().extra.some((one) => one.port === 80) &&
      panelPortsReport().desired.join(",") === String(panelPortsReport().internalPort),
    panelPortsReport()
  );

  const saved = panelPortsReport();
  check(
    "the report is the live state, not a copy of the request",
    saved.choice === "3000" && saved.answering.join(",") === String(saved.internalPort),
    saved
  );
}

/**
 * The panel's own https — the half of "is my domain served over https" that no
 * reverse proxy was ever doing.
 *
 * The report a user files here is precise: the streams answered on `https://`
 * (Icecast had the certificate) while `https://<domain>` refused, because nothing
 * on the host was listening on 443. So what these checks pin is that 443 has a
 * *state* on a host whether or not a certificate exists — bound with the
 * certificate, or a sentence naming the certificate as the missing piece — and
 * never a silent absence that reads like "nothing to see here".
 */
async function panelTlsChecks(): Promise<void> {
  section("Live · the panel's own https for the domain");

  const certificate = panelCertificate();
  if (certificate.ok) {
    check(
      "the certificate is usable as a TLS pair, with the key stripped out of the chain",
      certificate.cert.includes("BEGIN CERTIFICATE") &&
        !certificate.cert.includes("PRIVATE KEY") &&
        certificate.key.includes("PRIVATE KEY"),
      { domain: certificate.domain, pemBytes: certificate.cert.length }
    );
  } else {
    check(
      "with no certificate on this host, the reason names Admin → SSL rather than nothing",
      /Admin → SSL/.test(certificate.detail),
      certificate.detail
    );
  }

  const before = panelTlsReport();
  check(
    "the report the SSL page renders always answers, with or without 443 in the choice",
    typeof before.sentence === "string" &&
      before.sentence.length > 30 &&
      Array.isArray(before.listeners) &&
      before.serving === before.listeners.some((one) => one.state === "listening"),
    before
  );

  // Point the panel at https for the domain as well, exactly as the wizard's
  // third choice does. Whether this host has a certificate decides the outcome —
  // and both outcomes are what an operator meets.
  const chosen = await applyPanelPorts("80+443+3000");
  try {
    check(
      "choosing 443 puts it in the ports the panel answers on",
      chosen.desired.includes(443),
      chosen
    );
    check(
      "and the ports report carries what is (or is not) serving https there",
      !!chosen.tls && chosen.tls.ports.includes(443),
      chosen.tls
    );
    const opened = chosen.extra.find((one) => one.port === 443);
    if (!opened) {
      check("443 comes back as a state, never as a missing row", false, chosen.extra.map((one) => one.port));
    } else if (opened.state === "listening") {
      check(
        "443 is bound and serves https with the certificate issued in Admin → SSL",
        /https:\/\//.test(opened.detail) && /certificate/.test(opened.detail),
        opened.detail
      );
      check("and the SSL page's own report says the panel is serving it", chosen.tls.serving, chosen.tls);
    } else {
      // No certificate yet, or something else holds 443 (a proxy on a test host).
      check(
        "a 443 that is not up says why in a sentence an operator can act on",
        /443/.test(opened.detail) && /certificate|already listening/.test(opened.detail),
        opened.detail
      );
      check(
        "while the panel's own port and the rest of the choice are unaffected",
        chosen.answering.includes(chosen.internalPort) && !chosen.tls.serving,
        { answering: chosen.answering, serving: chosen.tls.serving }
      );
    }

    // The step that used to be missing entirely: a certificate issued (or
    // renewed) has to reach the listener that serves the domain. On this host it
    // is a no-op or it brings 443 up — either way it answers, and it never throws.
    const applied = await reloadPanelTls();
    check(
      "applying a certificate to the panel's own https answers either way",
      applied.service === "panel HTTPS" && applied.detail.length > 20,
      applied
    );
    check(
      "and it agrees with the report about whether 443 is up",
      applied.ok === panelTlsReport().serving,
      { applied: applied.ok, serving: panelTlsReport().serving }
    );
  } finally {
    await applyPanelPorts("3000");
    await stopPanelTls();
  }
  check(
    "and with the default choice back, nothing of ours is left on 443",
    !panelTlsReport().serving && !panelPortsReport().extra.some((one) => one.port === 443),
    panelTlsReport()
  );
}

/**
 * A self-signed pair written where the panel looks for its certificate.
 *
 * `current.pem` is fullchain+key in one file (Icecast reads both halves from it)
 * and `current.key` is the key on its own, exactly as `acme.ts` writes them — so
 * this is the real shape the panel reads, not a convenient copy.
 */
function writeSelfSigned(dir: string, domain: string): { pem: string; key: string; meta: string } | null {
  const key = path.join(dir, "current.key");
  const pem = path.join(dir, "current.pem");
  const meta = path.join(dir, "current.json");
  try {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-keyout", key, "-out", path.join(dir, "chain.pem"), "-subj", `/CN=${domain}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }
    );
    const chain = fs.readFileSync(path.join(dir, "chain.pem"), "utf8");
    fs.writeFileSync(pem, `${chain}\n${fs.readFileSync(key, "utf8")}`);
    fs.rmSync(path.join(dir, "chain.pem"), { force: true });
    fs.writeFileSync(
      meta,
      JSON.stringify({ domain, identifiers: [domain], notAfter: new Date(Date.now() + 86_400_000).toISOString() })
    );
    return { pem, key, meta };
  } catch {
    return null;
  }
}

/** A real TLS request to the panel's own https port, refusing nothing. */
function httpsGet(port: number): Promise<{ status: number; body: string; cn: string; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/health",
        method: "GET",
        rejectUnauthorized: false,
        // No keep-alive: the point of the second call is a *new* handshake, and a
        // reused TLS connection would present the certificate read the first time
        // (which is also what makes a live renewal invisible to a client that
        // never re-connects).
        agent: false,
        headers: { Host: "radio.example.com" },
      },
      (res) => {
        // Read the peer certificate here, while the socket is still the response's
        // own — by `end` it may already be released.
        const peer = (res.socket as import("node:tls").TLSSocket | null)?.getPeerCertificate?.();
        let body = "";
        res.on("data", (chunk) => {
          body += String(chunk);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body,
            cn: String(peer?.subject?.CN ?? ""),
            fingerprint: String(peer?.fingerprint256 ?? ""),
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

/**
 * The listener that serves the certificate to a browser — proven, not assumed.
 *
 * This is the half the user's report was about: the certificate existed, it
 * reached Icecast (so the *streams* answered over https) and nothing on the host
 * was listening on 443 for the panel's domain. So a self-signed pair is written
 * where the panel looks for one — only on a host that has no certificate at all,
 * and removed again afterwards — the panel is pointed at 443, and the port is
 * driven with a real TLS client: it has to answer with this panel's own JSON, and
 * present the certificate that was just installed. The renewal case is then run
 * against the *same* living socket: a second pair is written, `reloadPanelTls()`
 * applies it, and the next handshake must present the new one — which is the
 * difference between "the file changed" and "the browser sees the new
 * certificate".
 *
 * Skipped, never failed, on a host that already has a certificate (this must not
 * touch one) or without openssl.
 */
async function panelTlsServingChecks(): Promise<void> {
  section("Live · https served on 443 from an installed certificate");

  const dir = path.dirname(certPemPath());
  const pristine = !fs.existsSync(certPemPath()) && !fs.existsSync(certKeyPath()) && !certMeta();
  if (!pristine) {
    skip(
      "443 serves the panel's own certificate after a renewal swaps it",
      `this host already has a certificate at ${certPemPath()} — the check will not touch it`
    );
    return;
  }

  const first = writeSelfSigned(dir, "radio.example.com");
  if (!first) {
    skip("443 serves the panel's own certificate after a renewal swaps it", "openssl could not issue a test certificate");
    return;
  }

  try {
    check(
      "the panel reads the pair it will serve (fullchain + key in one file, as acme.ts writes it)",
      panelCertificate().ok,
      panelCertificate()
    );

    const chosen = await applyPanelPorts("80+443+3000");
    const row = chosen.extra.find((one) => one.port === 443);
    if (row?.state !== "listening") {
      skip(
        "443 serves the panel's own certificate after a renewal swaps it",
        `this host would not let the process bind :443 — ${row?.detail ?? "no 443 row"}`
      );
      return;
    }
    check(
      "with a certificate on disk, 443 comes up (and does not depend on the other ports)",
      chosen.tls.serving && chosen.answering.includes(443),
      { tls: chosen.tls, answering: chosen.answering }
    );
    check(
      "and the sentence an operator reads names https and the domain",
      /https:\/\/radio\.example\.com/.test(row.detail),
      row.detail
    );

    const answered = await httpsGet(443);
    check(
      "a real TLS request to 443 is answered by this panel, not by a placeholder",
      answered.status === 200 && /"ok"\s*:\s*true/.test(answered.body),
      { status: answered.status, head: answered.body.slice(0, 80) }
    );
    check(
      "and the certificate presented is the one installed for the domain",
      answered.cn === "radio.example.com",
      { cn: answered.cn }
    );

    // A renewal: a different pair on disk, applied to the running listener.
    const second = writeSelfSigned(path.join(dir, "renewal"), "radio.example.com");
    if (!second) {
      skip("a renewal swaps the certificate on the living listener", "openssl failed the second time");
    } else {
      fs.copyFileSync(second.pem, first.pem);
      fs.copyFileSync(second.key, first.key);
      const applied = await reloadPanelTls();
      check(
        "applying a renewed certificate to the running listener reports what it did",
        applied.ok && /now serves the certificate/.test(applied.detail),
        applied
      );
      const renewed = await httpsGet(443);
      check(
        "and the next handshake presents the new certificate, with the port never dropped",
        renewed.fingerprint.length > 0 && renewed.fingerprint !== answered.fingerprint && renewed.status === 200,
        { before: answered.fingerprint, after: renewed.fingerprint }
      );
      check(
        "while the same listener kept serving (the swap happens on the socket)",
        panelPortsReport().extra.find((one) => one.port === 443)?.state === "listening" &&
          (panelPortsReport().extra.find((one) => one.port === 443)?.requests ?? 0) >= 2,
        panelPortsReport().extra.find((one) => one.port === 443)
      );
    }
  } finally {
    // The certificate this check invented is removed, and the panel is put back
    // on its own port: nothing here outlives the run, on any path.
    await applyPanelPorts("3000");
    await stopPanelTls();
    for (const file of [first.pem, first.key, first.meta]) fs.rmSync(file, { force: true });
    fs.rmSync(path.join(dir, "renewal"), { recursive: true, force: true });
  }

  check(
    "and the test certificate is gone, so the panel is exactly as it was found",
    !fs.existsSync(first.pem) && !fs.existsSync(first.key) && !certMeta() && !panelTlsReport().serving,
    { pem: fs.existsSync(first.pem), meta: !!certMeta() }
  );
}

async function panelChecks(): Promise<void> {
  section("Live · this panel's own ports");

  const health = (await (await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(20_000) })).json()) as {
    ok?: boolean;
  };
  check("/api/health answers on the panel's own port", health.ok === true, health);

  const pool = getPool();
  const admin = { id: randomUUID(), token: randomBytes(32).toString("hex") };
  try {
    await ensureMigrations();
    await pool.query(
      "INSERT INTO users(id,email,password_hash,name,role,email_verified) VALUES ($1,$2,'no-login-password','Ports checker','admin',true)",
      [admin.id, `verify-ports-${admin.id}@example.invalid`]
    );
    await pool.query(
      "INSERT INTO sessions(user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')",
      [admin.id, createHash("sha256").update(admin.token).digest("hex")]
    );

    const res = await fetch(`${BASE}/api/admin/health`, {
      headers: { Cookie: `lss_session=${admin.token}` },
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json()) as {
      panel?: {
        choice: string;
        internalPort: number;
        desired: number[];
        extra: Array<{ port: number; state: string; detail: string }>;
        answering: number[];
        ok: boolean;
      };
    };
    check("the admin health route answers with a panel block", res.status === 200 && !!body.panel, res.status);
    check(
      "the ports it names match the choice this install has",
      JSON.stringify(body.panel?.desired) ===
        JSON.stringify(resolvePanelPorts({ choice: body.panel?.choice, internalPort: body.panel?.internalPort }).desired),
      { reported: body.panel?.desired, choice: body.panel?.choice }
    );
    check(
      "and the process's own port is always among the ones it answers on",
      (body.panel?.answering ?? []).includes(body.panel?.internalPort ?? -1),
      body.panel?.answering
    );
    check(
      "every extra port comes with a state and a sentence, up or not",
      (body.panel?.extra ?? []).every(
        (one) => ["listening", "failed", "stopped"].includes(one.state) && one.detail.length > 20
      ),
      body.panel?.extra
    );

    // The port check the wizard and Admin → Server settings both show: the real
    // route, against this host, with no stub in between. What it proves is that an
    // admin gets a measured answer, that the answer is about this install's own
    // ports, and that an anonymous caller gets none.
    type PortsCheckAnswer = {
      choice?: string;
      rows?: Array<{ id: string; ports: string; state: string; detail: string; fix: string }>;
      summary?: { open: number; total: number; ok: boolean; sentence: string };
      panel?: { ports: number[]; listening: number[] };
      stations?: { min: number; max: number; probed: number; busy: number[]; capped: boolean };
      firewall?: { kind: string; source: string };
    };
    const portsCheck = await fetch(`${BASE}/api/setup/ports`, {
      headers: { Cookie: `lss_session=${admin.token}` },
      signal: AbortSignal.timeout(90_000),
    });
    const portsBody = (await portsCheck.json()) as PortsCheckAnswer;
    check(
      "the port check answers an admin once setup has run",
      portsCheck.status === 200 && Array.isArray(portsBody.rows),
      portsCheck.status
    );
    check(
      "with a row per port this install needs, each with a sentence",
      (portsBody.rows ?? []).length >= 2 &&
        (portsBody.rows ?? []).every((one) => one.detail.length > 20 && one.ports.length > 0),
      portsBody.rows?.map((one) => one.id)
    );
    check(
      "the panel's own port among them, measured rather than assumed",
      (portsBody.rows ?? []).some((one) => one.id === `panel-${portsBody.panel?.ports?.[0]}`),
      { rows: portsBody.rows?.map((one) => one.id), panel: portsBody.panel }
    );
    check(
      "the station range row names the range this install really uses",
      (portsBody.rows ?? []).some(
        (one) => one.id === "stations" && one.ports === `${portsBody.stations?.min}–${portsBody.stations?.max}`
      ),
      { row: portsBody.rows?.find((one) => one.id === "stations"), stations: portsBody.stations }
    );
    check(
      "the summary counts the same rows the answer carries",
      portsBody.summary?.total === portsBody.rows?.length && (portsBody.summary?.sentence.length ?? 0) > 10,
      portsBody.summary
    );
    check(
      "and the host firewall is read, named, or honestly unknown",
      ["ufw", "firewalld", "none", "unreadable"].includes(portsBody.firewall?.kind ?? ""),
      portsBody.firewall
    );

    // The choice is what makes the card useful before an option is saved: the
    // wizard asks about what the operator is looking at, not what the install has.
    const otherChoice = (await (
      await fetch(`${BASE}/api/setup/ports?choice=80%2B3000&fresh=1`, {
        headers: { Cookie: `lss_session=${admin.token}` },
        signal: AbortSignal.timeout(90_000),
      })
    ).json()) as PortsCheckAnswer;
    check(
      "and it measures the choice asked about, so an unsaved option can be shown",
      otherChoice.choice === "80+3000" &&
        (otherChoice.panel?.ports ?? []).includes(80) &&
        (otherChoice.rows ?? []).some((one) => one.id === "panel-extra-80"),
      { choice: otherChoice.choice, ports: otherChoice.panel?.ports, rows: otherChoice.rows?.map((one) => one.id) }
    );
    check(
      "while a caller with no session is refused, so a finished install is not a port list",
      (await fetch(`${BASE}/api/setup/ports`)).status === 403
    );

    // Admin → Server settings is the same choice, changeable afterwards. The
    // original value is read first and put back at the end, so running this check
    // never changes what the install is set to.
    const before = (await (
      await fetch(`${BASE}/api/admin/settings`, { headers: { Cookie: `lss_session=${admin.token}` } })
    ).json()) as { panelPorts?: { choice?: string } };
    check(
      "the settings route reports the chosen ports to the admin form",
      before.panelPorts?.choice === body.panel?.choice,
      before.panelPorts
    );

    const changed = await fetch(`${BASE}/api/admin/settings`, {
      method: "PATCH",
      headers: { Cookie: `lss_session=${admin.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ panelPorts: "80+3000" }),
      signal: AbortSignal.timeout(30_000),
    });
    const changedBody = (await changed.json()) as {
      panelPorts?: { choice: string; extra: Array<{ port: number; state: string }> };
    };
    check(
      "changing it applies immediately and answers with the live state",
      changed.status === 200 &&
        changedBody.panelPorts?.choice === "80+3000" &&
        changedBody.panelPorts?.extra.some((one) => one.port === 80),
      changedBody.panelPorts
    );

    const original = normalizePanelPortChoice(before.panelPorts?.choice);
    const restored = await fetch(`${BASE}/api/admin/settings`, {
      method: "PATCH",
      headers: { Cookie: `lss_session=${admin.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ panelPorts: original }),
      signal: AbortSignal.timeout(30_000),
    });
    const restoredBody = (await restored.json()) as { panelPorts?: { choice: string; extra: unknown[] } };
    check(
      "and it can be put back, with the extra listeners of that choice and no other",
      restored.status === 200 &&
        restoredBody.panelPorts?.choice === original &&
        (restoredBody.panelPorts?.extra.length ?? -1) === panelPortOption(original).extraPorts.length,
      restoredBody.panelPorts
    );

    // Admin → Server settings shows the same card, against the real route: the
    // page an operator meets after setup, with the sweep behind it for real.
    const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] }).catch(() => null);
    if (!browser) {
      skip("Admin → Server settings shows the port check", "chromium is not installed for this workspace");
    } else {
      try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 1400 } });
        await context.addCookies([{ name: "lss_session", value: admin.token, url: BASE }]);
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (err) => errors.push(err.message));
        await page.goto(`${BASE}/admin/settings`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await page.getByText("Port check", { exact: true }).first().waitFor({ timeout: 60_000 });
        check("Admin → Server settings shows the port check too", true);
        // The rows arrive with the route's answer, after the card itself draws.
        await page.getByText("Panel", { exact: true }).first().waitFor({ timeout: 60_000 });
        check("with a row for this panel's own port, measured from the host", true);
        check("and the port check raises no client-side error", errors.length === 0, errors);

        // The https half of the same card (:443): rendered from the report the
        // server sends, with the way to fix it when nothing is serving it.
        const httpsLine = page.getByText(/https|443/).first();
        check(
          "and says what is (or is not) serving https for this domain",
          await httpsLine.isVisible(),
          (await httpsLine.textContent())?.slice(0, 120)
        );
        check(
          "with Admin → SSL reachable from it",
          (await page.getByRole("link", { name: "Admin → SSL" }).first().isVisible()),
          page.url()
        );

        // And the SSL page itself, which is where an operator goes with exactly
        // this report — it has to draw the panel's own https state and raise no
        // error of its own.
        const sslErrors: string[] = [];
        const sslPage = await context.newPage();
        sslPage.on("pageerror", (err) => sslErrors.push(err.message));
        await sslPage.goto(`${BASE}/admin/ssl`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await sslPage.getByText("Panel HTTPS", { exact: false }).first().waitFor({ timeout: 45_000 });
        check("Admin → SSL draws what is serving the domain over https", true);
        check("and raises no client-side error", sslErrors.length === 0, sslErrors);
      } finally {
        await browser.close();
      }
    }
  } finally {
    await pool.query("DELETE FROM users WHERE id=$1", [admin.id]).catch(() => {});
    await pool.end().catch(() => {});
  }
}

/**
 * The answer the port-check card (`src/components/setup-port-check.tsx`) is given
 * here: one row, the panel's own port, open. The card's real rows are built and
 * asserted in `scripts/verify-port-check.ts`; what this section proves is that
 * the wizard draws the card at all, and that its button asks again.
 */
const portCheckReport = {
  choice: "3000",
  checkedAt: new Date().toISOString(),
  rows: [
    {
      id: "panel-3000",
      label: "Panel",
      ports: "3000",
      browserPorts: [3000],
      state: "open",
      detail: "The panel's own port 3000 is listening on this machine.",
      fix: "",
      facts: { kind: "panel", port: 3000, internal: true, listening: true },
      firewall: "no-firewall",
      firewallLabel: "no host firewall detected",
      firewallFix: "",
      firewallKind: "none",
    },
  ],
  summary: { open: 1, total: 1, ok: true, sentence: "All 1 checks are open." },
  firewall: { kind: "none", allowed: [], ranges: [], source: "ufw status / firewall-cmd --state" },
  panel: { ports: [3000], listening: [3000] },
  stations: { min: 8000, max: 8999, probed: 512, busy: [], capped: true },
  ftp: null,
  video: [],
  listeners: { choice: "3000", internalPort: 3000, desired: [3000], extra: [], answering: [3000], ok: true },
};

async function wizardChecks(): Promise<void> {
  section("Live · the setup wizard's option group, in a real browser");

  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] }).catch(() => null);
  if (!browser) {
    skip("the wizard offers the ports choice and sends it", "chromium is not installed for this workspace");
    return;
  }

  // `/setup` locks itself once an admin exists, and this panel has one — so the
  // availability check and the setup request are answered here. What is under
  // test is the option group: that it is drawn, that selecting it is what the
  // wizard posts, and that the answer it gets is shown. Nothing on the server is
  // touched by this section.
  const posted: { value: Record<string, unknown> | null } = { value: null };
  const report: { value: unknown } = { value: null };

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    // The port check's own route, so the card can be driven without sweeping this
    // host's station range from the test.
    const portCheckCalls: string[] = [];
    await context.route("**/api/setup/ports*", async (route) => {
      portCheckCalls.push(route.request().url());
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(portCheckReport),
      });
    });
    await context.route("**/api/setup", async (route) => {
      const call = route.request();
      if (call.method() === "POST") {
        posted.value = call.postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            email: "admin@example.com",
            name: "Admin",
            password: "lsi-verify-only-1234",
            panelPorts: report.value,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ available: true, hasAdmin: false, admins: 0, users: 0, panelPorts: "3000" }),
      });
    });

    const errors: string[] = [];
    const tab = await context.newPage();
    tab.on("pageerror", (err) => errors.push(err.message));

    await tab.goto(`${BASE}/setup`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await tab.getByText("Panel ports", { exact: true }).first().waitFor({ timeout: 60_000 });
    check("the wizard asks which ports the panel should answer on", true);
    for (const option of PANEL_PORT_OPTIONS) {
      check(
        `the option "${option.label}" is offered, with its sentence`,
        (await tab.getByText(`Ports ${option.label}`, { exact: true }).first().isVisible()) &&
          (await tab.getByText(option.detail.slice(0, 40)).first().isVisible())
      );
    }
    check(
      "the default is the selected one to begin with",
      await tab.locator('input[name="panel-ports"]').first().isChecked()
    );

    await tab.locator('input[name="panel-ports"]').nth(1).check();
    check("choosing 80 and 3000 selects it", await tab.locator('input[name="panel-ports"]').nth(1).isChecked());
    check(
      "and the wizard warns that port 80 needs privileges before setup runs",
      await tab.getByText(/Port 80 is a privileged port/).first().isVisible()
    );

    // The other half of the ports question: is anything outside this machine able
    // to reach them. The card asks /api/setup/ports (answered here), draws a row
    // per port the install needs, and can be asked again by hand.
    await tab.getByText("Port check", { exact: true }).first().waitFor({ timeout: 30_000 });
    check("the wizard shows the port check beside the ports question", true);
    check(
      "with a row for this install's own port, drawn from the server's answer",
      await tab.getByText("Panel", { exact: true }).first().isVisible()
    );
    check("and a count of how many are open", await tab.getByText(/1 of 1 open/).first().isVisible());
    check("and the sentence about what was found", await tab.getByText(/is listening/).first().isVisible());
    const askedBefore = portCheckCalls.length;
    await tab.getByRole("button", { name: /Check again/ }).click();
    await tab.waitForTimeout(500);
    check(
      "Check again asks the route for a fresh reading, not the cached one",
      portCheckCalls.slice(askedBefore).some((url) => url.includes("fresh=1")),
      portCheckCalls.slice(askedBefore)
    );

    // The happy path: setup answers that the panel is now on both ports.
    report.value = {
      choice: "80+3000",
      internalPort: 3000,
      desired: [3000, 80],
      extra: [{ port: 80, state: "listening", detail: "Serving port 80: every request is proxied to the panel.", requests: 0 }],
      answering: [3000, 80],
      ok: true,
    };
    await tab.getByRole("button", { name: "Run auto setup" }).click();
    await tab.getByRole("heading", { name: "Setup complete" }).waitFor({ timeout: 30_000 });
    check("setup sends the chosen ports", posted.value?.panelPorts === "80+3000", posted.value?.panelPorts);
    check(
      "and the done screen says which ports the panel is on",
      (await tab.getByText("Panel ports", { exact: true }).first().isVisible()) &&
        (await tab.getByText(portsLabel([3000, 80]), { exact: true }).first().isVisible())
    );
    check(
      "and that port 80 reaches the panel",
      await tab.getByText(/Port 80 is served by the panel itself now/).first().isVisible()
    );

    // The honest path: the server could not bind port 80, and says why.
    report.value = {
      choice: "80+3000",
      internalPort: 3000,
      desired: [3000, 80],
      extra: [
        {
          port: 80,
          state: "failed",
          detail:
            "Nothing is listening on port 80: permission denied. Port 80 is a privileged port: the panel must run as root (the installer's systemd unit does) or hold CAP_NET_BIND_SERVICE, otherwise nothing is bound there.",
          requests: 0,
        },
      ],
      answering: [3000],
      ok: false,
    };
    const second = await context.newPage();
    second.on("pageerror", (err) => errors.push(err.message));
    await second.goto(`${BASE}/setup`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await second.getByText("Panel ports", { exact: true }).first().waitFor({ timeout: 60_000 });
    await second.locator('input[name="panel-ports"]').nth(1).check();
    await second.getByRole("button", { name: "Run auto setup" }).click();
    await second.getByRole("heading", { name: "Setup complete" }).waitFor({ timeout: 30_000 });
    check(
      "a port that could not be opened is explained on the done screen",
      await second.getByText(/permission denied/).first().isVisible()
    );
    check(
      "along with the reassurance that the rest works",
      await second.getByText(/Everything else works/).first().isVisible()
    );
    check("and the wizard raises no client-side error", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  console.log("panel ports checks");

  if (!(await panelIsUp())) {
    for (const name of [
      "a listener proxying to a stand-in server",
      "the choice applied for real",
      "the panel's own https for the domain",
      "https served on 443 from an installed certificate",
      "this panel's own ports",
      "the setup wizard's option group, in a real browser",
    ]) {
      skip(name, `no panel answering on ${BASE} — run one, or set PANEL_URL`);
    }
    return;
  }

  const sections: Array<[string, () => Promise<void>]> = [
    ["a listener proxying to a stand-in server", listenerChecks],
    ["the choice applied for real", appliedChecks],
    ["the panel's own https for the domain", panelTlsChecks],
    ["https served on 443 from an installed certificate", panelTlsServingChecks],
    ["this panel's own ports", panelChecks],
    ["the setup wizard", wizardChecks],
  ];
  for (const [name, run] of sections) {
    try {
      await run();
    } catch (err) {
      failures += 1;
      console.error(`\nLIVE CHECKS THREW (${name}):`, err);
    }
  }
  // Whatever happened, this script must not leave a listener of its own behind.
  await stopPanelListeners().catch(() => {});
}

main()
  .catch((err) => {
    console.error("verify-ports failed unexpectedly:", err);
    failures += 1;
  })
  .finally(() => {
    const total = failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`;
    console.log(`\n${checks} checks${skipped ? ` · ${skipped} skipped` : ""} · ${total}`);
    process.exit(failures === 0 ? 0 : 1);
  });
