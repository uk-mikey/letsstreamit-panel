import { db } from "./db";
import { healthEvents } from "./schema";
import { stationHealth } from "./station-health";
import { radioAutomation, engineCommand } from "./radio-tools";
import { notify } from "./notify";
import {
  EMPTY_SILENCE_STATE,
  nextSilenceState,
  silenceAlarmDetail,
  silenceRecoveryFailedDetail,
  SILENCE_RECOVERED_DETAIL,
  type SilenceState,
} from "./silence-alarm";
import type { StationRow } from "./types";

const state = new Map<string, SilenceState>();

export async function monitorRadio(st: StationRow) {
 const cfg = await radioAutomation(st.id);
 if (!cfg.monitorSilence || st.kind === "video") { state.delete(st.id); return; }
 const health = await stationHealth(st, true);
 if ("error" in health) throw new Error(health.error);
 const prev = state.get(st.id) || EMPTY_SILENCE_STATE;
 // Silence and "could not read the audio at all" are the same incident from a
 // listener's side: no audio is reaching them. Both count toward the same alarm.
 const bad = health.audio.status === "silence" || health.audio.status === "unavailable";
 const { state: next, event } = nextSilenceState(prev, bad);
 state.set(st.id, next);
 if (event === null) return;
 const detail = event === "alarm" ? silenceAlarmDetail(health.audio.detail) : SILENCE_RECOVERED_DETAIL;
 await db().insert(healthEvents).values({ stationId: st.id, kind: event === "alarm" ? "silence" : "audio_recovered", detail });
 await notify("silence_alert", { recipientId: st.userId, recipientLabel: st.userId, data: { stationId: st.id, stationName: st.name, detail } });
 if (event === "alarm" && cfg.recoverSilence) {
  // Skip the silent source; disconnect a silent harbor source so AutoDJ can take over.
  //
  // This is a command to the running Liquidsoap, so it needs an AutoDJ to talk to.
  // A failed handover is recorded once as its own event rather than thrown: the
  // throw used to reach the scheduler as a per-minute error, which buried the one
  // fact an operator needs ("there is no AutoDJ to hand over to") in noise.
  try {
   const reply = await engineCommand(st.id, "panel.recover");
   if (!reply.includes("Done.")) throw new Error(`Recovery refused: ${reply}`);
   await db().insert(healthEvents).values({ stationId: st.id, kind: "silence_recovery", detail: "Skipped the silent source and requested AutoDJ handover." });
  } catch (err) {
   await db().insert(healthEvents).values({
    stationId: st.id,
    kind: "silence_recovery_failed",
    detail: silenceRecoveryFailedDetail((err as Error).message),
   });
  }
 }
}
