import Link from "next/link";
import { sql } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ListenerTrackTools } from "@/components/listener-track-tools";
export const dynamic = "force-dynamic";
export default async function FavoritesPage() {
 const user = await requireUser();
 const rows = await db().execute<{ stationId: string; title: string; artist: string; name: string; slug: string }>(sql`SELECT f.station_id AS "stationId", f.title, f.artist, s.name, s.slug FROM track_favorites f JOIN stations s ON s.id = f.station_id WHERE f.user_id = ${user.id} ORDER BY f.created_at DESC LIMIT 500`);
 return <div className="space-y-6"><header><span className="badge badge-ember">YOUR LISTENING COLLECTION</span><h1 className="mt-3 flex items-center gap-2.5 text-3xl font-bold"><span aria-hidden className="text-2xl leading-none">❤️</span>Favorite tracks</h1><p className="mt-2 text-muted">Save songs from the player or recently played pages. Follow a station for show reminders.</p></header><div className="grid gap-4 sm:grid-cols-2">{rows.rows.map((r) => <section key={`${r.stationId}:${r.artist}:${r.title}`} className="card p-5"><h2 className="font-bold">{r.title}</h2><p className="text-muted">{r.artist || "Unknown artist"}</p><Link className="mt-3 block text-ember" href={`/s/${r.slug || r.stationId}`}>Listen to {r.name} →</Link><ListenerTrackTools stationId={r.stationId} title={r.title} artist={r.artist} /></section>)}</div>{!rows.rows.length ? <p className="card p-6 text-muted">No favorites yet. Press ♡ Favorite beside a song to save it.</p> : null}<Link className="btn btn-ghost" href="/dashboard">Back to dashboard</Link></div>;
}
