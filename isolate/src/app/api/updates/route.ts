import { getAutoUpdateReport } from "@/lib/auto-update";

export const dynamic = "force-dynamic";

/**
 * What the panel knows about newer releases: the running version, and — when
 * the release feed it checks automatically announces one — the newer version
 * and its notes. The feed's address is not part of this payload, and neither
 * are the commands that come with it: only what the UI shows.
 */
export async function GET() {
  const report = await getAutoUpdateReport();
  return Response.json(report, { headers: { "cache-control": "no-store" } });
}
