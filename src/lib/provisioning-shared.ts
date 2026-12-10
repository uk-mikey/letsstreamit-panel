/**
 * Provisioning API — the contract, as pure functions.
 *
 * LetsStreamIt is sold by hosting companies through their billing platform,
 * and every one of those platforms needs the same dozen operations: create a
 * service when an order is paid, suspend it when the invoice goes unpaid,
 * unsuspend it when it is settled, terminate it on cancellation, change the
 * plan, report usage, and hand the customer a way into their panel without a
 * password.
 *
 * That surface is one JSON endpoint (`/api/provisioning`, see
 * src/app/api/provisioning/route.ts) and this module owns everything about it
 * that can be decided without a database: the actions, the package catalogue,
 * request normalisation and validation, the error vocabulary, and the
 * translation into Upmind's generic-provider envelope.
 *
 * Keeping it here rather than in the route means the rules are checked rather
 * than trusted — `scripts/verify-provisioning.ts` exercises every branch below
 * with no server, no database and no network.
 *
 * Nothing in this file touches the database, `fetch`, or anything from Next, so
 * it is safe to import from a browser bundle as well as from the API route.
 */
// The engine vocabulary (also pure): a billing panel pins an engine by the same
// names the panel's own screens use, through the same normaliser.
import { engineFromValue } from "./engines";
// The disk band the create form and the media guard already agree on, so a plan
// cannot promise an allocation the panel would clamp.
import { parseDiskQuotaMb } from "./station-limits";

/* ----------------------------------------------------------------- panels */

/**
 * The billing platforms with a shipped module under `billing/`. `other` exists
 * so a custom script is not refused an account: the API is general, the six
 * modules are just the ones we write and document.
 */
export const PROVISIONING_PANELS = [
  "whmcs",
  "blesta",
  "hostbill",
  "upmind",
  "clientexec",
  "fossbilling",
  "other",
] as const;

export type ProvisioningPanel = (typeof PROVISIONING_PANELS)[number];

/** Where each module lives in this repository (shown in Admin → Provisioning). */
export const PANEL_MODULES: {
  panel: ProvisioningPanel;
  label: string;
  path: string;
  language: string;
  blurb: string;
}[] = [
  {
    panel: "whmcs",
    label: "WHMCS",
    path: "billing/whmcs/modules/servers/letsstreamit",
    language: "PHP server module",
    blurb: "Upload the folder and pick “LetsStreamIt” as the server module on a product.",
  },
  {
    panel: "blesta",
    label: "Blesta",
    path: "billing/blesta/components/modules/letsstreamit",
    language: "PHP module",
    blurb: "Copy the folder, then enable the module under Settings → Company → Modules.",
  },
  {
    panel: "hostbill",
    label: "HostBill",
    path: "billing/hostbill/includes/modules/Hosting/letsstreamit",
    language: "PHP hosting module",
    blurb: "Copy the folder, then add a LetsStreamIt server and app in HostBill.",
  },
  {
    panel: "clientexec",
    label: "ClientExec",
    path: "billing/clientexec/plugins/server/letsstreamit",
    language: "PHP server plugin",
    blurb: "Copy the folder; the plugin appears in Settings → Plugins → Servers.",
  },
  {
    panel: "fossbilling",
    label: "FOSSBilling",
    path: "billing/fossbilling/library/Server/Manager/Letsstreamit.php",
    language: "PHP server manager",
    blurb: "Copy the file into src/library/Server/Manager/ and select it on the server.",
  },
  {
    panel: "upmind",
    label: "Upmind",
    path: "billing/upmind",
    language: "Generic API provider config",
    blurb:
      "Upmind's built-in “Generic API” provider talks to /api/provisioning/upmind — no code to upload.",
  },
];

/** Fallback so an unknown panel tag is still recorded honestly. */
export function normalizePanel(raw: unknown): ProvisioningPanel {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (PROVISIONING_PANELS as readonly string[]).includes(value)
    ? (value as ProvisioningPanel)
    : "other";
}

/* ---------------------------------------------------------------- actions */

export const PROVISIONING_ACTIONS = [
  "ping",
  "create",
  "info",
  "suspend",
  "unsuspend",
  "terminate",
  "change",
  "usage",
  "sso",
] as const;

export type ProvisioningAction = (typeof PROVISIONING_ACTIONS)[number];

/**
 * Which actions need an existing service. `create` and `ping` do not; the rest
 * address a service by (panel, externalId).
 */
export const ACTIONS_WITHOUT_SERVICE: ProvisioningAction[] = ["ping", "create"];

/** One line per action, surfaced in the admin UI and the module READMEs. */
export const ACTION_SUMMARY: Record<ProvisioningAction, string> = {
  ping: "Is the endpoint alive and is this key accepted?",
  create: "Create the client account and their station.",
  info: "Current state of a service: status, plan, streams, listeners.",
  suspend: "Stop the stream and lock it until it is unsuspended.",
  unsuspend: "Release the lock and leave the stream stopped.",
  terminate: "Delete the station and its media; keep or drop the account.",
  change: "Apply a new plan's limits (listeners, bitrate, AutoDJ).",
  usage: "Disk, listeners and plan limits for billing metering.",
  sso: "Mint a one-time sign-in link for the client area.",
};

/* --------------------------------------------------------------- packages */

/**
 * A plan the billing platform can sell. The fields are exactly the ones the
 * panel enforces: `maxListeners` and `bitrate` are columns on the station the
 * engine reads, `autodj` is AutoDJ on/off, `hdAudio` pins the encode to the HD
 * preset, `engine` and `mount` are how the station is built (see
 * src/lib/engines.ts and src/lib/streams.ts), `diskQuotaMb` is the AutoDJ media
 * allowance (`null` = follow the server-wide quota), and `maxStreams` is how
 * many stations the account may run on this plan.
 */
export type ProvisioningPackage = {
  code: string;
  name: string;
  maxListeners: number;
  bitrate: number;
  autodj: boolean;
  /** HD sound: pins the AutoDJ encode to 320 kbps / 48 kHz stereo. */
  hdAudio: boolean;
  /** Engine id a station on this plan is built on. A video order pins MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP. */
  engine: string;
  /** Mount an Icecast station on this plan listens on. DNAS ignores it. */
  mount: string;
  /** AutoDJ disk allowance, MB. `null` follows the panel's server-wide quota. */
  diskQuotaMb: number | null;
  /** Stations (streams) the account may run: 1 = a single stream. */
  maxStreams: number;
};

export const DEFAULT_PACKAGES: ProvisioningPackage[] = [
  { code: "starter", name: "Starter", maxListeners: 100, bitrate: 128, autodj: true, hdAudio: false, engine: "icecast", mount: "/stream", diskQuotaMb: 5120, maxStreams: 1 },
  { code: "growth", name: "Growth", maxListeners: 250, bitrate: 128, autodj: true, hdAudio: false, engine: "icecast", mount: "/stream", diskQuotaMb: 10240, maxStreams: 2 },
  { code: "pro", name: "Pro", maxListeners: 500, bitrate: 192, autodj: true, hdAudio: false, engine: "icecast", mount: "/stream", diskQuotaMb: 25600, maxStreams: 3 },
  { code: "broadcast", name: "Broadcast", maxListeners: 2000, bitrate: 192, autodj: true, hdAudio: false, engine: "icecast", mount: "/stream", diskQuotaMb: 51200, maxStreams: 5 },
  { code: "enterprise", name: "Enterprise", maxListeners: 10000, bitrate: 320, autodj: true, hdAudio: false, engine: "icecast", mount: "/stream", diskQuotaMb: 102400, maxStreams: 10 },
];

/** The plan a service gets when neither the order nor the request names one. */
export const DEFAULT_PACKAGE_CODE = "growth";

/** Hard bounds mirror the station create route, so a plan can never ask for
 *  a station the panel itself would refuse. */
export const LISTENER_BOUNDS = { min: 1, max: 10000 } as const;
export const BITRATE_BOUNDS = { min: 32, max: 320 } as const;
/** Streams per account: one station each, up to a hundred for a reseller plan. */
export const STREAM_BOUNDS = { min: 1, max: 100 } as const;

export function clampListeners(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  // Absent, unparsable or nonsensical (0, negative, NaN) is "not specified",
  // which is not the same as "one listener": the caller's fallback wins.
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(LISTENER_BOUNDS.max, Math.max(LISTENER_BOUNDS.min, Math.floor(n)));
}

export function clampBitrate(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(BITRATE_BOUNDS.max, Math.max(BITRATE_BOUNDS.min, Math.floor(n)));
}

export function clampStreams(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(STREAM_BOUNDS.max, Math.max(STREAM_BOUNDS.min, Math.floor(n)));
}

/**
 * A plan's AutoDJ disk allowance, MB.
 *
 * `null` is the real answer for "no allocation of its own — follow the panel's
 * server-wide quota" and is what a blank field means. A number is clamped into
 * the same band `parseDiskQuotaMb` enforces for a station. An absent key (a
 * catalogue stored before this field existed) keeps the shipped plan's own
 * value rather than silently rewriting the operator's plans.
 */
/**
 * A plan's mount, reduced to something the Icecast config generator can take.
 * The full validator lives in src/lib/streams.ts (`mountIssues`) and runs when
 * the station is created; this only keeps a plan from storing a value the
 * generator would have to escape, so an invalid mount falls back instead of
 * ending up in generated XML.
 */
export function planMount(value: unknown, fallback: string): string {
  const raw = typeof value === "string" ? value.trim().slice(0, 64) : "";
  if (!raw) return fallback;
  const mount = raw.startsWith("/") ? raw : `/${raw}`;
  if (!/^\/[A-Za-z0-9._/-]+$/.test(mount)) return fallback;
  if (mount.split("/").some((segment) => segment === "." || segment === "..")) return fallback;
  return mount;
}

export function parsePlanDisk(value: unknown, fallback: number | null): number | null {
  const parsed = parseDiskQuotaMb(value);
  if (parsed !== null) return parsed;
  return typeof value === "undefined" ? fallback : null;
}

/** A plan code reduced to its comparable form (` Pro ` → `pro`). */
export function packageCode(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase().slice(0, 40) : "";
}

/**
 * Read the catalogue out of the stored setting, or fall back to the shipped
 * defaults. Malformed rows are dropped individually so one bad plan cannot
 * empty the list; an unreadable blob falls back entirely.
 */
export function parsePackages(raw: unknown): ProvisioningPackage[] {
  let value: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return DEFAULT_PACKAGES;
    try {
      value = JSON.parse(text);
    } catch {
      return DEFAULT_PACKAGES;
    }
  }
  if (!Array.isArray(value)) return DEFAULT_PACKAGES;
  const out: ProvisioningPackage[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const code = packageCode(e.code);
    if (!code) continue;
    if (out.some((p) => p.code === code)) continue; // first wins
    const fallback = DEFAULT_PACKAGES.find((p) => p.code === code);
    out.push({
      code,
      name: (typeof e.name === "string" ? e.name.trim() : "").slice(0, 60) || code,
      maxListeners: clampListeners(e.maxListeners, fallback?.maxListeners ?? 100),
      bitrate: clampBitrate(e.bitrate, fallback?.bitrate ?? 128),
      autodj: typeof e.autodj === "boolean" ? e.autodj : (fallback?.autodj ?? true),
      hdAudio: typeof e.hdAudio === "boolean" ? e.hdAudio : (fallback?.hdAudio ?? false),
      engine:
        typeof e.engine === "string" && e.engine.trim()
          ? engineFromValue(e.engine, "audio")
          : (fallback?.engine ?? "icecast"),
      mount: planMount(e.mount, fallback?.mount ?? "/stream"),
      diskQuotaMb: parsePlanDisk(e.diskQuotaMb, fallback?.diskQuotaMb ?? null),
      maxStreams: clampStreams(e.maxStreams, fallback?.maxStreams ?? STREAM_BOUNDS.min),
    });
  }
  return out.length ? out : DEFAULT_PACKAGES;
}

/** Serialise a catalogue for the settings table. */
export function serializePackages(list: unknown): string {
  return JSON.stringify(parsePackages(list));
}

/** Look a plan up by code. Unknown codes resolve to null — the caller decides
 *  whether that is a refusal (an order for a plan we do not sell) or a
 *  fallback (an unspecified plan). */
export function resolvePackage(
  code: unknown,
  catalogue: ProvisioningPackage[]
): ProvisioningPackage | null {
  const wanted = packageCode(code);
  const list = catalogue.length ? catalogue : DEFAULT_PACKAGES;
  if (!wanted) return list.find((p) => p.code === DEFAULT_PACKAGE_CODE) ?? list[0] ?? null;
  return list.find((p) => p.code === wanted) ?? null;
}

/** The plan a service gets: explicit code when we sell it, default otherwise. */
export function planFor(input: {
  package?: unknown;
  maxListeners?: unknown;
  bitrate?: unknown;
  autodj?: unknown;
  /** An engine the order pinned; absent means the plan's own engine is used. */
  engine?: unknown;
  catalogue: ProvisioningPackage[];
}): { plan: ProvisioningPackage; unknown: string | null } {
  const pinnedEngine =
    typeof input.engine === "string" && input.engine.trim()
      ? engineFromValue(input.engine, "audio")
      : null;
  const wanted = packageCode(input.package);
  const known = resolvePackage(wanted, input.catalogue);
  if (wanted && !known) {
    // An order for a plan this panel does not sell: still provision, using the
    // default plan, but say so rather than silently selling something else.
    const fallback =
      resolvePackage(DEFAULT_PACKAGE_CODE, input.catalogue) ?? input.catalogue[0] ?? DEFAULT_PACKAGES[0];
    return {
      plan: {
        ...fallback,
        maxListeners: clampListeners(input.maxListeners, fallback.maxListeners),
        bitrate: clampBitrate(input.bitrate, fallback.bitrate),
        autodj: typeof input.autodj === "boolean" ? input.autodj : fallback.autodj,
        engine: pinnedEngine ?? fallback.engine,
      },
      unknown: wanted,
    };
  }
  const base = known ?? DEFAULT_PACKAGES[1];
  return {
    plan: {
      ...base,
      maxListeners: clampListeners(input.maxListeners, base.maxListeners),
      bitrate: clampBitrate(input.bitrate, base.bitrate),
      autodj: typeof input.autodj === "boolean" ? input.autodj : base.autodj,
      engine: pinnedEngine ?? base.engine,
    },
    unknown: null,
  };
}

/* ----------------------------------------------------------------- errors */

export type ProvisioningErrorCode =
  | "not_configured"
  | "unauthorized"
  | "disabled"
  | "bad_request"
  | "invalid_action"
  | "missing_param"
  | "not_found"
  | "conflict"
  | "stream_limit"
  | "package_unknown"
  | "terminated"
  | "license_required"
  | "engine"
  | "internal";

/**
 * One vocabulary for every failure, each with the HTTP status the billing
 * panel should see. The wording is written for whoever reads a WHMCS module log
 * at 2am, so it says what to do rather than quoting a stack trace.
 */
export const PROVISIONING_ERRORS: Record<ProvisioningErrorCode, { status: number; message: string }> = {
  not_configured: {
    status: 503,
    message:
      "Provisioning is not set up on this panel: create a provisioning key in Admin → Server settings → Provisioning.",
  },
  unauthorized: {
    status: 401,
    message: "The provisioning key is missing or does not match this panel's key.",
  },
  disabled: {
    status: 403,
    message: "Provisioning is switched off on this panel (Admin → Server settings → Provisioning).",
  },
  bad_request: { status: 400, message: "The request body could not be read as JSON." },
  invalid_action: {
    status: 400,
    message: `Unknown action. Use one of: ${PROVISIONING_ACTIONS.join(", ")}.`,
  },
  missing_param: { status: 400, message: "A required field is missing." },
  not_found: { status: 404, message: "No service is registered for that external id on this panel." },
  conflict: { status: 409, message: "A service with that external id already exists." },
  stream_limit: {
    status: 409,
    message:
      "This account's plans do not cover another stream: it already runs as many stations as it has bought. Upgrade the plan or order another one.",
  },
  package_unknown: { status: 400, message: "That plan code is not in this panel's catalogue." },
  terminated: { status: 409, message: "That service was terminated and cannot be reused." },
  license_required: {
    status: 402,
    message: "This panel is locked until an administrator enters a licence key.",
  },
  engine: { status: 502, message: "The stream engine did not accept the command." },
  internal: { status: 500, message: "The panel hit an unexpected error; check the server log." },
};

export function errorCode(code: ProvisioningErrorCode, message?: string): {
  ok: false;
  code: ProvisioningErrorCode;
  error: string;
  status: number;
} {
  const known = PROVISIONING_ERRORS[code];
  return { ok: false, code, error: message || known.message, status: known.status };
}

/* --------------------------------------------------------------- requests */

export type ProvisioningRequest = {
  action: ProvisioningAction;
  panel: ProvisioningPanel;
  externalId: string;
  clientEmail: string;
  clientName: string;
  password: string;
  stationName: string;
  domain: string;
  package: string;
  maxListeners?: number;
  bitrate?: number;
  autodj?: boolean;
  /** The engine a billing panel pinned, as this panel stores it. */
  engine: string;
  /** Whether the order actually named an engine — an absent one lets the plan
   *  choose, while an explicit "icecast" is a pin. */
  enginePinned: boolean;
  kind: "audio" | "video";
  deleteClientAccount: boolean;
  limit: number;
};

export type ParsedRequest =
  | { ok: true; request: ProvisioningRequest }
  | { ok: false; code: ProvisioningErrorCode; message?: string };

/** Deliberately permissive: the panel's sign-in rules live in src/lib/auth.ts
 *  and this only has to stop obvious nonsense reaching it. */
export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value);
}

function str(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.floor(n));
}

/**
 * Normalise any submitted body into a request, or name the first thing wrong
 * with it. Every field the operations read is settled here — trimmed, clamped
 * and defaulted — so no caller has to re-validate and no operation has to
 * guess whether a number arrived as a string.
 */
export function parseProvisioningRequest(raw: unknown): ParsedRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "missing_param", message: "Send a JSON object with an action." };
  }
  const body = raw as Record<string, unknown>;

  const action = str(body.action, 20).toLowerCase();
  if (!action) return { ok: false, code: "missing_param", message: "The action field is required." };
  if (!(PROVISIONING_ACTIONS as readonly string[]).includes(action)) {
    return { ok: false, code: "invalid_action" };
  }

  const panel = normalizePanel(body.panel);
  const externalId = str(body.externalId ?? body.serviceId ?? body.id, 120);
  const clientEmail = str(body.clientEmail ?? body.email, 254).toLowerCase();
  const clientName = str(body.clientName ?? body.name, 100);
  const stationName = str(body.stationName ?? body.label, 60);
  const domain = str(body.domain, 253);

  const request: ProvisioningRequest = {
    action: action as ProvisioningAction,
    panel,
    externalId,
    clientEmail,
    clientName,
    password: typeof body.password === "string" ? body.password.slice(0, 200) : "",
    stationName,
    domain,
    package: packageCode(body.package ?? body.packageIdentifier),
    // The engines a billing panel may pin: "icecast" (the distribution's build),
    // "icecast-kh" (the Karl Heyes fork), "shoutcast" (DNAS 2) or "shoutcast1"
    // (the legacy 1.9.8). A video order names its ingest (MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP); an
    // unpinned one falls back to MediaMTX, which is what engineFromValue
    // settles — the same function the panel's own create form, the transfer
    // bundles and the station API use, so one order can never mean two engines.
    engine: engineFromValue(body.engine, body.kind === "video" ? "video" : "audio"),
    enginePinned: typeof body.engine === "string" && body.engine.trim() !== "",
    kind: body.kind === "video" ? "video" : "audio",
    deleteClientAccount: body.deleteClientAccount === true,
    limit: positiveInt(body.limit, 25, 200),
  };

  if (typeof body.maxListeners !== "undefined") {
    request.maxListeners = clampListeners(body.maxListeners, 0) || undefined;
  }
  if (typeof body.bitrate !== "undefined") {
    request.bitrate = clampBitrate(body.bitrate, 0) || undefined;
  }
  if (typeof body.autodj === "boolean") request.autodj = body.autodj;

  if (request.action === "ping") return { ok: true, request };

  if (!request.externalId) {
    return {
      ok: false,
      code: "missing_param",
      message: "The externalId field is required (it is the id of this service in your billing panel).",
    };
  }

  if (request.action === "create") {
    if (!request.clientEmail) {
      return { ok: false, code: "missing_param", message: "clientEmail is required to create a service." };
    }
    if (!looksLikeEmail(request.clientEmail)) {
      return { ok: false, code: "missing_param", message: "clientEmail is not a valid address." };
    }
    if (!request.stationName) {
      request.stationName = request.domain || request.clientName || "Radio Station";
    }
  }

  return { ok: true, request };
}

/* -------------------------------------------------------------- responses */

export type ServiceSnapshot = {
  id: string;
  panel: string;
  externalId: string;
  status: string;
  package: string;
  label: string;
  /** `userId` is null for a terminated service whose account was removed. */
  client: { email: string; userId: string | null };
  station: {
    id: string;
    name: string;
    slug: string | null;
    engine: string;
    kind: string;
    status: string;
    maxListeners: number;
    bitrate: number;
    port: number;
    mount: string;
    running: boolean;
    url: string;
    streamUrl: string;
    source: { host: string; port: number; mount: string; password: string };
    embedUrl: string;
  };
  createdAt: string | null;
  suspendedAt: string | null;
  terminatedAt: string | null;
};

/** Is this service live from a billing point of view? */
export function serviceIsActive(status: string): boolean {
  return status === "active";
}

/** The status a billing panel should display, mapped from the panel's own. */
export function billingStatus(status: string): "active" | "suspended" | "terminated" {
  if (status === "terminated") return "terminated";
  if (status === "suspended") return "suspended";
  return "active";
}

/* ------------------------------------------------------------- Upmind map */

/**
 * Upmind's built-in “Generic API” provisioning provider (no code to install)
 * POSTs JSON to `<base_url>/<function>` and expects
 * `{ success, message, data }`. These two tables are that bridge: the function
 * names it calls, and the shape its `ServiceInfo` data class reads.
 */
export const UPMIND_FUNCTIONS = [
  "create",
  "getInfo",
  "suspend",
  "unsuspend",
  "terminate",
  "changePackage",
  "customFunction",
] as const;

export type UpmindFunction = (typeof UPMIND_FUNCTIONS)[number];

export function upmindFunctionToAction(fn: string): ProvisioningAction | null {
  switch (fn) {
    case "create":
      return "create";
    case "getInfo":
      return "info";
    case "suspend":
      return "suspend";
    case "unsuspend":
      return "unsuspend";
    case "terminate":
      return "terminate";
    case "changePackage":
      return "change";
    default:
      return null;
  }
}

/** Upmind's provider posts its own field names; translate one into our body. */
export function upmindBodyToRequest(
  fn: UpmindFunction,
  body: Record<string, unknown>
): Record<string, unknown> {
  const extra =
    body.extra && typeof body.extra === "object" && !Array.isArray(body.extra)
      ? (body.extra as Record<string, unknown>)
      : {};
  const action = upmindFunctionToAction(fn) ?? "ping";
  const mapped: Record<string, unknown> = {
    ...extra,
    action,
    panel: "upmind",
    // Upmind identifies an existing service by the `service_id` we returned
    // from create; `service_identifier` is the customer-facing label/domain.
    externalId: body.service_id ?? body.serviceId ?? extra.externalId ?? extra.external_id,
    domain: body.service_identifier ?? extra.domain ?? "",
    stationName: extra.stationName ?? extra.station_name ?? "",
    clientEmail: body.customer_email ?? extra.clientEmail ?? extra.client_email ?? "",
    clientName:
      [body.customer_first_name, body.customer_last_name].filter(Boolean).join(" ").trim() ||
      extra.clientName ||
      "",
    password: body.password ?? extra.password ?? "",
  };
  if (fn === "create") {
    // `package_identifier` is the plan the customer bought; on a change it is
    // the plan being switched to.
    mapped.package = body.package_identifier ?? extra.package ?? "";
  } else if (fn === "changePackage") {
    mapped.package = body.package_identifier ?? body.package ?? extra.package ?? "";
  }
  for (const key of ["maxListeners", "max_listeners", "bitrate", "autodj", "engine", "kind"]) {
    if (typeof extra[key] !== "undefined") mapped[key] = extra[key];
  }
  if (typeof body.maxListeners !== "undefined") mapped.maxListeners = body.maxListeners;
  if (typeof body.bitrate !== "undefined") mapped.bitrate = body.bitrate;
  return mapped;
}

export type UpmindEnvelope = {
  success: boolean;
  message: string;
  data: Record<string, unknown>;
};

/** The `ServiceInfo` fields Upmind reads, from our own service snapshot. */
export function upmindServiceData(service: ServiceSnapshot): Record<string, unknown> {
  return {
    service_id: service.externalId,
    service_identifier: service.station.slug || service.station.name,
    service_status: billingStatus(service.status),
    extra: {
      panel_url: service.station.url,
      station_id: service.station.id,
      station_name: service.station.name,
      stream_url: service.station.streamUrl,
      embed_url: service.station.embedUrl,
      engine: service.station.engine,
      max_listeners: service.station.maxListeners,
      bitrate: service.station.bitrate,
      running: service.station.running,
      package: service.package,
      username: service.client.email,
    },
  };
}

/** Wrap a native result (or error) in the envelope the Upmind provider wants. */
export function upmindEnvelope(
  result:
    | { ok: true; service?: ServiceSnapshot; extra?: Record<string, unknown>; message?: string }
    | { ok: false; code: ProvisioningErrorCode; error: string }
): UpmindEnvelope {
  if (!result.ok) return { success: false, message: result.error, data: {} };
  const data = result.service ? upmindServiceData(result.service) : {};
  return {
    success: true,
    message: result.message ?? "OK",
    data: { ...data, ...(result.extra ?? {}) },
  };
}

/* ------------------------------------------------------------------- keys */

/**
 * Compare a presented provisioning key with the configured one without
 * leaking, through timing, how much of a guess was right. Node's
 * `timingSafeEqual` needs equal-length buffers, so unequal lengths are
 * handled first — a length difference is not a secret worth protecting.
 */
export function tokensMatch(presented: unknown, expected: unknown): boolean {
  const a = typeof presented === "string" ? presented : "";
  const b = typeof expected === "string" ? expected : "";
  // Empty on either side is never a match, and a length difference is not a
  // secret worth protecting — only the comparison of equal-length keys is.
  if (!a || !b || a.length !== b.length) return false;
  // Constant-time over the whole key: never return early on a wrong character,
  // so a caller cannot learn the key one byte at a time from response timing.
  // (Plain JS rather than node:crypto keeps this module importable by the
  // admin UI as well as by the server.)
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * A fresh provisioning key: `lsi_prov_<32 hex>`. Prefixed so a leaked key is
 * recognisable in a log and can be searched for.
 */
export function newProvisioningKey(randomHex: string): string {
  return `lsi_prov_${randomHex}`;
}

export const PROVISIONING_KEY_PREFIX = "lsi_prov_";

/** Shape check for a key an operator pastes into the admin form. */
export function provisioningKeyHint(value: string): string | null {
  const key = value.trim();
  if (!key) return null;
  if (!key.startsWith(PROVISIONING_KEY_PREFIX)) {
    return `Provisioning keys start with ${PROVISIONING_KEY_PREFIX} — that value will still be accepted, but check it was copied whole.`;
  }
  return null;
}
