import { eq } from "drizzle-orm";
import { db } from "./db";
import { aiActionLog, stations } from "./schema";
import { stationStatus, startAutodj, stopAutodj } from "./streams";
import { stationLockedForProvisioning } from "./provisioning";
import { stationAccess } from "./stations";
import type { SessionUser } from "./auth";

/**
 * Station actions the assistant may propose.
 *
 * The model never runs one. It writes a proposal; the page shows a Confirm
 * button; the person's click posts here. This module re-checks access, runs the
 * same AutoDJ calls the Broadcast controls use, and writes an audit row. The
 * audit says a person confirmed an AutoDJ action — it cannot prove the model
 * suggested it, so it does not claim that.
 */
export type AiActionName = "autodj_start" | "autodj_stop" | "autodj_restart";

export function isAiActionName(value: unknown): value is AiActionName {
  return value === "autodj_start" || value === "autodj_stop" || value === "autodj_restart";
}

export function aiActionLabel(action: AiActionName): string {
  if (action === "autodj_stop") return "Stop the AutoDJ";
  if (action === "autodj_restart") return "Restart the AutoDJ";
  return "Start the AutoDJ";
}

export type AiActionResult =
  | { ok: true; message: string }
  | { ok: false; status: number; error: string };

async function run(
  st: typeof stations.$inferSelect,
  action: AiActionName,
  role: string
): Promise<{ ok: boolean; message: string }> {
  if (st.kind === "video") {
    return { ok: false, message: "A live-video station has no AutoDJ to control." };
  }
  const enable = action !== "autodj_stop";
  // Same order as POST /api/stations/[id]/autodj: record the intent, then ask
  // the engine. A stop is always allowed, so a suspended station can wind down.
  await db().update(stations).set({ autodjEnabled: enable }).where(eq(stations.id, st.id));
  if (!enable) {
    await stopAutodj(st.id);
    return { ok: true, message: "AutoDJ stopped." };
  }

  if (role !== "admin" && (await stationLockedForProvisioning(st.id))) {
    return { ok: false, message: "This station is suspended — the AutoDJ stays off until the invoice is settled." };
  }

  const status = await stationStatus({ ...st, autodjEnabled: enable });
  if (!status.engineRunning) {
    return { ok: false, message: "The stream is not running. Start the stream before starting the AutoDJ." };
  }
  if (action === "autodj_start" && status.autodjRunning) {
    return { ok: true, message: "The AutoDJ is already running." };
  }

  if (action === "autodj_restart") await stopAutodj(st.id);
  const started = await startAutodj({ ...st, autodjEnabled: true });
  return started.ok
    ? { ok: true, message: action === "autodj_restart" ? "AutoDJ restarted." : "AutoDJ started." }
    : { ok: false, message: started.error };
}

export async function executeAiAction(
  user: SessionUser,
  input: { stationId: string; action: string }
): Promise<AiActionResult> {
  if (!isAiActionName(input.action)) {
    return { ok: false, status: 400, error: "Unknown action. Use start, stop or restart." };
  }
  const access = await stationAccess(user, input.stationId);
  if (!access) return { ok: false, status: 404, error: "Station not found." };

  let result: { ok: boolean; message: string };
  try {
    result = await run(access.st, input.action, access.role);
  } catch (err) {
    result = { ok: false, message: `The engine did not answer: ${(err as Error).message}` };
  }

  void db()
    .insert(aiActionLog)
    .values({
      userId: user.id,
      stationId: access.st.id,
      action: input.action,
      ok: result.ok,
      detail: result.message.slice(0, 300),
    })
    .catch(() => {});

  return result.ok
    ? { ok: true, message: result.message }
    : { ok: false, status: 400, error: result.message };
}
