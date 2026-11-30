import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { requireStation } from "@/lib/stations";
import { db } from "@/lib/db";
import {
  mediaFiles,
  playlists,
  rotationRules,
  spots,
  voiceTracks,
} from "@/lib/schema";
import { fmtMinute } from "@/lib/schedule";
import { queuedTracks } from "@/lib/rotation";
import { spotLiveStatus } from "@/lib/spot-live-status";
import { livePolicyChoice, livePolicyLabel, livePolicyOf } from "@/lib/spot-policy";
import {
  ROTATION_MODES,
  effectiveRuleMode,
  parsePlaylistMode,
  parseRotationMode,
  playlistModeLabel,
  rotationModeHint,
  rotationModeLabel,
} from "@/lib/rotation-shared";
import { LinerStudio } from "@/components/liner-studio";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

function toMinute(hhmm: string, fallback: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return fallback;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return Number.isFinite(v) && v >= 0 && v <= 1440 ? v : fallback;
}

function int(v: FormDataEntryValue | null, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** An unchecked checkbox is absent from the form data; anything explicit wins. */
function flag(v: FormDataEntryValue | null): boolean {
  const text = String(v ?? "").trim().toLowerCase();
  return text !== "" && text !== "false" && text !== "0" && text !== "off";
}

/**
 * Rotation tab (F9/F10/F15): weighted dayparted rotation rules, sponsor &
 * jingle spots, DJ voice tracks. All of it feeds <station>/rotation.m3u which
 * the AutoDJ plays through.
 */
export default async function RotationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { st } = await requireStation(id);
  const [rules, pls, media, spotRows, voiceRows] = await Promise.all([
    db().select().from(rotationRules).where(eq(rotationRules.stationId, st.id)),
    db().select().from(playlists).where(eq(playlists.stationId, st.id)),
    db().select().from(mediaFiles).where(eq(mediaFiles.stationId, st.id)),
    db().select().from(spots).where(eq(spots.stationId, st.id)),
    db().select().from(voiceTracks).where(eq(voiceTracks.stationId, st.id)),
  ]);
  const queue = queuedTracks(st);
  // Why spots are paused, if they are: the same gate the rotation writer uses.
  const spotStatus = await spotLiveStatus(st, spotRows.some((s) => s.enabled));
  const playlistName = (pid: string | null) =>
    pid ? pls.find((p) => p.id === pid)?.name ?? "missing playlist" : "All media";
  const mediaName = (mid: string) => media.find((m) => m.id === mid)?.title || media.find((m) => m.id === mid)?.path || "missing media";
  const back = `/dashboard/stations/${st.id}/rotation`;

  async function addRule(formData: FormData) {
    "use server";
    const { st: s } = await requireStation(id);
    const playlistId = String(formData.get("playlistId") || "");
    // The "do not select from … until …" window is optional: both times blank
    // means no exclusion at all, which is stored as NULL rather than as a
    // zero-width window nobody can see.
    const excludeFrom = String(formData.get("excludeFrom") || "").trim();
    const excludeUntil = String(formData.get("excludeUntil") || "").trim();
    const hasExclusion = excludeFrom !== "" && excludeUntil !== "";
    // "Always on" means the rule has no daypart at all. The times are stored as
    // typed anyway and simply ignored while the flag is set (`ruleActive` in
    // src/lib/rotation-shared.ts) — so unticking the box brings back the daypart
    // the operator had in the form rather than 00:00–24:00.
    const alwaysOn = flag(formData.get("alwaysOn"));
    await db()
      .insert(rotationRules)
      .values({
        stationId: s.id,
        playlistId: playlistId || null,
        weight: int(formData.get("weight"), 1, 1, 20),
        alwaysOn,
        queueWhole: flag(formData.get("queueWhole")),
        // Harmonic flow: order this rule's window by tempo/key (src/lib/harmonic.ts).
        harmonicFlow: flag(formData.get("harmonicFlow")),
        startMinute: toMinute(String(formData.get("start") || ""), 0),
        endMinute: toMinute(String(formData.get("end") || ""), 1440),
        mode: parseRotationMode(formData.get("mode")),
        excludeStartMinute: hasExclusion ? toMinute(excludeFrom, 0) : null,
        excludeEndMinute: hasExclusion ? toMinute(excludeUntil, 1440) : null,
      });
    revalidatePath(back);
  }

  async function removeRule(formData: FormData) {
    "use server";
    const rid = String(formData.get("ruleId") || "");
    if (rid) await db().delete(rotationRules).where(eq(rotationRules.id, rid));
    revalidatePath(back);
  }

  async function addSpot(formData: FormData) {
    "use server";
    const { st: s } = await requireStation(id);
    const mediaId = String(formData.get("mediaId") || "");
    if (!mediaId) return;
    await db().insert(spots).values({
      stationId: s.id,
      mediaId,
      kind: String(formData.get("kind")) === "jingle" ? "jingle" : "sponsor",
      intervalMinutes: int(formData.get("interval"), 30, 1, 1440),
      // Only wait/skip are offered until live insertion exists; anything else
      // (including a hand-posted "break") is stored as the safe wait.
      livePolicy: livePolicyChoice(formData.get("livePolicy")),
    });
    revalidatePath(back);
  }

  async function toggleSpot(formData: FormData) {
    "use server";
    const spotId = String(formData.get("spotId") || "");
    const enabled = String(formData.get("enabled")) === "true";
    if (spotId) await db().update(spots).set({ enabled }).where(eq(spots.id, spotId));
    revalidatePath(back);
  }

  async function removeSpot(formData: FormData) {
    "use server";
    const spotId = String(formData.get("spotId") || "");
    if (spotId) await db().delete(spots).where(eq(spots.id, spotId));
    revalidatePath(back);
  }

  async function addVoice(formData: FormData) {
    "use server";
    const { st: s } = await requireStation(id);
    const mediaId = String(formData.get("mediaId") || "");
    if (!mediaId) return;
    await db().insert(voiceTracks).values({
      stationId: s.id,
      mediaId,
      title: String(formData.get("title") || "").trim().slice(0, 80),
      intervalTracks: int(formData.get("interval"), 5, 1, 50),
    });
    revalidatePath(back);
  }

  async function toggleVoice(formData: FormData) {
    "use server";
    const vid = String(formData.get("voiceId") || "");
    const enabled = String(formData.get("enabled")) === "true";
    if (vid) await db().update(voiceTracks).set({ enabled }).where(eq(voiceTracks.id, vid));
    revalidatePath(back);
  }

  async function removeVoice(formData: FormData) {
    "use server";
    const vid = String(formData.get("voiceId") || "");
    if (vid) await db().delete(voiceTracks).where(eq(voiceTracks.id, vid));
    revalidatePath(back);
  }

  return (
    <div className="space-y-6">
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🔁" />
          Rotation rules
        </h2>
        <p className="mt-1 text-sm text-muted">
          Dayparted rules decide what the AutoDJ plays and when. Weight is how much airplay the rule
          gets against the others; the pick decides <em>how</em> it chooses from its playlist. The
          optional <strong>do not select</strong> window blocks part of the daypart — a weekday rule
          that must stay off air during drive time, for instance. No rules means everything rotates
          evenly. A rule that plays a playlist and is left on <strong>Weighted</strong> follows that
          playlist&apos;s own <strong>Play order</strong> from the Playlists tab.
          <br />
          <strong>Always on</strong> turns the daypart off altogether: the rule is then just a
          playlist, a pick and a weight, in force all day, and the From/Until fields do not apply.
          <strong> Queue the whole playlist</strong> writes every track of the rule&apos;s playlist
          into the upcoming queue instead of the rolling 20-track window, so a long playlist plays
          through in its own order before anything in it comes round again.
        </p>
        <form action={addRule} className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <label>
            <span className="mb-1 block text-sm font-semibold">Playlist</span>
            <select name="playlistId" className="input" defaultValue="">
              <option value="">All media</option>
              {pls.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Pick</span>
            <select name="mode" className="input" defaultValue="weighted">
              {ROTATION_MODES.map((m) => (
                <option key={m} value={m} title={rotationModeHint(m)}>
                  {rotationModeLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Weight</span>
            <input name="weight" type="number" min={1} max={20} defaultValue={2} className="input" />
          </label>
          <label className="flex items-end gap-2 pb-2">
            <input name="alwaysOn" type="checkbox" defaultChecked />
            <span className="text-sm font-semibold leading-tight">
              Always on
              <span className="block text-xs font-normal text-muted">no daypart — ignore From/Until</span>
            </span>
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">From</span>
            <input name="start" type="time" defaultValue="00:00" className="input" />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Until</span>
            <input name="end" type="time" defaultValue="23:59" className="input" />
          </label>
          <label className="flex items-end gap-2 pb-2">
            <input name="queueWhole" type="checkbox" />
            <span className="text-sm font-semibold leading-tight">
              Queue the whole playlist
              <span className="block text-xs font-normal text-muted">not just the next 20 tracks</span>
            </span>
          </label>
          <label className="flex items-end gap-2 pb-2">
            <input name="harmonicFlow" type="checkbox" />
            <span className="text-sm font-semibold leading-tight">
              Harmonic flow
              <span className="block text-xs font-normal text-muted">order by tempo &amp; key</span>
            </span>
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Don&apos;t select from</span>
            <input name="excludeFrom" type="time" className="input" />
          </label>
          <label>
            <span className="mb-1 block text-sm font-semibold">Don&apos;t select until</span>
            <input name="excludeUntil" type="time" className="input" />
          </label>
          <div className="flex items-end sm:col-span-3 lg:col-span-6">
            <button className="btn btn-primary w-full sm:w-auto" type="submit">Add rule</button>
          </div>
        </form>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr><th>Playlist</th><th>Pick</th><th>Weight</th><th>When</th><th>Queue</th><th>Flow</th><th>Do not select</th><th aria-label="Actions" /></tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const mode = parseRotationMode(r.mode);
                const excluded = r.excludeStartMinute !== null && r.excludeEndMinute !== null;
                // A rule left on Weighted that plays a playlist follows that
                // playlist's own Play order (the Playlists tab); say so here,
                // because otherwise the row reads as if Weighted were decisive.
                const plMode = parsePlaylistMode(
                  r.playlistId ? pls.find((p) => p.id === r.playlistId)?.playbackMode : ""
                );
                const inherited = effectiveRuleMode(mode, plMode) !== mode;
                return (
                  <tr key={r.id}>
                    <td>{playlistName(r.playlistId)}</td>
                    <td>
                      <span title={rotationModeHint(mode)}>{rotationModeLabel(mode)}</span>
                      {inherited ? (
                        <span className="block text-xs text-muted">
                          playlist order: {playlistModeLabel(plMode)}
                        </span>
                      ) : null}
                    </td>
                    <td>{r.weight}×</td>
                    <td>{r.alwaysOn ? "Always" : `${fmtMinute(r.startMinute)}–${fmtMinute(r.endMinute)}`}</td>
                    <td>{r.queueWhole ? "Whole playlist" : "20-track window"}</td>
                    <td>
                      {r.harmonicFlow ? (
                        <span className="badge badge-ember">tempo/key</span>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td>
                      {excluded
                        ? `${fmtMinute(r.excludeStartMinute as number)}–${fmtMinute(r.excludeEndMinute as number)}`
                        : <span className="text-muted">—</span>}
                    </td>
                    <td className="text-right">
                      <form action={removeRule}>
                        <input type="hidden" name="ruleId" value={r.id} />
                        <button className="btn btn-danger !py-1 !text-xs" type="submit">Remove</button>
                      </form>
                    </td>
                  </tr>
                );
              })}
              {rules.length === 0 ? (
                <tr><td colSpan={8} className="text-muted">No rules — all media rotates evenly.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="📣" />
            Sponsor &amp; jingle spots
          </h2>
          <p className="mt-1 text-sm text-muted">
            Spots drop into the rotation on a timer (e.g. a sponsor read every 30 minutes).
          </p>
          {spotStatus.pause ? (
            <div className="mt-3 rounded-lg border border-edge bg-raised p-3">
              <span className={spotStatus.autoDjRunning ? "badge badge-ember" : "badge badge-stopped"}>
                {spotStatus.pause.badge}
              </span>
              <p className="mt-2 text-sm text-muted">{spotStatus.pause.text}</p>
            </div>
          ) : null}
          <form action={addSpot} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <span className="mb-1 block text-sm font-semibold">Audio (from Media)</span>
              <select name="mediaId" className="input" defaultValue="">
                <option value="">Choose a file…</option>
                {media.map((m) => (
                  <option key={m.id} value={m.id}>{m.title || m.path}</option>
                ))}
              </select>
            </label>
            <label>
              <span className="mb-1 block text-sm font-semibold">Kind</span>
              <select name="kind" className="input">
                <option value="sponsor">Sponsor</option>
                <option value="jingle">Jingle</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-sm font-semibold">Every (minutes)</span>
              <input name="interval" type="number" min={1} max={1440} defaultValue={30} className="input" />
            </label>
            <label className="sm:col-span-2">
              <span className="mb-1 block text-sm font-semibold">During a live show</span>
              <select name="livePolicy" className="input" defaultValue="wait">
                <option value="wait">Hold it — air and count it after the show</option>
                <option value="skip">Give the interval to the show — skip it, uncounted</option>
              </select>
              <span className="mt-1 block text-xs text-muted">
                Spots only air while the AutoDJ has the output. Cutting a spot into a live show is not
                available yet, so it is not offered.
              </span>
            </label>
            <div className="sm:col-span-2">
              <button className="btn btn-primary" type="submit">Add spot</button>
            </div>
          </form>
          <ul className="mt-4 space-y-2">
            {spotRows.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-panel/50 px-3 py-2">
                <div>
                  <div className="text-sm font-semibold">{mediaName(s.mediaId)}</div>
                  <div className="text-xs text-muted">
                    {s.kind} · every {s.intervalMinutes} min · {s.plays} plays · {livePolicyLabel(livePolicyOf(s.livePolicy))}
                  </div>
                </div>
                <div className="flex gap-2">
                  <form action={toggleSpot}>
                    <input type="hidden" name="spotId" value={s.id} />
                    <input type="hidden" name="enabled" value={s.enabled ? "false" : "true"} />
                    <button className="btn btn-ghost !py-1 !text-xs" type="submit">{s.enabled ? "Pause" : "Enable"}</button>
                  </form>
                  <form action={removeSpot}>
                    <input type="hidden" name="spotId" value={s.id} />
                    <button className="btn btn-danger !py-1 !text-xs" type="submit">Remove</button>
                  </form>
                </div>
              </li>
            ))}
            {spotRows.length === 0 ? <li className="text-sm text-muted">No spots yet.</li> : null}
          </ul>
        </div>

        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🎙️" />
            Voice tracks
          </h2>
          <p className="mt-1 text-sm text-muted">
            DJ drops and station IDs that air every N music tracks. Upload the audio in Media first.
          </p>
          <form action={addVoice} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <span className="mb-1 block text-sm font-semibold">Audio (from Media)</span>
              <select name="mediaId" className="input" defaultValue="">
                <option value="">Choose a file…</option>
                {media.map((m) => (
                  <option key={m.id} value={m.id}>{m.title || m.path}</option>
                ))}
              </select>
            </label>
            <label>
              <span className="mb-1 block text-sm font-semibold">Label</span>
              <input name="title" className="input" placeholder="Station ID" maxLength={80} />
            </label>
            <label>
              <span className="mb-1 block text-sm font-semibold">Every N tracks</span>
              <input name="interval" type="number" min={1} max={50} defaultValue={5} className="input" />
            </label>
            <div className="sm:col-span-2">
              <button className="btn btn-primary" type="submit">Add voice track</button>
            </div>
          </form>
          <ul className="mt-4 space-y-2">
            {voiceRows.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-panel/50 px-3 py-2">
                <div>
                  <div className="text-sm font-semibold">{v.title || mediaName(v.mediaId)}</div>
                  <div className="text-xs text-muted">
                    every {v.intervalTracks} tracks · {v.plays} plays
                  </div>
                </div>
                <div className="flex gap-2">
                  <form action={toggleVoice}>
                    <input type="hidden" name="voiceId" value={v.id} />
                    <input type="hidden" name="enabled" value={v.enabled ? "false" : "true"} />
                    <button className="btn btn-ghost !py-1 !text-xs" type="submit">{v.enabled ? "Pause" : "Enable"}</button>
                  </form>
                  <form action={removeVoice}>
                    <input type="hidden" name="voiceId" value={v.id} />
                    <button className="btn btn-danger !py-1 !text-xs" type="submit">Remove</button>
                  </form>
                </div>
              </li>
            ))}
            {voiceRows.length === 0 ? <li className="text-sm text-muted">No voice tracks yet.</li> : null}
          </ul>
        </div>
      </div>

      <LinerStudio stationId={st.id} />

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="⏭️" />
          Upcoming queue
        </h2>
        <p className="mt-1 text-sm text-muted">
          The next {queue.length} entries the AutoDJ will play (rules, spots, voice tracks and
          approved requests applied).
        </p>
        <ol className="mt-3 space-y-1 text-sm">
          {queue.map((q, i) => (
            <li key={`${q}-${i}`} className="flex gap-2">
              <span className="w-6 shrink-0 text-right text-muted">{i + 1}.</span>
              <span className="truncate">{q}</span>
            </li>
          ))}
          {queue.length === 0 ? <li className="text-muted">Queue is empty — upload media and start AutoDJ.</li> : null}
        </ol>
      </div>
    </div>
  );
}
