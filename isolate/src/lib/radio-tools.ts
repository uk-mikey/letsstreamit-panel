import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { stationDir } from "./streams";
import { getSetting } from "./settings";
import { db } from "./db";
import { settings } from "./schema";
import { automationSettings, type RadioAutomation } from "./radio-tools-shared";
export async function radioAutomation(id: string): Promise<RadioAutomation> {
 const raw = await getSetting(`radio_automation:${id}`);
 return automationSettings(raw ? JSON.parse(raw) : null);
}
export async function saveRadioAutomation(id: string, input: RadioAutomation) {
 await db().insert(settings).values({ key: `radio_automation:${id}`, value: JSON.stringify(input) }).onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(input) } });
 fs.writeFileSync(path.join(stationDir(id), "backup-url.txt"), input.backupUrl);
}
export function engineCommand(id: string, command: string): Promise<string> {
 if (/[\r\n]/.test(command)) return Promise.reject(new Error("Invalid engine command."));
 return new Promise((resolve, reject) => {
  const socket = net.connect({ path: path.join(stationDir(id), "control.sock") });
  let text = ""; let done = false;
  const finish = (err?: Error) => { if (done) return; done = true; socket.destroy(); if (err) reject(err); else resolve(text.replace(/\r?\nEND[\s\S]*$/, "").trim()); };
  socket.setTimeout(5000);
  socket.on("connect", () => socket.write(command + "\n"));
  socket.on("data", (b) => { text += b.toString(); if (text.length > 64000) finish(new Error("Engine reply too large.")); else if (/\nEND\r?\n/.test(text)) finish(); });
  socket.on("timeout", () => finish(new Error("AutoDJ control timed out. Restart AutoDJ after updating the panel.")));
  socket.on("error", () => finish(new Error("AutoDJ controls unavailable. Start or restart AutoDJ to load the updated script.")));
  socket.on("end", () => finish());
 });
}
export async function queueSnapshot(id: string) {
 const ids = (await engineCommand(id, "panel.queue")).split(/\s+/).filter((v) => /^\d+$/.test(v));
 return Promise.all(ids.slice(0, 50).map(async (requestId) => {
  const meta = await engineCommand(id, `request.metadata ${requestId}`);
  const value = (key: string) => new RegExp(`^${key}="(.*)"$`, "m").exec(meta)?.[1] || "";
  return { id: requestId, title: value("title") || path.basename(value("filename")) || `Request ${requestId}`, artist: value("artist") };
 }));
}
