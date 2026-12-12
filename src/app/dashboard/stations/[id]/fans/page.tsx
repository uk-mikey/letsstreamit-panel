import { revalidatePath } from "next/cache";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireStation } from "@/lib/stations";
import { db } from "@/lib/db";
import {
  mediaFiles,
  membershipTiers,
  requestVotes,
  songRequests,
  spots,
} from "@/lib/schema";
import { stationTips, stripeConfigured } from "@/lib/tips";
import { stationMembers } from "@/lib/memberships";
import { defaultRange, sponsorReport } from "@/lib/reports";
import { cutClip, deleteClip, listClips } from "@/lib/clips";
import { getRecording, listRecordings, recordingChapters } from "@/lib/recordings";
import { ReplayChapters } from "@/components/replay-chapters";
import { LivePolls } from "@/components/live-polls";
import { hypeTotals, hypedBoard, playedBoard } from "@/lib/reactions";
import { mergeBoards } from "@/lib/hype";
import { listSponsorLinks } from "@/lib/sponsor-portal";
import { digestAudience, digestPreview, digestSettings } from "@/lib/digest";
import { mailTransport } from "@/lib/mailer";
import { SponsorLinks } from "@/components/sponsor-links";
import { DigestCard } from "@/components/digest-card";
import { ChatModeration } from "@/components/chat-moderation";
import { AiRequestReview } from "@/components/ai-request-review";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

const STATUS_BADGE: Record<string, string> = {
  pending: "badge badge-ember",
  approved: "badge badge-ok",
  queued: "badge badge-ember",
  played: "badge badge-ok",
  rejected: "badge badge-error",
};

/**
 * Fans tab — requests (with listener voting), tips, memberships and tiers,
 * sponsor reporting and clip cutting.
 */
export default async function FansPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, st } = await requireStation(id);
  const isOwner = user.role === "admin" || user.id === st.userId;
  const back = `/dashboard/stations/${st.id}/fans`;

  const [requests, voteRows, tips, tiers, members, sponsors, clips, episodes, hypedWeek, playedWeek, hypeStats, sponsorLinkRows, sponsorSpots, digest, digestCount, emailPreview, mail] =
    await Promise.all([
      db()
        .select()
        .from(songRequests)
        .where(eq(songRequests.stationId, st.id))
        .orderBy(desc(songRequests.createdAt))
        .limit(100),
      db()
        .select({ requestId: requestVotes.requestId, count: sql<number>`count(*)::int` })
        .from(requestVotes)
        .groupBy(requestVotes.requestId),
      stationTips(st.id, 25),
      db().select().from(membershipTiers).where(eq(membershipTiers.stationId, st.id)),
      stationMembers(st.id, 100),
      sponsorReport(st.id, defaultRange(30)),
      listClips(st.id, 30),
      listRecordings(st.id, 30),
      hypedBoard(st.id, 7, 15),
      playedBoard(st.id, 7, 15),
      hypeTotals(st.id, 7),
      // The two business surfaces that live on this tab: the sponsor portal links
      // (src/lib/sponsor-portal.ts) and the scheduled email (src/lib/digest.ts).
      isOwner ? listSponsorLinks(st.id) : Promise.resolve([]),
      isOwner
        ? db()
            .select({ id: spots.id, title: mediaFiles.title, path: mediaFiles.path, kind: spots.kind })
            .from(spots)
            .innerJoin(mediaFiles, eq(spots.mediaId, mediaFiles.id))
            .where(eq(spots.stationId, st.id))
        : Promise.resolve([]),
      isOwner ? digestSettings(st.id) : Promise.resolve(null),
      isOwner ? digestAudience(st.id) : Promise.resolve(0),
      isOwner ? digestPreview(st.id) : Promise.resolve(null),
      isOwner ? mailTransport() : Promise.resolve(null),
    ]);

  // Played (what the AutoDJ chose) and hyped (what listeners asked for) joined
  // on the same track key — the gap between the two numbers is the story.
  const hypeBoard = mergeBoards(playedWeek, hypedWeek, 10);
  // One clock read for the page, shared by the cards that compare timestamps.
  const pageTime = new Date().getTime();

  const votes = new Map(voteRows.map((v) => [v.requestId, v.count]));
  const paid = tips.filter((t) => t.status === "paid");
  const totalCents = paid.reduce((n, t) => n + t.amountCents, 0);
  const activeMembers = members.filter((m) => m.status === "active").length;
  const mrrCents = members
    .filter((m) => m.status === "active")
    .reduce((n, m) => n + (m.priceCents ?? 0), 0);

  async function setRequestStatus(formData: FormData) {
    "use server";
    const { st: s } = await requireStation(id);
    const rid = String(formData.get("requestId") || "");
    const status = String(formData.get("status") || "");
    if (rid && ["approved", "rejected", "played"].includes(status)) {
      await db().update(songRequests).set({ status }).where(and(eq(songRequests.id, rid), eq(songRequests.stationId, s.id)));
    }
    revalidatePath(back);
  }

  async function createTier(formData: FormData) {
    "use server";
    const { user: u, st: s } = await requireStation(id);
    if (u.role !== "admin" && u.id !== s.userId) return;
    const name = String(formData.get("name") || "").trim().slice(0, 60);
    const priceCents = Math.round(Number(formData.get("price") || 0) * 100);
    if (!name || priceCents < 100 || priceCents > 100_000) return;
    await db().insert(membershipTiers).values({
      stationId: s.id,
      name,
      priceCents,
      interval: String(formData.get("interval")) === "year" ? "year" : "month",
      perks: String(formData.get("perks") || "").trim().slice(0, 300),
    });
    revalidatePath(back);
  }

  async function deleteTier(formData: FormData) {
    "use server";
    const { user: u, st: s } = await requireStation(id);
    if (u.role !== "admin" && u.id !== s.userId) return;
    const tierId = String(formData.get("tierId") || "");
    if (tierId) {
      await db()
        .delete(membershipTiers)
        .where(and(eq(membershipTiers.id, tierId), eq(membershipTiers.stationId, s.id)));
    }
    revalidatePath(back);
  }

  async function makeClip(formData: FormData) {
    "use server";
    const { user: u, st: s } = await requireStation(id);
    if (u.role !== "admin" && u.id !== s.userId) return;
    const rec = await getRecording(String(formData.get("recordingId") || ""));
    if (!rec || rec.stationId !== s.id) return;
    await cutClip({
      recording: rec,
      title: String(formData.get("title") || "Clip").slice(0, 120),
      startSecs: Number(formData.get("start") || 0),
      endSecs: Number(formData.get("end") || 0),
    });
    revalidatePath(back);
  }

  async function removeClip(formData: FormData) {
    "use server";
    const { user: u, st: s } = await requireStation(id);
    if (u.role !== "admin" && u.id !== s.userId) return;
    const clipId = String(formData.get("clipId") || "");
    if (clipId) await deleteClip(clipId);
    revalidatePath(back);
  }

  const fmtTime = (secs: number) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Requests waiting</div>
          <div className="mt-2 text-2xl font-bold">{requests.filter((r) => r.status === "pending").length}</div>
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Tips ({stripeConfigured() ? "Stripe" : "off"})</div>
          <div className="mt-2 text-2xl font-bold">${(totalCents / 100).toFixed(2)}</div>
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Members</div>
          <div className="mt-2 text-2xl font-bold">{activeMembers}</div>
          <div className="text-xs text-muted">${(mrrCents / 100).toFixed(2)} / period</div>
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Sponsor plays (30d)</div>
          <div className="mt-2 text-2xl font-bold">
            {sponsors.reduce((n, s) => n + s.plays, 0)}
          </div>
        </div>
      </div>

      {isOwner && digest && mail ? (
        <DigestCard
          stationId={st.id}
          initialSettings={{
            digestEnabled: digest.digestEnabled,
            digestDay: digest.digestDay,
            digestHour: digest.digestHour,
            digestLastSentAt: digest.digestLastSentAt ? new Date(digest.digestLastSentAt).toISOString() : null,
            aiSummary: digest.aiSummary,
            rightsEnabled: digest.rightsEnabled,
            rightsLastSentAt: digest.rightsLastSentAt ? new Date(digest.rightsLastSentAt).toISOString() : null,
          }}
          audience={digestCount}
          preview={emailPreview}
          mail={{ mode: mail.mode, from: mail.from }}
        />
      ) : null}

      {isOwner ? (
        <SponsorLinks
          stationId={st.id}
          initialLinks={sponsorLinkRows.map((link) => ({
            id: link.id,
            sponsor: link.sponsor,
            contactNote: link.contactNote,
            includeJingles: link.includeJingles,
            spotIds: link.spotIds,
            createdAt: new Date(link.createdAt).toISOString(),
            expiresAt: link.expiresAt ? new Date(link.expiresAt).toISOString() : null,
            revokedAt: link.revokedAt ? new Date(link.revokedAt).toISOString() : null,
            lastViewedAt: link.lastViewedAt ? new Date(link.lastViewedAt).toISOString() : null,
            viewCount: link.viewCount,
          }))}
          spots={sponsorSpots}
          now={pageTime}
        />
      ) : null}

      <LivePolls stationId={st.id} manage={isOwner} />

      {/* Listener hype — the public charts page reads the same numbers. */}
      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🔥" />
              What listeners are hyping
            </h2>
            <p className="mt-1 text-sm text-muted">
              One hype per listener per track, from the public station page. &ldquo;Hyped&rdquo; is
              people; &ldquo;played&rdquo; is airings.
            </p>
          </div>
          <span className="text-xs uppercase tracking-widest text-muted">
            {hypeStats.hypes} hypes · {hypeStats.listeners} listeners · 7 days
          </span>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>Track</th>
                <th className="text-right">Played</th>
                <th className="text-right">Hyped</th>
              </tr>
            </thead>
            <tbody>
              {hypeBoard.map((row) => (
                <tr key={row.trackKey}>
                  <td>
                    <div className="font-semibold">{row.title || "—"}</div>
                    {row.artist ? <div className="text-sm text-muted">{row.artist}</div> : null}
                  </td>
                  <td className="text-right tabular-nums">{row.plays}</td>
                  <td className="text-right tabular-nums">{row.hypes}</td>
                </tr>
              ))}
              {hypeBoard.length === 0 ? (
                <tr>
                  <td colSpan={3} className="text-muted">
                    Nothing played or hyped in the last 7 days yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {/* Requests (with listener voting) */}
      {/* The shoutbox queue and its switches. Owner-only: a DJ who runs a show
          on the station reads the box on the public page, not its approvals. */}
      {isOwner ? <ChatModeration stationId={st.id} /> : null}

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🎵" />
          Song requests
        </h2>
        <p className="mt-1 text-sm text-muted">
          The most-voted approved request plays first. Votes come from the public page.
        </p>
        <AiRequestReview
          stationId={st.id}
          pendingCount={requests.filter((r) => r.status === "pending").length}
        />
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>Track</th>
                <th>Requested by</th>
                <th>Votes</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="font-semibold">{r.track}</div>
                    {r.note ? <div className="text-sm text-muted">{r.note}</div> : null}
                  </td>
                  <td>{r.requestedBy || "Anonymous"}</td>
                  <td>▲ {votes.get(r.id) ?? 0}</td>
                  <td><span className={STATUS_BADGE[r.status] || "badge"}>{r.status}</span></td>
                  <td>
                    <div className="flex justify-end gap-1.5">
                      {r.status === "pending" ? (
                        <>
                          <form action={setRequestStatus}>
                            <input type="hidden" name="requestId" value={r.id} />
                            <input type="hidden" name="status" value="approved" />
                            <button className="btn btn-primary !py-1 !text-xs" type="submit">Approve</button>
                          </form>
                          <form action={setRequestStatus}>
                            <input type="hidden" name="requestId" value={r.id} />
                            <input type="hidden" name="status" value="rejected" />
                            <button className="btn btn-ghost !py-1 !text-xs" type="submit">Reject</button>
                          </form>
                        </>
                      ) : null}
                      {r.status === "approved" ? (
                        <form action={setRequestStatus}>
                          <input type="hidden" name="requestId" value={r.id} />
                          <input type="hidden" name="status" value="played" />
                          <button className="btn btn-ghost !py-1 !text-xs" type="submit">Mark played</button>
                        </form>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {requests.length === 0 ? (
                <tr><td colSpan={5} className="text-muted">No requests yet.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {/* Memberships */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="⭐" />
          Memberships
        </h2>
        <p className="mt-1 text-sm text-muted">
          Recurring tiers for listeners. When a station is subscriber-only and has tiers, only
          members (plus you) can listen.
        </p>
        <form action={createTier} className="mt-4 grid gap-3 sm:grid-cols-4">
          <label>
            <span className="mb-1 block text-sm font-semibold">Tier name</span>
            <input name="name" className="input" placeholder="Supporter" required maxLength={60} />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Price ($)</span>
            <input name="price" className="input" type="number" min={1} max={1000} step="0.01" defaultValue="5" />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Billing</span>
            <select name="interval" className="input">
              <option value="month">Monthly</option>
              <option value="year">Yearly</option>
            </select>
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Perks</span>
            <input name="perks" className="input" placeholder="Ad-free, 320k" maxLength={300} />
          </label>
          <div className="sm:col-span-4">
            <button className="btn btn-primary" type="submit">Add tier</button>
          </div>
        </form>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Tiers</div>
            <ul className="mt-2 space-y-2">
              {tiers.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 rounded-lg border border-edge bg-panel/40 px-3 py-2">
                  <div>
                    <div className="text-sm font-semibold">
                      {t.name} — ${(t.priceCents / 100).toFixed(2)}/{t.interval}
                    </div>
                    {t.perks ? <div className="text-xs text-muted">{t.perks}</div> : null}
                  </div>
                  <form action={deleteTier}>
                    <input type="hidden" name="tierId" value={t.id} />
                    <button className="btn btn-danger !py-1 !text-xs" type="submit">Remove</button>
                  </form>
                </li>
              ))}
              {tiers.length === 0 ? <li className="text-sm text-muted">No tiers yet.</li> : null}
            </ul>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Members</div>
            <ul className="mt-2 space-y-1 text-sm">
              {members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{m.email}</span>
                  <span className="text-muted">
                    {m.tierName ?? "—"} · {m.status}
                  </span>
                </li>
              ))}
              {members.length === 0 ? <li className="text-muted">No members yet.</li> : null}
            </ul>
          </div>
        </div>
      </div>

      {/* Sponsor reporting */}
      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="📊" />
              Sponsor report
            </h2>
            <p className="mt-1 text-sm text-muted">Actual airings per sponsor/jingle over the last 30 days.</p>
          </div>
          <a className="btn btn-ghost !py-1.5 !text-sm" href={`/api/stations/${st.id}/reports?kind=sponsors&format=csv`}>
            Download CSV
          </a>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr><th>Sponsor</th><th>Kind</th><th>Plays</th><th>Configured every</th><th>Last played</th></tr>
            </thead>
            <tbody>
              {sponsors.map((s) => (
                <tr key={`${s.sponsor}-${s.kind}`}>
                  <td>{s.sponsor}</td>
                  <td>{s.kind}</td>
                  <td>{s.plays}</td>
                  <td>{s.configuredInterval} min</td>
                  <td className="text-sm text-muted">
                    {s.lastPlayed ? new Date(s.lastPlayed).toLocaleString() : "—"}
                  </td>
                </tr>
              ))}
              {sponsors.length === 0 ? (
                <tr><td colSpan={5} className="text-muted">No spots configured yet.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {isOwner ? <ReplayChapters stationId={st.id} episodes={episodes.map((r) => ({ id: r.id, title: r.title, chapters: recordingChapters(r) }))} /> : null}

      {/* Clips */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🎬" />
          Clips
        </h2>
        <p className="mt-1 text-sm text-muted">
          Cut a shareable moment out of a recorded episode (ffmpeg stream copy — fast and lossless).
        </p>
        <form action={makeClip} className="mt-4 grid gap-3 sm:grid-cols-5">
          <label className="sm:col-span-2">
            <span className="mb-1 block text-sm font-semibold">Episode</span>
            <select name="recordingId" className="input" defaultValue="">
              <option value="">Choose a recording…</option>
              {episodes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                  {r.durationSecs ? ` (${fmtTime(r.durationSecs)})` : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Title</span>
            <input name="title" className="input" placeholder="Best moment" maxLength={120} />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Start (s)</span>
            <input name="start" className="input" type="number" min={0} defaultValue={0} />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">End (s)</span>
            <input name="end" className="input" type="number" min={2} defaultValue={60} />
          </label>
          <div className="sm:col-span-5">
            <button className="btn btn-primary" type="submit" disabled={episodes.length === 0}>
              Cut clip
            </button>
            {episodes.length === 0 ? (
              <span className="ml-3 text-sm text-muted">
                Record an episode first (enable recording in station Settings).
              </span>
            ) : null}
          </div>
        </form>

        <ul className="mt-4 space-y-2">
          {clips.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-panel/40 px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold">{c.title}</div>
                <div className="text-xs text-muted">
                  {fmtTime(Math.max(0, c.endSecs - c.startSecs))} · {new Date(c.createdAt).toLocaleString()}
                </div>
              </div>
              <div className="flex gap-2">
                <a className="btn btn-ghost !py-1 !text-xs" href={`/api/stations/${st.id}/audio/clip/${c.id}`}>
                  Download
                </a>
                <form action={removeClip}>
                  <input type="hidden" name="clipId" value={c.id} />
                  <button className="btn btn-danger !py-1 !text-xs" type="submit">Delete</button>
                </form>
              </div>
            </li>
          ))}
          {clips.length === 0 ? <li className="text-sm text-muted">No clips yet.</li> : null}
        </ul>
      </div>

      {/* Tips */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="💸" />
          Tips &amp; donations
        </h2>
        {!stripeConfigured() ? (
          <p className="mt-2 text-sm text-muted">
            Tips are not configured yet. Add <span className="code">STRIPE_SECRET_KEY</span> and{" "}
            <span className="code">STRIPE_WEBHOOK_SECRET</span> on the Payments card in Admin → Integrations.
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted">Listeners tip from your public station page.</p>
        )}
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr><th>Supporter</th><th>Amount</th><th>Message</th><th>Status</th></tr>
            </thead>
            <tbody>
              {tips.map((t) => (
                <tr key={t.id}>
                  <td>{t.supporterName || "Anonymous"}</td>
                  <td>${(t.amountCents / 100).toFixed(2)}</td>
                  <td className="max-w-md truncate">{t.message || "—"}</td>
                  <td><span className={t.status === "paid" ? "badge badge-ok" : "badge"}>{t.status}</span></td>
                </tr>
              ))}
              {tips.length === 0 ? <tr><td colSpan={4} className="text-muted">No tips yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
