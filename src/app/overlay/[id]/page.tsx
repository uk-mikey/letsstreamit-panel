import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";

export const dynamic = "force-dynamic";

/**
 * OBS overlay (F5) — add this page as a Browser Source in OBS. It renders the
 * station's now-playing text on a transparent background and refreshes
 * itself every 20 seconds, so it stays in sync during streams and shows.
 */
export default async function OverlayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) notFound();
  const np = await getNowPlaying(st);

  return (
    <div style={{ background: "transparent" }}>
      {/* Kill the app chrome: OBS composites the page over the scene. */}
      <style>{`html, body { background: transparent !important; margin: 0; overflow: hidden; }`}</style>
      <div
        id="np-root"
        data-station-id={st.id}
        data-offline-label={`${st.name} — off air`}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 12,
          margin: 16,
          padding: "10px 18px",
          borderRadius: 12,
          background: "rgba(12, 12, 14, 0.72)",
          color: "#fff",
          font: "600 22px/1.3 system-ui, sans-serif",
          maxWidth: "90vw",
        }}
      >
        <span
          style={{
            width: 10,
            height: 10,
            borderRadius: "50%",
            background: np.online ? "#22c55e" : "#ef4444",
            flexShrink: 0,
          }}
        />
        <span id="np-title" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {np.title || `${st.name} — off air`}
        </span>
        <span id="np-listeners" style={{ opacity: 0.75, fontSize: 16, flexShrink: 0 }}>
          {np.listeners != null ? `♪ ${np.listeners}` : ""}
        </span>
      </div>
      <script
        dangerouslySetInnerHTML={{
          // Static script only. Station data is read from data-* attributes so
          // a station name containing </script> cannot break out of this tag.
          __html: `setInterval(async () => {
  try {
    const root = document.getElementById("np-root");
    if (!root) return;
    const id = encodeURIComponent(root.dataset.stationId || "");
    const r = await fetch("/api/v1/stations/" + id, { cache: "no-store" });
    const d = await r.json();
    const np = d.nowplaying || {};
    document.getElementById("np-title").textContent = np.title || root.dataset.offlineLabel || "";
    document.getElementById("np-listeners").textContent = np.listeners != null ? "♪ " + np.listeners : "";
  } catch {}
}, 20000);`,
        }}
      />
    </div>
  );
}
