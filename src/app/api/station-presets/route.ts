import { isResponse, requireUserApi } from "@/lib/auth";
import { STATION_PRESETS, presetPlan } from "@/lib/station-presets";

export const dynamic = "force-dynamic";

/**
 * The station presets (src/lib/station-presets.ts), as plans: what each one
 * would set up on a new station — its theme, accent, starter playlists and
 * open show slots. The create form gets the same catalogue from the server
 * page; this route is for scripts and other clients, and answers signed-in
 * users only, like every other account route.
 */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  return Response.json(
    { presets: STATION_PRESETS.map(presetPlan) },
    { headers: { "Cache-Control": "private, max-age=300" } }
  );
}
