/**
 * A small per-account budget for the AI routes.
 *
 * One fixed window of 30 requests a minute, shared by chat, stream, station
 * tasks and confirmed actions. It is not a spend meter — it is a stop for a
 * loop, so a stuck script cannot burn a customer's provider credit.
 *
 * In memory and per process. The panel runs its scheduler in the same process,
 * so one counter covers a normal install. A restart clears the window, which is
 * harmless: the next request starts a fresh minute. A multi-process install
 * would allow one window per process; that is a known, deliberate limit of the
 * simple version.
 */

export const AI_RATE_LIMIT = 30;
export const AI_RATE_WINDOW_MS = 60_000;

type Window = { count: number; resetAt: number };
const windows = new Map<string, Window>();

export type RateLimitResult =
  | { ok: true; remaining: number }
  | { ok: false; retryAfterSeconds: number };

/** Count one request for this account, or refuse it when the window is full. */
export function checkAiRateLimit(userId: string, now = Date.now()): RateLimitResult {
  const current = windows.get(userId);
  if (!current || current.resetAt <= now) {
    windows.set(userId, { count: 1, resetAt: now + AI_RATE_WINDOW_MS });
    sweep(now);
    return { ok: true, remaining: AI_RATE_LIMIT - 1 };
  }
  if (current.count >= AI_RATE_LIMIT) {
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
  }
  current.count += 1;
  return { ok: true, remaining: AI_RATE_LIMIT - current.count };
}

/** Drop expired accounts before the map can grow without bound. */
function sweep(now: number): void {
  if (windows.size < 5000) return;
  for (const [userId, window] of windows) {
    if (window.resetAt <= now) windows.delete(userId);
  }
}

/** The route's answer when the budget is spent, or null when the call may go on. */
export function aiRateLimitResponse(userId: string): Response | null {
  const result = checkAiRateLimit(userId);
  if (result.ok) return null;
  return Response.json(
    { error: `Too many AI requests. Wait ${result.retryAfterSeconds} seconds, then try again.` },
    { status: 429, headers: { "retry-after": String(result.retryAfterSeconds) } }
  );
}

/** Tests only: clear every account's window. */
export function resetAiRateLimits(): void {
  windows.clear();
}
