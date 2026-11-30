import Link from "next/link";
import { revalidatePath } from "next/cache";
import { desc, eq } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { listenerStats } from "@/lib/schema";
import { stationAccess } from "@/lib/stations";
import { accessibleStations } from "@/lib/network";
import { startAutodj, startEngine, stopEngine } from "@/lib/streams";
import { stationLockedForProvisioning } from "@/lib/provisioning";
import { getNowPlaying } from "@/lib/nowplaying";

export const dynamic = "force-dynamic";

/**
 * Phone-first live console: the two buttons a DJ actually needs from a phone,
 * plus what is on air and who is listening.
 *
 * This is the "mobile shell" in web form: the panel already installs as a PWA
 * (public/manifest.webmanifest, public/sw.js), and a native wrapper adds nothing
 * to these controls — the same start/stop calls the API routes make, laid out for
 * one thumb with no navigation to lose your place in.
 */
export default async function MobileConsolePage() {
  const user = await requireUser();
  // Crew included: going live is exactly what a DJ account is for, and every
  // action below re-checks access through stationAccess before touching an engine.
  const stations = await accessibleStations(user.id);

  async function toggle(formData: FormData) {
    "use server";
    const current = await requireUser();
    const stationId = String(formData.get("stationId") || "");
    const action = String(formData.get("action") || "");
    const access = await stationAccess(current, stationId);
    if (!access) return;
    if (action === "stop") {
      await stopEngine(access.st.id);
      revalidatePath("/dashboard/mobile");
      return;
    }
    if (current.role !== "admin" && (await stationLockedForProvisioning(access.st.id))) return;
    const started = await startEngine(access.st);
    if (started.ok && access.st.autodjEnabled) {
      await startAutodj({ ...access.st, status: "running" }).catch(() => undefined);
    }
    revalidatePath("/dashboard/mobile");
  }

  const rows = await Promise.all(
    stations.map(async (st) => {
      const [now, latest] = await Promise.all([
        getNowPlaying(st),
        db()
          .select({ listeners: listenerStats.listeners })
          .from(listenerStats)
          .where(eq(listenerStats.stationId, st.id))
          .orderBy(desc(listenerStats.ts))
          .limit(1),
      ]);
      return { st, now, listeners: latest[0]?.listeners ?? now.listeners ?? null };
    })
  );

  return (
    <div className="mx-auto max-w-md space-y-4">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <span aria-hidden className="text-xl leading-none">🎙️</span>
          Live console
        </h1>
        <p className="mt-1 text-sm text-muted">
          Built for a phone: go live, stop, and see what is on air. Add this page to your home
          screen and it opens without browser chrome.
        </p>
      </header>

      {rows.length === 0 ? (
        <div className="card p-5">
          <p className="text-sm text-muted">No stations to control yet.</p>
        </div>
      ) : null}

      {rows.map(({ st, now, listeners }) => {
        const live = st.status === "running";
        return (
          <section key={st.id} className="card p-5">
            <div className="flex items-center justify-between gap-2">
              <Link href={`/dashboard/stations/${st.id}`} className="truncate font-bold hover:underline">
                {st.name}
              </Link>
              <span className={`badge ${live ? "badge-ok" : ""}`}>{live ? "on air" : "off"}</span>
            </div>
            <p className="mt-2 text-sm">
              {now.title ? <span className="font-semibold">{now.title}</span> : <span className="text-muted">Nothing playing</span>}
            </p>
            <p className="text-xs text-muted">
              {typeof listeners === "number" ? `${listeners.toLocaleString()} listening` : "audience unknown"}
              {st.autodjEnabled ? " · AutoDJ on" : ""}
            </p>
            <form action={toggle} className="mt-4 flex gap-2">
              <input type="hidden" name="stationId" value={st.id} />
              <input type="hidden" name="action" value={live ? "stop" : "start"} />
              <button
                className={`btn flex-1 !py-3 !text-base ${live ? "btn-danger" : "btn-primary"}`}
                type="submit"
              >
                {live ? "Stop broadcast" : "Go live"}
              </button>
              <Link className="btn btn-ghost !py-3 !text-sm" href={`/dashboard/stations/${st.id}/studio`}>
                Studio
              </Link>
            </form>
          </section>
        );
      })}
    </div>
  );
}
