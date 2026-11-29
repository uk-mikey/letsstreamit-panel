import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import { RadioPlayer } from "@/components/radio-player";
import { VideoPlayer } from "@/components/video-player";
import { videoStatus } from "@/lib/video";
import { stationTheme, stationThemeStyle } from "@/lib/themes";
import { engineLabel } from "@/lib/engines";

export const dynamic = "force-dynamic";

async function getStation(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const st = await getStation(id);
  if (!st) return { title: "Player" };
  return { title: `${st.name} player` };
}

/** Compact iframe player: drop this on any website via the embed code. */
export default async function EmbedPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const st = await getStation(id);
  if (!st) notFound();
  const now = await getNowPlaying(st);
  const video = st.kind === "video" ? await videoStatus(st.streamKey, st.engine) : null;
  const theme = stationTheme(st.theme, st.accent);
  const accent = theme.ramps.accent;
  const initial = (st.name.trim()[0] || "S").toUpperCase();

  return (
    <div
      className="min-h-[220px] bg-background px-4 py-4 text-foreground"
      style={stationThemeStyle(theme)}
    >
      <div
        className="relative overflow-hidden rounded-xl border p-4"
        style={{
          borderColor: "color-mix(in srgb, var(--ember-500) 30%, transparent)",
          background:
            "linear-gradient(135deg, color-mix(in srgb, var(--ember-500) 10%, transparent), var(--background) 55%)",
        }}
      >
        <div className="flex items-center gap-3">
          {st.logoPath ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/stations/${st.id}/asset/logo`}
              alt=""
              className="h-12 w-12 rounded-lg object-cover ring-1 ring-white/15"
            />
          ) : (
            <div
              className="grid h-12 w-12 place-items-center rounded-lg text-xl font-black text-black"
              style={{ backgroundColor: st.accent || "#ff6a1a" }}
            >
              {initial}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate font-bold leading-tight text-foreground">{st.name}</div>
            {st.tagline ? (
              <div className="truncate text-xs text-muted">{st.tagline}</div>
            ) : null}
          </div>
          <Link
            href={`/s/${st.slug || st.id}`}
            target="_top"
            className="shrink-0 text-[10px] font-semibold uppercase tracking-widest hover:underline"
            style={{ color: "var(--ember-500)" }}
          >
            Open ↗
          </Link>
        </div>

        <div className="mt-4">
          {st.kind === "video" ? (
            <VideoPlayer
              stationId={st.id}
              accent={accent}
              initialLive={!!video?.live}
              compact
              className="rounded-xl"
            />
          ) : (
            <RadioPlayer
              stationId={st.id}
              accent={accent}
              initialTitle={now.title}
              initialListeners={now.listeners}
              initialOnline={now.online}
              hls={st.kind === "audio" && st.engine === "hls"}
              compact
            />
          )}
        </div>

        <div className="mt-3 flex items-center justify-between text-[10px] uppercase tracking-widest text-muted">
          <span>
            {st.kind === "video" ? "Live video" : `${engineLabel(st.engine)} stream`}
          </span>
          <Link href="/" target="_top" className="hover:text-foreground">
            LetsStreamIt
          </Link>
        </div>
      </div>
    </div>
  );
}
