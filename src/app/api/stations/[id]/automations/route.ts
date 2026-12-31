import { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles, playlists, voiceTracks } from "@/lib/schema";
import { THEMES } from "@/lib/themes";
import { recordAudit } from "@/lib/audit";
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  recentAutomationRuns,
  setAutomationEnabled,
  updateAutomation,
} from "@/lib/automations";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * Everything the Automations tab and its form need in one answer: the rules,
 * the newest runs, and the choices each kind can act on (themes, this
 * station's playlists, this station's liners). Choices are scoped to the
 * station, so a rule can never name another station's playlist or liner.
 */
async function payload(stationId: string) {
  const [rules, runs, pls, liners] = await Promise.all([
    listAutomations(stationId),
    recentAutomationRuns(stationId, 20),
    db()
      .select({ id: playlists.id, name: playlists.name })
      .from(playlists)
      .where(eq(playlists.stationId, stationId))
      .orderBy(asc(playlists.name)),
    db()
      .select({
        id: voiceTracks.id,
        title: voiceTracks.title,
        mediaTitle: mediaFiles.title,
        mediaPath: mediaFiles.path,
      })
      .from(voiceTracks)
      .innerJoin(mediaFiles, eq(mediaFiles.id, voiceTracks.mediaId))
      .where(eq(voiceTracks.stationId, stationId))
      .orderBy(asc(voiceTracks.createdAt)),
  ]);

  return {
    rules,
    runs: runs.map((r) => ({
      id: r.id,
      automationId: r.automationId,
      name: r.name,
      slot: r.slot,
      ranAt: r.ranAt.toISOString(),
      ok: r.ok,
      detail: r.detail,
    })),
    choices: {
      themes: THEMES.map((t) => ({ id: t.id, name: t.name })),
      playlists: pls,
      liners: liners.map((l) => ({
        id: l.id,
        title: l.title || l.mediaTitle || l.mediaPath || "Liner",
      })),
    },
  };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  return Response.json(await payload(access.st.id), { headers: NO_STORE });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  const stationId = access.st.id;

  let body: Record<string, unknown>;
  try {
    const raw = await req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const action = String(body.action || "");
  const actorName = access.user.name || access.user.email;

  if (action === "create" || action === "update") {
    if (action === "update" && typeof body.id !== "string") {
      return Response.json({ error: "Rule not found." }, { status: 404 });
    }
    const ruleRaw = body.rule && typeof body.rule === "object" ? body.rule : body;
    const result =
      action === "create"
        ? await createAutomation(stationId, ruleRaw)
        : await updateAutomation(stationId, String(body.id), ruleRaw);
    if (!result.ok) {
      return Response.json(
        { error: result.error },
        { status: result.error === "Rule not found." ? 404 : 400 }
      );
    }
    await recordAudit({
      stationId,
      actorId: access.user.id,
      actorName,
      action: action === "create" ? "automation.create" : "automation.update",
      detail: `"${result.row.name}" (${result.row.kind}).`,
    });
  } else if (action === "toggle") {
    if (typeof body.id !== "string" || typeof body.enabled !== "boolean") {
      return Response.json({ error: "Invalid toggle." }, { status: 400 });
    }
    const ok = await setAutomationEnabled(stationId, body.id, body.enabled);
    if (!ok) return Response.json({ error: "Rule not found." }, { status: 404 });
    await recordAudit({
      stationId,
      actorId: access.user.id,
      actorName,
      action: "automation.toggle",
      detail: `Rule ${body.enabled ? "enabled" : "paused"}.`,
    });
  } else if (action === "delete") {
    if (typeof body.id !== "string") {
      return Response.json({ error: "Rule not found." }, { status: 404 });
    }
    const ok = await deleteAutomation(stationId, body.id);
    if (!ok) return Response.json({ error: "Rule not found." }, { status: 404 });
    await recordAudit({
      stationId,
      actorId: access.user.id,
      actorName,
      action: "automation.delete",
      detail: "Rule deleted.",
    });
  } else {
    return Response.json({ error: "Unknown action." }, { status: 400 });
  }

  return Response.json(await payload(stationId), { headers: NO_STORE });
}
