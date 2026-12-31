import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { listGroups, ownedStations } from "@/lib/station-groups";
import { StationGroups } from "@/components/station-groups";

export const dynamic = "force-dynamic";

/**
 * Station groups (src/lib/station-groups.ts): one owner groups several of
 * their stations so one playlist, schedule, rotation or live source is applied
 * to all of them at once. A single-station account still gets the page and is
 * told how many stations a group needs.
 */
export default async function StationGroupsPage() {
  const user = await requireUser();
  const [groups, stations] = await Promise.all([listGroups(user.id), ownedStations(user.id)]);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <span aria-hidden className="text-xl leading-none">🗂️</span>
            Station groups
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Put several of your stations in one group. Then copy a playlist, schedule or rotation
            from one member to all the others, or make the main station their backup stream.
          </p>
        </div>
        <Link className="btn btn-ghost !py-1.5 !text-xs" href="/dashboard/network">
          Network overview
        </Link>
      </header>

      <StationGroups initialGroups={groups} stations={stations} />
    </div>
  );
}
