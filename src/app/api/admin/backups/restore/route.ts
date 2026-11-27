import { isResponse, requireUserApi } from "@/lib/auth";
import { createWizardBackup, restoreWizardBackup, parseBackup, backupDigest, MAX_BACKUP_BYTES } from "@/lib/backup-restore";
export const dynamic = "force-dynamic";
const state = globalThis as unknown as { restoreChecks?: Map<string, { digest: string; expires: number }> };
export async function GET() {
 const user = await requireUserApi(); if (isResponse(user)) return user;
 if (user.role !== "admin") return Response.json({ error: "Admins only." }, { status: 403 });
 try { return new Response(JSON.stringify(await createWizardBackup()), { headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="database-${new Date().toISOString().slice(0,10)}.json"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } }); } catch (e) { return Response.json({ error: e instanceof Error ? e.message : "Backup failed." }, { status: 409 }); }
}
export async function POST(req: Request) {
 const user = await requireUserApi(); if (isResponse(user)) return user;
 if (user.role !== "admin") return Response.json({ error: "Admins only." }, { status: 403 });
 try {
  const reader = req.body?.getReader(); if (!reader) throw new Error("Upload a backup.");
  const chunks: Uint8Array[] = []; let bytes = 0;
  try { while (true) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; if (bytes > MAX_BACKUP_BYTES + 1024) { await reader.cancel(); throw new Error("Backup exceeds 20 MB."); } chunks.push(value); } } finally { reader.releaseLock(); }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const doc = parseBackup(body.backup); const digest = backupDigest(doc);
  const checks = state.restoreChecks ||= new Map(); for (const [id, check] of checks) if (check.expires < Date.now()) checks.delete(id);
  if (body.action === "restore") { const check = checks.get(user.id); if (!check || check.expires < Date.now() || check.digest !== digest) throw new Error("Rehearse this exact backup first; verification expires after ten minutes."); checks.delete(user.id); return Response.json(await restoreWizardBackup(doc, true, body.confirmation)); }
  if (body.action !== "verify") throw new Error("Choose verify or restore.");
  const result = await restoreWizardBackup(doc, false); checks.set(user.id, { digest, expires: Date.now() + 600000 });
  return Response.json(result);
 } catch (e) { return Response.json({ error: e instanceof Error ? e.message : "Restore failed." }, { status: 409 }); }
}
