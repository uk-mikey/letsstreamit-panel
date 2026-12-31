import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireStation } from "@/lib/stations";
import { VideoBroadcast } from "@/components/video-broadcast";
import { VideoOverlayCard } from "@/components/video-overlay-card";
import { videoStatus } from "@/lib/video";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/** Video tab: OBS ingest settings, preview, viewers and the test signal. */
export default async function StationVideoPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { st } = await requireStation(id);

  // Only live-video stations have this section — audio stations stay on Overview.
  if (st.kind !== "video") redirect(`/dashboard/stations/${st.id}`);

  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "localhost";
  const proto = h.get("x-forwarded-proto") || "http";
  const origin = `${proto}://${host}`;

  return (
    <>
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🎥" />
          Go live (video)
        </h2>
        <p className="mt-1 mb-4 text-sm text-muted">
          Publish from OBS (or any RTMP encoder) and viewers watch here, on your landing page
          and in your embed — all over the panel&apos;s HTTPS address.
        </p>
        <VideoBroadcast
          stationId={st.id}
          accent={st.accent}
          origin={origin}
          initialLive={(await videoStatus(st.streamKey, st.engine)).live}
        />
      </div>
      <VideoOverlayCard stationId={st.id} />
    </>
  );
}
