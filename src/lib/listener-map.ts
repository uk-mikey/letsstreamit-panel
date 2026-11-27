import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import { listenerStats } from "./schema";
import { listenerCountries } from "./history";
import { stationStatus } from "./streams";
import type { StationRow } from "./types";

/**
 * The listener map's data, in one place.
 *
 * Two screens show this map — the station dashboard (behind the station's own
 * access check) and the station's public page (server-rendered, no polling) —
 * so the shape and the queries behind it live here rather than in either route.
 * Dates are strings in the payload because the dashboard card receives it over
 * JSON and re-renders every 20 seconds.
 */
export type ListenerMapData = {
  stationId: string;
  /** The window the country counts cover. */
  hours: number;
  online: boolean;
  listeners: number;
  peak: number;
  sampledAt: string | null;
  countries: { code: string; hits: number }[];
  /** Listens whose request carried no country header at all. */
  unlocated: number;
  updatedAt: string;
};

export async function listenerMapData(st: StationRow, hours = 24): Promise<ListenerMapData> {
  const [map, latest, runtime] = await Promise.all([
    listenerCountries(st.id, hours),
    db()
      .select({
        listeners: listenerStats.listeners,
        peak: listenerStats.peak,
        ts: listenerStats.ts,
      })
      .from(listenerStats)
      .where(eq(listenerStats.stationId, st.id))
      .orderBy(desc(listenerStats.ts))
      .limit(1),
    stationStatus(st).catch(() => null),
  ]);

  return {
    stationId: st.id,
    hours,
    online: runtime?.engineRunning ?? st.status === "running",
    listeners: latest[0]?.listeners ?? 0,
    peak: latest[0]?.peak ?? 0,
    sampledAt: latest[0]?.ts ? latest[0].ts.toISOString() : null,
    countries: map.countries,
    unlocated: map.unlocated,
    updatedAt: new Date().toISOString(),
  };
}
