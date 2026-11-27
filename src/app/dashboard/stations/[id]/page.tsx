import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { mediaFiles } from "@/lib/schema";
import { RadioTools } from "@/components/radio-tools";
import { requireStation } from "@/lib/stations";
import { publicHost } from "@/lib/settings";
import { tuneInRelative } from "@/lib/tune-in";
import { ensureTlsCerts, isIcecast, mediaDir, probePort, sslPortFor } from "@/lib/streams";
import { MAX_UPLOAD_BYTES, hasOwnQuota, mediaBudget } from "@/lib/media-guard";
import { diskUsage } from "@/lib/server-info";
import { AutoDjStorage } from "@/components/autodj-storage";
import { CopyButton } from "@/components/ui";
import { HD_HINT, HD_LABEL } from "@/lib/station-limits";
import { StationActions } from "@/components/station-controls";
import { ListenerChart } from "@/components/listener-chart";
import { LastfmCard } from "@/components/lastfm-card";
import { SongIdCard } from "@/components/song-id";
import { TrackInfoCard } from "@/components/track-info";
import { ListenerMap } from "@/components/listener-map";

export const dynamic = "force-dynamic";

/** One labelled value in the Stream credentials card, with a copy button. */
function Credential({
  label,
  value,
  copy = true,
}: {
  label: string;
  value: string;
  copy?: boolean;
}) {
  return (
    <div className="rounded-lg border border-edge bg-raised px-3.5 py-2.5">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1.5 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate font-mono text-xs">{value}</code>
        {copy ? <CopyButton value={value} /> : null}
      </div>
    </div>
  );
}

/** Overview tab: broadcast controls, stream credentials and the listener chart. */
export default async function StationOverviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { st } = await requireStation(id);

  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "localhost";
  const proto = h.get("x-forwarded-proto") || "http";
  const origin = `${proto}://${host}`;
  const bareHost = await publicHost(host);
  // A video station has no mount, no source password and no engine port of its
  // own: it is fed by OBS over RTMP and watched as HLS through the panel, so the
  // audio credentials below (listen URL, status page, TLS port) say nothing
  // about it and are left out rather than pointed at a port nothing answers on.
  const audio = st.kind !== "video";
  const directUrl = isIcecast(st.engine)
    ? `http://${bareHost}:${st.port}${st.mount}`
    : `http://${bareHost}:${st.port}/`;
  // Both engines serve their own public status page on the station port:
  // Icecast gets one generated into its webroot, Shoutcast serves its built-in
  // DNAS page. It is what a listener sees at "IP:port" in a browser.
  const statusPageUrl = `http://${bareHost}:${st.port}/`;
  const tune = tuneInRelative(st);
  const httpsStreamUrl = `${origin}/api/stations/${st.id}/stream`;

  const tlsPort = sslPortFor(st);
  const tlsActive =
    audio &&
    isIcecast(st.engine) &&
    !!ensureTlsCerts() &&
    st.status === "running" &&
    tlsPort <= 65535 &&
    (await probePort(tlsPort));

  // The AutoDJ's own numbers, measured the same way the upload route measures
  // them (`mediaBudget` for the allocation, `diskUsage` for the volume under
  // it), so the storage card can never promise room a refused upload would not
  // have had. The library list is the same query the live-DJ tools below use.
  const [library, budget] = await Promise.all([
    db()
      .select({ id: mediaFiles.id, title: mediaFiles.title, artist: mediaFiles.artist })
      .from(mediaFiles)
      .where(eq(mediaFiles.stationId, st.id)),
    audio ? mediaBudget(mediaDir(st.id), st.diskQuotaMb) : Promise.resolve(null),
  ]);

  return (
    <div className="space-y-6">
      {/* What the AutoDJ plays from, and how much room it has left — the two
          numbers behind an upload that was refused. It sits directly under the
          station's navigation bar (the tab bar the layout draws above this
          page), so an operator opening their radio sees the limits before the
          controls, not after scrolling past them. Audio stations only: a video
          station has no library and no allocation, its storage is the HLS
          segment directory. */}
      {budget ? (
        <AutoDjStorage
          tracks={library.length}
          usedBytes={budget.usedBytes}
          quotaBytes={budget.quotaBytes}
          fileLimitBytes={MAX_UPLOAD_BYTES}
          disk={diskUsage(mediaDir(st.id))}
          ownQuota={hasOwnQuota(st.diskQuotaMb)}
        />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Controls */}
        <div className="card p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold">Broadcast controls</h2>
            {/* HD sound is a property of how the stream is encoded, so it is
                stated where the stream is controlled rather than buried in
                settings — an operator reading "why is this 320 kbps" gets the
                answer on the card they are looking at. */}
            {st.hdAudio ? (
              <span className="badge badge-ok" title={HD_HINT}>
                HD sound · {HD_LABEL}
              </span>
            ) : null}
          </div>
          <div className="mt-4">
            <StationActions
              stationId={st.id}
              status={st.status}
              autodj={st.autodjEnabled}
              detailed
            />
          </div>

          {/* Tune in: the links a listener or player needs, plus a QR poster
              pointing at the public station page. */}
          <div className="mt-5 border-t border-edge pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={tune.streamUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-primary !py-1.5 !text-sm"
              >
                {st.kind === "video" ? "▶ Watch live" : "▶ Tune in"}
              </a>
              <a
                href={tune.playlistUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-ghost !py-1.5 !text-sm"
              >
                {st.kind === "video" ? "Tune-in API" : "Playlist (.m3u)"}
              </a>
              <a
                href={`/s/${st.slug || st.id}`}
                target="_blank"
                rel="noreferrer"
                className="btn btn-ghost !py-1.5 !text-sm"
              >
                Station page
              </a>
            </div>
            <div className="mt-3 flex items-start gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element -- dynamic SVG from our own API */}
              <img
                src={`/api/stations/${st.id}/qr`}
                alt={`QR code linking to the public page of ${st.name}`}
                width={96}
                height={96}
                loading="lazy"
                className="h-24 w-24 shrink-0 rounded-lg border border-edge bg-raised p-1.5"
              />
              <p className="text-xs leading-relaxed text-muted">
                Tune in from any device: scan the code or share{" "}
                <code className="break-all font-mono text-[11px]">{tune.streamUrl}</code>{" "}
                — it always plays over HTTPS through the panel. Desktop players
                (VLC, Winamp) can open the .m3u playlist instead.
              </p>
            </div>
          </div>
        </div>

        {/* Stream info */}
        <div className="card p-6">
          <h2 className="font-bold">Stream credentials</h2>
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            {audio ? (
              <>
                <Credential label="Listen URL" value={directUrl} />
                <Credential label="Public status page" value={statusPageUrl} />
                <Credential label="HTTPS listen URL" value={httpsStreamUrl} />
                {tlsActive ? <Credential label="Direct TLS port" value={String(tlsPort)} /> : null}
                <Credential label="Source password" value={st.sourcePassword} />
                <Credential label="Port" value={String(st.port)} />
                <Credential label="Max listeners" value={String(st.maxListeners)} copy={false} />
              </>
            ) : (
              <>
                <Credential label="Watch URL (HLS)" value={tune.streamUrl} />
                <Credential label="Stream key" value={st.streamKey ?? ""} />
              </>
            )}
          </div>

          {/* Tune-in links: preview the station yourself or hand the API to a
              player/site — same URLs the public pages publish. */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <a
              href={tune.streamUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn-primary !py-1.5 !text-sm"
            >
              {st.kind === "video" ? "▶ Watch live" : "▶ Tune in"}
            </a>
            <a
              href={tune.apiUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn-ghost !py-1.5 !text-sm"
            >
              Tune-in API
            </a>
            {audio ? (
              <a href={statusPageUrl} target="_blank" rel="noreferrer" className="btn btn-ghost !py-1.5 !text-sm">
                Status page
              </a>
            ) : null}
          </div>
          <p className="mt-4 text-xs leading-relaxed text-muted">
            {audio ? (
              <>
                Point your DJ software (BUTT, Mixxx, Winamp) at{" "}
                <strong className="text-foreground">port {st.port}</strong> with the source password,
                or let AutoDJ play your library. Visiting{" "}
                <strong className="text-foreground">port {st.port}</strong> in a browser shows the
                engine&apos;s public status page with the live stream information.
              </>
            ) : (
              <>
                Publish from OBS using the server and stream key on the{" "}
                <strong className="text-foreground">Video</strong> tab — it also carries a test
                signal that proves ingest, playlist and player end to end.
              </>
            )}
          </p>
        </div>
      </div>

      {/* MusicBrainz release facts and LRCLIB lyrics for the on-air song — the
          same keyless pair every listener sees on the station page. It sits
          directly under the broadcast controls and stream credentials, because
          "what is playing" is read while looking at whether the station is up
          and which URLs to hand out, not after scrolling past the charts. */}
      <TrackInfoCard stationId={st.id} accent={st.accent} />

      {/* Song recognition (Shazam / AudD) — the operator's own check on what the
          stream is really playing. It sits directly under the LRCLIB lyrics and
          MusicBrainz facts, so "what the song is" comes before "am I sure?". */}
      <SongIdCard stationId={st.id} accent={st.accent} canConfigure />

      {st.kind !== "video" ? <RadioTools stationId={st.id} host={bareHost} port={st.port} password={st.sourcePassword} media={library} /> : null}

      {/* Listener chart — full-width row below Broadcast controls, same width as the tab bar */}
      <div className="card p-6">
        <h2 className="font-bold">Listeners · 24h</h2>
        <div className="mt-4">
          <ListenerChart stationId={st.id} />
        </div>
      </div>

      {/* Live listener map — where the last 24 hours of listens came from, and
          how many are listening while this page is open. Every station gets one:
          it is the same card for every account, fed by the host's own geo
          headers rather than a third-party map service. */}
      <div className="card p-6">
        <h2 className="font-bold">Listeners map</h2>
        <p className="mb-4 mt-1 text-sm text-muted">
          Last 24 hours by country, refreshed while you watch.
        </p>
        <ListenerMap stationId={st.id} />
      </div>

      {/* Last.fm artist info for the on-air song */}
      <LastfmCard stationId={st.id} accent={st.accent} />
    </div>
  );
}
