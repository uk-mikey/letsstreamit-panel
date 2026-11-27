#!/usr/bin/env tsx
/**
 * Checks for the provisioning contract (`src/lib/provisioning-shared.ts`) — the
 * shape every billing-platform module in `billing/` depends on.
 *
 *   npx tsx scripts/verify-provisioning.ts
 *
 * Six panels talk to one API: WHMCS, Blesta, HostBill, Upmind, ClientExec and
 * FOSSBilling. When the contract drifts, the symptom appears in somebody else's
 * billing system — a create that makes a second station, a plan that silently
 * becomes the default, a suspend that leaves the stream on air — so the rules
 * that decide those things are checked here rather than discovered in
 * production.
 *
 * The first half is pure: no database, no network, no engine. The second half
 * runs the real lifecycle against a running panel (POST /api/provisioning) —
 * the interface a billing platform actually uses — and checks the database rows
 * it leaves behind, because two of this feature's promises are only visible
 * there: a repeated `create` must not make a second station, and a terminated
 * service must stay on the panel (with its audit record) instead of vanishing.
 *
 *   npx tsx scripts/verify-provisioning.ts          # pure checks + live checks
 *   npx tsx scripts/verify-provisioning.ts --pure   # pure checks only
 *
 * The live half needs the panel on PANEL_URL (default http://127.0.0.1:3000).
 * With no provisioning key configured it mints one, uses it, and removes it
 * again — which is the same path the admin screen takes, and the feature is
 * designed so a key saved here works on the very next request.
 */

import {
  ACTION_SUMMARY,
  ACTIONS_WITHOUT_SERVICE,
  DEFAULT_PACKAGE_CODE,
  DEFAULT_PACKAGES,
  LISTENER_BOUNDS,
  BITRATE_BOUNDS,
  PANEL_MODULES,
  PROVISIONING_ACTIONS,
  PROVISIONING_ERRORS,
  PROVISIONING_KEY_PREFIX,
  PROVISIONING_PANELS,
  billingStatus,
  clampBitrate,
  clampListeners,
  errorCode,
  looksLikeEmail,
  newProvisioningKey,
  normalizePanel,
  packageCode,
  parsePackages,
  parseProvisioningRequest,
  planFor,
  provisioningKeyHint,
  resolvePackage,
  serializePackages,
  serviceIsActive,
  tokensMatch,
  upmindBodyToRequest,
  upmindEnvelope,
  upmindFunctionToAction,
  upmindServiceData,
  UPMIND_FUNCTIONS,
  type ServiceSnapshot,
} from "../src/lib/provisioning-shared";

let failures = 0;
let checks = 0;

function check(label: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

function section(name: string): void {
  console.log(`\n${name}`);
}

/* ------------------------------------------------------------- the panels */

section("Panels · the six billing platforms and the escape hatch");

check("all six platforms are known", PROVISIONING_PANELS.length === 7, PROVISIONING_PANELS);
for (const panel of ["whmcs", "blesta", "hostbill", "upmind", "clientexec", "fossbilling"]) {
  check(`"${panel}" is a panel`, (PROVISIONING_PANELS as readonly string[]).includes(panel));
}
check("an unknown panel becomes other", normalizePanel("mystery") === "other");
check("panel matching is case-insensitive", normalizePanel("  WHMCS ") === "whmcs");
check("a non-string panel becomes other", normalizePanel({}) === "other" && normalizePanel(null) === "other");

check(
  "every sellable panel has a module documented",
  ["whmcs", "blesta", "hostbill", "upmind", "clientexec", "fossbilling"].every((p) =>
    PANEL_MODULES.some((m) => m.panel === p)
  ),
  PANEL_MODULES.map((m) => m.panel)
);
check(
  "every module says where it lives in the source tree",
  PANEL_MODULES.every((m) => m.path.startsWith("billing/"))
);
check(
  "Upmind is honest that there is no code to upload",
  (PANEL_MODULES.find((m) => m.panel === "upmind")?.language || "").includes("Generic API")
);

/* ------------------------------------------------------------ the actions */

section("Actions · the vocabulary a module can rely on");

check("ping is the first action (a preflight an operator can run)", PROVISIONING_ACTIONS[0] === "ping");
for (const action of ["create", "info", "suspend", "unsuspend", "terminate", "change", "usage", "sso"]) {
  check(`"${action}" is an action`, (PROVISIONING_ACTIONS as readonly string[]).includes(action));
}
check(
  "every action is described for the admin UI",
  PROVISIONING_ACTIONS.every((a) => (ACTION_SUMMARY[a] || "").length > 10)
);
check(
  "only ping and create work without an existing service",
  ACTIONS_WITHOUT_SERVICE.length === 2 &&
    ACTIONS_WITHOUT_SERVICE.includes("ping") &&
    ACTIONS_WITHOUT_SERVICE.includes("create")
);

/* ------------------------------------------------------------- the errors */

section("Errors · each refusal has a status a module can act on");

const errorCodes = Object.keys(PROVISIONING_ERRORS);
check("the vocabulary is not empty", errorCodes.length >= 10, errorCodes.length);
check(
  "every code carries a real HTTP status",
  Object.values(PROVISIONING_ERRORS).every((e) => e.status >= 400 && e.status <= 599),
  PROVISIONING_ERRORS
);
check(
  "every code explains itself in a sentence",
  Object.values(PROVISIONING_ERRORS).every((e) => e.message.length > 20)
);
check(
  "an unauthenticated caller is 401, a paused panel is 403",
  PROVISIONING_ERRORS.unauthorized.status === 401 && PROVISIONING_ERRORS.disabled.status === 403
);
check(
  "an unmigrated panel is 503 (retryable), not 500",
  PROVISIONING_ERRORS.not_configured.status === 503 && PROVISIONING_ERRORS.internal.status === 500
);
const unauthorized = errorCode("unauthorized");
check(
  "errorCode returns the status alongside the body",
  unauthorized.ok === false && unauthorized.status === 401 && unauthorized.code === "unauthorized"
);
check(
  "a custom message replaces the default one",
  errorCode("bad_request", "Name is required.").error === "Name is required."
);

/* ------------------------------------------------------------- the plans */

section("Plans · the catalogue is clamped, never trusted");

check("the shipped catalogue is not empty", DEFAULT_PACKAGES.length >= 3);
check("the default plan exists in the catalogue", DEFAULT_PACKAGES.some((p) => p.code === DEFAULT_PACKAGE_CODE));
check("plan codes are unique", new Set(DEFAULT_PACKAGES.map((p) => p.code)).size === DEFAULT_PACKAGES.length);
check(
  "every shipped plan is inside the panel's own limits",
  DEFAULT_PACKAGES.every(
    (p) =>
      p.maxListeners >= LISTENER_BOUNDS.min &&
      p.maxListeners <= LISTENER_BOUNDS.max &&
      p.bitrate >= BITRATE_BOUNDS.min &&
      p.bitrate <= BITRATE_BOUNDS.max
  )
);

check("a blank setting falls back to the defaults", parsePackages("") === DEFAULT_PACKAGES);
check("unreadable JSON falls back to the defaults", parsePackages("{not json") === DEFAULT_PACKAGES);
check("a non-array falls back to the defaults", parsePackages({ code: "pro" }) === DEFAULT_PACKAGES);
check("an empty list falls back to the defaults", parsePackages([]) === DEFAULT_PACKAGES);

const edited = parsePackages([{ code: " Pro ", name: "", maxListeners: 99999, bitrate: 4, autodj: false }]);
check("a plan code is trimmed and lowercased", edited[0].code === "pro", edited[0]);
check("a missing name falls back to the code", edited[0].name === "pro");
check(
  "listeners are clamped to what the panel accepts",
  edited[0].maxListeners === LISTENER_BOUNDS.max,
  edited[0]
);
check("bitrate is clamped to what the encoder accepts", edited[0].bitrate === BITRATE_BOUNDS.min, edited[0]);
check("autodj:false is respected, not treated as absent", edited[0].autodj === false);

const dupes = parsePackages([
  { code: "pro", name: "First", maxListeners: 10 },
  { code: "pro", name: "Second", maxListeners: 20 },
]);
check("a duplicated code keeps the first definition", dupes.length === 1 && dupes[0].name === "First", dupes);

const garbage = parsePackages([null, "pro", { name: "no code" }, { code: "solo", maxListeners: "abc" }]);
check("entries without a code are dropped", garbage.length === 1, garbage);
check("an unparsable number falls back to the shipped plan", garbage[0].maxListeners === 100, garbage[0]);

check(
  "saving round-trips through the stored setting",
  parsePackages(serializePackages([{ code: "x", maxListeners: 5 }]))[0].code === "x"
);

check("an empty code resolves to the default plan", resolvePackage("", DEFAULT_PACKAGES)?.code === DEFAULT_PACKAGE_CODE);
check("a plan is found case-insensitively", resolvePackage("PRO", DEFAULT_PACKAGES)?.code === "pro");
check("an unknown plan resolves to null", resolvePackage("gold", DEFAULT_PACKAGES) === null);
check("packageCode trims and lowercases", packageCode("  Growth ") === "growth");
check("packageCode ignores non-strings", packageCode(42) === "");

const unknownPlan = planFor({ package: "gold", catalogue: DEFAULT_PACKAGES });
check("an unsold plan still provisions, on the default plan", unknownPlan.plan.code === DEFAULT_PACKAGE_CODE);
check("and says which plan was asked for", unknownPlan.unknown === "gold");

const overridden = planFor({
  package: "pro",
  maxListeners: 99999,
  bitrate: 1,
  autodj: false,
  catalogue: DEFAULT_PACKAGES,
});
check("a plan's listeners are an order override point", overridden.plan.maxListeners === LISTENER_BOUNDS.max);
check("a plan's bitrate is too", overridden.plan.bitrate === BITRATE_BOUNDS.min);
check("an explicit autodj:false wins over the plan", overridden.plan.autodj === false);

const noPackage = planFor({ catalogue: DEFAULT_PACKAGES });
check("no plan named means the default plan", noPackage.plan.code === DEFAULT_PACKAGE_CODE);

const emptyCatalogue = planFor({ package: "pro", catalogue: [] });
check(
  "an empty catalogue still yields a usable plan",
  emptyCatalogue.plan.maxListeners >= LISTENER_BOUNDS.min && emptyCatalogue.plan.bitrate >= BITRATE_BOUNDS.min,
  emptyCatalogue.plan
);

check("clampListeners replaces nonsense with the fallback", clampListeners(0, 250) === 250 && clampListeners("x", 250) === 250);
check("clampListeners caps at the panel maximum", clampListeners(50000, 100) === LISTENER_BOUNDS.max);
check("clampBitrate replaces nonsense with the fallback", clampBitrate(-8, 128) === 128);
check("clampBitrate caps at 320", clampBitrate(999, 128) === BITRATE_BOUNDS.max);

/* ----------------------------------------------------------- the requests */

section("Requests · every field is normalised once, here");

const notObject = parseProvisioningRequest("create");
check("a non-object body is refused", !notObject.ok && notObject.code === "missing_param", notObject);

const noAction = parseProvisioningRequest({});
check("an action is required", !noAction.ok && noAction.code === "missing_param");

const badAction = parseProvisioningRequest({ action: "delete-everything" });
check("an unknown action is refused by name", !badAction.ok && badAction.code === "invalid_action");

const ping = parseProvisioningRequest({ action: "PING" });
check("ping works with nothing else", ping.ok && ping.request.action === "ping", ping);
check("an action is lowercased", ping.ok && ping.request.panel === "other");

const noId = parseProvisioningRequest({ action: "info" });
check("an existing-service action needs an external id", !noId.ok && noId.code === "missing_param");
check(
  "and the message says which field",
  !noId.ok && (noId.message || "").includes("externalId"),
  !noId.ok ? noId.message : null
);

const aliasId = parseProvisioningRequest({ action: "info", serviceId: " 42 " });
check("serviceId is accepted as an alias for externalId", aliasId.ok && aliasId.request.externalId === "42");

const noEmail = parseProvisioningRequest({ action: "create", externalId: "1" });
check("create needs a client email", !noEmail.ok && noEmail.code === "missing_param");

const badEmail = parseProvisioningRequest({ action: "create", externalId: "1", clientEmail: "nope" });
check("a malformed email is refused", !badEmail.ok && (badEmail.message || "").includes("valid address"));

const created = parseProvisioningRequest({
  action: "create",
  panel: "WHMCS",
  externalId: "  1487  ",
  clientEmail: "  Listener@Example.COM ",
  clientName: "  Kim  ",
  password: "hunter2",
  package: " Pro ",
  domain: "radio.example.com",
  maxListeners: "500",
  bitrate: 999,
  autodj: false,
  deleteClientAccount: true,
  limit: 5000,
});
check("a full create parses", created.ok, created);
if (created.ok) {
  const r = created.request;
  check("the panel is normalised", r.panel === "whmcs");
  check("the external id is trimmed", r.externalId === "1487");
  check("the email is trimmed and lowercased", r.clientEmail === "listener@example.com");
  check("the client name is trimmed", r.clientName === "Kim");
  check("the plan code is normalised", r.package === "pro");
  check("numeric strings are accepted", r.maxListeners === 500);
  check("bitrate is clamped", r.bitrate === BITRATE_BOUNDS.max);
  check("autodj:false survives", r.autodj === false);
  check("deleteClientAccount is opt-in", r.deleteClientAccount === true);
  check("the list limit is clamped", r.limit === 200);
  check("an unspecified engine is icecast", r.engine === "icecast");
  check("an unspecified kind is audio", r.kind === "audio");
  check("the station name falls back to the domain", r.stationName === "radio.example.com");
}

const noName = parseProvisioningRequest({ action: "create", externalId: "9", clientEmail: "a@b.co", clientName: "Kim" });
check("with no name and no domain the client's name is used", noName.ok && noName.request.stationName === "Kim");

const bareName = parseProvisioningRequest({ action: "create", externalId: "9", clientEmail: "a@b.co" });
check(
  "with nothing to go on a station still gets a sensible name",
  bareName.ok && bareName.request.stationName === "Radio Station"
);

const named = parseProvisioningRequest({
  action: "create",
  externalId: "9",
  clientEmail: "a@b.co",
  domain: "radio.example.com",
  stationName: "Kiosk FM",
});
check("an explicit station name wins", named.ok && named.request.stationName === "Kiosk FM");

const domainOnly = parseProvisioningRequest({
  action: "create",
  externalId: "9",
  clientEmail: "a@b.co",
  label: "Kiosk FM",
});
check("label is accepted as a station name", domainOnly.ok && domainOnly.request.stationName === "Kiosk FM");

const video = parseProvisioningRequest({
  action: "create",
  externalId: "9",
  clientEmail: "a@b.co",
  kind: "video",
  engine: "shoutcast",
});
check("kind video is accepted", video.ok && video.request.kind === "video");
check("engine shoutcast is accepted", video.ok && video.request.engine === "shoutcast");

const weirdKind = parseProvisioningRequest({ action: "create", externalId: "9", clientEmail: "a@b.co", kind: "hologram" });
check("an unknown kind falls back to audio", weirdKind.ok && weirdKind.request.kind === "audio");

const longPassword = parseProvisioningRequest({
  action: "create",
  externalId: "9",
  clientEmail: "a@b.co",
  password: "x".repeat(500),
});
check("a password is capped", longPassword.ok && longPassword.request.password.length === 200);

const noLimit = parseProvisioningRequest({ action: "info", externalId: "1" });
check("the default list limit is 25", noLimit.ok && noLimit.request.limit === 25);
check(
  "deleteClientAccount is not inferred from a truthy string",
  parseProvisioningRequest({ action: "terminate", externalId: "1", deleteClientAccount: "yes" }).ok === true &&
    parseProvisioningRequest({ action: "terminate", externalId: "1", deleteClientAccount: "yes" }).ok &&
    (parseProvisioningRequest({ action: "terminate", externalId: "1", deleteClientAccount: "yes" }) as { request: { deleteClientAccount: boolean } }).request.deleteClientAccount === false
);

check("a normal address is accepted", looksLikeEmail("ops@example.com"));
check("an address without a dot is refused", !looksLikeEmail("ops@localhost"));
check("an address without an @ is refused", !looksLikeEmail("example.com"));
check("spaces are refused", !looksLikeEmail("a b@example.com"));

/* --------------------------------------------------------------- the key */

section("Key · timing-safe, prefixed, recognisable");

check("two identical keys match", tokensMatch("lsi_prov_abc", "lsi_prov_abc"));
check("a different key does not", !tokensMatch("lsi_prov_abc", "lsi_prov_abd"));
check("an empty presented key never matches", !tokensMatch("", "lsi_prov_abc"));
check("an empty configured key never matches", !tokensMatch("lsi_prov_abc", ""));
check("a prefix of the key does not match", !tokensMatch("lsi_prov_ab", "lsi_prov_abc"));
check("an extension of the key does not match", !tokensMatch("lsi_prov_abcd", "lsi_prov_abc"));
check("case matters", !tokensMatch("LSI_PROV_ABC", "lsi_prov_abc"));
check("non-strings never match", !tokensMatch(null, "lsi_prov_abc") && !tokensMatch(undefined, "lsi_prov_abc"));

const key = newProvisioningKey("a".repeat(32));
check("a generated key carries the prefix", key.startsWith(PROVISIONING_KEY_PREFIX), key);
check("the key body is the random hex we gave it", key === `${PROVISIONING_KEY_PREFIX}${"a".repeat(32)}`);
check("a well-formed key gets no hint", provisioningKeyHint(key) === null);
check("a key from another panel gets a hint", (provisioningKeyHint("some-other-key") || "").includes(PROVISIONING_KEY_PREFIX));
check("a blank key gets no hint", provisioningKeyHint("   ") === null);

/* ------------------------------------------------------------- the upmind */

section("Upmind · the generic provider's function names and envelope");

check("the provider's functions are known", UPMIND_FUNCTIONS.length === 7);
check("create maps to create", upmindFunctionToAction("create") === "create");
check("getInfo maps to info (not to its own action)", upmindFunctionToAction("getInfo") === "info");
check("changePackage maps to change", upmindFunctionToAction("changePackage") === "change");
check("customFunction is not a provisioning action", upmindFunctionToAction("customFunction") === null);
check("an unknown function is not an action", upmindFunctionToAction("nonsense") === null);

const upmindCreate = upmindBodyToRequest("create", {
  customer_email: "kim@example.com",
  customer_first_name: "Kim",
  customer_last_name: "Jones",
  package_identifier: "pro",
  service_identifier: "kiosk-fm",
  service_id: "svc-1",
  extra: { autodj: false, maxListeners: 750 },
});
check("the panel is tagged upmind", upmindCreate.panel === "upmind");
check("the action is the native one", upmindCreate.action === "create");
check("the customer email comes through", upmindCreate.clientEmail === "kim@example.com");
check("the customer name is joined", upmindCreate.clientName === "Kim Jones");
check("the plan comes through", upmindCreate.package === "pro");
check("the service identifier becomes the domain/label", upmindCreate.domain === "kiosk-fm");
check(
  "extra wins over the top level, so a Blueprint can override",
  upmindCreate.maxListeners === 750 && upmindCreate.autodj === false,
  upmindCreate
);

const upmindInfo = upmindBodyToRequest("getInfo", { service_id: "svc-1" });
check("an existing service is addressed by service_id", upmindInfo.externalId === "svc-1");
check("getInfo maps to the info action", upmindInfo.action === "info");

const upmindChange = upmindBodyToRequest("changePackage", {
  service_id: "svc-1",
  package_identifier: "broadcast",
});
check("a package change carries the new plan", upmindChange.package === "broadcast");
check("a package change is the change action", upmindChange.action === "change");

const upmindParsed = parseProvisioningRequest(upmindCreate);
check("an Upmind create body parses as-is", upmindParsed.ok, upmindParsed);
check(
  "and lands on the upmind panel tag",
  upmindParsed.ok && upmindParsed.request.panel === "upmind"
);

const snapshot: ServiceSnapshot = {
  id: "svc-row-1",
  panel: "whmcs",
  externalId: "1487",
  status: "active",
  package: "pro",
  label: "Kiosk FM",
  client: { email: "kim@example.com", userId: "u1" },
  station: {
    id: "st1",
    name: "Kiosk FM",
    slug: "kiosk-fm",
    engine: "icecast",
    kind: "audio",
    status: "running",
    maxListeners: 500,
    bitrate: 192,
    port: 8001,
    mount: "/stream",
    running: true,
    url: "https://panel.example.com/s/kiosk-fm",
    streamUrl: "https://panel.example.com/api/stations/st1/stream",
    embedUrl: "https://panel.example.com/embed/st1",
    source: { host: "panel.example.com", port: 8001, mount: "/stream", password: "secret" },
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  suspendedAt: null,
  terminatedAt: null,
};

const data = upmindServiceData(snapshot);
check("Upmind's service_id is our external id", data.service_id === "1487");
check("service_identifier prefers the slug", data.service_identifier === "kiosk-fm");
check("service_status is Upmind's vocabulary", data.service_status === "active");
const extra = data.extra as Record<string, unknown>;
check("the stream url is in extra so a client area can show it", typeof extra.stream_url === "string");
check("the plan is in extra", extra.package === "pro");

const okEnvelope = upmindEnvelope({ ok: true, service: snapshot, message: "Created" });
check("a success envelope is flagged success", okEnvelope.success === true);
check("with Upmind's message", okEnvelope.message === "Created");
check("and the service in data", okEnvelope.data.service_id === "1487");

const failEnvelope = upmindEnvelope(errorCode("unauthorized"));
check("a refusal is success:false", failEnvelope.success === false);
check("with the human message, not a stack trace", failEnvelope.message.includes("provisioning key"));
check("and empty data", Object.keys(failEnvelope.data).length === 0);

const usageEnvelope = upmindEnvelope({
  ok: true,
  service: snapshot,
  extra: { usage: { diskMb: 12.5 } },
});
check(
  "usage can ride along in data for metering",
  (usageEnvelope.data.usage as { diskMb: number }).diskMb === 12.5
);

section("Statuses · panel state mapped to billing state");

check("an active service is active", serviceIsActive("active") && billingStatus("active") === "active");
check("a suspended service is suspended", !serviceIsActive("suspended") && billingStatus("suspended") === "suspended");
check("a terminated service is terminated", billingStatus("terminated") === "terminated");
check("an unexpected status reads as active rather than vanishing", billingStatus("weird") === "active");

const suspendedSnapshot: ServiceSnapshot = { ...snapshot, status: "suspended" };
check(
  "a suspended snapshot reports suspended to Upmind",
  upmindServiceData(suspendedSnapshot).service_status === "suspended"
);
check(
  "a terminated snapshot reports terminated to Upmind",
  upmindServiceData({ ...snapshot, status: "terminated" }).service_status === "terminated"
);

/* ------------------------------------------------------------------- live */

const BASE = process.env.PANEL_URL || "http://127.0.0.1:3000";

/**
 * The lifecycle, and the two rows a bug can hide in.
 *
 * A regression this checks for specifically: `terminate` with
 * `deleteClientAccount` used to cascade the service mapping away with the
 * account, which both lost the cancellation and made the terminate audit event
 * un-writable (its `service_id` referenced the row the cascade had just
 * deleted). Every HTTP response was still a 200, so only the database showed it.
 */
async function liveChecks(): Promise<void> {
  const { getPool } = await import("../src/lib/db");
  const settings = await import("../src/lib/settings");
  const provisioning = await import("../src/lib/provisioning");
  const pool = getPool();

  // Use the panel's own key when there is one; never leave a key behind that
  // was not there before, and never turn the feature on permanently.
  const envKey = (process.env.PROVISIONING_API_KEY || "").trim();
  const storedBefore = (await settings.getSetting(provisioning.PROVISIONING_SETTING_KEY)).trim();
  const before = await provisioning.provisioningConfig();
  let key = envKey || storedBefore;
  let mintedKey = false;
  if (!key) {
    key = provisioning.generateProvisioningKey();
    await settings.setSetting(provisioning.PROVISIONING_SETTING_KEY, key);
    mintedKey = true;
  }
  let reEnabled = false;
  if (!before.enabled) {
    await provisioning.setProvisioningEnabled(true);
    reEnabled = true;
  }

  const externalId = `verify-${Date.now().toString(36)}`;
  const email = `verify-provisioning-${externalId}@example.invalid`;

  const post = async (body: Record<string, unknown>, useKey = true) =>
    fetch(`${BASE}/api/provisioning`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(useKey ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });

  try {
    section("Live · the key is the only door");
    const ping = await post({ action: "ping" });
    const pingBody = (await ping.json()) as { ok?: boolean; packages?: unknown[] };
    check("the key is accepted", ping.status === 200 && pingBody.ok === true, ping.status);
    check("and the plans the panels sell come back with it", (pingBody.packages ?? []).length > 0);

    const noKey = await post({ action: "ping" }, false);
    const noKeyBody = (await noKey.json()) as { code?: string };
    check("no key is refused", noKey.status === 401 && noKeyBody.code === "unauthorized", noKey.status);
    const wrongKey = await fetch(`${BASE}/api/provisioning`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer lsi_prov_not-the-key" },
      body: JSON.stringify({ action: "ping" }),
      signal: AbortSignal.timeout(20_000),
    });
    check("a wrong key is refused the same way", wrongKey.status === 401);

    section("Live · create is idempotent");
    const created = await post({
      action: "create",
      panel: "other",
      externalId,
      clientEmail: email,
      clientName: "Verify Run",
      stationName: "Verify FM",
      package: "growth",
    });
    const createdBody = (await created.json()) as {
      ok?: boolean;
      service?: { id: string; status: string; station: { id: string }; client: { userId: string | null } };
    };
    check("create answers with an active service", created.status === 200 && createdBody.service?.status === "active", createdBody);
    const stationId = createdBody.service?.station.id ?? "";
    check("and the station has an id to point a customer at", !!stationId);

    const again = await post({
      action: "create",
      panel: "other",
      externalId,
      clientEmail: email,
      stationName: "Verify FM",
      package: "growth",
    });
    const againBody = (await again.json()) as { ok?: boolean; service?: { id: string } };
    check("a repeated create returns the same service", againBody.service?.id === createdBody.service?.id, againBody.service?.id);
    const counted = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM provisioned_services WHERE panel = 'other' AND external_id = $1",
      [externalId]
    );
    check("and leaves exactly one mapping row", counted.rows[0]?.n === 1, counted.rows[0]);
    const stationsMade = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM stations WHERE id = $1",
      [stationId]
    );
    check("and exactly one station", stationsMade.rows[0]?.n === 1, stationsMade.rows[0]);

    section("Live · suspension is a lock");
    const suspended = await post({ action: "suspend", panel: "other", externalId });
    const suspendedBody = (await suspended.json()) as { service?: { status: string } };
    check("suspend marks the service suspended", suspendedBody.service?.status === "suspended", suspendedBody.service?.status);
    const info = await post({ action: "info", panel: "other", externalId });
    const infoBody = (await info.json()) as { service?: { status: string } };
    check("and info reports it that way", infoBody.service?.status === "suspended");

    section("Live · terminate keeps the record");
    const terminated = await post({
      action: "terminate",
      panel: "other",
      externalId,
      deleteClientAccount: true,
    });
    const termBody = (await terminated.json()) as {
      ok?: boolean;
      service?: { status: string; client: { userId: string | null } };
    };
    check("terminate is accepted", terminated.status === 200 && termBody.ok === true, terminated.status);
    check("the service reads terminated", termBody.service?.status === "terminated", termBody.service?.status);
    check(
      "and the account it removed is no longer attached",
      termBody.service?.client.userId === null,
      termBody.service?.client
    );

    const survive = await pool.query<{ status: string; user_id: string | null }>(
      "SELECT status, user_id FROM provisioned_services WHERE panel = 'other' AND external_id = $1",
      [externalId]
    );
    check(
      "the mapping row survives the account deletion",
      survive.rows.length === 1 && survive.rows[0].status === "terminated",
      survive.rows[0]
    );
    const events = await pool.query<{ action: string; ok: boolean; message: string }>(
      "SELECT action, ok, message FROM provisioning_events WHERE external_id = $1 AND action = 'terminate'",
      [externalId]
    );
    check(
      "the terminate is in the audit trail",
      events.rows.length === 1 && events.rows[0].ok === true,
      events.rows[0]
    );
    const stationGone = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM stations WHERE id = $1",
      [stationId]
    );
    check("and the station itself is gone", stationGone.rows[0]?.n === 0);

    const afterTerm = await post({ action: "info", panel: "other", externalId });
    const afterBody = (await afterTerm.json()) as { ok?: boolean; message?: string; service?: { status: string } };
    check(
      "a terminated service is still described, not reported missing",
      afterTerm.status === 200 && afterBody.service?.status === "terminated",
      afterBody
    );
    const refused = await post({ action: "usage", panel: "other", externalId });
    const refusedBody = (await refused.json()) as { code?: string };
    check("while an action that needs a live service is refused", refused.status === 409 && refusedBody.code === "terminated", refused.status);
    const twice = await post({ action: "terminate", panel: "other", externalId });
    const twiceBody = (await twice.json()) as { ok?: boolean; message?: string };
    check("a retried terminate is not an error", twice.status === 200 && twiceBody.ok === true, twiceBody.message);
  } finally {
    // Leave the panel exactly as it was found: no test service, no test events,
    // no test account, and no key — a minted one goes back to empty, which is
    // the shipped default. (Rows holding defaults are how settings seed
    // themselves on first read; getSetting does that by design.)
    await pool.query("DELETE FROM provisioning_events WHERE external_id = $1", [externalId]).catch(() => {});
    await pool.query("DELETE FROM provisioned_services WHERE panel = 'other' AND external_id = $1", [externalId]).catch(() => {});
    await pool.query("DELETE FROM users WHERE email = $1", [email]).catch(() => {});
    if (mintedKey) await provisioning.clearProvisioningKey().catch(() => {});
    if (reEnabled) await provisioning.setProvisioningEnabled(false).catch(() => {});
    await pool.end().catch(() => {});
  }
}

/* ------------------------------------------------------------------ done */

async function main(): Promise<void> {
  console.log("provisioning contract checks\n");

  // The pure half is everything above this line and needs nothing at all; the
  // live half is opted out of with --pure, exactly like scripts/verify-migrate.ts.
  if (!process.argv.includes("--pure")) {
    const alive = await fetch(`${BASE}/api/provisioning`, { signal: AbortSignal.timeout(5000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (!alive) {
      console.error(
        `\nThe panel is not answering on ${BASE} — start it, or run this script with --pure for the contract alone.`
      );
      process.exit(1);
    }
    try {
      await liveChecks();
    } catch (err) {
      failures += 1;
      console.error("\nLIVE CHECKS THREW:", err);
    }
  }

  console.log(
    `\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`
  );
  process.exit(failures === 0 ? 0 : 1);
}

void main();
