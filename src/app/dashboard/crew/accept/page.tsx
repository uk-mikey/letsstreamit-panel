import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { acceptCrewInvite, type AcceptResult } from "@/lib/crew";

export const dynamic = "force-dynamic";

/**
 * Claim a DJ invite. The owner hands this link over directly (the panel may not
 * have mail configured), so signing in first is the only requirement — the
 * invite is tied to the email address it was sent to.
 */
export default async function CrewAcceptPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const backTo = `/dashboard/crew/accept?token=${encodeURIComponent(token ?? "")}`;
  const user = await getCurrentUser();
  if (!user) redirect(`/auth/sign-in?returnTo=${encodeURIComponent(backTo)}`);

  // Signing in with the invited address already claims the invite, so landing
  // here without a token (the sign-in redirect drops the query) is normal.
  const result: AcceptResult | null = token ? await acceptCrewInvite(user, token) : null;

  if (!result) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <div className="card p-6">
          <h1 className="text-2xl font-bold tracking-tight">Station invite</h1>
          <p className="mt-2 text-sm text-muted">
            This page needs the link from your invite. If it was sent to{" "}
            <span className="font-mono">{user.email}</span>, signing in is enough — the station is
            already waiting on your dashboard.
          </p>
          <div className="mt-5">
            <Link href="/dashboard" className="btn btn-primary !py-1.5 !text-sm">
              Go to your dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-lg space-y-4">
      <div className="card p-6">
        <h1 className="text-2xl font-bold tracking-tight">Station invite</h1>
        {result.ok ? (
          <>
            <p className="mt-2 text-sm text-muted">
              {result.alreadyMember
                ? `You are already on the crew for ${result.stationName}.`
                : `You are now on the crew for ${result.stationName}.`}{" "}
              You can manage the library, playlists, schedule, rotation and go live — the station
              owner keeps settings, branding and billing.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Link href={`/dashboard/stations/${result.stationId}`} className="btn btn-primary !py-1.5 !text-sm">
                Open the station
              </Link>
              <Link href="/dashboard" className="btn btn-ghost !py-1.5 !text-sm">
                All my stations
              </Link>
            </div>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-[#ff8a80]">{result.error}</p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Link href="/dashboard" className="btn btn-ghost !py-1.5 !text-sm">
                Back to your dashboard
              </Link>
            </div>
          </>
        )}
      </div>
      <p className="text-xs text-muted">
        Signed in as <span className="font-mono">{user.email}</span>. Invites only work for the
        address the owner sent them to.
      </p>
    </div>
  );
}
