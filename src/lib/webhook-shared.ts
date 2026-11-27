/**
 * Webhook vocabulary shared by the server engine (src/lib/webhooks.ts) and the
 * client UI (src/components/webhook-manager.tsx).
 *
 * This module must stay free of any import that reaches the database — a client
 * component pulling in `pg` breaks the browser bundle for the whole panel.
 */

export type WebhookEvent = "track" | "go_live" | "offline";
/** `test` is only ever sent by the “Send test” button, never by the scheduler. */
export type DeliveryEvent = WebhookEvent | "test";

export const WEBHOOK_EVENTS: { id: WebhookEvent; label: string; hint: string }[] = [
  { id: "track", label: "Now playing changes", hint: "once per track, with artist and title" },
  { id: "go_live", label: "Station goes live", hint: "engine came back and is answering" },
  { id: "offline", label: "Station goes offline", hint: "engine stopped answering" },
];

/** The JSON shape the panel hands to the UI (dates as ISO strings). */
export type WebhookView = {
  id: string;
  url: string;
  events: WebhookEvent[];
  hasSecret: boolean;
  enabled: boolean;
  lastStatus: string | null;
  lastFiredAt: string | null;
  delivered: number;
  failed: number;
  lastOk: boolean | null;
};

export type DeliveryView = {
  id: number;
  url: string;
  event: string;
  attempt: number;
  ok: boolean;
  status: number | null;
  durationMs: number | null;
  response: string | null;
  error: string | null;
  at: string;
};
