import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { mediaFiles, trackHistory } from "@/lib/schema";
import { requireStationApi, canManageStation } from "@/lib/stations";
import { getNowPlaying, playingFileNow } from "@/lib/nowplaying";
import { isIcecast, mediaDir, nowPlayingStateFile, probePort, sslPortFor } from "@/lib/streams";
import { engineCommand, queueSnapshot, radioAutomation, saveRadioAutomation } from "@/lib/radio-tools";
import { automationSettings, metadataVerdict } from "@/lib/radio-tools-shared";
import { assertPublicHttpUrl } from "@/lib/net-guard";
import { isUuid } from "@/lib/studio-shared";
import { publicRadioDiagnostics } from "@/lib/radio-diagnostics";
import { ftpStationInfo } from "@/lib/ftp";
import { publicHost } from "@/lib/settings";
export const dynamic = "force-dynamic";
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
 const { id } = await ctx.params; const access = await requireStationApi(id);
 if (access instanceof Response) return access;
 const now = await getNowPlaying(access.st);
 const tags = await playingFileNow(access.st);
 let elapsed: number | null = null;
 try { elapsed = (Date.now() - fs.statSync(nowPlayingStateFile(id)).mtimeMs) / 1000; } catch { /* no AutoDJ file */ }
 let queue: Awaited<ReturnType<typeof queueSnapshot>> = []; let queueError = "";
 try { queue = await queueSnapshot(id); } catch (e) { queueError = (e as Error).message; }
 return Response.json({ now, metadata: metadataVerdict(now.source, now.title, elapsed, tags?.durationSecs ?? now.durationSecs), queue, queueError, automation: await radioAutomation(id), canManage: canManageStation(access.role), connection: { engine: await probePort(access.st.port), harbor: await probePort(access.st.port + 1000), tls: isIcecast(access.st.engine) && sslPortFor(access.st) <= 65535 ? await probePort(sslPortFor(access.st)) : false },
 // The DJ connection assistant shows this station's own upload folder. Null for
 // a caller whose FTP root does not list the station (they are a DJ on it, not
 // its owner) — the assistant then simply leaves the FTP card out.
 ftp: await ftpStationInfo({ id: access.user.id, email: access.user.email, admin: access.user.role === "admin" }, id),
 recent: await db().select().from(trackHistory).where(eq(trackHistory.stationId, id)).limit(1) }, { headers: { "Cache-Control": "private, no-store" } });
}
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
 const { id } = await ctx.params; const access = await requireStationApi(id);
 if (access instanceof Response) return access;
 let body: Record<string, unknown>;
 try { body = await req.json(); if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(); } catch { return Response.json({ error: "Invalid JSON." }, { status: 400 }); }
 try {
  if (body.action === "diagnostics") {
    const host = await publicHost(null);
    if (!host || host === "localhost") return Response.json({ error: "Configure a public domain/IP in server settings first." }, { status: 400 });
    return Response.json({ diagnostics: await publicRadioDiagnostics(host, new URL(req.url).origin, id) });
  }
  if (body.action === "automation") {
   if (!canManageStation(access.role)) return Response.json({ error: "Owner or admin required." }, { status: 403 });
   const cfg = automationSettings(body);
   if (cfg.backupUrl) { const valid = await assertPublicHttpUrl(cfg.backupUrl); if (!valid.ok) return Response.json({ error: valid.error }, { status: 400 }); }
   await saveRadioAutomation(id, cfg);
   return Response.json({ ok: true, message: "Saved. Restart AutoDJ to apply backup-source changes. Monitoring applies on the next scheduler tick." });
  }
  if (body.action === "push") {
   if (!isUuid(body.mediaId)) return Response.json({ error: "Choose a library track." }, { status: 400 });
   const [file] = await db().select().from(mediaFiles).where(and(eq(mediaFiles.id, body.mediaId), eq(mediaFiles.stationId, id))).limit(1);
   if (!file) return Response.json({ error: "Track not found." }, { status: 404 });
   const root = await fs.promises.realpath(mediaDir(id)); const target = await fs.promises.realpath(file.path);
   if (!target.startsWith(root + path.sep) || /[\r\n]/.test(target)) return Response.json({ error: "Invalid media path." }, { status: 400 });
   const queued = await queueSnapshot(id);
   if (queued.length >= 50) return Response.json({ error: "Priority queue is full." }, { status: 409 });
   const result = await engineCommand(id, `panel.push ${target}`);
   if (!/^\d+$/.test(result)) throw new Error(result || "Engine refused the track.");
  } else if (body.action === "skip") {
   const result = await engineCommand(id, "panel.advance"); if (!result.includes("Done.")) throw new Error(result);
  } else if (body.action === "order" || body.action === "drop") {
   const queue = await queueSnapshot(id); const ids = queue.map((q) => q.id);
   if (body.action === "drop") {
    if (typeof body.requestId !== "string" || !ids.includes(body.requestId)) return Response.json({ error: "Queue changed; refresh and try again." }, { status: 409 });
    await engineCommand(id, `panel.drop ${body.requestId}`);
   } else {
    if (!Array.isArray(body.ids) || body.ids.length !== ids.length || new Set(body.ids).size !== ids.length || !body.ids.every((v) => typeof v === "string" && ids.includes(v))) return Response.json({ error: "Queue changed; refresh and try again." }, { status: 409 });
    if (ids.length) { const result = await engineCommand(id, `panel.order ${body.ids.join(",")}`); if (!result.includes("Done.")) return Response.json({ error: result }, { status: 409 }); }
   }
  } else return Response.json({ error: "Unknown action." }, { status: 400 });
  return Response.json({ ok: true });
 } catch (e) { return Response.json({ error: (e as Error).message }, { status: 502 }); }
}
