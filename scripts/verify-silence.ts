#!/usr/bin/env tsx
/**
 * The silence alarm and its AutoDJ handover.
 *
 *   npx tsx scripts/verify-silence.ts
 *
 * The behaviour this pins: two bad samples in a row are dead air, one is a pause;
 * the alarm latches so an hour of silence is one event rather than sixty; a good
 * sample clears it once; and a requested handover that cannot reach the AutoDJ is
 * *recorded*, not thrown — a throw reached the scheduler as a per-minute error and
 * buried the only useful fact ("there is no AutoDJ to hand over to").
 *
 * The state machine is pure (src/lib/silence-alarm.ts), so the cases below run it
 * directly. The wiring checks read the monitor, the settings defaults and the
 * panel's own toggle, because a decision nobody calls is not a feature.
 */
import fs from "node:fs";
import path from "node:path";
import {
  EMPTY_SILENCE_STATE,
  nextSilenceState,
  SILENCE_RECOVERED_DETAIL,
  SILENCE_SAMPLE_LIMIT,
  silenceAlarmDetail,
  silenceRecoveryFailedDetail,
} from "../src/lib/silence-alarm";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

section("Two bad samples in a row are dead air");

check("dead air is declared on the second sample, by default", SILENCE_SAMPLE_LIMIT === 2);

const first = nextSilenceState(EMPTY_SILENCE_STATE, true);
check("one bad sample raises no alarm", first.state.alarm === false && first.event === null, first);
check("but it is remembered", first.state.misses === 1);

const second = nextSilenceState(first.state, true);
check("the second bad sample raises the alarm", second.state.alarm === true && second.event === "alarm", second);

const third = nextSilenceState(second.state, true);
check(
  "a third raises nothing new — the alarm latches, so an hour is one event",
  third.state.alarm === true && third.event === null,
  third
);
check("and its counter keeps counting, for anyone reading the state", third.state.misses === 3);

const back = nextSilenceState(third.state, false);
check("one good sample clears it", back.state.alarm === false && back.event === "recovered", back);
check("and resets the counter", back.state.misses === 0);
check(
  "a second good sample is silent in every sense",
  nextSilenceState(back.state, false).event === null
);
check(
  "a bad sample after a recovery starts from scratch",
  (() => {
    const again = nextSilenceState(nextSilenceState(back.state, false).state, true);
    return again.state.misses === 1 && again.event === null;
  })()
);
check(
  "the threshold is a parameter, so a stricter station is one number away",
  (() => {
    let state = EMPTY_SILENCE_STATE;
    let raised = false;
    for (let i = 0; i < 3; i += 1) {
      const step = nextSilenceState(state, true, 3);
      state = step.state;
      raised = raised || step.event === "alarm";
    }
    return raised;
  })()
);
check(
  "a threshold of zero still means one bad sample, not none",
  nextSilenceState(EMPTY_SILENCE_STATE, true, 0).event === "alarm"
);

section("What the operator is told");

check(
  "the alarm names what the sampler saw",
  silenceAlarmDetail("Six-second mean level: −inf dBFS.").includes("−inf dBFS")
);
check("and counts the samples that failed", silenceAlarmDetail("x").startsWith("Two consecutive audio samples failed"));
check("an empty detail still reads as a sentence", silenceAlarmDetail("") === "Two consecutive audio samples failed.");
check("recovery is one fixed sentence", SILENCE_RECOVERED_DETAIL === "Decoded audio signal has recovered.");
check(
  "a failed handover says why, and what to do about it",
  silenceRecoveryFailedDetail("AutoDJ controls unavailable.").includes("AutoDJ controls unavailable.") &&
    silenceRecoveryFailedDetail("AutoDJ controls unavailable.").includes("Start AutoDJ")
);
check(
  "a failure with no reason still explains itself",
  silenceRecoveryFailedDetail("").includes("Start AutoDJ")
);

section("The panel wires it up");

const monitor = fs.readFileSync(path.join(process.cwd(), "src/lib/radio-monitor.ts"), "utf8");
check("the monitor runs the pure state machine", monitor.includes("nextSilenceState(") && monitor.includes("EMPTY_SILENCE_STATE"));
check(
  "silence and an unreadable audio path both count as bad",
  /status === "silence" \|\| health\.audio\.status === "unavailable"/.test(monitor)
);
check(
  "an alarm writes a health event and notifies the owner",
  monitor.includes('kind: event === "alarm" ? "silence" : "audio_recovered"') &&
    monitor.includes('notify("silence_alert"')
);
check(
  "the handover runs only when recovery is switched on",
  /event === "alarm" && cfg\.recoverSilence/.test(monitor)
);
check(
  "and a handover that cannot run is recorded, not thrown",
  monitor.includes("silence_recovery_failed") && monitor.includes("silenceRecoveryFailedDetail")
);
check(
  "the engine command is the one the AutoDJ script registers",
  fs.readFileSync(path.join(process.cwd(), "src/lib/streams.ts"), "utf8").includes('namespace="panel", "recover"')
);

const shared = fs.readFileSync(path.join(process.cwd(), "src/lib/radio-tools-shared.ts"), "utf8");
check(
  "monitoring is off until an operator opts in",
  /DEFAULT_AUTOMATION[^}]*monitorSilence: false/.test(shared) && /DEFAULT_AUTOMATION[^}]*recoverSilence: false/.test(shared)
);
check(
  "recovery cannot be on while monitoring is off",
  /recoverSilence: r\.recoverSilence === true && r\.monitorSilence === true/.test(shared)
);

const tools = fs.readFileSync(path.join(process.cwd(), "src/components/radio-tools.tsx"), "utf8");
check("the station's tools page offers the switch", tools.includes("Monitor silence"));
check(
  "and the automatic recovery switch, disabled until monitoring is on",
  tools.includes("Automatically recover after two bad samples") && /disabled=\{!config\.monitorSilence\}/.test(tools)
);
check(
  "the scheduler is what runs the monitor every minute",
  fs.readFileSync(path.join(process.cwd(), "src/lib/scheduler.ts"), "utf8").includes("monitorRadio(st)")
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
