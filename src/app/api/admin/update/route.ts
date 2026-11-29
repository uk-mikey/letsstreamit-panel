import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { getAutoUpdateDetail, getAutoUpdateReport, refreshAutoUpdate } from "@/lib/auto-update";
import { defaultReleaseNote } from "@/lib/hosted-manifest";
import {
  defaultDataDir,
  installScriptFrom,
  startUpdate,
  updateGuard,
  updateLogTail,
  updateRun,
} from "@/lib/panel-update";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Admin only, like every other route under /api/admin. */
async function guard(): Promise<Response | null> {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return null;
}

/**
 * What the update card shows: the release this panel is on, the one the feed
 * announces, whether this process may run the installer, and how the last (or
 * current) update went — including its output, because a failed update with no
 * log is a question the operator has to answer on the server.
 */
async function report(fresh: boolean): Promise<Response> {
  if (fresh) await refreshAutoUpdate();
  const [release, detail] = await Promise.all([getAutoUpdateReport(), getAutoUpdateDetail()]);
  const dataDir = defaultDataDir();
  const run = updateRun(dataDir);
  const allowed = updateGuard();
  return Response.json(
    {
      currentVersion: release.currentVersion,
      latestVersion: release.latestVersion,
      updateAvailable: release.updateAvailable,
      notes: release.notes,
      // The note for the build actually running, so the card can explain this
      // release even when the feed knows of no newer one.
      runningNotes: defaultReleaseNote(release.currentVersion),
      publishedAt: release.publishedAt,
      checkedAt: release.checkedAt,
      error: release.error,
      canUpdate: allowed.allowed,
      reason: allowed.reason,
      // The line the updater actually runs, so the operator can run it by hand.
      script: installScriptFrom(detail?.hosted?.updateCommand ?? null),
      status: run,
      log: updateLogTail(dataDir),
    },
    { headers: { "cache-control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  const denied = await guard();
  if (denied) return denied;
  return report(new URL(req.url).searchParams.get("fresh") === "1");
}

/**
 * Start the update. The installer is left running in the background: it
 * rebuilds this app and restarts the panel, so waiting for it here would mean
 * waiting for the connection to be cut.
 */
export async function POST() {
  const denied = await guard();
  if (denied) return denied;

  const release = await getAutoUpdateReport();
  if (release.error) {
    return Response.json(
      { error: `The release feed could not be read, so there is nothing to update to: ${release.error}` },
      { status: 409 }
    );
  }
  if (!release.updateAvailable) {
    return Response.json({ error: "This panel is already on the newest release." }, { status: 409 });
  }

  const detail = await getAutoUpdateDetail();
  const started = startUpdate({
    updateCommand: detail?.hosted?.updateCommand ?? null,
    toVersion: release.latestVersion,
  });
  if (!started.started) return Response.json({ error: started.reason ?? "Could not start the update." }, { status: 409 });
  return report(false);
}
