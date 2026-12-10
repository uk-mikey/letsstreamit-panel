/**
 * Provisioning — the panel side of the billing-platform modules.
 *
 * A hosting company sells LetsStreamIt radio hosting through WHMCS, Blesta,
 * HostBill, Upmind, ClientExec or FOSSBilling (the modules live in `billing/`).
 * Those platforms do not know anything about this panel: they call one JSON
 * endpoint (/api/provisioning, src/app/api/provisioning/route.ts) with a key and
 * an action, and this module performs it.
 *
 * What each action means here:
 *
 *   create     find or create the client account, create their station with the
 *              plan's limits, remember the mapping. Idempotent: calling it twice
 *              for the same externalId returns the existing service instead of
 *              creating a second station nobody is paying for.
 *   info       status, streams and current listeners.
 *   suspend    stop the engine and *lock* the station — the start routes consult
 *              stationLockedForProvisioning, so a suspended customer cannot put
 *              themselves back on air.
 *   unsuspend  release the lock (the stream stays stopped until they start it).
 *   change     apply another plan's listeners/bitrate; limits reach the engine on
 *              its next start, which is stated in the response rather than
 *              silently restarting somebody's live broadcast.
 *   usage      disk and listener numbers for metering.
 *   terminate  delete the station and its media; optionally the account too.
 *   sso        a one-time sign-in link so the client reaches their dashboard
 *              from the billing panel's client area without a password.
 *
 * Every request is written to `provisioning_events` (refusals included), because
 * the row support needs when a billing panel and this panel disagree is the one
 * that says what was actually asked for.
 *
 * The vocabulary (actions, plans, errors, request parsing) is in
 * src/lib/provisioning-shared.ts and is pure; this module owns the database and
 * the engine.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, count, desc, eq, gt, ne, sql } from "drizzle-orm";
import { db } from "./db";
import {
  listenerStats,
  provisionedServices,
  provisioningEvents,
  settings,
  stations,
  users,
} from "./schema";
import { hashPassword, issueToken } from "./auth";
import { createStation, type NewStationInput } from "./stations";
import { engineLabel } from "./engines";
import { HD_BITRATE } from "./station-limits";
import { deleteStationRuntime, mediaDir, stationDir, stationStatus, stopEngine } from "./streams";
import { getNowPlaying } from "./nowplaying";
import { getSetting, setSetting } from "./settings";
import { PANEL_LICENSE_MESSAGE, panelLicenseActive } from "./panel-license";
import { panelOrigin } from "./panel-origin";
import type { StationRow } from "./types";
import {
  DEFAULT_PACKAGE_CODE,
  DEFAULT_PACKAGES,
  errorCode,
  newProvisioningKey,
  parsePackages,
  planFor,
  resolvePackage,
  STREAM_BOUNDS,
  type ProvisioningAction,
  type ProvisioningErrorCode,
  type ProvisioningPackage,
  type ProvisioningRequest,
  type ServiceSnapshot,
  tokensMatch,
} from "./provisioning-shared";

export type {
  ProvisioningPackage,
  ProvisioningRequest,
  ServiceSnapshot,
} from "./provisioning-shared";

/* ------------------------------------------------------------------ config */

export type ProvisioningConfig = {
  /** A key exists (env or setting) — without one the endpoint refuses. */
  configured: boolean;
  /** The admin switch; a configured install is on unless it was turned off. */
  enabled: boolean;
  /** Where the key in force comes from. */
  source: "env" | "setting" | "none";
  /** An environment key cannot be edited or cleared from the panel. */
  envLocked: boolean;
  /** The stored key, for the admin UI to show/copy. Empty for an env key. */
  key: string;
  /** How many services are mapped right now. */
  services: number;
};

/** The settings keys this feature owns. */
export const PROVISIONING_SETTING_KEY = "provisioning_key";
export const PROVISIONING_ENABLED_KEY = "provisioning_enabled";
export const PROVISIONING_PACKAGES_KEY = "provisioning_packages";

/**
 * The key in force and whether provisioning is on.
 *
 * Read uncached, like the Turnstile keys and the mail templates: Next compiles
 * an API route and a page into separate module instances, so a cached value
 * primed in one is never invalidated in the other. A key saved in the admin
 * must work on the very next request from WHMCS.
 */
export async function provisioningConfig(): Promise<ProvisioningConfig> {
  const envKey = (process.env.PROVISIONING_API_KEY || "").trim();
  let storedKey = "";
  let enabledFlag = "1";
  let services = 0;
  try {
    storedKey = (await getSetting(PROVISIONING_SETTING_KEY)).trim();
    enabledFlag = (await getSetting(PROVISIONING_ENABLED_KEY)).trim() || "1";
    const rows = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(provisionedServices);
    services = rows[0]?.n ?? 0;
  } catch (err) {
    // A database that is not migrated yet must not make the endpoint lie about
    // being configured — it says "no key" until the admin sets one.
    console.error("[provisioning] config unreadable:", (err as Error).message);
  }
  const source: ProvisioningConfig["source"] = envKey ? "env" : storedKey ? "setting" : "none";
  return {
    configured: envKey !== "" || storedKey !== "",
    enabled: enabledFlag !== "0",
    source,
    envLocked: envKey !== "",
    key: envKey ? "" : storedKey,
    services,
  };
}

/** The effective key, or "" when none is configured (env wins over the setting). */
export async function provisioningKey(): Promise<string> {
  const envKey = (process.env.PROVISIONING_API_KEY || "").trim();
  if (envKey) return envKey;
  try {
    return (await getSetting(PROVISIONING_SETTING_KEY)).trim();
  } catch {
    return "";
  }
}

/** Does this request carry the provisioning key? */
export async function provisioningKeyAccepted(presented: string): Promise<boolean> {
  return tokensMatch(presented, await provisioningKey());
}

/** Mint a new key (`lsi_prov_<32 hex>`) — shown once in the admin UI. */
export function generateProvisioningKey(): string {
  return newProvisioningKey(randomBytes(16).toString("hex"));
}

export async function saveProvisioningKey(key: string): Promise<void> {
  await setSetting(PROVISIONING_SETTING_KEY, key.trim());
  await setSetting(PROVISIONING_ENABLED_KEY, "1");
}

export async function clearProvisioningKey(): Promise<void> {
  await setSetting(PROVISIONING_SETTING_KEY, "");
}

export async function setProvisioningEnabled(on: boolean): Promise<void> {
  await setSetting(PROVISIONING_ENABLED_KEY, on ? "1" : "0");
}

/** The plan catalogue in force (admin-edited, else the shipped defaults). */
export async function provisioningPackages(): Promise<ProvisioningPackage[]> {
  try {
    return parsePackages(await getSetting(PROVISIONING_PACKAGES_KEY));
  } catch {
    return DEFAULT_PACKAGES;
  }
}

export async function saveProvisioningPackages(list: unknown): Promise<ProvisioningPackage[]> {
  const parsed = parsePackages(list);
  await setSetting(PROVISIONING_PACKAGES_KEY, JSON.stringify(parsed));
  return parsed;
}

/* ----------------------------------------------------------------- helpers */

/** A password for an account the billing panel did not set one for. */
function randomPassword(): string {
  return `lsi-${randomBytes(9).toString("base64url")}`;
}

/** Best-effort event log — never fails an operation. */
async function logEvent(entry: {
  serviceId?: string | null;
  panel: string;
  externalId: string;
  action: string;
  ok: boolean;
  message: string;
  detail?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db()
      .insert(provisioningEvents)
      .values({
        serviceId: entry.serviceId ?? null,
        panel: entry.panel,
        externalId: entry.externalId,
        action: entry.action,
        ok: entry.ok,
        message: entry.message.slice(0, 500),
        detail: entry.detail ?? {},
      });
    // Keep the log bounded so it costs nothing on a busy install: the newest
    // 1000 rows survive, which is far more than support ever reads.
    await db().execute(sql`
      DELETE FROM provisioning_events
      WHERE id < (SELECT COALESCE(MAX(id), 0) - 1000 FROM provisioning_events)
    `);
  } catch (err) {
    console.error("[provisioning] event log failed:", (err as Error).message);
  }
}

/** Total bytes under a directory, best-effort (0 when it does not exist). */
export function directoryBytes(dir: string): number {
  let total = 0;
  const walk = (current: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) total += fs.statSync(full).size;
      } catch {
        /* a file that vanished mid-walk is not an error */
      }
    }
  };
  walk(dir);
  return total;
}

/** The station + account a service maps to, or nulls for a terminated one. */
async function loadService(panel: string, externalId: string) {
  const rows = await db()
    .select()
    .from(provisionedServices)
    .where(and(eq(provisionedServices.panel, panel), eq(provisionedServices.externalId, externalId)))
    .limit(1);
  return rows[0] ?? null;
}

async function loadStation(stationId: string | null): Promise<StationRow | null> {
  if (!stationId) return null;
  const rows = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
  return (rows[0] as StationRow | undefined) ?? null;
}

/**
 * The JSON shape every module gets back. `origin` is the panel's public URL so
 * the billing panel can render links the customer can actually click.
 */
export function stationSnapshot(station: StationRow, origin: string) {
  const url = station.slug
    ? `${origin}/s/${station.slug}`
    : `${origin}/dashboard/stations/${station.id}`;
  let host = "";
  try {
    host = new URL(origin).hostname;
  } catch {
    host = origin;
  }
  return {
    id: station.id,
    name: station.name,
    slug: station.slug,
    engine: station.engine,
    kind: station.kind,
    status: station.status,
    maxListeners: station.maxListeners,
    bitrate: station.bitrate,
    port: station.port,
    mount: station.mount,
    running: station.status === "running",
    url,
    streamUrl: `${origin}/api/stations/${station.id}/stream`,
    embedUrl: `${origin}/embed/${station.id}`,
    source: {
      host,
      port: station.port,
      mount: station.mount,
      password: station.sourcePassword,
    },
  };
}

/** The whole service, as the API reports it. */
export function serviceSnapshot(input: {
  service: typeof provisionedServices.$inferSelect;
  station: StationRow | null;
  origin: string;
}): ServiceSnapshot {
  const { service, station, origin } = input;
  return {
    id: service.id,
    panel: service.panel,
    externalId: service.externalId,
    status: service.status,
    package: service.package,
    label: service.label,
    client: { email: service.clientEmail, userId: service.userId },
    station: station
      ? stationSnapshot(station, origin)
      : {
          id: "",
          name: service.label,
          slug: null,
          engine: "",
          kind: "audio",
          status: "terminated",
          maxListeners: 0,
          bitrate: 0,
          port: 0,
          mount: "",
          running: false,
          url: origin,
          streamUrl: "",
          embedUrl: "",
          source: { host: "", port: 0, mount: "", password: "" },
        },
    createdAt: service.createdAt ? service.createdAt.toISOString() : null,
    suspendedAt: service.suspendedAt ? service.suspendedAt.toISOString() : null,
    terminatedAt: service.terminatedAt ? service.terminatedAt.toISOString() : null,
  };
}

export type ProvisioningResult =
  | {
      ok: true;
      action: ProvisioningAction;
      message: string;
      service?: ServiceSnapshot;
      usage?: Record<string, unknown>;
      sso?: { url: string; expiresAt: string };
      nowplaying?: { title: string | null; listeners: number | null; online: boolean } | null;
      packages?: ProvisioningPackage[];
    }
  | { ok: false; code: ProvisioningErrorCode; error: string; status: number };

const fail = (code: ProvisioningErrorCode, message?: string): ProvisioningResult =>
  errorCode(code, message) as ProvisioningResult;

/**
 * Is this station locked by the billing panel?
 *
 * Consulted by the start routes (and the AutoDJ/studio switches) so a suspended
 * service is genuinely off: stopping the engine once is not enough, because the
 * customer's own dashboard has a Start button.
 */
export async function stationLockedForProvisioning(stationId: string): Promise<boolean> {
  try {
    const rows = await db()
      .select({ id: provisionedServices.id })
      .from(provisionedServices)
      .where(
        and(
          eq(provisionedServices.stationId, stationId),
          sql`${provisionedServices.status} IN ('suspended', 'terminated')`
        )
      )
      .limit(1);
    return rows.length > 0;
  } catch {
    // A database that cannot answer must not lock every station in the panel.
    return false;
  }
}

/* ------------------------------------------------------------------ create */

type CreateInput = ProvisioningRequest;

async function resolveClient(input: CreateInput): Promise<{ userId: string; created: boolean; email: string }> {
  const email = input.clientEmail.toLowerCase();
  const existing = await db().select().from(users).where(eq(users.email, email)).limit(1);
  const user = existing[0];
  if (user) {
    // The billing panel owns this client's credentials, but never an admin's:
    // a compromised billing system must not be able to reset the operator.
    if (input.password && user.role !== "admin") {
      await db()
        .update(users)
        .set({ passwordHash: await hashPassword(input.password) })
        .where(eq(users.id, user.id));
    }
    return { userId: user.id, created: false, email: user.email };
  }
  const [created] = await db()
    .insert(users)
    .values({
      email,
      passwordHash: await hashPassword(input.password || randomPassword()),
      name: input.clientName || email.split("@")[0],
      role: "user",
      // The billing platform vouched for the address when the order was placed.
      emailVerified: true,
    })
    .returning({ id: users.id, email: users.email });
  return { userId: created.id, created: true, email: created.email };
}

/**
 * How many streams (stations) an account may run, from the plans it bought.
 *
 * The entitlement is the sum over its services that are still alive: two
 * single-stream plans mean two stations, and a plan with three streams means
 * three. `null` means no provisioning plan is attached — the operator's own
 * accounts, and anything created by hand in the panel — which the panel does
 * not cap.
 */
export async function streamAllowance(userId: string): Promise<number | null> {
  try {
    const rows = await db()
      .select({ package: provisionedServices.package })
      .from(provisionedServices)
      .where(
        and(eq(provisionedServices.userId, userId), ne(provisionedServices.status, "terminated"))
      );
    if (!rows.length) return null;
    const catalogue = await provisioningPackages();
    let total = 0;
    for (const row of rows) {
      total += resolvePackage(row.package, catalogue)?.maxStreams ?? STREAM_BOUNDS.min;
    }
    return total;
  } catch {
    // A database that cannot answer must not refuse a legitimate order.
    return null;
  }
}

/** How many stations this account already runs — the count a stream limit is
 *  measured against. */
export async function stationCount(userId: string): Promise<number> {
  try {
    const [row] = await db()
      .select({ n: count() })
      .from(stations)
      .where(eq(stations.userId, userId));
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

async function createService(input: CreateInput, origin: string): Promise<ProvisioningResult> {
  const catalogue = await provisioningPackages();
  const { plan, unknown } = planFor({
    package: input.package,
    maxListeners: input.maxListeners,
    bitrate: input.bitrate,
    autodj: input.autodj,
    // An order that names an engine (the product was configured with one) keeps
    // it; otherwise the plan decides how the station is built.
    engine: input.enginePinned ? input.engine : undefined,
    catalogue,
  });
  if (unknown) {
    // An order for a plan we do not sell: create on the default plan, and say
    // so in the message and the event log rather than silently selling it.
    console.warn(`[provisioning] unknown package "${unknown}" — provisioning on "${plan.code}"`);
  }

  const existing = await loadService(input.panel, input.externalId);
  if (existing && existing.status !== "terminated") {
    // Idempotent create: the billing panel retried, or re-sent the same event.
    const station = await loadStation(existing.stationId);
    await logEvent({
      serviceId: existing.id,
      panel: input.panel,
      externalId: input.externalId,
      action: "create",
      ok: true,
      message: "Service already exists — returned as is",
      detail: { stationId: existing.stationId },
    });
    return {
      ok: true,
      action: "create",
      message: `This service already exists on the panel (station "${station?.name ?? existing.label}").`,
      service: serviceSnapshot({ service: existing, station, origin }),
    };
  }

  // A locked panel must not create the account, the station or the service row
  // for a new order. An existing, live service still answers its retries above.
  if (!(await panelLicenseActive())) {
    await logEvent({
      serviceId: existing?.id ?? null,
      panel: input.panel,
      externalId: input.externalId,
      action: "create",
      ok: false,
      message: PANEL_LICENSE_MESSAGE,
    });
    return fail("license_required", PANEL_LICENSE_MESSAGE);
  }

  const client = await resolveClient(input);
  // A brand-new client cannot be over its limit, so only an existing account is
  // measured — and nothing is created for an order the plan cannot cover.
  const allowance = client.created ? null : await streamAllowance(client.userId);
  const streams = allowance === null ? 0 : await stationCount(client.userId);
  if (allowance !== null && streams >= allowance) {
    await logEvent({
      serviceId: existing?.id ?? null,
      panel: input.panel,
      externalId: input.externalId,
      action: "create",
      ok: false,
      message: `Stream limit reached: the account already runs ${streams} station(s) on plans covering ${allowance}`,
      detail: { clientEmail: client.email },
    });
    return fail("stream_limit");
  }
  const stationInput: NewStationInput = {
    userId: client.userId,
    name: input.stationName,
    // createStation settles the rest: a pinned engine keeps the video ingest
    // the order named (or the audio server), an unpinned video order falls back
    // to MediaMTX, DNAS has no mount of its own, and HD pins the encode.
    engine: input.enginePinned ? input.engine : plan.engine,
    kind: input.kind,
    mount: plan.mount,
    hdAudio: plan.hdAudio,
    maxListeners: plan.maxListeners,
    bitrate: plan.bitrate,
    autodj: plan.autodj,
    // The plan's AutoDJ allowance; null follows the panel's server-wide quota.
    diskQuotaMb: plan.diskQuotaMb,
  };
  const created = await createStation(stationInput);
  if ("error" in created) {
    await logEvent({
      serviceId: existing?.id ?? null,
      panel: input.panel,
      externalId: input.externalId,
      action: "create",
      ok: false,
      message: created.error,
      detail: { stationName: input.stationName },
    });
    return created.code === "license_required"
      ? fail("license_required", created.error)
      : fail("bad_request", created.error);
  }
  const station = created.station;
  const label = input.domain || station.name;
  const config = {
    maxListeners: plan.maxListeners,
    bitrate: station.bitrate,
    hdAudio: station.hdAudio,
    autodj: plan.autodj,
    diskQuotaMb: plan.diskQuotaMb,
    maxStreams: plan.maxStreams,
    engine: station.engine,
    mount: station.mount,
    kind: station.kind,
    domain: input.domain,
    plan: plan.code,
    ...(unknown ? { requestedPackage: unknown } : {}),
  };

  // A terminated service being re-ordered reuses its row: the mapping stays
  // one-per-external-id, and the new station is simply its current one.
  const row = existing
    ? (
        await db()
          .update(provisionedServices)
          .set({
            userId: client.userId,
            stationId: station.id,
            package: plan.code,
            label,
            clientEmail: client.email,
            status: "active",
            config,
            suspendedAt: null,
            terminatedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(provisionedServices.id, existing.id))
          .returning()
      )[0]
    : (
        await db()
          .insert(provisionedServices)
          .values({
            panel: input.panel,
            externalId: input.externalId,
            label,
            clientEmail: client.email,
            userId: client.userId,
            stationId: station.id,
            package: plan.code,
            status: "active",
            config,
          })
          .returning()
      )[0];

  await logEvent({
    serviceId: row.id,
    panel: input.panel,
    externalId: input.externalId,
    action: "create",
    ok: true,
    message: `Created station "${station.name}" on plan ${plan.code}`,
    detail: { stationId: station.id, plan: plan.code, clientCreated: client.created },
  });

  return {
    ok: true,
    action: "create",
    message: `Created station "${station.name}" (plan ${plan.name}).${unknown ? ` Note: plan "${unknown}" is not in this panel's catalogue, so ${plan.name} was applied.` : ""}`,
    service: serviceSnapshot({ service: row, station, origin }),
  };
}

/* ----------------------------------------------------------- info / usage */

async function requireService(
  input: ProvisioningRequest
): Promise<{ service: typeof provisionedServices.$inferSelect; station: StationRow | null } | ProvisioningResult> {
  const service = await loadService(input.panel, input.externalId);
  if (!service) return fail("not_found");
  return { service, station: await loadStation(service.stationId) };
}

const isResult = (v: unknown): v is ProvisioningResult =>
  typeof v === "object" && v !== null && "ok" in (v as Record<string, unknown>);

async function infoService(input: ProvisioningRequest, origin: string): Promise<ProvisioningResult> {
  const found = await requireService(input);
  if (isResult(found)) return found;
  const { service, station } = found;
  let nowplaying: { title: string | null; listeners: number | null; online: boolean } | null = null;
  if (station && service.status === "active") {
    try {
      nowplaying = await getNowPlaying(station);
    } catch {
      nowplaying = null; // the engine is unreachable — not a provisioning error
    }
  }
  return {
    ok: true,
    action: "info",
    message:
      service.status === "active"
        ? station?.status === "running"
          ? "Station is on air."
          : "Station is ready (not broadcasting)."
        : `Service is ${service.status}.`,
    service: serviceSnapshot({ service, station, origin }),
    nowplaying,
    packages: await provisioningPackages(),
  };
}

async function usageService(input: ProvisioningRequest, origin: string): Promise<ProvisioningResult> {
  const found = await requireService(input);
  if (isResult(found)) return found;
  const { service, station } = found;
  if (!station) {
    return fail("terminated", "This service was terminated; there is nothing left to meter.");
  }
  const mediaBytes = directoryBytes(mediaDir(station.id));
  const runtimeBytes = directoryBytes(stationDir(station.id));
  let peak24h = 0;
  let samples = 0;
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await db()
      .select({
        peak: sql<number>`COALESCE(MAX(${listenerStats.peak}), 0)::int`,
        samples: sql<number>`COUNT(*)::int`,
      })
      .from(listenerStats)
      .where(and(eq(listenerStats.stationId, station.id), gt(listenerStats.ts, since)));
    peak24h = rows[0]?.peak ?? 0;
    samples = rows[0]?.samples ?? 0;
  } catch {
    /* metering history is optional */
  }
  const live = await stationStatus(station).catch(() => null);
  return {
    ok: true,
    action: "usage",
    message: `Disk ${(mediaBytes / 1024 / 1024).toFixed(1)} MB · peak ${peak24h} listeners (24h).`,
    service: serviceSnapshot({ service, station, origin }),
    usage: {
      diskMb: Math.round((mediaBytes / 1024 / 1024) * 10) / 10,
      // The allowance the plan gave this station; null follows the server quota.
      diskQuotaMb: station.diskQuotaMb ?? null,
      mediaBytes,
      runtimeBytes,
      maxListeners: station.maxListeners,
      bitrate: station.bitrate,
      listenersPeak24h: peak24h,
      listenerSamples24h: samples,
      engineRunning: live?.engineRunning ?? false,
      autodjRunning: live?.autodjRunning ?? false,
      measuredAt: new Date().toISOString(),
    },
  };
}

/* ------------------------------------------------- suspend / unsuspend etc. */

async function suspendService(input: ProvisioningRequest, origin: string): Promise<ProvisioningResult> {
  const found = await requireService(input);
  if (isResult(found)) return found;
  const { service, station } = found;
  if (service.status === "terminated") return fail("terminated");

  if (station) await stopEngine(station.id).catch(() => undefined);
  const [updated] = await db()
    .update(provisionedServices)
    .set({ status: "suspended", suspendedAt: new Date(), updatedAt: new Date() })
    .where(eq(provisionedServices.id, service.id))
    .returning();
  await logEvent({
    serviceId: service.id,
    panel: input.panel,
    externalId: input.externalId,
    action: "suspend",
    ok: true,
    message: "Stream stopped and station locked",
    detail: { stationId: service.stationId },
  });
  const fresh = await loadStation(updated.stationId);
  return {
    ok: true,
    action: "suspend",
    message: "Service suspended: the stream is stopped and the station cannot be started.",
    service: serviceSnapshot({ service: updated, station: fresh, origin }),
  };
}

async function unsuspendService(input: ProvisioningRequest, origin: string): Promise<ProvisioningResult> {
  const found = await requireService(input);
  if (isResult(found)) return found;
  const { service, station } = found;
  if (service.status === "terminated") return fail("terminated");

  const [updated] = await db()
    .update(provisionedServices)
    .set({ status: "active", suspendedAt: null, updatedAt: new Date() })
    .where(eq(provisionedServices.id, service.id))
    .returning();
  await logEvent({
    serviceId: service.id,
    panel: input.panel,
    externalId: input.externalId,
    action: "unsuspend",
    ok: true,
    message: "Station unlocked",
    detail: { stationId: service.stationId },
  });
  return {
    ok: true,
    action: "unsuspend",
    message: "Service unsuspended — the client can start their stream again.",
    // Re-read the station: it is unchanged by an unsuspend, which is the honest
    // description (the stream stays stopped until somebody starts it).
    service: serviceSnapshot({ service: updated, station, origin }),
  };
}

async function changeService(input: ProvisioningRequest, origin: string): Promise<ProvisioningResult> {
  const found = await requireService(input);
  if (isResult(found)) return found;
  const { service, station } = found;
  if (service.status === "terminated") return fail("terminated");
  if (!station) return fail("terminated");

  const catalogue = await provisioningPackages();
  const { plan, unknown } = planFor({
    package: input.package,
    maxListeners: input.maxListeners,
    bitrate: input.bitrate,
    autodj: input.autodj,
    catalogue,
  });
  // Unlike create, a plan change has no sensible fallback: refusing is the
  // honest answer when the requested plan is not sold here.
  if (unknown && !input.maxListeners && !input.bitrate) {
    await logEvent({
      serviceId: service.id,
      panel: input.panel,
      externalId: input.externalId,
      action: "change",
      ok: false,
      message: `Unknown plan "${unknown}"`,
    });
    return fail("package_unknown", `Plan "${unknown}" is not in this panel's catalogue.`);
  }

  // HD sound is a preset, not a hint: it pins the encode, so an HD plan stores
  // HD's bitrate whatever the plan's kbps field says — the same rule
  // createStation applies to a new station. Engine and mount are how a station
  // was built, and swapping the engine of a live stream would leave the panel
  // signalling a binary that is not the one running, so they stay put; the
  // reply says so when the new plan names a different engine.
  const hdAudio = station.kind === "audio" ? plan.hdAudio : station.hdAudio;
  const bitrate = hdAudio ? HD_BITRATE : plan.bitrate;
  const engineKept = station.kind === "audio" && plan.engine !== station.engine;

  await db()
    .update(stations)
    .set({
      maxListeners: plan.maxListeners,
      bitrate,
      hdAudio,
      autodjEnabled: station.kind === "audio" ? plan.autodj : station.autodjEnabled,
      diskQuotaMb: plan.diskQuotaMb,
    })
    .where(eq(stations.id, station.id));

  const [updated] = await db()
    .update(provisionedServices)
    .set({
      package: plan.code,
      config: {
        ...(service.config as Record<string, unknown>),
        maxListeners: plan.maxListeners,
        bitrate,
        hdAudio,
        autodj: plan.autodj,
        diskQuotaMb: plan.diskQuotaMb,
        maxStreams: plan.maxStreams,
        plan: plan.code,
      },
      updatedAt: new Date(),
    })
    .where(eq(provisionedServices.id, service.id))
    .returning();

  await logEvent({
    serviceId: service.id,
    panel: input.panel,
    externalId: input.externalId,
    action: "change",
    ok: true,
    message: `Plan changed to ${plan.code}`,
    detail: { stationId: station.id, plan: plan.code },
  });

  const fresh = await loadStation(station.id);
  const running = station.status === "running";
  return {
    ok: true,
    action: "change",
    message:
      (running
        ? `Plan changed to ${plan.name}. The new limits apply the next time the stream starts.`
        : `Plan changed to ${plan.name}.`) +
      (engineKept
        ? ` This station keeps the engine it was created on (${engineLabel(station.engine)}); the plan's engine and mount apply to stations created on it.`
        : ""),
    service: serviceSnapshot({ service: updated, station: fresh, origin }),
  };
}

async function terminateService(input: ProvisioningRequest, origin: string): Promise<ProvisioningResult> {
  const found = await requireService(input);
  if (isResult(found)) return found;
  const { service, station } = found;

  if (service.status === "terminated") {
    // Terminating twice is not an error — billing systems retry.
    return {
      ok: true,
      action: "terminate",
      message: "Service was already terminated.",
      service: serviceSnapshot({ service, station: null, origin }),
    };
  }

  if (station) {
    await stopEngine(station.id).catch(() => undefined);
    await deleteStationRuntime(station.id).catch(() => undefined);
    await db().delete(stations).where(eq(stations.id, station.id));
  }

  const [updated] = await db()
    .update(provisionedServices)
    .set({ status: "terminated", stationId: null, terminatedAt: new Date(), updatedAt: new Date() })
    .where(eq(provisionedServices.id, service.id))
    .returning();

  let accountDeleted = false;
  if (input.deleteClientAccount && service.userId) {
    try {
      const remaining = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(stations)
        .where(eq(stations.userId, service.userId));
      const account = await db().select().from(users).where(eq(users.id, service.userId)).limit(1);
      if ((remaining[0]?.n ?? 0) === 0 && account[0]?.role !== "admin") {
        // Deleting the account nulls this row's user_id (ON DELETE SET NULL,
        // migration 0028) rather than cascading the row away: the mapping — and
        // therefore the event logged below, which references it — must survive.
        await db().delete(users).where(eq(users.id, service.userId));
        accountDeleted = true;
      }
    } catch (err) {
      console.error("[provisioning] account delete failed:", (err as Error).message);
    }
  }

  // Re-read after the account deletion so the reply describes the service as it
  // now stands, with `client.userId` null when the account is gone.
  const finalRow =
    (
      await db()
        .select()
        .from(provisionedServices)
        .where(eq(provisionedServices.id, service.id))
        .limit(1)
    )[0] ?? updated;

  await logEvent({
    serviceId: finalRow.id,
    panel: input.panel,
    externalId: input.externalId,
    action: "terminate",
    ok: true,
    message: accountDeleted ? "Station deleted and client account removed" : "Station deleted",
    detail: { stationId: service.stationId, accountDeleted },
  });

  return {
    ok: true,
    action: "terminate",
    message: accountDeleted
      ? "Service terminated: the station and its media are gone and the client account was removed."
      : "Service terminated: the station and its media are gone. The client account was kept.",
    service: serviceSnapshot({ service: finalRow, station: null, origin }),
  };
}

/* --------------------------------------------------------------------- sso */

/**
 * A one-time sign-in link. The token lives in the panel's `tokens` table with
 * the purpose `sso`, so it is single-use and expires — the billing panel never
 * holds the customer's password, and a link pasted into a ticket is dead after
 * one use or 30 minutes, whichever comes first.
 */
async function ssoService(input: ProvisioningRequest, origin: string): Promise<ProvisioningResult> {
  const found = await requireService(input);
  if (isResult(found)) return found;
  const { service, station } = found;
  if (service.status === "terminated") return fail("terminated");

  // A terminated service whose account was deleted has no user to sign in.
  const account = service.userId
    ? (await db().select().from(users).where(eq(users.id, service.userId)).limit(1))[0]
    : undefined;
  if (!account || account.suspended) {
    return fail("conflict", "This service's client account is missing or suspended on the panel.");
  }

  const raw = await issueToken(account.id, "sso", 0.5);
  await logEvent({
    serviceId: service.id,
    panel: input.panel,
    externalId: input.externalId,
    action: "sso",
    ok: true,
    message: "One-time sign-in link minted",
  });
  return {
    ok: true,
    action: "sso",
    message: "Single-use sign-in link created — it works once and expires in 30 minutes.",
    service: serviceSnapshot({ service, station, origin }),
    sso: {
      url: `${origin}/api/provisioning/sso/${raw}`,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    },
  };
}

/* --------------------------------------------------------------- dispatch */

/**
 * Run one action. Nothing throws out of here: an unexpected failure is turned
 * into the `internal` error and logged, so a billing panel always receives JSON
 * it can act on rather than a 502 from the web server.
 */
export async function runProvisioningAction(
  input: ProvisioningRequest,
  requestHost?: string | null
): Promise<ProvisioningResult> {
  const origin = panelOrigin(requestHost);
  try {
    switch (input.action) {
      case "ping":
        return {
          ok: true,
          action: "ping",
          message: "Provisioning endpoint is live.",
          packages: await provisioningPackages(),
        };
      case "create":
        return await createService(input, origin);
      case "info":
        return await infoService(input, origin);
      case "usage":
        return await usageService(input, origin);
      case "suspend":
        return await suspendService(input, origin);
      case "unsuspend":
        return await unsuspendService(input, origin);
      case "terminate":
        return await terminateService(input, origin);
      case "change":
        return await changeService(input, origin);
      case "sso":
        return await ssoService(input, origin);
      default:
        return fail("invalid_action");
    }
  } catch (err) {
    console.error("[provisioning] action failed:", err);
    await logEvent({
      panel: input.panel,
      externalId: input.externalId,
      action: input.action,
      ok: false,
      message: (err as Error).message,
    });
    return fail("internal", `The panel hit an unexpected error: ${(err as Error).message}`);
  }
}

/** Default plan code, re-exported for the admin UI's "add plan" row. */
export const PROVISIONING_DEFAULT_PACKAGE = DEFAULT_PACKAGE_CODE;

/* ---------------------------------------------------------- admin read API */

export type ProvisionedServiceRow = {
  id: string;
  panel: string;
  externalId: string;
  label: string;
  clientEmail: string;
  stationId: string | null;
  stationName: string | null;
  package: string;
  status: string;
  createdAt: string | null;
  suspendedAt: string | null;
  terminatedAt: string | null;
};

/** The services a billing platform manages, newest first. */
export async function listProvisionedServices(limit = 100): Promise<ProvisionedServiceRow[]> {
  const rows = await db()
    .select({
      id: provisionedServices.id,
      panel: provisionedServices.panel,
      externalId: provisionedServices.externalId,
      label: provisionedServices.label,
      clientEmail: provisionedServices.clientEmail,
      stationId: provisionedServices.stationId,
      stationName: stations.name,
      package: provisionedServices.package,
      status: provisionedServices.status,
      createdAt: provisionedServices.createdAt,
      suspendedAt: provisionedServices.suspendedAt,
      terminatedAt: provisionedServices.terminatedAt,
    })
    .from(provisionedServices)
    .leftJoin(stations, eq(provisionedServices.stationId, stations.id))
    .orderBy(desc(provisionedServices.createdAt))
    .limit(Math.max(1, Math.min(500, limit)));
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt ? r.createdAt.toISOString() : null,
    suspendedAt: r.suspendedAt ? r.suspendedAt.toISOString() : null,
    terminatedAt: r.terminatedAt ? r.terminatedAt.toISOString() : null,
  }));
}

export type ProvisioningEventRow = {
  id: number;
  panel: string;
  externalId: string;
  action: string;
  ok: boolean;
  message: string;
  createdAt: string | null;
};

/** The audit trail, newest first. */
export async function listProvisioningEvents(limit = 50): Promise<ProvisioningEventRow[]> {
  const rows = await db()
    .select({
      id: provisioningEvents.id,
      panel: provisioningEvents.panel,
      externalId: provisioningEvents.externalId,
      action: provisioningEvents.action,
      ok: provisioningEvents.ok,
      message: provisioningEvents.message,
      createdAt: provisioningEvents.createdAt,
    })
    .from(provisioningEvents)
    .orderBy(desc(provisioningEvents.id))
    .limit(Math.max(1, Math.min(200, limit)));
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt ? r.createdAt.toISOString() : null,
  }));
}

/** Every setting this feature owns, for a clean uninstall/test reset. */
export async function resetProvisioningSettings(): Promise<void> {
  for (const key of [PROVISIONING_SETTING_KEY, PROVISIONING_ENABLED_KEY, PROVISIONING_PACKAGES_KEY]) {
    await db().delete(settings).where(eq(settings.key, key));
  }
}
