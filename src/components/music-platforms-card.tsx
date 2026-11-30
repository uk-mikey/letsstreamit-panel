import { revalidatePath } from "next/cache";
import {
  MUSIC_PLATFORMS,
  clearMusicPlatform,
  musicPlatformConfig,
  normalizeMusicUrl,
  saveMusicPlatform,
  type MusicPlatform,
} from "@/lib/music-platforms";
import { resolveSoundCloud, soundcloudConfigured, soundcloudTracks } from "@/lib/soundcloud";
import { HeadingIcon } from "@/components/heading-icon";
import { mixcloudCloudcasts, mixcloudConfigured, mixcloudUser } from "@/lib/mixcloud";
import { type StationRow } from "@/lib/types";

/**
 * SoundCloud & Mixcloud (features 14/15), per station.
 *
 * Owner-only, because it can hold an access token. The link is the part that
 * matters for the public page and needs no key; the token is what lets the
 * station publish its own finished recordings, and is never rendered back.
 */
export async function MusicPlatformsCard({
  station,
  back,
}: {
  station: StationRow;
  /** Path to revalidate after a save. */
  back: string;
}) {
  const config = musicPlatformConfig(station);

  async function save(formData: FormData) {
    "use server";
    const platform = String(formData.get("platform") || "") as MusicPlatform;
    if (!MUSIC_PLATFORMS.some((p) => p.platform === platform)) return;
    await saveMusicPlatform(station.id, {
      platform,
      url: String(formData.get("url") ?? ""),
      token: String(formData.get("token") ?? ""),
    });
    revalidatePath(back);
  }

  async function clear(formData: FormData) {
    "use server";
    const platform = String(formData.get("platform") || "") as MusicPlatform;
    if (!MUSIC_PLATFORMS.some((p) => p.platform === platform)) return;
    await clearMusicPlatform(station.id, platform);
    revalidatePath(back);
  }

  // Live detail, only when the account can actually be looked up.
  const soundcloudUrl = normalizeMusicUrl("soundcloud", station.soundcloudUrl);
  const mixcloudUrl = normalizeMusicUrl("mixcloud", station.mixcloudUrl);

  const scRef =
    soundcloudUrl && soundcloudConfigured() ? await resolveSoundCloud(soundcloudUrl) : null;
  const scTracks =
    scRef?.ok && scRef.ref?.account ? await soundcloudTracks(scRef.ref.account.id, 5) : null;

  const mcUser = mixcloudUrl && mixcloudConfigured() ? await mixcloudUser(mixcloudUrl) : null;
  const mcCasts =
    mcUser?.ok && mcUser.user ? await mixcloudCloudcasts(mcUser.user.username, 5) : null;

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🎧" />SoundCloud &amp; Mixcloud</h2>
      <p className="mt-1 text-sm text-muted">
        Show this station on the platforms&rsquo; own players, and publish finished recordings to
        your account. The widget needs no API key — it is the way these services allow their audio
        to appear on another page. Publishing needs an access token from your account, which is
        stored per station and never shown again.
      </p>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        {MUSIC_PLATFORMS.map((def) => {
          const current = config.find((c) => c.platform === def.platform);
          return (
            <div key={def.platform} className="rounded-xl border border-edge p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-bold"><HeadingIcon icon="🎧" className="text-sm" />{def.label}</h3>
                {current?.url ? (
                  <span className="badge badge-ok">linked</span>
                ) : (
                  <span className="badge">not linked</span>
                )}
              </div>

              <form action={save} className="mt-3 space-y-3">
                <input type="hidden" name="platform" value={def.platform} />
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-muted">
                    Profile, set or show link
                  </span>
                  <input
                    name="url"
                    className="input"
                    placeholder={def.placeholder}
                    defaultValue={current?.url ?? ""}
                    autoComplete="off"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-muted">
                    Access token {current?.hasToken ? "(saved — leave blank to keep)" : "(optional)"}
                  </span>
                  <input
                    name="token"
                    className="input"
                    type="password"
                    placeholder={current?.hasToken ? "••••••••" : "only needed to publish"}
                    autoComplete="off"
                  />
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button className="btn btn-primary" type="submit">
                    Save {def.label}
                  </button>
                  <a
                    className="btn btn-ghost !py-1 !text-xs"
                    href={def.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    API docs
                  </a>
                </div>
              </form>

              {current?.url ? (
                <form action={clear} className="mt-3">
                  <input type="hidden" name="platform" value={def.platform} />
                  <button className="btn btn-danger !py-1 !text-xs" type="submit">
                    Unlink &amp; forget token
                  </button>
                </form>
              ) : null}

              {/* Live detail when the app can reach the API. */}
              {def.platform === "soundcloud" && scRef ? (
                <div className="mt-4 border-t border-edge pt-3 text-sm">
                  {scRef.ok && scRef.ref?.account ? (
                    <>
                      <div className="font-semibold">{scRef.ref.account.username}</div>
                      <div className="text-xs text-muted">
                        {scRef.ref.account.followers} followers ·{" "}
                        {scRef.ref.account.trackCount} tracks
                      </div>
                      {scTracks?.ok && scTracks.tracks.length > 0 ? (
                        <ul className="mt-2 space-y-1 text-xs text-muted">
                          {scTracks.tracks.map((t) => (
                            <li key={t.permalinkUrl} className="truncate">
                              {t.title}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  ) : (
                    <p className="text-xs text-muted">{scRef.error ?? "Could not resolve this link."}</p>
                  )}
                </div>
              ) : null}

              {def.platform === "mixcloud" && mcUser ? (
                <div className="mt-4 border-t border-edge pt-3 text-sm">
                  {mcUser.ok && mcUser.user ? (
                    <>
                      <div className="font-semibold">{mcUser.user.name}</div>
                      <div className="text-xs text-muted">
                        {mcUser.user.followers} followers · {mcUser.user.cloudcastCount} shows
                      </div>
                      {mcCasts?.ok && mcCasts.cloudcasts.length > 0 ? (
                        <ul className="mt-2 space-y-1 text-xs text-muted">
                          {mcCasts.cloudcasts.map((c) => (
                            <li key={c.url} className="truncate">
                              {c.name}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  ) : (
                    <p className="text-xs text-muted">{mcUser.error ?? "Could not resolve this link."}</p>
                  )}
                </div>
              ) : null}

              {!current?.url ? (
                <p className="mt-3 text-xs text-muted">
                  Paste {def.label === "SoundCloud" ? "a profile, set or track" : "a profile or show"}{" "}
                  link. The player appears on the station&rsquo;s public page immediately — no API
                  key required.
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
