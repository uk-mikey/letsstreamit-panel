import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { stopEngine } from "@/lib/streams";

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const { st } = access;

  await stopEngine(st.id);
  // Plugin stream event — after the engine is actually down.
  try {
    const { streamStopped } = await import("@/lib/plugins/registry");
    await streamStopped(st.id, st.name);
  } catch {
    /* plugins are optional */
  }
  return Response.json({ ok: true });
}
