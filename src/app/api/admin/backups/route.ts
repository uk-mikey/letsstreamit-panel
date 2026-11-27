import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  backupFile,
  createBackup,
  deleteBackup,
  listBackups,
} from "@/lib/backups";
import fs from "node:fs";

/**
 * Backups API (F19). GET lists (or downloads with ?download=), POST creates
 * a fresh JSON export, DELETE removes one. Admins only.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Admins only." }, { status: 403 });

  const download = new URL(req.url).searchParams.get("download");
  if (download) {
    const file = backupFile(download);
    if (!file) return Response.json({ error: "Backup not found." }, { status: 404 });
    return new Response(fs.readFileSync(file), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="${file.split("/").pop()}"`,
      },
    });
  }
  return Response.json({ backups: await listBackups() });
}

export async function POST() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Admins only." }, { status: 403 });
  const backup = await createBackup();
  return Response.json({ backup }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Admins only." }, { status: 403 });

  const id = new URL(req.url).searchParams.get("id");
  if (!id) return Response.json({ error: "Missing id." }, { status: 400 });
  const ok = await deleteBackup(id);
  if (!ok) return Response.json({ error: "Backup not found." }, { status: 404 });
  return Response.json({ ok: true });
}
