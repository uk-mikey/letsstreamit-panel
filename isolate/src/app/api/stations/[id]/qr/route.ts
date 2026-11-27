import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";

// Loaded through Node's own require at runtime: bundling qrcode's CJS graph
// (pngjs, iconv) crashes the dev compiler, and we only need SVG output.
const nodeRequire = createRequire(import.meta.url);
const QRCode = nodeRequire("qrcode") as typeof import("qrcode");

/**
 * Station QR poster (F3) — SVG QR code pointing at the station's public page,
 * for print flyers and on-stream display.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const origin = new URL(req.url).origin;
  const target = `${origin}/s/${st.slug || st.id}`;
  const svg = await QRCode.toString(target, { type: "svg", margin: 1, width: 256 });
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
