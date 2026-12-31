import Link from "next/link";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { artistFollows, users } from "@/lib/schema";
import { AccountForms } from "@/components/account-forms";
import { TotpCard } from "@/components/totp-card";
import { totpStatus } from "@/lib/totp-auth";
import { ResendVerifyButton } from "@/components/resend-verify";
import { MembershipPortalButton } from "@/components/membership-portal";
import { userMemberships } from "@/lib/memberships";
import { PwaInstall } from "@/components/pwa-install";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await requireUser();
  const rows = await db().select({ bio: users.bio }).from(users).where(eq(users.id, user.id)).limit(1);
  const bio = rows[0]?.bio ?? "";
  const [secondFactor, memberships, followedArtists] = await Promise.all([
    totpStatus(user.id),
    userMemberships(user.id),
    db()
      .select({ artist: artistFollows.artist })
      .from(artistFollows)
      .where(eq(artistFollows.userId, user.id)),
  ]);

  async function saveBio(formData: FormData) {
    "use server";
    const me = await requireUser();
    await db()
      .update(users)
      .set({ bio: String(formData.get("bio") || "").trim().slice(0, 500) })
      .where(eq(users.id, me.id));
    revalidatePath("/dashboard/settings");
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">👤</span>
          Account settings
        </h1>
        <p className="mt-1 text-sm text-muted">Manage your profile, email, password and two-factor authentication.</p>
      </div>

      {!user.emailVerified ? (
        <div className="card border-ember/50 p-5">
          <div className="font-semibold text-ember">Email not verified</div>
          <p className="mt-1 text-sm text-muted">
            We sent a verification link to <strong className="text-foreground">{user.email}</strong>.
            Click it to verify your address.
          </p>
          <div className="mt-3">
            <ResendVerifyButton />
          </div>
        </div>
      ) : (
        <div className="card border-ok/40 p-5">
          <span className="badge badge-ok">Email verified</span>
        </div>
      )}

      <AccountForms initialName={user.name} email={user.email} />

      <TotpCard initial={secondFactor} />

      {/* The API console lives at its own route: keys, the URL to call and the
          calls they authorise are one screen, and this is the link to it. */}
      <div className="card p-5">
        <div className="font-semibold">API access</div>
        <p className="mt-1 text-sm text-muted">
          Create a key and copy ready-made snippets to call your stations&apos; now-playing, history
          and listener statistics from your own code.
        </p>
        <Link href="/dashboard/api" className="btn btn-ghost mt-3">
          Open the API console →
        </Link>
      </div>

      <div className="card p-5">
        <div className="font-semibold">DJ profile</div>
        <p className="mt-1 text-sm text-muted">
          Your bio shows next to your name on the station schedule when you host a show.
        </p>
        <form action={saveBio} className="mt-3 space-y-3">
          <textarea
            name="bio"
            className="input min-h-24"
            defaultValue={bio}
            maxLength={500}
            placeholder="DJs, mixes, on-air times…"
          />
          <button className="btn btn-primary" type="submit">Save profile</button>
        </form>
      </div>

      <div className="card p-5">
        <div className="font-semibold">My memberships</div>
        <p className="mt-1 text-sm text-muted">
          Stations you support, and the artists you follow for on-air alerts.
        </p>
        <ul className="mt-3 space-y-2">
          {memberships.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                <strong>{m.stationName}</strong>
                {m.tierName ? ` · ${m.tierName}` : ""}
              </span>
              <span className="flex items-center gap-2">
                <span className="text-muted">
                  {m.status}
                  {m.priceCents ? ` · $${(m.priceCents / 100).toFixed(2)}` : ""}
                </span>
                <MembershipPortalButton stationId={m.stationId} />
              </span>
            </li>
          ))}
          {memberships.length === 0 ? (
            <li className="text-sm text-muted">No memberships yet.</li>
          ) : null}
        </ul>
        <div className="mt-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Artists you follow</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {followedArtists.map((a) => (
              <span key={a.artist} className="badge">{a.artist}</span>
            ))}
            {followedArtists.length === 0 ? <span className="text-sm text-muted">None yet.</span> : null}
          </div>
        </div>
      </div>
      {/* Install the panel as an app and turn on push alerts (src/components/pwa-install.tsx). */}
      <PwaInstall />
    </div>
  );
}
