import { and, asc, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { resolveApiKey } from "./apikeys";
import { getCurrentUser } from "./auth";
import { db } from "./db";
import {
  deliverPush,
  isProviderUsable,
  parseProviderChoice,
  providerForDevice,
  pushTransport,
  pushTransportNote,
  type PushAttempt,
  type PushProvider,
  type PushTransport,
} from "./push-providers";
import { pushDevices, pushNotifications, shows, stations } from "./schema";
import {
  MAX_PUSH_DEVICES_PER_ACCOUNT,
  PUSH_ALL,
  maskPushToken,
  parsePushEvents,
  parseStationScope,
  pushEventIdsOf,
  pushEventWanted,
  requestPlayingMessage,
  showReminderMessage,
  stationLiveMessage,
  stationScopeWanted,
  validatePushMessage,
  validatePushToken,
  type PushAudience,
} from "./push-shared";
import { upcomingShows } from "./schedule-shared";

/**
 * Mobile push (the listener app's API, `/api/v1/push/*`).
 *
 * The panel's own public API could describe a station; it could not reach the
 * listener's phone. This module is the half that can: it owns the device
 * registry, the audience rules and the delivery, so the routes
 * (`src/app/api/v1/push/*`), the account console and the scheduler all describe
 * a push the same way.
 *
 * **The send is the panel's own, and the panel's own API key authorises it.**
 * `POST /api/v1/push/notifications` is authenticated by a key minted in
 * Dashboard → API with the `push` scope, and the panel then talks to Apple and
 * Google directly (`src/lib/push-providers.ts`) with the credentials saved in
 * Admin → Integrations → Mobile push. No notification service sits between the
 * listener's phone and this server: nothing to sign up for beyond the developer
 * account the app already needs, no per-notification vendor that can rate-limit,
 * price or read your messages. A read-only key cannot address a station's
 * listeners at all, and a station-scoped key can only send about its own station.
 *
 * Every device is addressed on its own, so a listener who turned show reminders
 * off on their tablet is not in the audience rather than being a token in
 * somebody else's list that a fan-out delivers to anyway.
 *
 * **With nothing configured, nothing is lost.** Every send is still recorded —
 * its targets and its per-device outcomes — with `transport: "log"`, the same
 * contract src/lib/notify.ts keeps for mail. The feature is usable and
 * inspectable on an install with no developer credentials yet, and "why did
 * nothing arrive" is answered by the panel's own table instead of by silence.
 *
 * **Credentials.** Either or both of `FCM_SERVICE_ACCOUNT` (Google's
 * service-account JSON, one line) and the APNs set (`APNS_KEY_ID`,
 * `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, and the app's bundle id as `APNS_TOPIC` or
 * per device as `app`). A device says which one reaches it (`provider`, else
 * `auto`), because the same phone hands each service a different token.
 */

/** Per-device outcomes kept in a send's row; the rest is summarised in counts. */
const MAX_RECORDED_RESULTS = 50;

/** How many devices are delivered to at once, per provider. */
const PUSH_BATCH = 8;

// The credentials, the provider rules and both senders live in
// src/lib/push-providers.ts. They are re-exported here because this module is
// what the routes, the console and the API catalogue import — and because
// "how push goes out" should be answerable from one place.
export {
  PUSH_PROVIDERS,
  configuredProviders,
  parseProviderChoice,
  providerChoices,
  providerForDevice,
  pushTransport,
  pushTransportNote,
} from "./push-providers";
export type { PushProvider, PushProviderChoice, PushTransport } from "./push-providers";

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** A device row as the API and the console describe it (never the raw token). */
export type PushDeviceRow = typeof pushDevices.$inferSelect;

/* --------------------------------------------------------------------------- *
 * Registry
 * ------------------------------------------------------------------------ */

export type RegisterPushDeviceInput = {
  userId: string;
  token?: unknown;
  platform?: unknown;
  app?: unknown;
  deviceName?: unknown;
  appVersion?: unknown;
  events?: unknown;
  stations?: unknown;
  /** Which service reaches this device: `fcm`, `apns`, or `auto` (the default). */
  provider?: unknown;
};

function shortText(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Register (or refresh) one install, and return its row.
 *
 * The unique thing is the token, so this is an upsert: an app that registers on
 * every launch updates its row instead of filling the table. Preferences are only
 * written when the request carries them — a re-registration that says nothing
 * about notifications must not silently reset the listener's choices back to the
 * defaults.
 *
 * A token that already belongs to a *different* account is moved rather than
 * duplicated: a phone handed on, or an app that was signed into the wrong account
 * first, must not leave a row that keeps pushing to a device its new owner
 * removed.
 */
export async function registerPushDevice(
  input: RegisterPushDeviceInput
): Promise<
  | { device: PushDeviceRow; created: boolean }
  | { error: string; code: "invalid" | "limit" }
> {
  // A missing push credential is deliberately not a reason to refuse a
  // registration: the app registers, the panel keeps the row, and the moment the
  // key is saved the same devices start receiving. Refusing would make the app's
  // behaviour depend on an operator's billing decision.
  const token = validatePushToken(input.token);
  if (!token.ok) return { error: token.error, code: "invalid" };

  const otherTokens = await db()
    .select({ id: pushDevices.id })
    .from(pushDevices)
    .where(and(eq(pushDevices.userId, input.userId), ne(pushDevices.token, token.value)));
  if (otherTokens.length >= MAX_PUSH_DEVICES_PER_ACCOUNT) {
    return {
      error: `This account already has ${otherTokens.length} registered devices. Unregister one you no longer use — ${MAX_PUSH_DEVICES_PER_ACCOUNT} is the limit.`,
      code: "limit",
    };
  }

  const rows = await db().select().from(pushDevices).where(eq(pushDevices.token, token.value)).limit(1);
  const existing = rows[0];

  const patch = {
    userId: input.userId,
    platform: shortText(input.platform, 20) || "unknown",
    app: shortText(input.app, 120),
    deviceName: shortText(input.deviceName, 120),
    appVersion: shortText(input.appVersion, 40),
    // A registration is also how a device says which service reaches it, and a
    // fresh token clears whatever a previous one was refused for.
    provider: parseProviderChoice(input.provider),
    lastError: "",
    lastErrorAt: null,
    lastSeenAt: new Date(),
    ...(input.events === undefined ? {} : { events: parsePushEvents(input.events) }),
    ...(input.stations === undefined ? {} : { stations: parseStationScope(input.stations) }),
  };

  if (existing) {
    const updated = await db()
      .update(pushDevices)
      .set(patch)
      .where(eq(pushDevices.id, existing.id))
      .returning();
    return { device: updated[0]!, created: false };
  }

  const inserted = await db()
    .insert(pushDevices)
    .values({ token: token.value, ...patch })
    .returning();
  return { device: inserted[0]!, created: true };
}

/** Every device on an account, oldest first (the console's list order). */
export async function listPushDevices(userId: string): Promise<PushDeviceRow[]> {
  return await db()
    .select()
    .from(pushDevices)
    .where(eq(pushDevices.userId, userId))
    .orderBy(asc(pushDevices.createdAt));
}

/** Remove a device. `false` when it was not this account's to remove. */
export async function deletePushDevice(userId: string, id: string): Promise<boolean> {
  // The row is the only thing that makes a device reachable — the token is handed
  // to Apple/Google at send time from this table — so deleting it is the whole
  // job: there is no second registry to clear.
  const rows = await db()
    .delete(pushDevices)
    .where(and(eq(pushDevices.id, id), eq(pushDevices.userId, userId)))
    .returning({ id: pushDevices.id });
  return rows.length > 0;
}

/**
 * Remove a device by its token — what an app calls on sign-out, when it may no
 * longer have the id the panel gave it. Scoped to the account, so a token alone
 * cannot unregister somebody else's device.
 */
export async function deletePushDeviceByToken(userId: string, token: string): Promise<boolean> {
  const rows = await db()
    .delete(pushDevices)
    .where(and(eq(pushDevices.userId, userId), eq(pushDevices.token, token)))
    .returning({ id: pushDevices.id });
  return rows.length > 0;
}

export type PushDevicePatch = {
  enabled?: boolean;
  events?: unknown;
  stations?: unknown;
  deviceName?: unknown;
  appVersion?: unknown;
  platform?: unknown;
  provider?: unknown;
};

/**
 * Update one device's own settings. Returns the row, or null when the id is not
 * this account's.
 */
export async function updatePushDevice(
  userId: string,
  id: string,
  patch: PushDevicePatch
): Promise<PushDeviceRow | null> {
  const rows = await db()
    .update(pushDevices)
    .set({
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled !== false }),
      ...(patch.events === undefined ? {} : { events: parsePushEvents(patch.events) }),
      ...(patch.stations === undefined ? {} : { stations: parseStationScope(patch.stations) }),
      ...(patch.deviceName === undefined ? {} : { deviceName: shortText(patch.deviceName, 120) }),
      ...(patch.appVersion === undefined ? {} : { appVersion: shortText(patch.appVersion, 40) }),
      ...(patch.platform === undefined ? {} : { platform: shortText(patch.platform, 20) || "unknown" }),
      ...(patch.provider === undefined ? {} : { provider: parseProviderChoice(patch.provider) }),
      lastSeenAt: new Date(),
    })
    .where(and(eq(pushDevices.id, id), eq(pushDevices.userId, userId)))
    .returning();
  return rows[0] ?? null;
}

/* --------------------------------------------------------------------------- *
 * Delivery
 * ------------------------------------------------------------------------ */

/**
 * Record what the last attempt at this device did.
 *
 * The registry is the panel's source of truth and the phone is the only place
 * that knows its own token is dead, so a refusal is written *onto the device*:
 * "uninstalled", "token belongs to another app", "that key is wrong" is then
 * visible in the console beside the device instead of only in a send's history.
 * A healthy delivery clears the note, so a token that starts working again stops
 * looking broken. Best effort — the push already happened, and a bookkeeping
 * write must never undo it.
 */
async function recordDeviceOutcome(device: PushDeviceRow, attempt: PushAttempt): Promise<void> {
  const error = attempt.ok ? "" : (attempt.error ?? "Delivery failed.").slice(0, 240);
  if (device.lastError === error) return;
  try {
    await db()
      .update(pushDevices)
      .set({ lastError: error, lastErrorAt: error ? new Date() : null })
      .where(eq(pushDevices.id, device.id));
  } catch {
    /* best effort */
  }
}

/* --------------------------------------------------------------------------- *
 * Audiences
 * ------------------------------------------------------------------------ */

export type PushTargetInput = {
  stationId?: string | null;
  event: string;
  /** Whose devices `test` means. */
  userId?: string | null;
  audience: PushAudience;
};

/**
 * The devices a push goes to.
 *
 * `subscribers` is the real audience: enabled devices that asked for this event
 * *and* for this station. `all` ignores the event filter for devices that cover
 * the station, not every device on the panel — an announcement about one station
 * has no business reaching another station's listeners. `test` is the sender's
 * own devices, whatever they subscribe to, which is what makes "send me a test
 * push" honest.
 */
export async function pushTargets(input: PushTargetInput): Promise<PushDeviceRow[]> {
  if (input.audience === "test") {
    if (!input.userId) return [];
    const rows = await db()
      .select()
      .from(pushDevices)
      .where(and(eq(pushDevices.userId, input.userId), eq(pushDevices.enabled, true)))
      .orderBy(asc(pushDevices.createdAt));
    return rows;
  }

  const stationId = String(input.stationId ?? "").trim();
  const rows = await db()
    .select()
    .from(pushDevices)
    .where(eq(pushDevices.enabled, true))
    .orderBy(asc(pushDevices.createdAt));

  return rows.filter((d) => {
    // A message that names a station only reaches devices that cover it. Without
    // a station there is nothing to match against, so every enabled device is
    // eligible for that event.
    if (stationId && !stationScopeWanted(d.stations, stationId)) return false;
    if (input.audience === "all") return true;
    return pushEventWanted(d.events, input.event);
  });
}

/* --------------------------------------------------------------------------- *
 * Sending
 * ------------------------------------------------------------------------ */

export type PushSendInput = {
  stationId?: string | null;
  /** Whose devices the `test` audience means. */
  userId?: string | null;
  /** Who asked for it, for the audit row (null = the panel itself). */
  sentBy?: string | null;
  audience: PushAudience;
  event: unknown;
  title?: unknown;
  body?: unknown;
  data?: unknown;
  /**
   * Write a row even when nothing was targeted. True for an explicit API call
   * (the caller asked and deserves an answer in the log); false for the automatic
   * events, so a station with no listeners does not fill the table with rows
   * saying "nobody".
   */
  recordWhenEmpty?: boolean;
};

/**
 * What happened to one device. `logged` is the honest third state: the panel
 * selected this device and wrote the send down, but had nowhere to deliver it
 * (no credentials yet) — which is not the same as `sent`, and must never be
 * counted as one.
 */
export type PushDeviceOutcome = {
  deviceId: string;
  platform: string;
  /** Which service delivered it (or would have, when the send was only logged). */
  provider?: PushProvider;
  status: "sent" | "failed" | "logged";
  error?: string;
  /** True when the token itself is what the service refused. */
  permanent?: boolean;
};

export type PushResult = {
  ok: boolean;
  id: number | null;
  event: string;
  title: string;
  body: string;
  data: string;
  audience: PushAudience;
  transport: PushTransport;
  targeted: number;
  delivered: number;
  failed: number;
  status: "sent" | "skipped" | "failed";
  detail: string;
  createdAt: string | null;
  results: PushDeviceOutcome[];
};

/** One device row as the API reports it — masked token, labels, never the token. */
export function pushDeviceView(row: PushDeviceRow): {
  id: string;
  platform: string;
  app: string | null;
  deviceName: string | null;
  appVersion: string | null;
  token: string;
  /** What the app asked for: a provider, or `auto`. */
  provider: string;
  /** What will actually deliver to it, given the credentials this panel has. */
  providerResolved: PushProvider;
  events: string[] | "*";
  stations: string[] | "*";
  enabled: boolean;
  /** The last refusal, if any — a dead token says so here. */
  lastError: string | null;
  lastErrorAt: string | null;
  lastSeenAt: string | null;
  createdAt: string | null;
} {
  return {
    id: row.id,
    platform: row.platform,
    app: row.app || null,
    deviceName: row.deviceName || null,
    appVersion: row.appVersion || null,
    token: maskPushToken(row.token),
    provider: row.provider,
    providerResolved: providerForDevice(row),
    events: pushEventIdsOf(row.events),
    stations: row.stations === PUSH_ALL ? PUSH_ALL : row.stations.split(",").filter(Boolean),
    enabled: row.enabled,
    lastError: row.lastError || null,
    // ISO strings, not Date objects: this view travels to a browser as JSON (and
    // crosses into a client component as a prop), and one shape in both places is
    // what keeps a date from rendering differently depending on the caller.
    lastErrorAt: row.lastErrorAt ? row.lastErrorAt.toISOString() : null,
    lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
    createdAt: row.createdAt ? row.createdAt.toISOString() : null,
  };
}

/**
 * One send, as the panel's lists show it (what `GET /api/v1/push/notifications`
 * answers with).
 *
 * Declared here rather than in a component because two different pages render
 * it — the account's console and a station's own — and the browser has to be
 * able to name the type without pulling this module (and the database) into its
 * bundle. That is what `import type` is for.
 */
export type PushSendRow = {
  id: number;
  stationId: string | null;
  event: string;
  title: string;
  body: string;
  audience: string;
  transport: string;
  targeted: number;
  delivered: number;
  failed: number;
  status: string;
  detail: string;
  createdAt: string | null;
};

/**
 * A send row as the panel renders it.
 *
 * `createdAt` becomes an ISO string for the same reason `pushDeviceView` does
 * it: the row crosses into a client component as a prop, and one shape on both
 * sides of that boundary is what keeps a timestamp from rendering differently
 * depending on who asked.
 */
export function pushSendView(row: typeof pushNotifications.$inferSelect): PushSendRow {
  return {
    id: row.id,
    stationId: row.stationId,
    event: row.event,
    title: row.title,
    body: row.body,
    audience: row.audience,
    transport: row.transport,
    targeted: row.targeted,
    delivered: row.delivered,
    failed: row.failed,
    status: row.status,
    detail: row.detail,
    createdAt: row.createdAt ? row.createdAt.toISOString() : null,
  };
}

/**
 * Send one push: validate it, resolve the audience, deliver, record.
 *
 * The message is validated before anything is looked up, so a bad title costs no
 * database work; the audience is resolved before the transport is chosen, so
 * "nobody is subscribed" is a real answer rather than a delivery attempt. Every
 * send that this returns has a row behind it (except an automatic event with no
 * targets — see `recordWhenEmpty`), which is what makes the panel's list and the
 * app's "why did I not get it" answerable from the same place.
 */
export async function sendPush(input: PushSendInput): Promise<PushResult | { error: string }> {
  const message = validatePushMessage({
    event: input.event,
    title: input.title,
    body: input.body,
    data: input.data,
  });
  if (!message.ok) return { error: message.error };
  const { event, title, body, data } = message.value;

  const devices = await pushTargets({
    stationId: input.stationId ?? null,
    event,
    userId: input.userId ?? null,
    audience: input.audience,
  });

  const transport = pushTransport();
  const results: PushResult["results"] = [];
  let delivered = 0;
  let failed = 0;
  let detail = "";

  if (devices.length === 0) {
    detail =
      input.audience === "test"
        ? "No device of your own is registered yet — register one from the app, or from your account's push settings."
        : "No registered device subscribes to this station and event yet.";
  } else if (transport === "log") {
    // No credentials: the send is recorded, not delivered. `delivered` stays 0 so
    // a log row can never be mistaken for a delivery in the counts — and every
    // targeted device is still listed, with `logged` rather than `sent`, because
    // "which phones would have got this" is the question an operator actually has
    // while the credentials are still being set up.
    detail = pushTransportNote();
    for (const device of devices) {
      results.push({
        deviceId: device.id,
        platform: device.platform,
        provider: providerForDevice(device, { usable: () => true }),
        status: "logged",
      });
    }
  } else {
    // The real thing: the audience is grouped by the service that reaches each
    // device, so a send to a mixed audience pays for one signature and one access
    // token per service rather than one per phone. Each device is still its own
    // request — the only way one phone's dead token can be seen and recorded
    // without the rest of the fan-out inheriting its failure.
    const byProvider = new Map<PushProvider, PushDeviceRow[]>();
    for (const device of devices) {
      const provider = providerForDevice(device);
      if (!isProviderUsable(provider)) {
        failed += 1;
        results.push({
          deviceId: device.id,
          platform: device.platform,
          provider,
          status: "failed",
          error: `No ${provider.toUpperCase()} credentials — save them in Admin → Integrations → Mobile push.`,
        });
        continue;
      }
      byProvider.set(provider, [...(byProvider.get(provider) ?? []), device]);
    }

    const message = { event, title, body, data };
    for (const [, group] of byProvider) {
      for (const batch of chunk(group, PUSH_BATCH)) {
        const attempts = await Promise.all(
          batch.map((device) =>
            deliverPush({ provider: providerForDevice(device), token: device.token, topic: device.app, message })
          )
        );
        for (const [i, attempt] of attempts.entries()) {
          const device = batch[i]!;
          if (attempt.ok) {
            delivered += 1;
            results.push({ deviceId: device.id, platform: device.platform, provider: attempt.provider, status: "sent" });
          } else {
            failed += 1;
            results.push({
              deviceId: device.id,
              platform: device.platform,
              provider: attempt.provider,
              status: "failed",
              error: attempt.error,
              ...(attempt.permanent ? { permanent: true } : {}),
            });
          }
          await recordDeviceOutcome(device, attempt);
        }
      }
    }

    if (failed > 0) {
      detail =
        delivered > 0
          ? `${delivered} of ${delivered + failed} devices accepted it; the rest are listed with their own reason.`
          : (results.find((r) => r.error)?.error ?? "Not one device accepted it — see the per-device reasons.");
    }
  }

  const status: PushResult["status"] = delivered > 0 ? "sent" : devices.length === 0 ? "skipped" : transport === "log" ? "skipped" : "failed";

  if (devices.length === 0 && input.recordWhenEmpty === false) {
    return {
      ok: false,
      id: null,
      event,
      title,
      body,
      data,
      audience: input.audience,
      transport,
      targeted: 0,
      delivered: 0,
      failed: 0,
      status: "skipped",
      detail,
      createdAt: null,
      results: [],
    };
  }

  let id: number | null = null;
  let createdAt: string | null = null;
  try {
    const inserted = await db()
      .insert(pushNotifications)
      .values({
        stationId: input.stationId ?? null,
        userId: input.sentBy ?? input.userId ?? null,
        event,
        title,
        body,
        data,
        audience: input.audience,
        transport,
        targeted: devices.length,
        delivered,
        failed,
        status,
        detail: detail.slice(0, 500),
        results: JSON.stringify(results.slice(0, MAX_RECORDED_RESULTS)),
      })
      .returning({ id: pushNotifications.id, createdAt: pushNotifications.createdAt });
    id = inserted[0]?.id ?? null;
    createdAt = inserted[0]?.createdAt?.toISOString() ?? null;
  } catch {
    /* the push itself already happened; a log write must not undo it */
  }

  return {
    ok: delivered > 0,
    id,
    event,
    title,
    body,
    data,
    audience: input.audience,
    transport,
    targeted: devices.length,
    delivered,
    failed,
    status,
    detail,
    createdAt,
    results,
  };
}

/**
 * The newest sends — for one station, for a set of them, or for the panel.
 *
 * An empty `stationIds` is "none of mine" and reads as an empty list rather than
 * as "everything": an account with no stations must not be shown another
 * account's notifications, which is what a missing filter would do.
 */
export async function recentPushNotifications(
  opts: { stationId?: string | null; stationIds?: string[] | null; limit?: number } = {}
) {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const order = [desc(pushNotifications.createdAt)];

  if (opts.stationId) {
    return await db()
      .select()
      .from(pushNotifications)
      .where(eq(pushNotifications.stationId, opts.stationId))
      .orderBy(...order)
      .limit(limit);
  }
  if (Array.isArray(opts.stationIds)) {
    if (opts.stationIds.length === 0) return [];
    return await db()
      .select()
      .from(pushNotifications)
      .where(inArray(pushNotifications.stationId, opts.stationIds))
      .orderBy(...order)
      .limit(limit);
  }
  return await db().select().from(pushNotifications).orderBy(...order).limit(limit);
}

/* --------------------------------------------------------------------------- *
 * The events the panel raises by itself
 * ------------------------------------------------------------------------ */

function stationData(station: { id: string; name: string; slug?: string | null }): Record<string, unknown> {
  return {
    stationId: station.id,
    stationName: station.name,
    slug: station.slug ?? null,
    url: station.slug ? `/s/${station.slug}` : `/dashboard/stations/${station.id}`,
  };
}

/**
 * "The station is live." Called from the start route once the engine is up, so a
 * listener who followed a station learns about it without polling.
 */
export async function pushStationLive(station: {
  id: string;
  name: string;
  slug?: string | null;
  tagline?: string | null;
  userId?: string;
}): Promise<PushResult | null> {
  const message = stationLiveMessage(station);
  const result = await sendPush({
    stationId: station.id,
    userId: station.userId ?? null,
    audience: "subscribers",
    event: "station_live",
    title: message.title,
    body: message.body,
    data: stationData(station),
    recordWhenEmpty: false,
  });
  return "error" in result ? null : result;
}

/**
 * Show reminders, the push twin of `remindUpcomingShows()` in src/lib/notify.ts:
 * one push per station per show, deduped for 20 hours by looking for a row for
 * that station, event and show id. The dedupe lives in the push log rather than
 * in memory, so a restart in the 15-minute window cannot send the same reminder
 * twice, and a second panel process cannot either.
 */
export async function pushShowReminders(now = new Date()): Promise<number> {
  const rows = await db()
    .select({ show: shows, timezone: stations.timezone, stationName: stations.name, slug: stations.slug })
    .from(shows)
    .innerJoin(stations, eq(shows.stationId, stations.id));
  const soon = upcomingShows(
    rows.map((r) => ({ ...r.show, timezone: r.timezone })),
    now,
    rows.length
  ).filter((s) => s.delta > 0 && s.delta <= 15);
  if (soon.length === 0) return 0;

  const since = new Date(Date.now() - 20 * 60 * 60 * 1000);
  // Counts *reminders issued*, not devices reached: with no push service
  // configured the panel still records the attempt, and a scheduler that reported
  // "0" on an install that is working correctly would be the lie this whole
  // module is written to avoid.
  let sent = 0;
  for (const { show, delta } of soon) {
    const row = rows.find((r) => r.show.id === show.id);
    if (!row) continue;
    const already = await db()
      .select({ id: pushNotifications.id })
      .from(pushNotifications)
      .where(
        and(
          eq(pushNotifications.stationId, show.stationId),
          eq(pushNotifications.event, "show_reminder"),
          gte(pushNotifications.createdAt, since),
          sql`${pushNotifications.data} like ${`%${show.id}%`}`
        )
      )
      .limit(1);
    if (already[0]) continue;

    const message = showReminderMessage({
      stationName: row.stationName,
      showTitle: show.title,
      minutes: delta,
    });
    const result = await sendPush({
      stationId: show.stationId,
      userId: null,
      audience: "subscribers",
      event: "show_reminder",
      title: message.title,
      body: message.body,
      data: {
        ...stationData({ id: show.stationId, name: row.stationName, slug: row.slug }),
        showId: show.id,
        showTitle: show.title,
        startsInMinutes: delta,
      },
      recordWhenEmpty: false,
    });
    if (!("error" in result) && result.targeted > 0) sent += 1;
  }
  return sent;
}

/**
 * "Your request is playing." Raised from the scheduler when a queued request is
 * matched to the track that just went on air — the one notification a listener
 * is actually waiting for, and the reason the event exists in the catalogue
 * rather than only in the documentation.
 */
export async function pushRequestPlaying(input: {
  station: { id: string; name: string; slug?: string | null };
  track: string;
  requestedBy?: string | null;
}): Promise<PushResult | null> {
  const message = requestPlayingMessage({ stationName: input.station.name, track: input.track });
  const result = await sendPush({
    stationId: input.station.id,
    userId: null,
    audience: "subscribers",
    event: "request_playing",
    title: message.title,
    body: message.body,
    data: { ...stationData(input.station), track: input.track, requestedBy: input.requestedBy ?? null },
    recordWhenEmpty: false,
  });
  return "error" in result ? null : result;
}

/** How many devices are reachable for a station and event (the panel's summary). */
export async function reachableDeviceCount(stationId: string, event: string): Promise<number> {
  const targets = await pushTargets({ stationId, event, audience: "subscribers" });
  return targets.length;
}

/* --------------------------------------------------------------------------- *
 * Access
 * ------------------------------------------------------------------------ */

/**
 * Who is calling the push API, and what they may do with it.
 *
 * Two doors, because two different people use this API. A **listener app**
 * holds the signed-in account's session and registers that person's own devices.
 * A **station owner's server** holds an API key and sends; for that it needs the
 * `push` scope, and a station-scoped key can only send about its own station.
 *
 * Keys are checked here rather than in each route so `canSend` means the same
 * thing everywhere — the failure this prevents is a route that forgets the scope
 * check and lets any read-only key address a station's listeners.
 */
export type PushCaller = {
  userId: string;
  via: "session" | "key";
  /** True when this caller may send notifications at all. */
  canSend: boolean;
  /** The key's own station when it was scoped to one, else null (the account's). */
  keyStationId: string | null;
  /** For the audit line: the key's name or the account's email. */
  label: string;
  isAdmin: boolean;
};

export async function pushCaller(headers: Headers, url: URL): Promise<PushCaller | null> {
  const principal = await resolveApiKey(headers, url);
  if (principal) {
    return {
      userId: principal.userId,
      via: "key",
      canSend: principal.scopes.has("push"),
      keyStationId: principal.stationId,
      label: `key ${principal.name}`,
      isAdmin: false,
    };
  }
  const session = await getCurrentUser();
  if (!session) return null;
  return {
    userId: session.id,
    via: "session",
    canSend: true,
    keyStationId: null,
    label: session.email,
    isAdmin: session.role === "admin",
  };
}

/**
 * May this caller send about this station? Returns the station, or the refusal to
 * hand straight back to the client — a station that does not exist is a 404 and
 * somebody else's station is a 403, exactly as the read routes answer.
 */
export async function pushStationAccess(
  caller: PushCaller,
  stationId: string
): Promise<{ ok: true; station: typeof stations.$inferSelect } | { ok: false; status: number; error: string }> {
  const rows = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
  const station = rows[0];
  if (!station) return { ok: false, status: 404, error: "Station not found." };
  if (caller.isAdmin) return { ok: true, station };
  if (caller.keyStationId) {
    return caller.keyStationId === station.id
      ? { ok: true, station }
      : { ok: false, status: 403, error: "This key is scoped to another station." };
  }
  if (station.userId !== caller.userId) {
    return { ok: false, status: 403, error: "That station is not on this account." };
  }
  return { ok: true, station };
}

/** The station ids a caller owns or may send about (for the sends list). */
export async function pushStationScopeIds(caller: PushCaller): Promise<string[] | null> {
  if (caller.keyStationId) return [caller.keyStationId];
  const rows = await db().select({ id: stations.id }).from(stations).where(eq(stations.userId, caller.userId));
  return rows.map((r) => r.id);
}
