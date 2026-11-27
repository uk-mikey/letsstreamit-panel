import { db } from "./db";
import { healthEvents } from "./schema";
import { stationHealth } from "./station-health";
import { radioAutomation, engineCommand } from "./radio-tools";
import { notify } from "./notify";
import type { StationRow } from "./types";
const state = new Map<string, { misses: number; alarm: boolean }>();
export async function monitorRadio(st: StationRow) {
 const cfg = await radioAutomation(st.id);
 if (!cfg.monitorSilence || st.kind === "video") { state.delete(st.id); return; }
 const health = await stationHealth(st, true);
 if ("error" in health) throw new Error(health.error);
 const prev = state.get(st.id) || { misses: 0, alarm: false };
 const bad = health.audio.status === "silence" || health.audio.status === "unavailable";
 const misses = bad ? prev.misses + 1 : 0;
 const alarm = bad ? prev.alarm || misses >= 2 : false;
 state.set(st.id, { misses, alarm });
 if (alarm === prev.alarm) return;
 const detail = alarm ? `Two consecutive audio samples failed: ${health.audio.detail}` : "Decoded audio signal has recovered.";
 await db().insert(healthEvents).values({ stationId: st.id, kind: alarm ? "silence" : "audio_recovered", detail });
 await notify("silence_alert", { recipientId: st.userId, recipientLabel: st.userId, data: { stationId: st.id, stationName: st.name, detail } });
 if (alarm && cfg.recoverSilence) {
  // Skip the silent source; disconnect a silent harbor source so AutoDJ can take over.
  const reply = await engineCommand(st.id, "panel.recover");
  if (!reply.includes("Done.")) throw new Error(`Recovery refused: ${reply}`);
  await db().insert(healthEvents).values({ stationId: st.id, kind: "silence_recovery", detail: "Skipped the silent source and requested AutoDJ handover." });
 }
}
