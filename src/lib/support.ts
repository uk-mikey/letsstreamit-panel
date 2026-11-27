/**
 * Support inbox (feature 6) — Chatwoot.
 *
 * A self-hosted radio panel gets support questions ("my stream is silent",
 * "how do I go live?"). This puts a help widget on the public station pages and
 * the dashboard, and raises a labelled conversation — carrying the station name
 * so the inbox can sort listener mail from DJ mail.
 *
 * Chatwoot is open-source and self-hostable, which is why it is the default
 * choice here; the integration talks to it over plain HTTP, so any compatible
 * endpoint works too.
 *
 * The URL and tokens come from `integrationValue`, so they can live in this
 * server's own environment or in Admin → Integrations (src/lib/integration-env.ts).
 */
import { integrationValue } from "./integration-env";

function baseUrl(): string {
  return integrationValue("CHATWOOT_URL").replace(/\/+$/, "");
}

function token(): string {
  return integrationValue("CHATWOOT_API_ACCESS_TOKEN");
}

function accountId(): string {
  return integrationValue("CHATWOOT_ACCOUNT_ID");
}

function inboxId(): string {
  return integrationValue("CHATWOOT_INBOX_ID");
}

export function supportConfigured(): boolean {
  return baseUrl() !== "" && (token() !== "" || websiteToken() !== "");
}

/** Token for the public widget snippet (safe to expose to the browser). */
export function websiteToken(): string {
  return integrationValue("CHATWOOT_WEBSITE_TOKEN");
}

/** What the client component needs to mount the widget, or null when off. */
export function widgetConfig(): { baseUrl: string; websiteToken: string } | null {
  const url = baseUrl();
  const wt = websiteToken();
  if (!url || !wt) return null;
  return { baseUrl: url, websiteToken: wt };
}

type ChatwootContact = { id: number; name?: string; email?: string };

async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{
  ok: boolean;
  data?: T;
  error?: string;
}> {
  if (!supportConfigured() || !token() || !accountId()) {
    return { ok: false, error: "Support inbox is not configured." };
  }
  try {
    const res = await fetch(`${baseUrl()}/api/v1/accounts/${accountId()}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        api_access_token: token(),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as T) : (undefined as T);
    if (!res.ok) {
      const message = (data as { message?: string; error?: string } | undefined)?.message ||
        (data as { error?: string } | undefined)?.error;
      return { ok: false, error: message || `Chatwoot error (HTTP ${res.status})` };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: `Chatwoot request failed: ${(err as Error).message}` };
  }
}

/** Find an existing contact by email, or create one. */
export async function findOrCreateContact(input: {
  email: string;
  name?: string;
}): Promise<{ ok: boolean; contactId?: number; error?: string }> {
  const search = await api<{ payload?: ChatwootContact[] }>(
    `/contacts/search?q=${encodeURIComponent(input.email)}`
  );
  const existing = search.data?.payload?.find(
    (c) => (c.email || "").toLowerCase() === input.email.toLowerCase()
  );
  if (existing) return { ok: true, contactId: existing.id };

  const inbox = inboxId();
  if (!inbox) return { ok: false, error: "A Chatwoot inbox id is required to create contacts — set it in Admin → Integrations." };
  const created = await api<{ payload?: { contact?: ChatwootContact } }>("/contacts", {
    method: "POST",
    body: { inbox_id: Number(inbox), name: input.name || input.email, email: input.email },
  });
  const id = created.data?.payload?.contact?.id;
  if (!created.ok || !id) return { ok: false, error: created.error || "Could not create the contact." };
  return { ok: true, contactId: id };
}

/**
 * Raise a support conversation with an opening message. `station` is carried as a
 * label so one inbox can separate listener questions per station.
 */
export async function raiseConversation(input: {
  email: string;
  name?: string;
  message: string;
  station?: string | null;
}): Promise<{ ok: boolean; conversationId?: number; error?: string }> {
  if (!supportConfigured()) {
    return { ok: false, error: "Support inbox is not configured — add its credentials in Admin → Integrations." };
  }
  const inbox = inboxId();
  if (!inbox) return { ok: false, error: "A Chatwoot inbox id is required to open a conversation — set it in Admin → Integrations." };

  const contact = await findOrCreateContact({ email: input.email, name: input.name });
  if (!contact.ok || !contact.contactId) return { ok: false, error: contact.error };

  const created = await api<{ id?: number }>("/conversations", {
    method: "POST",
    body: {
      source_id: crypto.randomUUID(),
      inbox_id: Number(inbox),
      contact_id: contact.contactId,
      status: "open",
      message: { content: input.message },
      ...(input.station ? { additional_attributes: { station: input.station } } : {}),
    },
  });
  if (!created.ok) return { ok: false, error: created.error };
  return { ok: true, conversationId: created.data?.id };
}

/** Open conversations count — the badge on the admin integrations card. */
export async function openConversationCount(): Promise<{ ok: boolean; count: number; error?: string }> {
  const res = await api<{ meta?: { all_count?: number } }>("/conversations?status=open&page=1");
  if (!res.ok) return { ok: false, count: 0, error: res.error };
  return { ok: true, count: res.data?.meta?.all_count ?? 0 };
}
