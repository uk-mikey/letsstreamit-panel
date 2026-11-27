export type RadioAutomation = { monitorSilence: boolean; recoverSilence: boolean; backupUrl: string };
export const DEFAULT_AUTOMATION: RadioAutomation = { monitorSilence: false, recoverSilence: false, backupUrl: "" };
export function automationSettings(raw: unknown): RadioAutomation {
 const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
 return { monitorSilence: r.monitorSilence === true, recoverSilence: r.recoverSilence === true && r.monitorSilence === true, backupUrl: typeof r.backupUrl === "string" ? r.backupUrl.trim().slice(0, 1000) : "" };
}
export function trackKey(title: string, artist = ""): string { return JSON.stringify([artist.trim().toLowerCase(), title.trim().toLowerCase()]); }
export function metadataVerdict(source: string | null, title: string | null, elapsed: number | null, duration: number | null): { status: string; detail: string } {
 if (!title) return { status: "missing", detail: "No song metadata is available. Check your encoder tags and library." };
 if (duration && elapsed && elapsed > duration + 90) return { status: "stale", detail: "The AutoDJ file has exceeded its duration by more than 90 seconds. Inspect playback and metadata." };
 if (source === "file") return { status: "fallback", detail: "MP3 tags are supplying the song because engine/ICY metadata is absent." };
 return { status: "healthy", detail: `Song metadata is supplied by ${source || "the stream"}.` };
}
