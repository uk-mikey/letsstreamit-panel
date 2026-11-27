import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);
const editing = new Set<string>();
export async function writeMp3Tags(root: string, file: string, tags: { title: string; artist: string; album?: string; artwork?: string }) {
 const realRoot = await fs.realpath(root), realFile = await fs.realpath(file);
 if (!realFile.startsWith(realRoot + path.sep) || path.extname(realFile).toLowerCase() !== ".mp3") throw new Error("Only MP3 files inside this station can have embedded tags edited.");
 if (editing.has(realFile)) throw new Error("This MP3 is already being edited. Try again shortly.");
 editing.add(realFile);
 const temp = path.join(realRoot, `.tag-edit-${randomUUID()}.mp3`);
 const art = path.join(realRoot, `.tag-cover-${randomUUID()}`);
 try {
  const original = await fs.stat(realFile);
  const args = ["-hide_banner", "-nostdin", "-y", "-i", realFile];
  if (tags.artwork) {
   const match = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(tags.artwork);
   if (!match || match[2].length > 2800000) throw new Error("Cover art must be PNG or JPEG, up to 2 MB.");
   const bytes = Buffer.from(match[2], "base64");
   if (bytes.length > 2 * 1024 * 1024 || !(bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) || bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))) throw new Error("Invalid cover image.");
   await fs.writeFile(art, bytes, { mode: 0o600 });
   args.push("-i", art, "-map", "0:a:0", "-map", "1:v:0", "-c:v", "copy", "-disposition:v:0", "attached_pic", "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)");
  } else args.push("-map", "0", "-c:v", "copy");
  args.push("-c:a", "copy", "-id3v2_version", "3", "-metadata", `title=${tags.title}`, "-metadata", `artist=${tags.artist}`);
  if (tags.album !== undefined) args.push("-metadata", `album=${tags.album}`);
  args.push(temp);
  await run("ffmpeg", args, { timeout: 30000, maxBuffer: 128000 });
  const { parseFile } = await import("music-metadata");
  const parsed = await parseFile(temp);
  if ((parsed.common.title || "") !== tags.title || (parsed.common.artist || "") !== tags.artist) throw new Error("Written tags did not verify.");
  await fs.chmod(temp, original.mode);
  const unchanged = await fs.stat(realFile);
  if (unchanged.mtimeMs !== original.mtimeMs || unchanged.size !== original.size) throw new Error("The file changed during editing. Retry.");
  await fs.rename(temp, realFile);
  return { album: parsed.common.album || "", sizeBytes: (await fs.stat(realFile)).size };
 } finally { editing.delete(realFile); await fs.rm(temp, { force: true }); await fs.rm(art, { force: true }); }
}
