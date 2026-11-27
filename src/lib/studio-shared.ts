export type HandoverStatus = "queued" | "ready" | "completed";
export type Handover = { id: string; userId: string; title: string; status: HandoverStatus; author: string; createdAt: string };
export type StudioCue = { id: string; author: string; body: string; createdAt: string };
export type StudioState = { handovers: Handover[]; cues: StudioCue[] };
export function studioText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : null;
}
export function isHandoverStatus(value: unknown): value is HandoverStatus {
  return value === "queued" || value === "ready" || value === "completed";
}
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
function csvCell(value: string): string {
  // Quoting alone does not stop spreadsheet formula execution.
  const safe = /^[\s]*[=+@-]/.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}
export function tracklistCsv(rows: { startedAt: Date; artist: string | null; title: string; source: string }[]): string {
  return ["Started at (UTC),Artist,Title,Source", ...rows.map((r) => [r.startedAt.toISOString(), r.artist || "", r.title, r.source].map(csvCell).join(","))].join("\r\n") + "\r\n";
}
