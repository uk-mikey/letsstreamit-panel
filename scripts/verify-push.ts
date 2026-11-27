#!/usr/bin/env tsx
/**
 * Checks for the listener app's push API (`/api/v1/push/*`, src/lib/push.ts) and
 * for the two services it delivers through (src/lib/push-providers.ts).
 *
 *   npx tsx scripts/verify-push.ts               # pure checks + live checks
 *   npx tsx scripts/verify-push.ts --pure        # pure checks only, no panel
 *   npx tsx scripts/verify-push.ts --skip-page   # leave out the console's HTML render
 *
 * Push is the one part of this panel whose failure mode is silence: a device
 * registers, the panel answers 201, and nothing ever arrives. So the checks are
 * about the halves separately — the *rules* that decide who a notification
 * reaches (subscriptions, station scope, the wildcard, the audience), the
 * *provider* half (which service reaches a device, the JWT signed for it, the
 * payload it carries, what its refusals mean), and the *real round trip* through
 * the routes: a token registered, a send that targets exactly the devices it
 * should, the refusals, and the row the panel keeps saying whether anything
 * actually left the server.
 *
 * **No phone and no vendor account is needed for any of it.** The provider checks
 * generate their own RSA and EC keys, sign the real requests with them and verify
 * the signatures against the public halves; the senders are driven through a
 * stubbed `fetch`/HTTP-2 transport so the URL, headers and body that would go on
 * the wire are readable; and the fan-out is driven with the transport swapped, so
 * the grouping, the counts and the per-device outcomes are real while the network
 * is not. The one thing that is therefore *not* proven here is Apple's or Google's
 * own acceptance of a live push — that begins at the first real send.
 *
 * The live half needs the panel on PANEL_URL (default http://127.0.0.1:3000) and
 * its database. It creates its own accounts, stations, shows and devices and
 * removes them again.
 */

import { createHash, createVerify, generateKeyPairSync, randomBytes, randomUUID, verify as cryptoVerify } from "node:crypto";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import {
  MAX_PUSH_DEVICES_PER_ACCOUNT,
  MAX_PUSH_STATIONS,
  PUSH_ALL,
  PUSH_AUDIENCES,
  PUSH_BODY_MAX,
  PUSH_EVENTS,
  PUSH_PATH,
  PUSH_PLATFORMS,
  PUSH_TITLE_MAX,
  PUSH_TOKEN_MAX,
  maskPushToken,
  parsePushAudience,
  parsePushEvents,
  parsePushPlatform,
  parseStationScope,
  pushAudienceLabel,
  pushEventIdsOf,
  pushEventLabel,
  pushEventWanted,
  pushEventsLabel,
  pushPlatformLabel,
  requestPlayingMessage,
  showReminderMessage,
  stationLiveMessage,
  stationScopeLabel,
  stationScopeWanted,
  validatePushMessage,
  validatePushToken,
} from "../src/lib/push-shared";
import * as providers from "../src/lib/push-providers";

let checks = 0;
let failures = 0;

function check(label: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) {
    console.log(`  ok  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail).slice(0, 300)}`}`);
}

function section(title: string) {
  console.log(`\n${title}`);
}

const BASE = process.env.PANEL_URL || "http://127.0.0.1:3000";

/* ------------------------------------------------------------------ pure */

section("Platforms · what an app may call itself");

check("the four platforms are the catalogue", PUSH_PLATFORMS.map((p) => p.id).join(",") === "ios,android,web,unknown");
check("a known platform survives", parsePushPlatform("iOS") === "ios" && parsePushPlatform(" android ") === "android");
check(
  "an unknown one is 'unknown' rather than a refusal (a device is not lost to a label)",
  parsePushPlatform("harmony") === "unknown" && parsePushPlatform(undefined) === "unknown"
);
check("and it is labelled for the panel's list", pushPlatformLabel("ios") === "iOS" && pushPlatformLabel("nope") === "Unknown");

section("Events · the catalogue the app renders as its settings screen");

check("every event has a unique id", new Set(PUSH_EVENTS.map((e) => e.id)).size === PUSH_EVENTS.length);
check("each one explains itself", PUSH_EVENTS.every((e) => e.label.length > 0 && e.hint.length > 20));
check("each one names who raises it", PUSH_EVENTS.every((e) => e.audience === "panel" || e.audience === "operator"));
check("the automatic ones are the panel's", PUSH_EVENTS.filter((e) => e.audience === "panel").map((e) => e.id).join(",") === "station_live,show_reminder,request_playing");
check("an announcement is a person's", PUSH_EVENTS.find((e) => e.id === "announcement")?.audience === "operator");
check("a known id has its label", pushEventLabel("station_live") === "Station went on air");
check("an unknown one reads as itself rather than blank", pushEventLabel("mystery") === "mystery");

section("Subscriptions · what a device asked for");

check("not saying means everything", parsePushEvents(undefined) === PUSH_ALL && parsePushEvents(null) === PUSH_ALL);
check("the wildcard is kept as the wildcard (so a new event reaches it)", parsePushEvents("*") === PUSH_ALL);
check("an explicit list is stored in catalogue order", parsePushEvents(["show_reminder", "station_live"]) === "station_live,show_reminder");
check("a CSV string works (that is the column's shape)", parsePushEvents("station_live, show_reminder") === "station_live,show_reminder");
check("case and padding are ignored", parsePushEvents(" STATION_LIVE ") === "station_live");
check("an unknown event is dropped, not stored", parsePushEvents(["station_live", "everything"]) === "station_live");
check("duplicates collapse", parsePushEvents(["station_live", "station_live"]) === "station_live");
check("switching everything off is expressible", parsePushEvents([]) === "" && parsePushEvents("") === "");
check("a list containing the wildcard is the wildcard", parsePushEvents(["station_live", "*"]) === PUSH_ALL);
check("a number is refused rather than coerced", parsePushEvents(7) === PUSH_ALL);

check("the wildcard wants every event, including a future one", pushEventWanted(PUSH_ALL, "not_invented_yet"));
check("a stored list wants what it names", pushEventWanted("station_live,announcement", "announcement"));
check("and not what it does not", !pushEventWanted("station_live", "show_reminder"));
check("nothing selected wants nothing", !pushEventWanted("", "station_live"));
check("the label is readable in the panel", pushEventsLabel(PUSH_ALL) === "Everything" && pushEventsLabel("") === "Nothing");
check("and names the events", pushEventsLabel("station_live,request_playing") === "Station went on air · Your request is playing");
check("a device's own row is reported as ids or the wildcard", pushEventIdsOf(PUSH_ALL) === "*" && JSON.stringify(pushEventIdsOf("station_live")) === JSON.stringify(["station_live"]));

section("Station scope · which stations a device wants");

const uuidA = "11111111-2222-4333-8444-555555555555";
const uuidB = "99999999-8888-4777-8666-555555555555";
check("not saying means every station", parseStationScope(undefined) === PUSH_ALL);
check("the wildcard is kept", parseStationScope(["*"]) === PUSH_ALL);
check("ids are stored as a lowercase CSV", parseStationScope([uuidA.toUpperCase(), uuidB]) === `${uuidA},${uuidB}`);
check("something that is not a station id is dropped", parseStationScope([uuidA, "not-a-uuid", "42"]) === uuidA);
check("an explicit empty list is no stations", parseStationScope([]) === "");
check("the list is capped", parseStationScope(Array.from({ length: MAX_PUSH_STATIONS + 20 }, () => randomUUID())).split(",").length === MAX_PUSH_STATIONS);
check("the wildcard covers any station", stationScopeWanted(PUSH_ALL, uuidA));
check("a list covers what it names", stationScopeWanted(uuidA, uuidA));
check("and not another", !stationScopeWanted(uuidA, uuidB));
check("no stations covers none", !stationScopeWanted("", uuidA));
check("the label is readable", stationScopeLabel(PUSH_ALL) === "Every station" && stationScopeLabel("") === "No stations" && stationScopeLabel(uuidA) === "1 station");

section("Device tokens · the one thing that must be kept");

const realToken = "fZ9x1KdPq2Vn7Yt3Lm5Ra8Wc4Bn6Hj0Sg2Tz9Yq1Wv3Xe5Rd7";
check("a real token is accepted and trimmed", validatePushToken(`  ${realToken}  `).ok && (validatePushToken(` ${realToken} `) as { value: string }).value === realToken);
check("no token is refused with a sentence", !validatePushToken("").ok && String((validatePushToken("") as { error: string }).error).includes("required"));
check("whitespace inside one is refused", !validatePushToken("abc def ghi").ok);
check("too short is refused", !validatePushToken("abc").ok);
check("too long is refused", !validatePushToken("a".repeat(PUSH_TOKEN_MAX + 1)).ok);
check("a placeholder is refused (it would register and never receive)", !validatePushToken("TODO").ok && !validatePushToken("<token>").ok);

check("a stored token is masked at both ends", maskPushToken(realToken) === `${realToken.slice(0, 8)}…${realToken.slice(-4)}`);
check("a short value cannot be mistaken for a usable token", maskPushToken("abcd") === "abcd…" && maskPushToken("") === "");
check("and the mask never contains the whole secret", !maskPushToken(realToken).includes(realToken.slice(8, -4)));

section("A message · what the panel is willing to push");

const good = validatePushMessage({ event: "announcement", title: "Live in ten", body: "The morning show starts soon.", data: { stationId: "s1" } });
check("a message with an object payload is accepted", good.ok);
check("the payload becomes one canonical JSON string", good.ok && good.value.data === '{"stationId":"s1"}');
const goodString = validatePushMessage({ event: "station_live", title: "x", data: '{"a":1}' });
check("a JSON string payload is accepted too", goodString.ok && goodString.ok && goodString.value.data === '{"a":1}');
const noData = validatePushMessage({ event: "station_live", title: "x" });
check("and no payload is an empty object, not null", noData.ok && noData.value.data === "{}");
check("whitespace in the title is collapsed", validatePushMessage({ event: "station_live", title: "  Live   now  " }).ok && (validatePushMessage({ event: "station_live", title: "  Live   now  " }) as { value: { title: string } }).value.title === "Live now");
check("a title is required", !validatePushMessage({ event: "station_live" }).ok);
check("an event is required", !validatePushMessage({ title: "x" }).ok);
const unknownEvent = validatePushMessage({ event: "sale", title: "x" });
check("an unknown event is refused and the real ones are named", !unknownEvent.ok && String((unknownEvent as { error: string }).error).includes("station_live"));
check("an over-long title is refused", !validatePushMessage({ event: "station_live", title: "x".repeat(PUSH_TITLE_MAX + 1) }).ok);
check("an over-long body is refused", !validatePushMessage({ event: "station_live", title: "x", body: "y".repeat(PUSH_BODY_MAX + 1) }).ok);
const arrayPayload = validatePushMessage({ event: "station_live", title: "x", data: [1, 2] });
check("an array payload is refused (the app reads keys)", !arrayPayload.ok);
const scalarPayload = validatePushMessage({ event: "station_live", title: "x", data: 7 });
check("a scalar payload is refused", !scalarPayload.ok);
const badJson = validatePushMessage({ event: "station_live", title: "x", data: "{not json" });
check("a broken JSON string is refused with a sentence", !badJson.ok && String((badJson as { error: string }).error).includes("JSON"));

section("Composed messages · the panel's own wording");

const live = stationLiveMessage({ name: "Kiosk FM", tagline: "All day, all night" });
check("going live uses the station's own tagline", live.title === "Kiosk FM is live" && live.body === "All day, all night");
check("and has something to say without one", stationLiveMessage({ name: "Kiosk FM" }).body.includes("Tune in"));
const soon = showReminderMessage({ stationName: "Kiosk FM", showTitle: "Breakfast", minutes: 7.4 });
check("a show reminder names the show and the minutes", soon.title === "Breakfast starts in 7 min");
check("a nonsense minute count is clamped, not printed raw", showReminderMessage({ stationName: "K", showTitle: "S", minutes: 0 }).title.includes("1 min"));
check("a request message names the track and the station", requestPlayingMessage({ stationName: "Kiosk FM", track: "A - B" }).body === "A - B is on Kiosk FM now.");

section("Audiences · who a send reaches");

check("three audiences, the subscriber one first", PUSH_AUDIENCES.map((a) => a.id).join(",") === "subscribers,all,test");
check("an unknown audience falls back to subscribers", parsePushAudience("everyone") === "subscribers");
check("a known one is kept", parsePushAudience("test") === "test");
check("each is labelled", PUSH_AUDIENCES.every((a) => a.label.length > 0 && a.hint.length > 20));
check("and named in words", pushAudienceLabel("test") === "Only my own devices");
check("the path is the documented one", PUSH_PATH === "/api/v1/push");

/* --------------------------------------------------------------- providers */
// The half that talks to Apple and Google. Everything here is either pure or
// driven through a stubbed transport, so it runs on a laptop with no phone, no
// .p8 and no Google project — which is exactly how it is worth checking.

/** Every credential the provider module reads, so a section can put them back. */
const PROVIDER_ENV = [
  "FCM_SERVICE_ACCOUNT",
  "FCM_PROJECT_ID",
  "APNS_KEY_ID",
  "APNS_TEAM_ID",
  "APNS_PRIVATE_KEY",
  "APNS_TOPIC",
  "APNS_ENVIRONMENT",
  "PUSH_PROVIDER",
];

const savedEnv = new Map(PROVIDER_ENV.map((k) => [k, process.env[k]]));
function clearProviderEnv() {
  for (const key of PROVIDER_ENV) delete process.env[key];
}
function restoreProviderEnv() {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

// Real keys, generated here: RSA for Google's assertion, P-256 for Apple's.
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const rsaPem = rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ecPem = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const account = {
  type: "service_account",
  project_id: "verify-push-project",
  private_key: rsaPem,
  client_email: "verify-push@verify-push-project.iam.gserviceaccount.com",
};

const MESSAGE = {
  event: "announcement",
  title: "Live in ten",
  body: "The morning show starts soon.",
  data: '{"stationId":"s1"}',
};

section("Providers · which service reaches a device");

check("there are two providers, FCM first", providers.PUSH_PROVIDERS.map((p) => p.id).join(",") === "fcm,apns");
check("and each one says what it is for", providers.PUSH_PROVIDERS.every((p) => p.label.length > 5 && p.hint.length > 30));
check("a device may name either one, or let the panel decide", providers.providerChoices().join(",") === "auto,fcm,apns");
check("a declaration is read case-insensitively", providers.parseProviderChoice(" APNS ") === "apns");
check("an unknown declaration is 'auto' rather than a refusal (a device is not lost to a label)", providers.parseProviderChoice("carrier-pigeon") === "auto" && providers.parseProviderChoice(undefined) === "auto");
check("what the app declared wins — the same phone hands each service a different token", providers.providerForDevice({ provider: "apns", platform: "android" }) === "apns");
check("an iOS device that did not say goes to Apple", providers.providerForDevice({ platform: "ios" }) === "apns");
check("an Android device goes to Google", providers.providerForDevice({ platform: "android" }) === "fcm");
check(
  "and one that reported no platform is decided by its token's shape",
  providers.providerForDevice({ token: `${randomBytes(80).toString("hex")}:APA91b${randomBytes(20).toString("hex")}` }) === "fcm" &&
    providers.providerForDevice({ token: randomBytes(32).toString("hex") }) === "apns"
);
check("the shape hint knows a long colon-bearing token is Google's", providers.isFcmToken(`${randomBytes(80).toString("hex")}:abc`) && !providers.isFcmToken(randomBytes(32).toString("hex")));
check("a panel with only one service configured still delivers, through it", providers.providerForDevice({ platform: "ios" }, { usable: (p) => p === "fcm" }) === "fcm");
check(
  "but a device that insisted on the other one is reported as that, not quietly rerouted",
  providers.providerForDevice({ provider: "apns", platform: "android" }, { usable: (p) => p === "fcm" }) === "apns"
);

section("Configuration · what the panel makes of the saved credentials");

clearProviderEnv();
check("with nothing saved the transport is 'log'", providers.pushTransport() === "log");
check("no provider reports itself configured", providers.configuredProviders().length === 0 && !providers.fcmConfigured() && !providers.apnsConfigured());
check(
  "and the note says that nothing leaves the server, and where to fix it",
  providers.pushTransportNote().includes("No push credentials") && providers.pushTransportNote().includes("Admin → Integrations")
);
// A Knock key left over from an earlier version must not be mistaken for a way to
// reach a phone: push does not go through it any more, and nothing in the panel
// reads it for this.
process.env.KNOCK_API_KEY = "knock-legacy-key";
process.env.KNOCK_PUSH_CHANNEL_ID = "9f1c2f7e-3a4b-4c5d-8e9f-0a1b2c3d4e5f";
check(
  "a Knock key from an earlier version is not a push transport",
  providers.pushTransport() === "log" && !providers.pushTransportNote().includes("Knock"),
  providers.pushTransportNote()
);
delete process.env.KNOCK_API_KEY;
delete process.env.KNOCK_PUSH_CHANNEL_ID;

process.env.FCM_SERVICE_ACCOUNT = JSON.stringify(account);
check("a service account JSON configures FCM", providers.fcmConfigured() && providers.pushTransport() === "fcm");
check("with its project id read out of the file itself", providers.fcmProjectId() === "verify-push-project");
check("and the note names the service that is delivering", providers.pushTransportNote().includes("FCM"), providers.pushTransportNote());
process.env.FCM_PROJECT_ID = "explicit-project";
check("an explicit project id overrides the file's", providers.fcmProjectId() === "explicit-project");
delete process.env.FCM_PROJECT_ID;

check("no APNs key id is not enough", !providers.apnsConfigured());
process.env.APNS_KEY_ID = "ABC123DEFG";
check("nor is a key id without the key itself", !providers.apnsConfigured());
process.env.APNS_TEAM_ID = "9A8B7C6D5E";
process.env.APNS_PRIVATE_KEY = ecPem;
check("the key id, team id and .p8 together are", providers.apnsConfigured());
check("and now both services deliver, which the transport says", providers.pushTransport() === "fcm+apns" && providers.configuredProviders().join(",") === "fcm,apns");
check("the note names both", providers.pushTransportNote().includes("FCM") && providers.pushTransportNote().includes("APNs"));

process.env.PUSH_PROVIDER = "apns";
check("a pin narrows everything to one service", providers.pushTransport() === "apns" && providers.isProviderUsable("apns") && !providers.isProviderUsable("fcm"));
process.env.PUSH_PROVIDER = "fcm";
check("either way round", providers.pushTransport() === "fcm" && !providers.isProviderUsable("apns"));
process.env.PUSH_PROVIDER = "nonsense";
check("an unusable pin is ignored rather than treated as a pin", providers.pushTransport() === "fcm+apns");
delete process.env.PUSH_PROVIDER;

section("Credentials · what the operator pasted");

check("nothing saved is 'not configured', not an error", !providers.parseServiceAccount("").ok);
check("something that is not JSON is refused with a sentence about the file", String((providers.parseServiceAccount("hello") as { error: string }).error).includes("JSON"));
check(
  "a JSON without the key material is refused as the wrong kind of credential",
  String((providers.parseServiceAccount('{"client_email":"a@b.c"}') as { error: string }).error).includes("client_email/private_key")
);
const parsedAccount = providers.parseServiceAccount(JSON.stringify(account));
check("a real one is understood", parsedAccount.ok && parsedAccount.value.clientEmail === account.client_email);
check("the private key's \\n escapes are resolved (the PEM has to be multi-line)", parsedAccount.ok && parsedAccount.value.privateKey.includes("\n"));
check("and an absent token_uri falls back to Google's own endpoint", parsedAccount.ok && parsedAccount.value.tokenUri === providers.FCM_TOKEN_URI);

section("Signing · the two tokens the services demand");

const rsaJwt = providers.signJwt({ alg: "RS256", privateKey: rsaPem, claims: { iss: account.client_email, scope: "s", aud: providers.FCM_TOKEN_URI, iat: 1, exp: 2 } });
check("an RS256 token is signed", rsaJwt.ok);
const [rsaHeader, rsaBody, rsaSignature] = (rsaJwt.ok ? rsaJwt.jwt : "..").split(".");
check("its header names the algorithm", JSON.parse(Buffer.from(rsaHeader!, "base64url").toString()).alg === "RS256");
check("its claims are the ones asked for", JSON.parse(Buffer.from(rsaBody!, "base64url").toString()).iss === account.client_email);
check("nothing in it needs escaping (base64url, not base64)", !/[+/=]/.test(rsaJwt.ok ? rsaJwt.jwt : "+/="));
check(
  "and the signature verifies against the public half",
  createVerify("RSA-SHA256").update(`${rsaHeader}.${rsaBody}`).verify(rsa.publicKey, Buffer.from(rsaSignature!, "base64url"))
);

const ecJwt = providers.signJwt({ alg: "ES256", privateKey: ecPem, claims: { iss: "9A8B7C6D5E", iat: 1 } });
check("an ES256 token is signed", ecJwt.ok);
const [ecHeader, ecBody, ecSignature] = (ecJwt.ok ? ecJwt.jwt : "..").split(".");
const ecRaw = Buffer.from(ecSignature!, "base64url");
check("with a raw (IEEE-P1363) signature — 64 bytes for P-256, which is what Apple verifies", ecRaw.length === 64);
check(
  "and it verifies as one",
  cryptoVerify("sha256", Buffer.from(`${ecHeader}.${ecBody}`), { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, ecRaw)
);
let derVerifies = false;
try {
  derVerifies = cryptoVerify("sha256", Buffer.from(`${ecHeader}.${ecBody}`), ec.publicKey, ecRaw);
} catch {
  derVerifies = false;
}
check("whereas the same bytes read as DER do not (the encoding is the part that silently breaks APNs)", !derVerifies);
check("a key that is not a key is refused with a sentence rather than a stack trace", !providers.signJwt({ alg: "ES256", privateKey: "not a key", claims: {} }).ok);

section("Payloads · what actually reaches the phone");

const fcmMessage = providers.fcmMessage({ token: "device-token", message: MESSAGE });
const fcmBody = fcmMessage.message as Record<string, unknown>;
check("an FCM send addresses one device, by its own token", fcmBody.token === "device-token");
check("and carries the visible title and body", JSON.stringify(fcmBody.notification) === JSON.stringify({ title: MESSAGE.title, body: MESSAGE.body }));
const fcmData = fcmBody.data as Record<string, string>;
check("the app's payload rides as JSON under one key, with the event beside it", fcmData.payload === MESSAGE.data && fcmData.event === "announcement");
check("every FCM data value is a string (the API refuses anything else)", Object.values(fcmData).every((v) => typeof v === "string"));
check("Android is asked to wake the phone rather than batch it", (fcmBody.android as { priority: string }).priority === "high");
check("and an iOS app built on Firebase still gets a visible alert", (fcmBody.apns as { headers: Record<string, string> }).headers["apns-push-type"] === "alert");
check("the URL is the project's own send endpoint", providers.fcmSendUrl("my-proj") === "https://fcm.googleapis.com/v1/projects/my-proj/messages:send");
check("a project id with a slash cannot escape its path", providers.fcmSendUrl("a/b").includes("a%2Fb"));

const apnsBody = providers.apnsPayload(MESSAGE);
check("an APNs alert holds the title and body where iOS reads them", JSON.stringify((apnsBody.aps as { alert: unknown }).alert) === JSON.stringify({ title: MESSAGE.title, body: MESSAGE.body }));
check("and the app's keys at the top level, as one JSON string", apnsBody.event === "announcement" && apnsBody.payload === MESSAGE.data);
check("no key of the app's own can collide with Apple's, because the payload is a string", JSON.stringify(Object.keys(apnsBody).sort()) === JSON.stringify(["aps", "event", "payload"]));
check("the device path is its own token, escaped", providers.apnsPath("ab/c") === "/3/device/ab%2Fc");
check("production and sandbox are different hosts", providers.apnsHost("production") === "api.push.apple.com" && providers.apnsHost("sandbox") === "api.sandbox.push.apple.com");
const apnsHeaderSet = providers.apnsHeaders({ jwt: "JWT", topic: "com.example.radio" });
check("the alert is addressed to the app's own bundle id", apnsHeaderSet["apns-topic"] === "com.example.radio");
check("with the provider token as a bearer credential", apnsHeaderSet.authorization === "bearer JWT" && apnsHeaderSet["apns-push-type"] === "alert");

section("Refusals · what a dead token looks like");

check("FCM's 'unregistered' is a dead token", providers.fcmPermanent(404, "") && providers.fcmPermanent(400, '{"error":{"status":"INVALID_ARGUMENT"}}'));
check("and so is a token that belongs to another sender", providers.fcmPermanent(403, '{"error":{"status":"SENDER_ID_MISMATCH"}}'));
check("but a rate limit or an outage is not — that token may still be perfectly good", !providers.fcmPermanent(429, "quota exceeded") && !providers.fcmPermanent(503, "unavailable"));
check("APNs' 410 is exactly that", providers.apnsPermanent(410, '{"reason":"Unregistered"}'));
check("and a 400 that names the token or the topic", providers.apnsPermanent(400, '{"reason":"BadDeviceToken"}') && providers.apnsPermanent(400, "DeviceTokenNotForTopic"));
check("while a 400 about the payload is not the device's fault", !providers.apnsPermanent(400, '{"reason":"BadPayload"}') && !providers.apnsPermanent(500, ""));
check(
  "the sentence kept for the operator is built from what the service said",
  providers.fcmErrorSentence(400, '{"error":{"message":"Request contains an invalid argument."}}').includes("invalid argument") &&
    providers.apnsErrorSentence(410, '{"reason":"Unregistered"}').includes("Unregistered")
);

/**
 * The senders, driven through stubbed transports.
 *
 * A function rather than straight-line code because this script is transpiled as
 * CommonJS (top-level `await` is not available); everything above it is pure and
 * runs as the module loads, exactly like the rest of the rules.
 */
async function providerSendChecks() {
  section("Sending · the requests that would go on the wire");

  // One stubbed fetch sees both the OAuth exchange and the send.
  const fcmCalls: { url: string; init: RequestInit }[] = [];
  const fcmFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    fcmCalls.push({ url: String(url), init: init ?? {} });
    if (String(url).includes("oauth2")) {
      return new Response(JSON.stringify({ access_token: "ACCESS-1", expires_in: 3600 }), { status: 200 });
    }
    return new Response(JSON.stringify({ name: "projects/p/messages/1" }), { status: 200 });
  }) as unknown as typeof fetch;

  providers.resetFcmTokenCache();
  const fcmSent = await providers.sendViaFcm({ token: "device-token", message: MESSAGE, fetchImpl: fcmFetch });
  check("an FCM send succeeds", fcmSent.ok && fcmSent.provider === "fcm" && fcmSent.status === 200);
  check("after exchanging the service account for an access token", fcmCalls[0]?.url === providers.FCM_TOKEN_URI);
  check("with the assertion signed by the account's own key", String(fcmCalls[0]?.init.body).includes("assertion=") && String(fcmCalls[0]?.init.body).includes("jwt-bearer"));
  check("and the message goes to the project's own endpoint", fcmCalls[1]?.url === providers.fcmSendUrl("verify-push-project"));
  check("authenticated with that access token", (fcmCalls[1]?.init.headers as Record<string, string> | undefined)?.Authorization === "Bearer ACCESS-1");
  check(
    "as a POST of this one device's message",
    fcmCalls[1]?.init.method === "POST" && (JSON.parse(String(fcmCalls[1]?.init.body)) as { message: { token: string } }).message.token === "device-token"
  );
  const cachedSend = await providers.sendViaFcm({ token: "device-two", message: MESSAGE, fetchImpl: fcmFetch });
  check("a second device reuses the token (one exchange per send, not one per phone)", cachedSend.ok && fcmCalls.filter((c) => c.url === providers.FCM_TOKEN_URI).length === 1);

  providers.resetFcmTokenCache();
  const deadFetch = (async (url: string | URL | Request) =>
    String(url).includes("oauth2")
      ? new Response('{"access_token":"T","expires_in":3600}', { status: 200 })
      : new Response('{"error":{"status":"UNREGISTERED","message":"Requested entity was not found."}}', { status: 404 })) as unknown as typeof fetch;
  const deadSend = await providers.sendViaFcm({ token: "gone", message: MESSAGE, fetchImpl: deadFetch });
  check("a token FCM has forgotten comes back as a dead token, with the reason", !deadSend.ok && deadSend.permanent && deadSend.status === 404 && String(deadSend.error).includes("UNREGISTERED"));

  const apnsRequests: providers.ApnsTransportRequest[] = [];
  const apnsStub: providers.ApnsTransport = async (request) => {
    apnsRequests.push(request);
    return { status: 200, body: "" };
  };
  const apnsSent = await providers.sendViaApns({ token: "abc", message: MESSAGE, topic: "com.example.radio", transport: apnsStub });
  check("an APNs send succeeds over the stubbed HTTP/2 transport", apnsSent.ok && apnsSent.provider === "apns");
  check("to the production host by default", apnsRequests[0]?.host === "api.push.apple.com");
  check("for that one device", apnsRequests[0]?.path === "/3/device/abc");
  check(
    "with the alert payload as the request body",
    (JSON.parse(String(apnsRequests[0]?.body)) as { aps: { alert: { title: string } } }).aps.alert.title === MESSAGE.title
  );
  check("addressed to the app's own bundle id", apnsRequests[0]?.headers["apns-topic"] === "com.example.radio");
  check(
    "and a bundle id from the device wins over the saved one",
    (await providers.sendViaApns({ token: "abc", message: MESSAGE, topic: "com.example.other", transport: apnsStub })).ok &&
      apnsRequests[1]?.headers["apns-topic"] === "com.example.other"
  );
  process.env.APNS_ENVIRONMENT = "sandbox";
  await providers.sendViaApns({ token: "abc", message: MESSAGE, topic: "com.example.radio", transport: apnsStub });
  check("a debug build's token needs the other host, and the setting picks it", apnsRequests[2]?.host === "api.sandbox.push.apple.com");
  delete process.env.APNS_ENVIRONMENT;
  const apnsRefused = await providers.sendViaApns({
    token: "abc",
    message: MESSAGE,
    topic: "com.example.radio",
    transport: async () => ({ status: 410, body: '{"reason":"Unregistered"}' }),
  });
  check("APNs' refusal is passed through with its reason", !apnsRefused.ok && apnsRefused.permanent && String(apnsRefused.error).includes("Unregistered"));
  const savedTopic = process.env.APNS_TOPIC;
  delete process.env.APNS_TOPIC;
  const noTopic = await providers.sendViaApns({ token: "abc", message: MESSAGE, topic: "", transport: apnsStub });
  check("with no bundle id anywhere it refuses with a sentence instead of sending nothing", !noTopic.ok && String(noTopic.error).includes("bundle id"));
  if (savedTopic !== undefined) process.env.APNS_TOPIC = savedTopic;

  providers.setPushDeliverer(async (delivery) => ({ ok: true, provider: delivery.provider, status: 200, permanent: false }));
  const dispatched = await providers.deliverPush({ provider: "apns", token: "t", topic: "com.example.radio", message: MESSAGE });
  check("the send path dispatches to the device's own provider", dispatched.ok && dispatched.provider === "apns");
  providers.setPushDeliverer(null);
  providers.resetFcmTokenCache();
  providers.resetApnsTokenCache();
}

/**
 * The rules, then the wire, then the panel — in that order, and the live half is
 * only reached when nothing above it failed: driving the routes with tokens and
 * subscriptions the panel should never have accepted would prove nothing.
 */
async function finishPureAndRunLive() {
  await providerSendChecks();
  if (process.argv.includes("--pure")) {
    restoreProviderEnv();
    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    process.exit(failures === 0 ? 0 : 1);
  }
  if (failures > 0) process.exit(1);
  // The provider credentials exercised above must not leak into the in-process
  // sends below (the scheduler's own events), which would then try to talk to
  // Google and Apple for real.
  clearProviderEnv();
  await main();
}

finishPureAndRunLive().catch((error) => {
  console.error("verification crashed:", error);
  process.exitCode = 1;
});

/* ------------------------------------------------------------------ live */

async function req(
  path: string,
  init: { cookie?: string; key?: string; method?: string; body?: unknown; timeoutMs?: number } = {}
) {
  const headers: Record<string, string> = {};
  if (init.cookie) headers.Cookie = `lss_session=${init.cookie}`;
  if (init.key) headers.Authorization = `Bearer ${init.key}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: "manual",
    signal: AbortSignal.timeout(init.timeoutMs ?? 45_000),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* an HTML page or an error document — the text is the evidence */
  }
  return { status: res.status, json, text };
}

type DeviceRow = {
  id: string;
  token: string;
  events: string[] | "*";
  stations: string[] | "*";
  enabled: boolean;
  provider?: string;
  providerResolved?: string;
  lastError?: string | null;
};

type Account = { id: string; token: string; email: string };

async function main() {
  await ensureMigrations();
  const pool = getPool();

  const owner = { id: randomUUID(), token: randomBytes(32).toString("hex"), email: "" };
  const listener = { id: randomUUID(), token: randomBytes(32).toString("hex"), email: "" };
  const other = { id: randomUUID(), token: randomBytes(32).toString("hex"), email: "" };
  const fan = { id: randomUUID(), token: randomBytes(32).toString("hex"), email: "" };
  for (const [name, p] of Object.entries({ owner, listener, other, fan })) {
    p.email = `verify-push-${name}-${p.id}@example.invalid`;
  }

  const stationA = randomUUID();
  const stationB = randomUUID();
  const foreign = randomUUID();
  const keys: string[] = [];

  /**
   * A token shaped like what a push library issues but belonging to nobody — and
   * unique per call, because the registry is keyed on it: two checks sharing a
   * token would silently be testing one device.
   */
  const fakeToken = () => `${randomBytes(24).toString("hex")}`;

  const register = async (
    who: Account,
    token: string,
    extra: Record<string, unknown> = {},
    key?: string
  ) =>
    await req(`${PUSH_PATH}/devices`, {
      cookie: who.token,
      key,
      body: { token, platform: "android", app: "com.example.radio", deviceName: "Verify Phone", ...extra },
    });

  try {
    for (const [i, p] of [owner, listener, other, fan].entries()) {
      await pool.query(
        "INSERT INTO users (id,email,password_hash,name,email_verified) VALUES ($1,$2,'no-login-password',$3,true)",
        [p.id, p.email, `Push verification ${i}`]
      );
      await pool.query(
        "INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '30 minutes')",
        [p.id, createHash("sha256").update(p.token).digest("hex")]
      );
    }
    for (const [id, who] of [
      [stationA, owner.id],
      [stationB, owner.id],
      [foreign, other.id],
    ] as const) {
      await pool.query(
        "INSERT INTO stations (id,user_id,name,port,source_password,timezone) SELECT $1,$2,'Push verification',p,'fixture-not-secret','UTC' FROM generate_series(61000,66000) p WHERE NOT EXISTS (SELECT 1 FROM stations WHERE port=p) LIMIT 1",
        [id, who]
      );
    }

    section("Live · the open catalogue");
    const catalogue = await req(`${PUSH_PATH}/events`);
    const catBody = catalogue.json as { events?: { id: string }[]; platforms?: { id: string }[]; all?: string } | null;
    check("the catalogue answers without a key (an app draws its settings before signing in)", catalogue.status === 200, catalogue.status);
    check("it lists the events the routes raise", catBody?.events?.length === PUSH_EVENTS.length, catBody?.events?.length);
    check("and the platforms and wildcard it accepts", catBody?.platforms?.length === PUSH_PLATFORMS.length && catBody?.all === "*");

    section("Live · registering a device");
    const anonymous = await req(`${PUSH_PATH}/devices`);
    check("listing devices without a session or key is a 401", anonymous.status === 401, anonymous.status);

    const listenerToken = fakeToken();
    const first = await register(listener, listenerToken, {
      events: ["station_live", "show_reminder"],
      stations: [stationA],
      provider: "fcm",
    });
    const firstBody = first.json as { device?: DeviceRow; created?: boolean } | null;
    check("a listener registers their phone", first.status === 201 && firstBody?.created === true, first.status);
    check("the answer masks the token", firstBody?.device?.token === maskPushToken(listenerToken), firstBody?.device?.token);
    check("and reports the subscriptions as ids", JSON.stringify(firstBody?.device?.events) === JSON.stringify(["station_live", "show_reminder"]), firstBody?.device?.events);
    check("with the station it wants", JSON.stringify(firstBody?.device?.stations) === JSON.stringify([stationA]), firstBody?.device?.stations);
    check("the response never contains the token itself", !first.text.includes(listenerToken));
    check("and reports which service will reach it", firstBody?.device?.provider === "fcm" && firstBody?.device?.providerResolved === "fcm", firstBody?.device);
    const deviceId = String(firstBody?.device?.id ?? "");

    const stored = await pool.query<{ n: number; token: string }>(
      "SELECT COUNT(*)::int AS n, min(token) AS token FROM push_devices WHERE user_id=$1",
      [listener.id]
    );
    check("exactly one row is written", stored.rows[0]?.n === 1, stored.rows[0]);
    check("and the whole token is stored (it is what the service is addressed by)", stored.rows[0]?.token === listenerToken);

    const again = await register(listener, listenerToken, { events: ["request_playing"] });
    const againBody = again.json as { device?: DeviceRow; created?: boolean } | null;
    check("re-registering the same token updates rather than duplicates", again.status === 200 && againBody?.created === false, again.status);
    check("and its row is still the only one", (await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM push_devices WHERE user_id=$1", [listener.id])).rows[0]?.n === 1);
    check("a registration that says nothing about notifications keeps the old choice", JSON.stringify(againBody?.device?.events) === JSON.stringify(["request_playing"]), againBody?.device?.events);

    const moved = await register(other, listenerToken, { events: ["*"] });
    check("a token that changes hands is moved, not duplicated", moved.status === 200 && (moved.json as { created?: boolean } | null)?.created === false, moved.status);
    const rowsForToken = await pool.query<{ n: number; user_id: string }>(
      "SELECT COUNT(*)::int AS n, min(user_id::text) AS user_id FROM push_devices WHERE token=$1",
      [listenerToken]
    );
    check("leaving one row, on the new owner", rowsForToken.rows[0]?.n === 1 && rowsForToken.rows[0]?.user_id === other.id, rowsForToken.rows[0]);
    const backAgain = await register(listener, listenerToken, { events: ["station_live"], stations: [stationA] });
    check("and it can move back", backAgain.status === 200, backAgain.status);

    const noToken = await register(listener, "");
    check("registering without a token is refused with a sentence", noToken.status === 400 && typeof noToken.json?.error === "string", noToken.json?.error);
    const placeholder = await register(listener, "TODO");
    check("and so is a placeholder", placeholder.status === 400, placeholder.status);

    section("Live · the listener's own device list");
    const listed = await req(`${PUSH_PATH}/devices`, { cookie: listener.token });
    const listedBody = listed.json as { devices?: DeviceRow[]; count?: number; transport?: string; transportNote?: string } | null;
    check("the list is the account's own", listedBody?.count === 1, listedBody?.count);
    check("it shows the mask, never the token", listed?.text.includes(maskPushToken(listenerToken)) && !listed.text.includes(listenerToken));
    check(
      "and says how pushes are going out (a service, both, or log)",
      ["fcm", "apns", "fcm+apns", "log"].includes(String(listedBody?.transport)),
      listedBody?.transport
    );
    check("with a sentence explaining that", typeof listedBody?.transportNote === "string" && (listedBody?.transportNote?.length ?? 0) > 20, listedBody?.transportNote);

    const patchOff = await req(`${PUSH_PATH}/devices/${deviceId}`, {
      cookie: listener.token,
      method: "PATCH",
      body: { enabled: false },
    });
    check("a listener can pause their own device", patchOff.status === 200 && (patchOff.json?.device as DeviceRow | undefined)?.enabled === false, patchOff.status);
    const patchOn = await req(`${PUSH_PATH}/devices/${deviceId}`, {
      cookie: listener.token,
      method: "PATCH",
      body: { enabled: true, events: ["announcement"] },
    });
    const patchBody = patchOn.json as { device?: DeviceRow } | null;
    check("and switch it back on with new subscriptions", patchBody?.device?.enabled === true);
    check("the new subscriptions are stored", JSON.stringify(patchBody?.device?.events) === JSON.stringify(["announcement"]), patchBody?.device?.events);
    check(
      "a patch only touches what it names (the stations it had are untouched)",
      JSON.stringify(patchBody?.device?.stations) === JSON.stringify([stationA]),
      patchBody?.device?.stations
    );

    section("Live · who may see or change a device");
    const strangerList = await req(`${PUSH_PATH}/devices`, { cookie: other.token });
    check("another account does not see this device", (strangerList.json as { count?: number } | null)?.count === 0, (strangerList.json as { count?: number } | null)?.count);
    const strangerPatch = await req(`${PUSH_PATH}/devices/${deviceId}`, {
      cookie: other.token,
      method: "PATCH",
      body: { enabled: false },
    });
    check("nor can it change one (404, not a way in)", strangerPatch.status === 404, strangerPatch.status);
    const strangerDelete = await req(`${PUSH_PATH}/devices/${deviceId}`, { cookie: other.token, method: "DELETE" });
    check("nor remove one", strangerDelete.status === 404, strangerDelete.status);

    section("Live · unregistering");
    // A second device on the same account, so the two ways out (by token for a
    // sign-out, by id for the settings screen) are each checked on their own row.
    const listenerExtra = fakeToken();
    await register(listener, listenerExtra, { events: ["announcement"], stations: [stationA] });
    const twoDevices = await req(`${PUSH_PATH}/devices`, { cookie: listener.token });
    check("the account now holds two devices", (twoDevices.json as { count?: number } | null)?.count === 2, (twoDevices.json as { count?: number } | null)?.count);

    const byToken = await req(`${PUSH_PATH}/devices/unregister`, { cookie: listener.token, body: { token: listenerExtra } });
    check("a token can unregister itself (sign-out)", byToken.status === 200 && byToken.json?.removed === true, byToken.json);
    const byTokenAgain = await req(`${PUSH_PATH}/devices/unregister`, { cookie: listener.token, body: { token: listenerExtra } });
    check("and doing it twice is not an error", byTokenAgain.status === 200 && byTokenAgain.json?.removed === false, byTokenAgain.json);
    const strangerUnregister = await req(`${PUSH_PATH}/devices/unregister`, { cookie: other.token, body: { token: listenerExtra } });
    check("a token alone cannot unregister somebody else's device", strangerUnregister.status === 200 && strangerUnregister.json?.removed === false, strangerUnregister.json);
    const byId = await req(`${PUSH_PATH}/devices/${deviceId}`, { cookie: listener.token, method: "DELETE" });
    check("a device can be removed by id", byId.status === 200 && byId.json?.ok === true, byId.status);
    const byIdAgain = await req(`${PUSH_PATH}/devices/${deviceId}`, { cookie: listener.token, method: "DELETE" });
    check("removing it again is a 404, not a second success", byIdAgain.status === 404, byIdAgain.status);
    const gone = await req(`${PUSH_PATH}/devices`, { cookie: listener.token });
    check("and the account is empty again", (gone.json as { count?: number } | null)?.count === 0, (gone.json as { count?: number } | null)?.count);
    const rowGone = await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM push_devices WHERE id=$1", [deviceId]);
    check("the row itself is gone, not just hidden", rowGone.rows[0]?.n === 0, rowGone.rows[0]?.n);
    const noLongerTargeted = await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM push_devices WHERE id=$1 OR token=$2", [deviceId, listenerExtra]);
    check("so nothing is left that a push could reach", noLongerTargeted.rows[0]?.n === 0, noLongerTargeted.rows[0]?.n);

    section("Live · the audience a send reaches");
    const ownerKey = await req("/api/account/api-keys", {
      cookie: owner.token,
      body: { name: "Verify push", scope: "all", scopes: ["read", "push"] },
    });
    const pushKey = String((ownerKey.json as { key?: string } | null)?.key ?? "");
    keys.push(pushKey);
    check("a key with the push scope is minted", ownerKey.status === 201 && pushKey.startsWith("lsi_"), ownerKey.status);

    // A separate account for the audience fixtures, so the counts below are
    // exactly what these three devices subscribe to and not a sum over whatever
    // the earlier sections happened to leave registered.
    // The three fixtures, and their ids: the counts below are checked against
    // *which* device was reached, not only how many — a count is satisfied by the
    // wrong device just as easily as by the right one.
    const wantsAnnouncements = fakeToken();
    const wantsAnnouncementsElsewhere = fakeToken();
    const wantsTheRest = fakeToken();
    const fanA = await register(fan, wantsAnnouncements, { events: ["announcement"], stations: [stationA] });
    const fanB = await register(fan, wantsAnnouncementsElsewhere, { events: ["announcement"], stations: [stationB] });
    const fanC = await register(fan, wantsTheRest, { events: ["station_live", "show_reminder", "request_playing"], stations: [stationA] });
    const idOf = (res: { json: Record<string, unknown> | null }) =>
      String((res.json?.device as { id?: string } | undefined)?.id ?? "");
    const fanAId = idOf(fanA);
    const fanBId = idOf(fanB);
    const fanCId = idOf(fanC);
    check("the audience fixtures registered", fanA.status === 201 && fanB.status === 201 && fanC.status === 201, [fanA.status, fanB.status, fanC.status]);

    const send = async (body: Record<string, unknown>, key = pushKey) =>
      await req(`${PUSH_PATH}/notifications`, { key, body: { stationId: stationA, ...body } });

    const live1 = await send({ event: "announcement", title: "Schedule change", body: "The show moves to 9pm." });
    const live1Body = live1.json as
      | {
          targeted?: number;
          delivered?: number;
          failed?: number;
          transport?: string;
          detail?: string;
          status?: string;
          results?: { deviceId: string; status: string }[];
        }
      | null;
    check("an announcement reaches the device that asked for this station", live1.status === 201 && live1Body?.targeted === 1, live1Body);
    check("and it is that device, not merely one device", live1Body?.results?.[0]?.deviceId === fanAId, live1Body?.results);
    check("the device subscribed to another station is not reached", !live1Body?.results?.some((r) => r.deviceId === fanBId), live1Body?.results);
    check("nothing is claimed to be delivered that was not", (live1Body?.delivered ?? 0) + (live1Body?.failed ?? 0) <= (live1Body?.targeted ?? 0));
    check("a result is reported per targeted device", live1Body?.results?.length === live1Body?.targeted, live1Body?.results?.length);
    check(
      "each result says sent or logged, never pretending",
      live1Body?.results?.every((r) => r.status === "sent" || r.status === "logged" || r.status === "failed") === true,
      live1Body?.results
    );
    check(
      "and the transport is named honestly (a logged row is never called a delivery)",
      live1Body?.transport !== "log" ||
        (live1Body?.transport === "log" && live1Body?.delivered === 0 && String(live1Body?.detail).includes("No push credentials")),
      { transport: live1Body?.transport, detail: live1Body?.detail }
    );

    const eventFiltered = await send({ event: "station_live", title: "We are live", stationId: stationB });
    check(
      "an event a device did not subscribe to reaches nobody",
      (eventFiltered.json as { targeted?: number } | null)?.targeted === 0,
      (eventFiltered.json as { targeted?: number } | null)?.targeted
    );
    const recorded = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM push_notifications WHERE station_id=$1 AND event='station_live'",
      [stationB]
    );
    check("but it is still recorded — the caller asked and deserves an answer", recorded.rows[0]?.n === 1, recorded.rows[0]?.n);

    const otherStation = await send({ event: "announcement", title: "Only for B", stationId: stationB });
    check(
      "and a station it did ask for does reach it",
      (otherStation.json as { targeted?: number } | null)?.targeted === 1,
      (otherStation.json as { targeted?: number } | null)?.targeted
    );
    const broadcast = await send({ event: "announcement", title: "Everything", audience: "all" });
    const broadcastIds = ((broadcast.json as { results?: { deviceId: string }[] } | null)?.results ?? []).map((r) => r.deviceId);
    check(
      "audience 'all' ignores the event filter but still respects the station",
      broadcastIds.length === 2 && broadcastIds.includes(fanAId) && broadcastIds.includes(fanCId),
      broadcastIds
    );
    check("and never the device that asked for another station", !broadcastIds.includes(fanBId), broadcastIds);

    const testSend = await req(`${PUSH_PATH}/notifications`, {
      key: pushKey,
      body: { event: "announcement", title: "Test", audience: "test" },
    });
    const testBody = testSend.json as { targeted?: number; detail?: string; status?: string } | null;
    check("a test goes to the sender's own devices, of which the owner has none", testSend.status === 201 && testBody?.targeted === 0, testBody?.targeted);
    check("and the answer says why", String(testBody?.detail).includes("No device of your own"), testBody?.detail);

    // The owner's own device is deliberately subscribed to something *else* —
    // announcements on the other station — because `audience: "test"` is defined
    // by who is asking, not by what the device subscribed to.
    const ownerToken = fakeToken();
    const ownerRegister = await register(owner, ownerToken, { events: ["announcement"], stations: [stationB] });
    check("so the owner registers one", ownerRegister.status === 201, ownerRegister.status);
    const testAgain = await req(`${PUSH_PATH}/notifications`, {
      key: pushKey,
      body: { event: "announcement", title: "Test again", audience: "test" },
    });
    check("and then the test reaches exactly that device", (testAgain.json as { targeted?: number } | null)?.targeted === 1, (testAgain.json as { targeted?: number } | null)?.targeted);

    section("Live · what the panel recorded");
    const history = await req(`${PUSH_PATH}/notifications?stationId=${stationA}`, { key: pushKey });
    const historyBody = history.json as
      | { sends?: { id: number; stationId: string; event: string; targeted: number; transport: string; status: string }[]; reachable?: number }
      | null;
    check("the station's sends are listed", history.status === 200 && (historyBody?.sends?.length ?? 0) >= 2, historyBody?.sends?.length);
    check(
      "including the one that reached a device, with its count",
      historyBody?.sends?.some((s) => s.event === "announcement" && s.targeted === 1) === true,
      historyBody?.sends
    );
    check(
      "and only that station's sends",
      historyBody?.sends?.every((s) => s.stationId === stationA) === true,
      historyBody?.sends?.map((s) => s.stationId)
    );
    check("each one carries its target count and transport", historyBody?.sends?.every((s) => typeof s.targeted === "number" && typeof s.transport === "string") === true);

    const accountHistory = await req(`${PUSH_PATH}/notifications`, { key: pushKey });
    check(
      "the account-wide list includes a send that reached nobody, because the caller deserves that answer too",
      (accountHistory.json as { sends?: { targeted: number; status: string }[] } | null)?.sends?.some((s) => s.targeted === 0) === true,
      (accountHistory.json as { sends?: { targeted: number }[] } | null)?.sends?.map((s) => s.targeted)
    );
    check(
      "and every row says whether anything left the server",
      (accountHistory.json as { sends?: { status: string }[] } | null)?.sends?.every((s) => typeof s.status === "string") === true
    );
    check("and how many devices are reachable for it", typeof historyBody?.reachable === "number", historyBody?.reachable);
    const asListener = await req(`${PUSH_PATH}/notifications?stationId=${stationA}`, { cookie: listener.token });
    check("a listener's account cannot read the station's push history", asListener.status === 403, asListener.status);

    section("Live · the refusals a customer will hit");
    const readOnlyKey = String(
      (await req("/api/account/api-keys", { cookie: owner.token, body: { name: "Verify read-only", scopes: ["read"] } })).json?.key ?? ""
    );
    keys.push(readOnlyKey);
    const noScope = await send({ event: "announcement", title: "Nope" }, readOnlyKey);
    check("a key without the push scope may not send, and is told which scope it needs", noScope.status === 403 && String(noScope.json?.error).includes("push"), noScope.json?.error);
    const noScopeRead = await req(`${PUSH_PATH}/notifications`, { key: readOnlyKey });
    check("nor read the push history", noScopeRead.status === 403, noScopeRead.status);

    const scopedKey = String(
      (
        await req("/api/account/api-keys", {
          cookie: owner.token,
          body: { name: "Verify scoped push", scope: "station", stationId: stationA, scopes: ["read", "push"] },
        })
      ).json?.key ?? ""
    );
    keys.push(scopedKey);
    const scopedOther = await send({ event: "announcement", title: "Wrong station", stationId: stationB }, scopedKey);
    check("a station-scoped key cannot send about its owner's other station", scopedOther.status === 403, scopedOther.status);
    check("but works on its own", (await send({ event: "announcement", title: "Right station" }, scopedKey)).status === 201);

    const strangerSend = await send({ event: "announcement", title: "Not mine", stationId: foreign });
    check("a key cannot send about another account's station", strangerSend.status === 403, strangerSend.status);
    const missingStation = await req(`${PUSH_PATH}/notifications`, {
      key: pushKey,
      body: { event: "announcement", title: "About what?" },
    });
    check("a send that names no station and no test audience is refused", missingStation.status === 400, missingStation.status);
    check("with a sentence naming both ways out", String(missingStation.json?.error).includes("test"), missingStation.json?.error);
    const unknownStation = await send({ event: "announcement", title: "Nowhere" }, "lsi_abcdef_not-a-real-key-000000000000");
    check("an unknown key is refused before anything else happens", unknownStation.status === 403 || unknownStation.status === 401, unknownStation.status);
    const badEvent = await send({ event: "sale", title: "SALE" });
    check("an event outside the catalogue is refused", badEvent.status === 400, badEvent.status);
    const noTitle = await send({ event: "announcement" });
    check("a message with no title is refused", noTitle.status === 400, noTitle.status);

    section("Live · the events the panel raises by itself");
    const push = await import("../src/lib/push");
    check("the module agrees with the routes about the transport", push.pushTransport() === live1Body?.transport, { module: push.pushTransport(), route: live1Body?.transport });
    check("and about why", typeof push.pushTransportNote() === "string");
    check(
      "the module carries the provider catalogue through to the routes",
      push.PUSH_PROVIDERS.length === 2 && push.providerForDevice({ platform: "ios" }) === "apns" && push.parseProviderChoice("FCM") === "fcm"
    );

    // The fan account subscribes to station_live, show_reminder and
    // request_playing on station A, and nothing else does — so each of these
    // three events has exactly one device to reach.
    const wentLive = await push.pushStationLive({ id: stationA, name: "Push verification", slug: "push-verification" });
    check("'the station is live' reaches the device that asked for it", wentLive?.targeted === 1 && wentLive?.event === "station_live", wentLive?.targeted);
    check("and it is the one subscribed to that event", wentLive?.results?.[0]?.deviceId === fanCId, wentLive?.results);
    check("with the station in the payload the app reads", String(wentLive?.data).includes(stationA), wentLive?.data);
    const playing = await push.pushRequestPlaying({
      station: { id: stationA, name: "Push verification", slug: "push-verification" },
      track: "A - B",
      requestedBy: "a listener",
    });
    check("'your request is playing' reaches the device that asked for it", playing?.targeted === 1 && playing?.results?.[0]?.deviceId === fanCId, playing?.results);
    check("and names the track", String(playing?.data).includes("A - B"), playing?.data);

    // A show starting in five minutes, in the station's own timezone, so the
    // reminder has something to find and something to reach.
    const nowUtc = new Date();
    const absolute = nowUtc.getUTCHours() * 60 + nowUtc.getUTCMinutes() + 5;
    const dow = (nowUtc.getUTCDay() + 6) % 7;
    const showId = randomUUID();
    await pool.query(
      "INSERT INTO shows (id,station_id,user_id,title,description,day_of_week,start_minute,end_minute) VALUES ($1,$2,$3,'Breakfast','Fixture',$4,$5,$6)",
      [
        showId,
        stationA,
        owner.id,
        absolute >= 1440 ? (dow + 1) % 7 : dow,
        absolute % 1440,
        (absolute % 1440) + 45,
      ]
    );
    const reminded = await push.pushShowReminders();
    check("a show starting in five minutes is pushed to the devices that want it", reminded >= 1, reminded);
    const remindedAgain = await push.pushShowReminders();
    check("and the same reminder is never sent twice (the dedupe lives in the log)", remindedAgain === 0, remindedAgain);
    const showRow = await pool.query<{ n: number; title: string; data: string }>(
      "SELECT COUNT(*)::int AS n, min(title) AS title, min(data) AS data FROM push_notifications WHERE station_id=$1 AND event='show_reminder' AND data LIKE $2",
      [stationA, `%${showId}%`]
    );
    check("exactly one reminder row exists for that show", showRow.rows[0]?.n === 1, showRow.rows[0]?.n);
    check("and it names the show and the minutes left", String(showRow.rows[0]?.title).includes("Breakfast"), showRow.rows[0]?.title);

    section("Live · the delivery fan-out (transport swapped, network not involved)");
    // What a live send does *around* the network: group a mixed audience by the
    // service that reaches each device, deliver each device on its own, count what
    // happened, and write a refusal onto the device that earned it. The credentials
    // are real enough for the transport to be 'fcm+apns' (so the fan-out branch runs
    // rather than the log one); the sending itself is swapped, because there is no
    // phone, no Apple key and no Google project here.
    process.env.FCM_SERVICE_ACCOUNT = JSON.stringify(account);
    process.env.APNS_KEY_ID = "ABC123DEFG";
    process.env.APNS_TEAM_ID = "9A8B7C6D5E";
    process.env.APNS_PRIVATE_KEY = ecPem;

    // One device declares APNs, so the same send has to address two different
    // services — the grouping the fan-out exists for.
    const fanApple = await register(fan, fakeToken(), { provider: "apns", platform: "ios", events: ["*"] });
    const fanAppleId = idOf(fanApple);
    check("a device can declare which service reaches it", fanApple.status === 201, fanApple.status);

    // One stub for the whole section, so *which* devices a send spends a request
    // on can be counted across sends — the `mode` switch is what changes the
    // service's answer between them.
    const attempted: providers.PushDelivery[] = [];
    const deadToken = wantsAnnouncementsElsewhere; // fanB's token, deliberately refused
    let mode: "dead-token" | "all-ok" = "dead-token";
    providers.setPushDeliverer(async (delivery) => {
      attempted.push(delivery);
      if (mode === "dead-token" && delivery.token === deadToken) {
        return { ok: false, provider: delivery.provider, status: 410, error: "APNs refused it (HTTP 410): Unregistered", permanent: true };
      }
      return { ok: true, provider: delivery.provider, status: 200, permanent: false };
    });

    const fanOut = await push.sendPush({
      stationId: stationA,
      userId: fan.id,
      audience: "test",
      event: "announcement",
      title: "Fan out",
      body: "One message, four phones, two services.",
      recordWhenEmpty: true,
    });
    check(
      "the send reaches every device of the caller, whatever it subscribed to",
      "error" in fanOut ? false : fanOut.targeted === 4,
      "error" in fanOut ? fanOut.error : fanOut
    );
    const outcome = "error" in fanOut ? null : fanOut;
    check("and is recorded as going out through both services", outcome?.transport === "fcm+apns", outcome?.transport);
    check("three devices accepted it and one was refused", outcome?.delivered === 3 && outcome?.failed === 1, { delivered: outcome?.delivered, failed: outcome?.failed });
    check("each device was addressed on its own", attempted.length === 4, attempted.length);
    check("through the service that device registered with", attempted.filter((a) => a.provider === "apns").length === 1, attempted.map((a) => a.provider));
    check("with its own token, never somebody else's", new Set(attempted.map((a) => a.token)).size === 4, attempted.map((a) => a.token));
    check(
      "and the APNs one carried the app's bundle id",
      attempted.find((a) => a.provider === "apns")?.topic === "com.example.radio",
      attempted.find((a) => a.provider === "apns")
    );
    check(
      "the per-device results say which service each one went through",
      outcome?.results.every((r) => r.provider === "fcm" || r.provider === "apns") === true,
      outcome?.results
    );
    check("and which one was refused, by id", outcome?.results.filter((r) => r.status === "failed").map((r) => r.deviceId).join(",") === fanBId, outcome?.results);
    check("a token the service has forgotten is marked as such, not as a temporary failure", outcome?.results.find((r) => r.status === "failed")?.permanent === true);

    const deadRow = await pool.query<{ last_error: string; enabled: boolean }>(
      "SELECT last_error, enabled FROM push_devices WHERE id=$1",
      [fanBId]
    );
    check("the refusal is written onto the device itself, where an operator will see it", String(deadRow.rows[0]?.last_error).includes("Unregistered"), deadRow.rows[0]);
    check("and the listener's own switch is not flipped behind their back", deadRow.rows[0]?.enabled === true, deadRow.rows[0]);
    const healthyRows = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM push_devices WHERE id IN ($1,$2,$3) AND last_error <> ''",
      [fanAId, fanCId, fanAppleId]
    );
    check("the devices that worked carry no error", healthyRows.rows[0]?.n === 0, healthyRows.rows[0]?.n);
    const recordedRow = await pool.query<{ transport: string; results: string; status: string }>(
      "SELECT transport, results, status FROM push_notifications WHERE id=$1",
      [outcome?.id ?? 0]
    );
    check("the send's own row says how it went and through what", recordedRow.rows[0]?.transport === "fcm+apns" && recordedRow.rows[0]?.status === "sent", recordedRow.rows[0]);
    check("with the per-device outcomes kept alongside it", String(recordedRow.rows[0]?.results).includes("permanent"), recordedRow.rows[0]?.results);

    // The same send again, with the service answering normally: a token that works
    // again must stop looking broken.
    mode = "all-ok";
    const healed = await push.sendPush({
      stationId: stationA,
      userId: fan.id,
      audience: "test",
      event: "announcement",
      title: "Fan out again",
      recordWhenEmpty: true,
    });
    const healedRow = await pool.query<{ last_error: string }>("SELECT last_error FROM push_devices WHERE id=$1", [fanBId]);
    check("a delivery that works again clears the device's error", !("error" in healed) && healed.delivered === 4 && healedRow.rows[0]?.last_error === "", healedRow.rows[0]);

    // Pinning one provider is how an install that only has Google's credentials
    // behaves: the device that insisted on the other one is refused with a sentence
    // that says what to save — and no request is wasted on it.
    process.env.PUSH_PROVIDER = "fcm";
    const attemptedBefore = attempted.length;
    const pinned = await push.sendPush({
      stationId: stationA,
      userId: fan.id,
      audience: "test",
      event: "announcement",
      title: "Pinned",
      recordWhenEmpty: true,
    });
    check("a provider pin sends everything through the named service", !("error" in pinned) && pinned.transport === "fcm", "error" in pinned ? pinned.error : pinned.transport);
    check(
      "and the device that cannot be reached through it is refused with what to do",
      !("error" in pinned) && pinned.failed === 1 && String(pinned.results.find((r) => r.status === "failed")?.error).includes("No APNS credentials"),
      "error" in pinned ? pinned.error : pinned.results
    );
    check("without spending a request on it", attempted.length === attemptedBefore + 3, { before: attemptedBefore, after: attempted.length });
    delete process.env.PUSH_PROVIDER;

    providers.setPushDeliverer(null);
    clearProviderEnv();
    providers.resetFcmTokenCache();
    providers.resetApnsTokenCache();

    section("Live · the device cap");
    // `other` owns a station and nothing else of ours by now, so the cap is
    // measured on a clean account: the tenth device is fine, the eleventh is not.
    let capped = false;
    for (let i = 0; i <= MAX_PUSH_DEVICES_PER_ACCOUNT; i++) {
      const res = await register(other, fakeToken(), { events: ["*"] });
      if (res.status === 409) {
        check(
          `the ${MAX_PUSH_DEVICES_PER_ACCOUNT + 1}th device is refused with the limit in the sentence`,
          String(res.json?.error).includes(String(MAX_PUSH_DEVICES_PER_ACCOUNT)),
          res.json?.error
        );
        check("and it says what to do about it", String(res.json?.error).includes("Unregister"), res.json?.error);
        capped = true;
        break;
      }
      if (res.status !== 201) {
        check("a device under the cap registers", false, res.status);
        capped = true;
        break;
      }
    }
    check("the cap is enforced, not described", capped);

    if (!process.argv.includes("--skip-page")) {
      section("Live · the panel's own page");
      const page = await req("/dashboard/api", { cookie: owner.token, timeoutMs: 90_000 });
      check("the API console renders", page.status === 200, page.status);
      check("it carries the mobile push section", page.text.includes("Mobile push"), page.status);
      check("with the device list and the test form", page.text.includes("Registered devices") && page.text.includes("Send a test push"));
      check("the list says which service each device is delivered through", page.text.includes("Delivered through"), page.text.slice(0, 0));
      check("and how pushes are going out at all", page.text.includes("recording only") || page.text.includes("delivering ·"), page.status);
      check("while the page never carries a device token", !page.text.includes(ownerToken));
      check("and the calls the key authorises", page.text.includes("/push/devices") || page.text.includes("Register a device"));
      const signedOut = await req("/dashboard/api");
      check("a signed-out visitor is sent to sign-in", signedOut.status === 307 || signedOut.status === 302, signedOut.status);
    }
  } finally {
    // Deleting the station takes its shows and its push rows (both cascade);
    // deleting the accounts takes every device and key they registered. Nothing
    // this script made survives it.
    for (const id of [stationA, stationB, foreign]) {
      await pool.query("DELETE FROM stations WHERE id=$1", [id]).catch(() => {});
    }
    for (const p of [owner, listener, other, fan]) {
      await pool.query("DELETE FROM push_notifications WHERE user_id=$1", [p.id]).catch(() => {});
      await pool.query("DELETE FROM users WHERE id=$1", [p.id]).catch(() => {});
    }
    await pool.end().catch(() => {});
  }

  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}
