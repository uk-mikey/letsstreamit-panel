import { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { normalizePanelPortChoice } from "@/lib/panel-ports";
import { checkInstallPorts, type InstallPortsReport } from "@/lib/port-probe";
import { setupState } from "@/lib/setup";

export const dynamic = "force-dynamic";

/**
 * The port check the setup wizard runs (src/lib/port-probe.ts), and the answer it
 * shows: which of this install's ports are listening, which the host firewall
 * allows, and which of the station range are already taken.
 *
 * Two things keep this from being a port scanner somebody else can borrow:
 *
 *   - **no port is named by the caller.** The `choice` parameter only selects
 *     between the panel's own port and the one extra port the panel offers (80 —
 *     see src/lib/panel-ports.ts); everything else probed comes from this install's
 *     own configuration (the station range, FTP, RTMP). There is no way to ask it
 *     about a port the panel does not already know about.
 *   - **it closes when setup does.** While first-run setup is open the caller *is*
 *     the person installing; once an admin exists, only an admin gets an answer,
 *     so a finished install does not hand an anonymous visitor a list of which
 *     ports answer.
 *
 * A check costs a bounded sweep of the station range (≤ 512 connects, in batches)
 * and two shell probes, so results are reused for ten seconds and concurrent
 * callers share one run — re-rendering the wizard is not a reason to sweep again.
 */

/** How long any result is reused, and the floor between two forced re-checks. */
const TTL_MS = 10_000;
const FRESH_GAP_MS = 2_000;

const cache = new Map<string, { at: number; report: InstallPortsReport }>();
const inFlight = new Map<string, Promise<InstallPortsReport>>();

/**
 * `fresh` is what the wizard's **Check again** button sends: an operator who has
 * just opened a firewall rule wants the answer to change. The floor on it (one
 * forced run per two seconds) is what keeps that button from being a way to make
 * this host sweep its port range in a loop.
 */
async function cachedCheck(key: string, fresh: boolean): Promise<InstallPortsReport> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (fresh ? FRESH_GAP_MS : TTL_MS)) return hit.report;

  const running = inFlight.get(key);
  if (running) return running;

  const run = checkInstallPorts(key === "saved" ? undefined : key)
    .then((report) => {
      cache.set(key, { at: Date.now(), report });
      // Two choices at most, and an install that never changes them keeps one
      // entry: the cache cannot grow into a leak.
      if (cache.size > 8) cache.delete(cache.keys().next().value as string);
      return report;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, run);
  return run;
}

export async function GET(req: NextRequest) {
  try {
    const state = await setupState();
    if (!state.available) {
      const user = await getCurrentUser();
      if (user?.role !== "admin") {
        return Response.json(
          { error: "Setup is complete — the port check is available to admins (Admin → Server settings)." },
          { status: 403 }
        );
      }
    }

    const raw = new URL(req.url).searchParams.get("choice");
    // "" (or nothing) means "the choice this install has"; anything else is
    // normalised to one of the two options before it reaches the probe, so a
    // hand-written value cannot ask about a port of its own choosing.
    const key = raw === null || raw.trim() === "" ? "saved" : normalizePanelPortChoice(raw);
    const fresh = new URL(req.url).searchParams.get("fresh") === "1";
    const report = await cachedCheck(key, fresh);
    return Response.json(report, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("[setup] port check failed:", err);
    const reason = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `The port check could not run: ${reason}` }, { status: 503 });
  }
}
