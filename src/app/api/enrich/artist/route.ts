import { artistFacts, enrichmentConfigured } from "@/lib/enrich";

/**
 * Artist enrichment (feature 12). Cached for a day, so the now-playing card can
 * call it freely: GET /api/enrich/artist?artist=Aphex%20Twin
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const artist = (new URL(req.url).searchParams.get("artist") ?? "").trim().slice(0, 120);
  if (!enrichmentConfigured()) {
    return Response.json({ configured: false, error: "Artist enrichment is not configured (set EXA_API_KEY)." });
  }
  if (artist === "") return Response.json({ error: "Pass ?artist=<name>." }, { status: 400 });

  const facts = await artistFacts(artist);
  if (!facts) return Response.json({ configured: true, artist, facts: [], error: "No results for that artist." });
  return Response.json(
    { configured: true, ...facts },
    { headers: { "Cache-Control": "public, max-age=900", "Access-Control-Allow-Origin": "*" } }
  );
}
