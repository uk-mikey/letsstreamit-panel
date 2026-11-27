import { createSign, sign as cryptoSign } from "node:crypto";
import http2 from "node:http2";
import { integrationValue } from "./integration-env";

/**
 * Talking to APNs and Firebase Cloud Messaging directly.
 *
 * The panel sends the listener app's push itself. There is no notification
 * service in the middle: a device token registered through `/api/v1/push/devices`
 * is handed to Apple's or Google's own API by this module, using credentials the
 * operator saved in **Admin → Integrations → Mobile push**. That keeps the whole
 * path on the operator's own server — the send is authenticated by *their* panel
 * API key (`POST /api/v1/push/notifications` with the `push` scope), and delivery
 * is authenticated by their own Apple/Google credentials, with nothing to sign up
 * for beyond the developer account every app already has.
 *
 * Two providers, because those are the two things a mobile app can be built on:
 *
 *   * **FCM** (Firebase Cloud Messaging, HTTP v1) — one JSON service account, and
 *     it serves Android and iOS apps that use Firebase.
 *   * **APNs** (Apple Push Notification service, HTTP/2) — an APNs key (.p8) plus
 *     its key id, team id and the app's bundle id, for an app that talks to Apple
 *     directly.
 *
 * A device declares which one it is (or `auto`, which decides from the platform),
 * because the same phone presents a completely different token to each service
 * and guessing wrong means a notification that silently goes nowhere.
 *
 * **Everything here is testable without a phone.** The request builders, the
 * payloads, the token-error classification and both JWT signings are pure
 * functions, and each sender takes its transport as an argument
 * (`fetchImpl` / `transport`) so a test can drive the real request — URL, headers,
 * body — through a stub and check what would have gone on the wire
 * (`scripts/verify-push.ts` does exactly that, verifying the signatures against
 * a freshly generated key pair).
 */

/** The providers the panel can deliver through, in the order it prefers them. */
export const PUSH_PROVIDERS: { id: PushProvider; label: string; hint: string }[] = [
  {
    id: "fcm",
    label: "Firebase Cloud Messaging (FCM)",
    hint: "Android, and iOS apps built on Firebase. Needs one service-account JSON.",
  },
  {
    id: "apns",
    label: "Apple Push Notification service (APNs)",
    hint: "An iOS app talking to Apple directly. Needs the .p8 key, its ids and the bundle id.",
  },
];

export type PushProvider = "fcm" | "apns";

/** What a device may declare: a provider, or "let the panel work it out". */
export type PushProviderChoice = PushProvider | "auto";

/** Where the structured payload rides, for both providers. */
export const PUSH_PAYLOAD_KEY = "payload";

/**
 * The transport recorded on a send: one provider, both (`fcm+apns` for a mixed
 * audience), or `log` when the panel has no credentials and could only record it.
 */
export type PushTransport = PushProvider | "fcm+apns" | "log";

export const FCM_TOKEN_URI = "https://oauth2.googleapis.com/token";
export const FCM_SEND_BASE = "https://fcm.googleapis.com/v1/projects";

/* --------------------------------------------------------------------------- *
 * Credentials
 * ------------------------------------------------------------------------ */

/**
 * The FCM service account, as saved or as seen in the environment.
 *
 * One JSON document (the private key inside it uses `\n` escapes, which is how
 * Google hands it out and how the panel's credentials file stores it).
 */
export function fcmServiceAccountRaw(): string {
  return integrationValue("FCM_SERVICE_ACCOUNT");
}

/** The project id: the explicit setting, else the one inside the JSON. */
export function fcmProjectId(): string {
  const explicit = integrationValue("FCM_PROJECT_ID").trim();
  if (explicit) return explicit;
  const parsed = parseServiceAccount(fcmServiceAccountRaw());
  return parsed.ok ? parsed.value.projectId : "";
}

export type ApnsConfig = {
  keyId: string;
  teamId: string;
  /** The .p8 contents (`\n` escapes already resolved). */
  privateKey: string;
  /** The app's bundle id, from the setting or from the device's own `app`. */
  topic: string;
  environment: "production" | "sandbox";
};

export function apnsConfig(): ApnsConfig {
  const environment = integrationValue("APNS_ENVIRONMENT").trim().toLowerCase() === "sandbox" ? "sandbox" : "production";
  return {
    keyId: integrationValue("APNS_KEY_ID").trim(),
    teamId: integrationValue("APNS_TEAM_ID").trim(),
    privateKey: integrationValue("APNS_PRIVATE_KEY").trim(),
    topic: integrationValue("APNS_TOPIC").trim(),
    environment,
  };
}

/** Which providers have everything they need, in {@link PUSH_PROVIDERS} order. */
export function configuredProviders(): PushProvider[] {
  const ids: PushProvider[] = [];
  if (fcmConfigured()) ids.push("fcm");
  if (apnsConfigured()) ids.push("apns");
  return ids;
}

export function fcmConfigured(): boolean {
  return parseServiceAccount(fcmServiceAccountRaw()).ok;
}

export function apnsConfigured(): boolean {
  const { keyId, teamId, privateKey } = apnsConfig();
  return keyId !== "" && teamId !== "" && privateKey !== "";
}

/**
 * An optional pin: `PUSH_PROVIDER=fcm|apns` sends everything through that one
 * service. `auto` (the default) uses every provider it has credentials for, and
 * each device's own declared (or inferred) provider decides which one is used.
 */
export function providerPin(): PushProvider | "" {
  const raw = integrationValue("PUSH_PROVIDER").trim().toLowerCase();
  return raw === "fcm" || raw === "apns" ? raw : "";
}

/** What the send log records for this install's configuration. */
export function pushTransport(): PushTransport {
  const pin = providerPin();
  if (pin) return isProviderUsable(pin) ? pin : "log";
  const configured = configuredProviders();
  if (configured.length === 0) return "log";
  return configured.length === 2 ? "fcm+apns" : configured[0]!;
}

/** True when this provider has credentials (and is not excluded by a pin). */
export function isProviderUsable(provider: PushProvider): boolean {
  const pin = providerPin();
  if (pin && pin !== provider) return false;
  return provider === "fcm" ? fcmConfigured() : apnsConfigured();
}

/**
 * Why push is (or is not) going out, in one sentence — the line the console shows
 * above the device list, so an operator who has just saved a key knows whether it
 * took effect without sending themselves a test.
 */
export function pushTransportNote(): string {
  const pin = providerPin();
  const names = configuredProviders().map((p) => (p === "fcm" ? "FCM" : "APNs"));
  if (pin && !isProviderUsable(pin)) {
    return `PUSH_PROVIDER pins ${pin.toUpperCase()}, but its credentials are incomplete — nothing can be delivered until they are saved in Admin → Integrations.`;
  }
  if (names.length === 0) {
    return "No push credentials yet: every send is recorded here with its targets, but nothing leaves the server. Save the FCM service account and/or the APNs key in Admin → Integrations → Mobile push.";
  }
  return `Delivering through ${names.join(" and ")} — the panel talks to ${names.length === 2 ? "them" : "it"} directly, with nothing in between.`;
}

/* --------------------------------------------------------------------------- *
 * What a device is, and which provider reaches it
 * ------------------------------------------------------------------------ */

/** Whatever an app sent for `provider`, as one of the known choices. */
export function parseProviderChoice(input: unknown): PushProviderChoice {
  const raw = String(input ?? "").trim().toLowerCase();
  return raw === "fcm" || raw === "apns" ? raw : "auto";
}

/** The provider ids a device may declare (for the API's own documentation). */
export function providerChoices(): PushProviderChoice[] {
  return ["auto", "fcm", "apns"];
}

export function isFcmToken(token: string): boolean {
  // FCM registration tokens are long and contain a colon; APNs tokens are 64 hex
  // characters. The shape is only ever a *hint* — a device says what it is
  // (`provider`), and this decides the `auto` case.
  const value = String(token ?? "").trim();
  return value.length > 100 || value.includes(":");
}

/**
 * The provider that will be used for a device.
 *
 * The device's own declaration wins — an app knows which push library it uses and
 * the same phone hands Apple's and Google's completely different tokens. `auto`
 * falls back to the platform (iOS speaks to Apple, everything else to Google),
 * and only then to the token's shape (`fcm` for a long colon-bearing token), which
 * is the one hint available when an app registered without a platform.
 *
 * The second candidate is a fallback for an install that has credentials for only
 * one service: an iOS app on Firebase still has a perfectly good FCM token, so a
 * panel with only the service account configured delivers through it rather than
 * refusing. The answer is what the API reports back on the device, so an app (or
 * a support conversation) never has to work it out twice.
 */
export function providerForDevice(
  device: { platform?: string | null; provider?: string | null; token?: string | null },
  options: { usable?: (p: PushProvider) => boolean } = {}
): PushProvider {
  const usable = options.usable ?? isProviderUsable;
  const declared = parseProviderChoice(device.provider);
  const platform = String(device.platform ?? "").trim().toLowerCase();
  const candidates: PushProvider[] = [];

  if (declared !== "auto") candidates.push(declared);
  else if (platform === "ios") candidates.push("apns", "fcm");
  else if (platform === "android" || platform === "web") candidates.push("fcm", "apns");
  else if (isFcmToken(String(device.token ?? ""))) candidates.push("fcm", "apns");
  else candidates.push("apns", "fcm");

  const chosen = candidates.find((p) => usable(p));
  return chosen ?? candidates[0]!;
}

/* --------------------------------------------------------------------------- *
 * FCM payloads and requests
 * ------------------------------------------------------------------------ */

export type PushMessage = {
  event: string;
  title: string;
  body: string;
  /** The JSON string the panel stored; what the app reads by key. */
  data: string;
};

/**
 * The body of an FCM HTTP v1 send for one device.
 *
 * `data` values must be strings in FCM, so the structured payload travels as one
 * JSON string under {@link PUSH_PAYLOAD_KEY} with `event`/`title`/`body` beside it
 * — the same keys APNs gets, so an app does not need two readers. The `apns`
 * section is what an iOS app built on Firebase needs for a visible alert;
 * `android.priority: high` keeps a sleeping phone from deferring it.
 */
export function fcmMessage(input: { token: string; message: PushMessage }): Record<string, unknown> {
  return {
    message: {
      token: input.token,
      notification: { title: input.message.title, body: input.message.body },
      data: {
        [PUSH_PAYLOAD_KEY]: input.message.data,
        event: input.message.event,
        title: input.message.title,
        body: input.message.body,
      },
      android: { priority: "high", notification: { sound: "default" } },
      apns: {
        headers: { "apns-priority": "10", "apns-push-type": "alert" },
        payload: { aps: { sound: "default" } },
      },
    },
  };
}

export function fcmSendUrl(projectId: string): string {
  return `${FCM_SEND_BASE}/${encodeURIComponent(projectId)}/messages:send`;
}

/* --------------------------------------------------------------------------- *
 * APNs payloads and requests
 * ------------------------------------------------------------------------ */

export function apnsHost(environment: string): string {
  return environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
}

export function apnsPath(token: string): string {
  return `/3/device/${encodeURIComponent(token)}`;
}

/**
 * The APNs payload for one device: Apple's `aps` alert, plus the app's own keys
 * at the top level (`event` and the JSON `payload`), which is where an iOS app
 * reads them from. A `data` key that would collide with `aps` is nested under
 * `payload` rather than overwriting the alert.
 */
export function apnsPayload(message: PushMessage): Record<string, unknown> {
  return {
    aps: { alert: { title: message.title, body: message.body }, sound: "default" },
    event: message.event,
    [PUSH_PAYLOAD_KEY]: message.data,
  };
}

/** The headers an APNs alert carries, with the provider token already signed. */
export function apnsHeaders(input: { jwt: string; topic: string }): Record<string, string> {
  return {
    authorization: `bearer ${input.jwt}`,
    "apns-topic": input.topic,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "content-type": "application/json",
  };
}

/* --------------------------------------------------------------------------- *
 * Signing
 * ------------------------------------------------------------------------ */

export function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A signed JWT for one of the two services.
 *
 * Google wants RS256 over the service account's RSA key; Apple wants ES256 over
 * the APNs key and — this is the part that bites — a *raw* (IEEE P1363) signature
 * rather than the DER encoding Node produces by default. Both take the key as a
 * PEM string, so no key files have to exist on disk.
 */
export function signJwt(input: {
  alg: "RS256" | "ES256";
  privateKey: string;
  claims: Record<string, unknown>;
}): { ok: true; jwt: string } | { ok: false; error: string } {
  const header = base64url(JSON.stringify({ alg: input.alg, typ: "JWT" }));
  const payload = base64url(JSON.stringify(input.claims));
  const signing = `${header}.${payload}`;
  try {
    const signature =
      input.alg === "RS256"
        ? createSign("RSA-SHA256").update(signing).sign(input.privateKey)
        : cryptoSign("sha256", Buffer.from(signing), {
            key: input.privateKey,
            dsaEncoding: "ieee-p1363",
          });
    if (!signature || signature.length === 0) {
      return { ok: false, error: "The private key produced no signature — check that the whole key was pasted." };
    }
    return { ok: true, jwt: `${signing}.${base64url(signature)}` };
  } catch (err) {
    return { ok: false, error: `Could not sign with that key: ${(err as Error).message}`.slice(0, 200) };
  }
}

/* --------------------------------------------------------------------------- *
 * Sending
 * ------------------------------------------------------------------------ */

export type PushAttempt = {
  ok: boolean;
  provider: PushProvider;
  /** HTTP status, or 0 when the request never completed. */
  status: number;
  /** One sentence when it failed. */
  error?: string;
  /**
   * True when the token itself is the problem (the app was uninstalled, the token
   * was replaced, it belongs to another app). The panel records that on the
   * device so an operator can see it instead of retrying forever.
   */
  permanent: boolean;
};

/** Google's own vocabulary for "this token is gone". */
export function fcmPermanent(status: number, body: string): boolean {
  if (status === 404) return true;
  const text = body.toUpperCase();
  return (
    (status === 400 && (text.includes("INVALID_ARGUMENT") || text.includes("NOT A VALID FCM REGISTRATION TOKEN"))) ||
    text.includes("UNREGISTERED") ||
    (status === 403 && text.includes("SENDER_ID_MISMATCH"))
  );
}

/** Apple's: 410 Unregistered, 400 BadDeviceToken / DeviceTokenNotForTopic. */
export function apnsPermanent(status: number, body: string): boolean {
  if (status === 410) return true;
  if (status !== 400) return false;
  return /BadDeviceToken|DeviceTokenNotForTopic|BadTopic|TopicDisallowed|MissingTopic/i.test(body);
}

/** The FCM part of a push, for one device. */
export async function sendViaFcm(
  input: { token: string; message: PushMessage; fetchImpl?: typeof fetch }
): Promise<PushAttempt> {
  const account = parseServiceAccount(fcmServiceAccountRaw());
  if (!account.ok) {
    return { ok: false, provider: "fcm", status: 0, error: account.error, permanent: false };
  }
  const project = fcmProjectId();
  if (!project) {
    return {
      ok: false,
      provider: "fcm",
      status: 0,
      error: "The FCM service account has no project_id, and FCM_PROJECT_ID is not set.",
      permanent: false,
    };
  }
  if (!account.value.privateKey.includes("BEGIN PRIVATE KEY")) {
    return {
      ok: false,
      provider: "fcm",
      status: 0,
      error: "The service account's private_key is missing or was pasted without its BEGIN PRIVATE KEY line.",
      permanent: false,
    };
  }

  const access = await fcmAccessToken(account.value, input.fetchImpl ?? fetch);
  if (!access.ok) return { ok: false, provider: "fcm", status: access.status, error: access.error, permanent: false };

  const doFetch = input.fetchImpl ?? fetch;
  try {
    const res = await doFetch(fcmSendUrl(project), {
      method: "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(fcmMessage({ token: input.token, message: input.message })),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.text()).slice(0, 300);
    if (res.ok) return { ok: true, provider: "fcm", status: res.status, permanent: false };
    return {
      ok: false,
      provider: "fcm",
      status: res.status,
      error: fcmErrorSentence(res.status, body),
      permanent: fcmPermanent(res.status, body),
    };
  } catch (err) {
    return { ok: false, provider: "fcm", status: 0, error: `Could not reach FCM: ${(err as Error).message}`.slice(0, 200), permanent: false };
  }
}

/**
 * One sentence from an FCM error body, for the send log and the device row.
 *
 * Google's machine-readable status is kept in it even when a longer message is
 * present: `UNREGISTERED` (or `SENDER_ID_MISMATCH`) is the part that says whether
 * the token is dead or the credential is wrong, and it is the part an operator
 * searches for.
 */
export function fcmErrorSentence(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string; status?: string } };
    const message = parsed.error?.message ?? "";
    const reason = parsed.error?.status ?? "";
    if (message || reason) {
      return `FCM refused it (HTTP ${status}${reason ? `, ${reason}` : ""})${message ? `: ${message}` : ""}`.slice(0, 220);
    }
  } catch {
    /* not JSON — fall through to the raw text */
  }
  return `FCM refused it (HTTP ${status})${body ? `: ${body}` : ""}`.slice(0, 220);
}

/**
 * The OAuth2 access token FCM needs, cached for the life of the process.
 *
 * One token serves every device in a send (and every send until it expires), so a
 * fan-out does not pay for a round trip per phone. A failed refresh is reported
 * rather than retried, and the cache is only written on success.
 */
let fcmTokenCache: { token: string; expiresAt: number; key: string } | null = null;

export async function fcmAccessToken(
  account: { clientEmail: string; privateKey: string; tokenUri: string },
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; token: string } | { ok: false; status: number; error: string }> {
  const now = Date.now();
  if (fcmTokenCache && fcmTokenCache.key === account.clientEmail && fcmTokenCache.expiresAt > now + 30_000) {
    return { ok: true, token: fcmTokenCache.token };
  }
  const signed = signJwt({
    alg: "RS256",
    privateKey: account.privateKey,
    claims: {
      iss: account.clientEmail,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: account.tokenUri,
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 3600,
    },
  });
  if (!signed.ok) return { ok: false, status: 0, error: signed.error };

  try {
    const res = await fetchImpl(account.tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: signed.jwt,
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: `Google would not issue an FCM access token (HTTP ${res.status})${text ? `: ${text.slice(0, 160)}` : ""}`,
      };
    }
    const parsed = JSON.parse(text) as { access_token?: string; expires_in?: number };
    if (!parsed.access_token) {
      return { ok: false, status: res.status, error: "Google's token answer carried no access_token." };
    }
    fcmTokenCache = {
      token: parsed.access_token,
      key: account.clientEmail,
      expiresAt: now + Math.max(60, parsed.expires_in ?? 3600) * 1000,
    };
    return { ok: true, token: parsed.access_token };
  } catch (err) {
    return { ok: false, status: 0, error: `Could not reach Google's token endpoint: ${(err as Error).message}`.slice(0, 200) };
  }
}

/** Drop the cached FCM token (after a 401, or between tests). */
export function resetFcmTokenCache(): void {
  fcmTokenCache = null;
}

export type ApnsTransportRequest = {
  host: string;
  path: string;
  headers: Record<string, string>;
  body: string;
};

export type ApnsTransport = (req: ApnsTransportRequest) => Promise<{ status: number; body: string }>;

/** The node:http2 transport APNs requires (its provider API is HTTP/2 only). */
export const apnsHttp2Transport: ApnsTransport = async (req) => {
  const client = http2.connect(`https://${req.host}`);
  try {
    return await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = client.request({ ":method": "POST", ":path": req.path, ...req.headers });
      let data = "";
      let status = 0;
      request.on("response", (headers) => {
        status = Number(headers[":status"] ?? 0);
      });
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        data += chunk;
      });
      request.on("end", () => resolve({ status, body: data }));
      request.on("error", reject);
      request.setTimeout(10_000, () => {
        request.close();
        reject(new Error("APNs did not answer within 10 seconds"));
      });
      request.end(req.body);
    });
  } finally {
    client.close();
  }
};

/** The APNs part of a push, for one device. */
export async function sendViaApns(input: {
  token: string;
  message: PushMessage;
  /** The bundle id: the `app` the device registered, or APNS_TOPIC. */
  topic: string;
  transport?: ApnsTransport;
}): Promise<PushAttempt> {
  const config = apnsConfig();
  if (!apnsConfigured()) {
    return {
      ok: false,
      provider: "apns",
      status: 0,
      error: "APNs credentials are incomplete — the key id, team id and .p8 key are all needed.",
      permanent: false,
    };
  }
  const topic = (input.topic || config.topic).trim();
  if (!topic) {
    return {
      ok: false,
      provider: "apns",
      status: 0,
      error: "No APNs topic: set APNS_TOPIC to the app's bundle id, or register the device with its `app`.",
      permanent: false,
    };
  }

  const jwt = apnsProviderToken(config);
  if (!jwt.ok) return { ok: false, provider: "apns", status: 0, error: jwt.error, permanent: false };

  const transport = input.transport ?? apnsHttp2Transport;
  try {
    const res = await transport({
      host: apnsHost(config.environment),
      path: apnsPath(input.token),
      headers: apnsHeaders({ jwt: jwt.token, topic }),
      body: JSON.stringify(apnsPayload(input.message)),
    });
    if (res.status === 200) return { ok: true, provider: "apns", status: res.status, permanent: false };
    return {
      ok: false,
      provider: "apns",
      status: res.status,
      error: apnsErrorSentence(res.status, res.body),
      permanent: apnsPermanent(res.status, res.body),
    };
  } catch (err) {
    return { ok: false, provider: "apns", status: 0, error: `Could not reach APNs: ${(err as Error).message}`.slice(0, 200), permanent: false };
  }
}

/** One sentence from an APNs error body (`{"reason":"Unregistered"}`). */
export function apnsErrorSentence(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as { reason?: string };
    if (parsed.reason) return `APNs refused it (HTTP ${status}): ${parsed.reason}`;
  } catch {
    /* the body is sometimes empty, which is itself the answer */
  }
  return `APNs refused it (HTTP ${status})${body ? `: ${body.slice(0, 120)}` : ""}`;
}

/**
 * Apple's provider token, cached.
 *
 * Apple rejects a provider token younger than 20 minutes and older than an hour,
 * so this is refreshed every 50 — cached across devices, which is what makes a
 * fan-out one signature rather than one per phone.
 */
let apnsTokenCache: { token: string; issuedAt: number; key: string } | null = null;

export function apnsProviderToken(config: ApnsConfig, now = Date.now()): { ok: true; token: string } | { ok: false; error: string } {
  const key = `${config.keyId}:${config.teamId}`;
  if (apnsTokenCache && apnsTokenCache.key === key && now - apnsTokenCache.issuedAt < 50 * 60 * 1000) {
    return { ok: true, token: apnsTokenCache.token };
  }
  const signed = signJwt({
    alg: "ES256",
    privateKey: config.privateKey,
    claims: { iss: config.teamId, iat: Math.floor(now / 1000) },
  });
  if (!signed.ok) return { ok: false, error: signed.error };
  apnsTokenCache = { token: signed.jwt, issuedAt: now, key };
  return { ok: true, token: signed.jwt };
}

/** Drop the cached APNs token (between tests, or after a 403). */
export function resetApnsTokenCache(): void {
  apnsTokenCache = null;
}

/* --------------------------------------------------------------------------- *
 * Delivery
 * ------------------------------------------------------------------------ */

export type PushDelivery = {
  provider: PushProvider;
  token: string;
  /** The app's bundle id: what APNs needs, ignored by FCM. */
  topic?: string | null;
  message: PushMessage;
};

type PushDeliverer = (delivery: PushDelivery) => Promise<PushAttempt>;

/**
 * A swappable transport, for tests.
 *
 * Everything else here is pure and driven through its own transport argument;
 * this is the one seam the *send* needs, because `deliverPush` is what
 * src/lib/push.ts calls for every device and the verify script must be able to
 * drive a real fan-out — grouping, per-device outcomes, dead tokens recorded on
 * the device — without a phone, an Apple key or a Google project
 * (`scripts/verify-push.ts`). Nothing in the panel ever sets it, and clearing it
 * with `null` restores the real senders.
 */
export function setPushDeliverer(fn: PushDeliverer | null): void {
  deliverer = fn;
}

let deliverer: PushDeliverer | null = null;

/** Send one push to one device, through the service that reaches it. */
export async function deliverPush(delivery: PushDelivery): Promise<PushAttempt> {
  if (deliverer) return await deliverer(delivery);
  if (delivery.provider === "fcm") return await sendViaFcm({ token: delivery.token, message: delivery.message });
  return await sendViaApns({ token: delivery.token, message: delivery.message, topic: delivery.topic ?? "" });
}

/* --------------------------------------------------------------------------- *
 * Parsing what the operator pasted
 * ------------------------------------------------------------------------ */

export type ServiceAccount = {
  clientEmail: string;
  privateKey: string;
  projectId: string;
  tokenUri: string;
};

/**
 * Google's service-account JSON, checked.
 *
 * Refused with a sentence rather than a stack trace: an empty value (not
 * configured), something that is not JSON at all, and a JSON document that is
 * missing one of the four fields this panel actually uses. `private_key` keeps
 * its `\n` escapes resolved, because the PEM has to be a real multi-line key when
 * it is handed to the signer.
 */
export function parseServiceAccount(raw: string): { ok: true; value: ServiceAccount } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (!text) {
    return { ok: false, error: "No FCM service account is saved yet." };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      error: "The FCM service account is not valid JSON — paste the whole file, one line, exactly as Google downloads it.",
    };
  }
  const clientEmail = String(parsed.client_email ?? "").trim();
  const privateKey = String(parsed.private_key ?? "").replace(/\\n/g, "\n").trim();
  if (!clientEmail || !privateKey.includes("BEGIN PRIVATE KEY")) {
    return {
      ok: false,
      error: "That JSON has no client_email/private_key — it looks like a different kind of Google credential.",
    };
  }
  return {
    ok: true,
    value: {
      clientEmail,
      privateKey,
      projectId: String(parsed.project_id ?? "").trim(),
      tokenUri: String(parsed.token_uri ?? "").trim() || FCM_TOKEN_URI,
    },
  };
}
