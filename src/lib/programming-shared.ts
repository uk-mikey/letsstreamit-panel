export function validTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 80 || !/^[A-Za-z0-9_+/-]+$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); return true; } catch { return false; }
}
export function slotsOverlap(a: { dayOfWeek: number; startMinute: number; endMinute: number }, b: { dayOfWeek: number; startMinute: number; endMinute: number }): boolean {
  return a.dayOfWeek === b.dayOfWeek && a.startMinute < b.endMinute && b.startMinute < a.endMinute;
}
export type Chapter = { headline: string; start: number };
export function validateChapters(input: unknown, duration: number | null): Chapter[] | null {
  if (!Array.isArray(input) || input.length > 100) return null;
  const result: Chapter[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object") return null;
    const { headline, start } = entry as Record<string, unknown>;
    if (typeof headline !== "string" || !headline.trim() || headline.trim().length > 120 || typeof start !== "number" || !Number.isInteger(start) || start < 0 || start > 86400 || (duration !== null && start >= duration)) return null;
    result.push({ headline: headline.trim(), start });
  }
  result.sort((a, b) => a.start - b.start);
  if (new Set(result.map((c) => c.start)).size !== result.length) return null;
  return result;
}
