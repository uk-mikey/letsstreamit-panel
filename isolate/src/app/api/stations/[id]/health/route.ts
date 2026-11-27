import { requireStationApi } from "@/lib/stations";
import { stationHealth } from "@/lib/station-health";
export const dynamic = "force-dynamic";
const globalHealth = globalThis as unknown as { healthSamples?: Map<string, number> };
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
 const { id } = await ctx.params;
 const access = await requireStationApi(id); if (access instanceof Response) return access;
 const sample = new URL(req.url).searchParams.get("sample") === "1";
 if (sample) {
  const samples = globalHealth.healthSamples ||= new Map();
  const now = Date.now();
  for (const [key, at] of samples) if (now - at > 30000) samples.delete(key);
  if (samples.has(id)) return Response.json({ error: "Wait 30 seconds between audio samples." }, { status: 429 });
  samples.set(id, now);
 }
 const result = await stationHealth(access.st, sample);
 return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
}
