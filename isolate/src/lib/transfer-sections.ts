/**
 * The sections a station package can carry — names and labels only.
 *
 * Kept apart from src/lib/transfer-shared.ts so a client component can import
 * the section list without dragging node:crypto into the browser bundle.
 */
export const TRANSFER_SECTIONS = [
  "station",
  "schedule",
  "playlists",
  "rotation",
  "webhooks",
  "relays",
  "website",
  "sitePages",
  "tiers",
  "crew",
] as const;

export type TransferSection = (typeof TRANSFER_SECTIONS)[number];

export const TRANSFER_SECTION_LABELS: Record<TransferSection, string> = {
  station: "Station settings",
  schedule: "Weekly schedule",
  playlists: "Playlists",
  rotation: "Rotation rules",
  webhooks: "Webhooks",
  relays: "Relay nodes",
  website: "DJ website",
  sitePages: "Website pages",
  tiers: "Membership tiers",
  crew: "Crew invites",
};

export function sectionLabel(section: TransferSection): string {
  return TRANSFER_SECTION_LABELS[section];
}

export function isTransferSection(value: unknown): value is TransferSection {
  return typeof value === "string" && (TRANSFER_SECTIONS as readonly string[]).includes(value);
}
