/**
 * Opening this host's firewall for every port this install needs.
 *
 * The port check (src/lib/port-check.ts) can already *say* which ports a ufw or
 * firewalld host is not letting through, and it says so with the exact command to
 * run. This module is the other half of that sentence: the panel issues it.
 *
 * What is opened is the same list the installer opens (`open_firewall()` in
 * public/install.sh) and the same list the port check measures:
 *
 *   - the panel's own ports — 3000, plus 80/443 when the ports choice asks for
 *     them (src/lib/panel-ports.ts, read from the listener's own live state);
 *   - the station range, because DJs publish to a station's port and listeners
 *     pull the stream from it;
 *   - FTP's control port and its passive range, when FTP is switched on;
 *   - every RTMP ingest (MediaMTX, SRS, Red5 Free, Red5 Pro and NGINX RTMP), for live video.
 *
 * Two deliberate limits:
 *
 *   - **Only a firewall that is already running is touched.** A host with no ufw
 *     and no firewalld (or with ufw installed but inactive) is reported as having
 *     nothing to open — starting a firewall to then open holes in it would be a
 *     much bigger change than this asks for, and the provider's security group is
 *     the thing deciding there anyway.
 *   - **Provider security groups are out of reach.** Nothing on the machine can
 *     see them; the browser half of the port check is what measures those.
 *
 * Adding a rule that already exists is a no-op in both firewalls (ufw says
 * "Skipping adding existing rule", firewalld answers ALREADY_ENABLED), so this is
 * safe to run at every boot — which src/instrumentation.ts does, best-effort.
 * `FIREWALL_AUTO=0` turns that automatic pass off for an operator who manages the
 * rules themselves; the Admin → Server settings button still works.
 *
 * Server-only (`node:child_process`), and it never throws: a firewall that refuses
 * a rule is reported, not raised.
 */

import { execFileSync } from "node:child_process";
import { internalPanelPort } from "./panel-listener";
import { resolvePanelPorts } from "./panel-ports";
import type { FirewallKind } from "./port-check";
import { firewallState } from "./port-probe";
import { getPortRange, getSetting } from "./settings";
import {
  NGINX_RTMP_PORT,
  RED5_FREE_RTMP_PORT,
  RED5_RTMP_PORT,
  RTMP_PORT,
  SRT_PORT,
  SRS_RTMP_PORT,
} from "./video";

/** One inbound rule: a single port when `from === to`, else a range. */
export type FirewallRule = {
  from: number;
  to: number;
  /** Why this port is needed, for the sentence the card shows. */
  why: string;
  /**
   * The transport. `tcp` unless said otherwise — every rule this panel needed
   * before SRT was TCP, and an operator reading `8890/udp` must be able to tell
   * it apart from a TCP port of the same number.
   */
  proto?: "tcp" | "udp";
};

/** A rule as an operator reads it: `3000/tcp`, or `8000–8999/tcp`. */
export function firewallRuleLabel(rule: FirewallRule): string {
  const proto = rule.proto ?? "tcp";
  return rule.from === rule.to ? `${rule.from}/${proto}` : `${rule.from}–${rule.to}/${proto}`;
}

export type FirewallRuleInput = {
  /** Every port the panel answers on, its own included (panelPortsReport().desired). */
  panelPorts: number[];
  stationMin: number;
  stationMax: number;
  /** FTP's control port and data range — null when FTP is switched off. */
  ftp: { port: number; passiveMin: number; passiveMax: number } | null;
  /** Every RTMP ingest port this install can run a video station on. */
  videoPorts: number[];
  /** MediaMTX's SRT listener (UDP), or null/0 when video is not in use. */
  srtPort?: number | null;
};

function usablePort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function usableRange(from: number, to: number): boolean {
  return usablePort(from) && usablePort(to) && from <= to;
}

/**
 * Every rule this install needs, deduplicated and in port order.
 *
 * Pure on purpose: the list is what the card names and what the firewalls are
 * given, so it is decided in one place that can be read (and checked) without
 * running a firewall. A port already covered by an earlier rule is not repeated —
 * ufw and firewalld both accept the duplicate, but an operator reading the result
 * should not see 3000 listed twice because it fell inside a range.
 */
export function firewallRules(input: FirewallRuleInput): FirewallRule[] {
  const rules: FirewallRule[] = [];
  const add = (from: number, to: number, why: string, proto: "tcp" | "udp" = "tcp") => {
    if (!usableRange(from, to)) return;
    // Coverage is per transport: the station range being open on TCP says nothing
    // about UDP on the same port, and SRT's 8890 must not be swallowed by a TCP
    // rule that happens to include it.
    const same = (rule: FirewallRule) => (rule.proto ?? "tcp") === proto;
    // Already open by an existing rule (a port inside a range, or a range inside a
    // range): nothing to add.
    if (rules.some((rule) => same(rule) && from >= rule.from && to <= rule.to)) return;
    // The new rule covers any narrower rule already listed — drop it, so a panel
    // port inside the station range is not reported twice.
    for (let i = rules.length - 1; i >= 0; i -= 1) {
      const rule = rules[i];
      if (same(rule) && rule.from >= from && rule.to <= to) rules.splice(i, 1);
    }
    rules.push({ from, to, why, proto });
  };

  for (const port of input.panelPorts) add(port, port, "the panel answers here");
  add(input.stationMin, input.stationMax, "stations: DJs publish here, listeners pull the stream");
  if (input.ftp) {
    add(input.ftp.port, input.ftp.port, "FTP uploads: the control port");
    add(input.ftp.passiveMin, input.ftp.passiveMax, "FTP uploads: the passive data range");
  }
  for (const port of input.videoPorts) {
    add(port, port, "live video: the RTMP ingest");
  }
  // One UDP listener, not a range: SRT is a single socket MediaMTX answers on.
  if (input.srtPort) add(input.srtPort, input.srtPort, "live video: the SRT ingest (UDP)", "udp");

  return rules.sort((a, b) => a.from - b.from || (a.proto ?? "tcp").localeCompare(b.proto ?? "tcp"));
}

/** What the panel found and did, for the card and for the boot log. */
export type FirewallOpenReport = {
  ok: boolean;
  kind: FirewallKind;
  /** One sentence an operator can act on. */
  detail: string;
  /** Every rule this install needs, as labels. */
  rules: string[];
  /** The rules that are now in place (added, or already there). */
  added: string[];
  failed: Array<{ rule: string; error: string }>;
};

/** One command to run, and the rule it is for ("reload" is firewalld's own). */
export type FirewallCommand = {
  label: string;
  bin: "ufw" | "firewall-cmd";
  args: string[];
};

/**
 * The commands that put `rules` in place, in the syntax each firewall wants.
 *
 * Pure, so what an operator's host is about to be told can be read and checked
 * without a firewall anywhere near the test: ufw takes `allow 80/tcp` and a range
 * as `8000:8999/tcp`, firewalld takes `--permanent --add-port=8000-8999/tcp` (a
 * dash, not a colon) and keeps it in its config until `--reload`.
 */
export function firewallCommands(
  kind: "ufw" | "firewalld",
  rules: FirewallRule[]
): FirewallCommand[] {
  const commands: FirewallCommand[] = rules.map((rule) => {
    const proto = rule.proto ?? "tcp";
    const spec =
      rule.from === rule.to
        ? `${rule.from}/${proto}`
        : `${rule.from}${kind === "ufw" ? ":" : "-"}${rule.to}/${proto}`;
    return kind === "ufw"
      ? { label: firewallRuleLabel(rule), bin: "ufw", args: ["allow", spec] }
      : { label: firewallRuleLabel(rule), bin: "firewall-cmd", args: ["--permanent", `--add-port=${spec}`] };
  });
  if (kind === "firewalld" && commands.length > 0) {
    commands.push({ label: "reload", bin: "firewall-cmd", args: ["--reload"] });
  }
  return commands;
}

type RunResult = { ok: boolean; out: string; error: string };

/** Run a firewall command without a shell; never throws. */
function run(bin: string, args: string[], timeoutMs = 20_000): RunResult {
  try {
    const out = String(
      execFileSync(bin, args, {
        timeout: timeoutMs,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      })
    );
    return { ok: true, out, error: "" };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string; code?: string };
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
    // firewalld answers a duplicate rule with a warning and a zero-ish exit on
    // some versions; ALREADY_ENABLED is the rule being there, not a failure.
    if (/ALREADY_ENABLED/i.test(out)) return { ok: true, out, error: "" };
    return { ok: false, out, error: out || e.message || "the command failed" };
  }
}

/** The rules for this install, read from the same settings the port check reads. */
export async function hostFirewallRules(): Promise<FirewallRule[]> {
  // The *saved* choice, not the listeners' live state: at boot this runs next to
  // the step that applies those ports (src/instrumentation.ts), and a port that
  // could not be bound must still be allowed through the firewall — the two
  // failures are unrelated, and the port is needed the moment it does bind.
  const resolved = resolvePanelPorts({
    choice: await getSetting("panel_ports"),
    internalPort: internalPanelPort(),
  });
  const range = await getPortRange();
  const ftpEnabled = (await getSetting("ftp_enabled")) === "1";
  const ftp = ftpEnabled
    ? {
        port: Number(await getSetting("ftp_port")) || 2121,
        passiveMin: Number(await getSetting("ftp_passive_min")) || 21100,
        passiveMax: Number(await getSetting("ftp_passive_max")) || 21110,
      }
    : null;
  return firewallRules({
    panelPorts: resolved.desired,
    stationMin: range.min,
    stationMax: range.max,
    ftp,
    videoPorts: [RTMP_PORT, SRS_RTMP_PORT, RED5_RTMP_PORT, RED5_FREE_RTMP_PORT, NGINX_RTMP_PORT],
    srtPort: SRT_PORT,
  });
}

/**
 * Whether this install opens the host firewall on its own: at boot, and when the
 * ports choice is applied from the panel.
 *
 * `FIREWALL_AUTO=0` is the opt-out for a server whose rules are managed
 * somewhere else (a configuration run, a provider's control panel). One
 * function rather than the same `process.env` test in three call sites, so the
 * boot pass and the two places that change the port list cannot disagree about
 * whether they are allowed to touch the firewall.
 */
export function firewallAuto(): boolean {
  return process.env.FIREWALL_AUTO !== "0";
}

/**
 * Add the rules above to whichever host firewall is running.
 *
 * Best-effort by design: one refused rule does not stop the rest, and the report
 * says exactly which ones did not go in. A host the panel cannot write to (not
 * root), or one where the firewall cannot be read, is reported rather than
 * guessed at — the card's per-row `fix` sentences stay the fallback there.
 */
export async function openHostFirewall(): Promise<FirewallOpenReport> {
  const rules = await hostFirewallRules();
  const labels = rules.map(firewallRuleLabel);
  const state = firewallState();

  if (state.kind === "none" || state.kind === "unreadable") {
    return {
      ok: state.kind === "none",
      kind: state.kind,
      detail:
        state.kind === "none"
          ? "No ufw or firewalld is active on this host, so there is no host firewall to open — " +
            "your provider's firewall / security group is the only thing between it and the internet. " +
            `If it asks, these are the ports: ${labels.join(", ")}.`
          : "ufw/firewall-cmd are installed here but did not answer, so nothing could be opened. " +
            "Run the panel as root (the installer's service does), or add the rules by hand: " +
            labels.join(", "),
      rules: labels,
      added: [],
      failed: [],
    };
  }

  if (typeof process.getuid !== "function" || process.getuid() !== 0) {
    return {
      ok: false,
      kind: state.kind,
      detail:
        `The panel is not running as root, so it cannot add rules to ${state.kind}. ` +
        `Run it as root (the installer's service does), or add these by hand: ${labels.join(", ")}.`,
      rules: labels,
      added: [],
      failed: rules.map((rule) => ({
        rule: firewallRuleLabel(rule),
        error: "needs root",
      })),
    };
  }

  const added: string[] = [];
  const failed: Array<{ rule: string; error: string }> = [];
  // One refused rule must not stop the rest: a host whose firewall rejects the
  // passive range still gets its panel port and station range opened.
  for (const command of firewallCommands(state.kind, rules)) {
    const result = run(command.bin, command.args);
    if (!result.ok) {
      failed.push({
        rule: command.label,
        error: result.error.split("\n")[0] || (command.label === "reload" ? "the reload failed" : "the rule was refused"),
      });
    } else if (command.label !== "reload") {
      added.push(command.label);
    }
  }

  const detail =
    failed.length === 0
      ? `Allowed ${added.join(", ")} in ${state.kind}, so every port this install needs is open on this host.`
      : `Allowed ${added.length > 0 ? added.join(", ") : "nothing"} in ${state.kind}, but ` +
        `${failed.map((one) => one.rule).join(", ")} could not be added — the port check's own ` +
        `sentence for that port names the command to run by hand.`;

  return { ok: failed.length === 0, kind: state.kind, detail, rules: labels, added, failed };
}
