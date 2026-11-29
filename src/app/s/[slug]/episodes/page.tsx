import Link from "next/link";
import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { listRecordings, recordingChapters } from "@/lib/recordings";
import { listClips } from "@/lib/clips";
import { stationTheme, stationThemeStyle } from "@/lib/themes";
import { getCurrentUser } from "@/lib/auth";
import { listForUser } from "@/lib/listen-later";
import { ListenLaterButton } from "@/components/listen-later-button";
import { TranscriptSearch } from "@/components/transcript-search";

export const dynamic = "force-dynamic";

async function findStation(slug: string) {
  const rows = await db().select().from(stations).where(eq(stations.slug, slug)).limit(1);
  return rows[0] ?? null;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const st = await findStation(slug);
  if (!st) return { title: "Not found" };
  return {
    title: `Episodes — ${st.name}`,
    description: `Recorded shows, transcripts and clips from ${st.name}.`,
  };
}

function fmtTime(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Public episode archive (features 3, 4 & 9) — recorded shows with players,
 * AI summaries and chapter markers (jump-to links), plus shareable clips.
 */
export default async function EpisodesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const st = await findStation(slug);
  if (!st) notFound();

  const viewer = await getCurrentUser();
  const [recordings, clips, saved] = await Promise.all([
    listRecordings(st.id, 50),
    listClips(st.id, 50),
    viewer ? listForUser(viewer.id) : Promise.resolve([]),
  ]);
  const savedKeys = new Set(saved.map((item) => `${item.kind}:${item.refId}`));
  const theme = stationTheme(st.theme, st.accent, "panel");

  return (
    <div className="mx-auto max-w-3xl space-y-6" style={stationThemeStyle(theme)}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="badge badge-ember">Archive</span>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">{st.name} — episodes</h1>
          <p className="mt-1 text-muted">
            Every recorded show, with transcripts and clips. Subscribe in any podcast app via the
            RSS feed.
          </p>
        </div>
        <div className="flex gap-2">
          <a className="btn btn-ghost !py-1.5 !text-sm" href={`/api/stations/${st.id}/podcast`}>
            Podcast RSS
          </a>
          <Link className="btn btn-ghost !py-1.5 !text-sm" href={`/s/${st.slug || st.id}/now-playing`}>
            Live now
          </Link>
        </div>
      </header>

      {clips.length > 0 ? (
        <section className="card p-6">
          <h2 className="font-bold">Clips</h2>
          <p className="mt-1 text-sm text-muted">Short highlights cut from the archive.</p>
          <ul className="mt-4 space-y-4">
            {clips.map((clip) => (
              <li key={clip.id}>
                <div className="text-sm font-semibold">
                  {clip.title}{" "}
                  <span className="text-muted">
                    · {fmtTime(Math.max(0, clip.endSecs - clip.startSecs))}
                  </span>
                </div>
                <audio
                  className="mt-2 w-full"
                  controls
                  preload="none"
                  src={`/api/stations/${st.id}/audio/clip/${clip.id}`}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <TranscriptSearch stationId={st.id} slug={slug} />

      <section className="space-y-4">
        <h2 className="text-xl font-bold">Recorded shows</h2>
        {recordings.length === 0 ? (
          <div className="card p-6">
            <p className="text-sm text-muted">
              No episodes yet. When the station has recording switched on, each broadcast lands here
              automatically.
            </p>
          </div>
        ) : null}
        {recordings.map((rec) => {
          const chapters = recordingChapters(rec);
          return (
            <article key={rec.id} id={rec.id} className="card scroll-mt-20 p-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-bold">{rec.title}</h3>
                <span className="text-xs text-muted">
                  {new Date(rec.createdAt).toLocaleString()}
                  {rec.durationSecs ? ` · ${fmtTime(rec.durationSecs)}` : ""}
                  {rec.sizeBytes ? ` · ${(rec.sizeBytes / 1_048_576).toFixed(1)} MB` : ""}
                </span>
              </div>
              <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted">Recorded replay · not live</p>
              <div className="mt-2">
                <ListenLaterButton
                  stationId={st.id}
                  kind="recording"
                  refId={rec.id}
                  title={rec.title}
                  subtitle={st.name}
                  href={`/s/${st.slug || st.id}/episodes#${rec.id}`}
                  offlineUrl={`/api/stations/${st.id}/audio/recording/${rec.id}`}
                  saved={savedKeys.has(`recording:${rec.id}`)}
                  signedIn={Boolean(viewer)}
                />
              </div>
              {rec.summary ? <p className="mt-2 text-sm text-muted">{rec.summary}</p> : null}
              <audio
                className="mt-3 w-full"
                controls
                aria-label={`Recorded replay: ${rec.title}`}
                preload="none"
                src={`/api/stations/${st.id}/audio/recording/${rec.id}`}
              />
              {rec.muxPlaybackId ? (
                <div className="mt-3 rounded-lg border border-edge bg-raised p-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted">
                    CDN replay
                  </div>
                  <p className="mt-1 text-sm text-muted">
                    Published to the video CDN (feature 4), so it keeps playing while the station box is busy.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <a
                      className="btn btn-ghost !py-1.5 !text-xs"
                      href={`https://stream.mux.com/${rec.muxPlaybackId}.m3u8`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      HLS playlist
                    </a>
                    <a
                      className="btn btn-ghost !py-1.5 !text-xs"
                      href={`https://image.mux.com/${rec.muxPlaybackId}/thumbnail.jpg?width=640`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Thumbnail
                    </a>
                  </div>
                </div>
              ) : null}
              {chapters.length > 0 ? (
                <div className="mt-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Chapters
                  </div>
                  <ul className="mt-1 space-y-1 text-sm">
                    {chapters.map((c, i) => (
                      <li key={`${c.headline}-${i}`} className="flex gap-2">
                        <span className="code">{fmtTime(c.start)}</span>
                        <span>{c.headline}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {rec.transcript ? (
                <details className="mt-3">
                  <summary className="cursor-pointer text-sm font-semibold text-muted">
                    Transcript
                  </summary>
                  <p className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-muted">
                    {rec.transcript}
                  </p>
                </details>
              ) : null}
              {rec.transcriptStatus && rec.transcriptStatus !== "done" ? (
                <p className="mt-2 text-xs text-muted">
                  Transcript: {rec.transcriptStatus === "pending" ? "processing…" : rec.transcriptStatus}
                </p>
              ) : null}
            </article>
          );
        })}
      </section>
    </div>
  );
}
