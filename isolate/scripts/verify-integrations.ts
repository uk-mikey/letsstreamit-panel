/**
 * Verify the optional integrations (features 1–13) without touching the network.
 *
 * Every module in src/lib reads its keys from process.env at call time and talks
 * HTTP through the global fetch, so this script intercepts fetch, asserts exactly
 * what each client sends (URL, method, headers, body) and feeds back the shape the
 * real provider returns — including the response parsing on the way out.
 *
 * Run from the project root (tsx is fetched on demand, nothing is installed):
 *   npx tsx scripts/verify-integrations.ts
 *
 * Exits 0 when every check passes, 1 otherwise. It only ever sets keys for its
 * own process — your .env is untouched.
 */
// Static imports (not dynamic): the modules read process.env at call time, so
// setting keys below is enough, and the checks stay fully typed.
import * as registryMod from "../src/lib/integrations";
import * as uptime from "../src/lib/uptime";
import * as heartbeat from "../src/lib/heartbeat";
import * as mux from "../src/lib/mux";
import * as search from "../src/lib/search";
import * as support from "../src/lib/support";
import * as analytics from "../src/lib/analytics";
import * as newsletter from "../src/lib/newsletter";
import * as voice from "../src/lib/voice";
import * as callin from "../src/lib/callin";
import * as merch from "../src/lib/merch";
import * as enrich from "../src/lib/enrich";
import * as archive from "../src/lib/archive";
import * as tl from "../src/lib/transloadit";
import * as fp from "../src/lib/fingerprint";
import * as soundcloud from "../src/lib/soundcloud";
import * as mixcloud from "../src/lib/mixcloud";
import * as music from "../src/lib/music-platforms";
import * as store from "../src/lib/integration-env";
import * as errors from "../src/lib/errors";
import { INTEGRATION_KEYS } from "../src/lib/integration-keys";
import fs from "node:fs";

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
const calls: Call[] = [];
let responder: (c: Call) => {
  status?: number;
  json?: unknown;
  text?: string;
  binary?: Uint8Array;
  contentType?: string;
} = () => ({ status: 200, json: {} });

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init: Record<string, unknown> = {}) => {
  const url = typeof input === "string" ? input : String((input as { url?: string }).url ?? input);
  const headers: Record<string, string> = {};
  new Headers((init.headers as HeadersInit) ?? {}).forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  let body = "";
  const rawBody = init.body;
  if (typeof rawBody === "string") body = rawBody;
  else if (rawBody instanceof URLSearchParams) body = rawBody.toString();
  else if (typeof FormData !== "undefined" && rawBody instanceof FormData) {
    body = `[formdata:${[...rawBody.keys()].join(",")}]`;
  }
  const call: Call = { url, method: String(init.method ?? "GET"), headers, body };
  calls.push(call);
  const reply = responder(call);
  const status = reply.status ?? 200;
  if (reply.binary) {
    return new Response(reply.binary as unknown as BodyInit, {
      status,
      headers: { "Content-Type": reply.contentType ?? "application/octet-stream" },
    });
  }
  const text = reply.json !== undefined ? JSON.stringify(reply.json) : (reply.text ?? "");
  return new Response(text, { status, headers: { "Content-Type": "application/json" } });
}) as unknown as typeof fetch;

// --- keys for this run only -------------------------------------------------
process.env.UPTIMEROBOT_API_KEY = "ur-test-key";
process.env.CRONITOR_PING_KEY = "cron-test-key";
process.env.CRONITOR_MONITOR = "scheduler";
process.env.MEILI_HOST = "http://meili.test:7700";
process.env.MEILI_API_KEY = "meili-test-key";
process.env.CHATWOOT_URL = "http://chat.test";
process.env.CHATWOOT_API_ACCESS_TOKEN = "cw-test-token";
process.env.CHATWOOT_ACCOUNT_ID = "1";
process.env.CHATWOOT_INBOX_ID = "7";
process.env.CHATWOOT_WEBSITE_TOKEN = "cw-website-token";
process.env.POSTHOG_API_KEY = "ph-test-key";
process.env.BEEHIIV_API_KEY = "bh-test-key";
process.env.BEEHIIV_PUBLICATION_ID = "pub_test";
process.env.ELEVENLABS_API_KEY = "el-test-key";
process.env.CARTESIA_API_KEY = "ct-test-key";
process.env.VAPI_API_KEY = "vapi-test-key";
process.env.CALLIN_WEBHOOK_TOKEN = "callin-token";
process.env.CALLIN_PHONE_NUMBER = "+15550100";
process.env.SHOPIFY_STORE_DOMAIN = "shop.test";
process.env.SHOPIFY_STOREFRONT_TOKEN = "sf-test-token";
process.env.EXA_API_KEY = "exa-test-key";
process.env.MUX_TOKEN_ID = "mux-id";
process.env.MUX_TOKEN_SECRET = "mux-secret";
process.env.FINGERPRINT_API_KEY = "fp-secret";
process.env.FINGERPRINT_REGION = "eu";

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  PASS  ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : ` → ${JSON.stringify(detail).slice(0, 400)}`}`);
  }
}
function section(title: string) {
  calls.length = 0;
  console.log(`\n${title}`);
}

async function main() {
  // ---------------------------------------------------------------- 1 database
  section("1. Managed Postgres");
  process.env.DATABASE_URL = "postgres://user:secretpw@db.example.com:5432/lsi";
  const facts = registryMod.databaseFacts();
  // The plan has grown from 13 numbered features to 18 (SoundCloud/Mixcloud,
  // song recognition, MusicBrainz and lyrics were added), and one number may be
  // served by two vendors — the README lists both the AI liner engines and the
  // call-in line as 9, and both the offsite archive and Transloadit as 12 — so
  // what must hold is that the numbers run unbroken from 1 to the highest one in
  // use, not that each number appears exactly once.
  const slots = [...new Set(registryMod.INTEGRATIONS.map((i) => i.n))].sort((a, b) => a - b);
  const highest = slots[slots.length - 1];
  check(
    `registry numbers its slots 1–${highest} without gaps`,
    slots.length === highest && slots.every((n, i) => n === i + 1),
    registryMod.INTEGRATIONS.map((i) => `${i.n}:${i.id}`)
  );
  check("host/database parsed", facts.host === "db.example.com:5432" && facts.database === "lsi", facts);
  check("password never appears in the facts", !JSON.stringify(facts).includes("secretpw"), facts);
  check("managed follows DATABASE_URL", facts.managed === true);
  delete process.env.DATABASE_URL;
  check("falls back to the local default", registryMod.databaseFacts().managed === false);

  // ------------------------------------------------------------------ 2 uptime
  section("2. Uptime monitoring (UptimeRobot)");
  responder = (c) => {
    if (c.url.endsWith("/getMonitors")) {
      return {
        json: {
          stat: "ok",
          monitors: [
            { id: 1, friendly_name: "LetsStreamIt · panel", url: "https://panel.test/api/health", status: 2, type: 1, uptime: "99.980" },
            { id: 2, friendly_name: "LetsStreamIt · station:Old FM", url: "http://panel.test:8000/", status: 2, type: 1 },
          ],
        },
      };
    }
    if (c.url.endsWith("/getAccountDetails")) return { json: { stat: "ok", account: { monitor_limit: 50, up_monitors: 2 } } };
    return { json: { stat: "ok", monitor: { id: 3 } } };
  };
  const monitors = await uptime.listMonitors();
  check("form body carries api_key + format", calls[0].body.includes("api_key=ur-test-key") && calls[0].body.includes("format=json"), calls[0].body);
  check("monitors parsed", monitors.ok && monitors.monitors.length === 2, monitors);
  const summary = uptime.summarize(monitors.monitors);
  check("summary counts up", summary.up === 2 && summary.down === 0, summary);
  const account = await uptime.accountDetails();
  check("account limits parsed", account.monitorLimit === 50 && account.monitorsUsed === 2, account);
  calls.length = 0;
  const synced = await uptime.syncMonitors([
    { name: "LetsStreamIt · panel", url: "https://panel.test/api/health" },
    { name: "LetsStreamIt · station:New FM", url: "http://panel.test:8001/" },
  ]);
  const created = calls.find((c) => c.url.endsWith("/newMonitor"));
  const paused = calls.filter((c) => c.url.endsWith("/editMonitor") && c.body.includes("status=0"));
  check("creates missing monitors",    Boolean(created) && created !== undefined && created.body.includes("New+FM"), created && created.body);  const pauseBody = paused.length === 1 && paused[0] ? paused[0].body : undefined;
  check("pauses only the monitor whose station is gone (id 2)",
    paused.length === 1 && pauseBody !== undefined && pauseBody.includes("id=2"),
    paused.map((c) => c.body)
  );
  check("reports created + paused", synced.ok && synced.created.length === 1 && synced.paused.length === 1, synced);

  // --------------------------------------------------------------- 3 heartbeat
  section("3. Scheduler heartbeat (Cronitor)");
  responder = () => ({ text: "OK" });
  const pinged = await heartbeat.pingHeartbeat("complete", "tick ok");
  check("ping URL targets key + monitor", calls[0].url.startsWith("https://cronitor.link/p/cron-test-key/scheduler"), calls[0].url);
  check("ping carries state + message", calls[0].url.includes("state=complete") && calls[0].url.includes("msg=tick+ok"), calls[0].url);
  check("ping reports success", Boolean(pinged.ok && pinged.sent), pinged);
  await heartbeat.pingHeartbeat("fail", "engine reconcile failed");
  const hb = heartbeat.heartbeatStatus(60_000);
  check("local tick count + error tracked", hb.ticks >= 2 && hb.lastError === "engine reconcile failed", hb);

  // ------------------------------------------------------------------ 4 video
  section("4. Video delivery (Mux)");
  responder = (c) => {
    if (c.url.endsWith("/uploads")) return { json: { data: { id: "up_1", url: "https://storage.mux.test/put/up_1" } } };
    if (c.url.includes("/uploads/up_1")) return { json: { data: { id: "up_1", asset_id: "as_1", status: "asset_created" } } };
    return { json: { data: { id: "as_1", status: "ready", duration: 3600, playback_ids: [{ id: "pb_1", policy: "public" }] } } };
  };
  const upload = await mux.createDirectUpload("rec-123");
  const uploadBody = JSON.parse(calls[0].body);
  check("direct upload asks for public playback", uploadBody.new_asset_settings.playback_policy[0] === "public" && uploadBody.new_asset_settings.passthrough === "rec-123", uploadBody);
  check("direct upload uses basic auth", String(calls[0].headers.authorization).startsWith("Basic "), calls[0].headers);
  check("upload url returned", upload.uploadId === "up_1" && upload.uploadUrl === "https://storage.mux.test/put/up_1", upload);
  const up = await mux.getUpload("up_1");
  check("upload poll returns asset id", up.assetId === "as_1", up);
  const asset = await mux.getAsset("as_1");
  check("asset poll picks the public playback id", asset.asset?.playbackId === "pb_1" && asset.asset.status === "ready", asset);
  check("playback + thumbnail urls", mux.playbackUrl("pb_1") === "https://stream.mux.com/pb_1.m3u8" && mux.thumbnailUrl("pb_1").includes("pb_1"));

  // ----------------------------------------------------------------- 5 search
  section("5. Instant search (Meilisearch)");
  responder = (c) => {
    if (c.url.includes("/search")) return { json: { hits: [{ id: "s1", title: "Night Drive", artist: "Kavinsky" }] } };
    if (c.url.endsWith("/health")) return { json: { status: "available", version: "1.9.0" } };
    return { json: { taskUid: 1 } };
  };
  await search.ensureIndexes();
  check("indexes created with primaryKey id", calls[0].url === "http://meili.test:7700/indexes/stations" && calls[0].body.includes('"primaryKey":"id"'), calls[0]);
  check("searchable attributes configured", calls.some((c) => c.url.endsWith("/settings") && c.body.includes("searchableAttributes")));
  check("documents indexed", (await search.indexDocuments("media", [{ id: "m1" }])).indexed === 1);
  const stationHits = await search.searchStations("night");
  check("station hits parsed", stationHits?.[0]?.id === "s1", stationHits);
  const mediaHits = await search.searchMedia("station-1", "night");
  check("media search filters by station", calls.some((c) => c.url.includes("media/search") && c.body.includes('filter')), calls.at(-1)?.body);
  check("media hits parsed", mediaHits?.[0]?.title === "Night Drive", mediaHits);
  const health = await search.searchHealth();
  check("health reports version", health.ok && health.version === "1.9.0", health);

  // ---------------------------------------------------------------- 6 support
  section("6. Support inbox (Chatwoot)");
  responder = (c) => {
    if (c.url.includes("/contacts/search")) return { json: { payload: [] } };
    if (c.url.endsWith("/contacts")) return { json: { payload: { contact: { id: 42, email: "listener@test" } } } };
    if (c.url.includes("/conversations?")) return { json: { meta: { all_count: 3 } } };
    return { json: { id: 900 } };
  };
  check("widget config exposes the public token", support.widgetConfig()?.websiteToken === "cw-website-token", support.widgetConfig());
  const contact = await support.findOrCreateContact({ email: "listener@test", name: "Listener" });
  check("contact searched then created", contact.ok && contact.contactId === 42, contact);
  check("contact creation posts inbox_id + email", calls[1].body.includes('"inbox_id":7') && calls[1].body.includes("listener@test"), calls[1].body);
  const conv = await support.raiseConversation({ email: "listener@test", message: "Stream is silent", station: "Night FM" });
  const convCall = calls.at(-1);
  check("conversation created", conv.ok && conv.conversationId === 900, conv);
  const convCallBody = convCall != null && convCall.body != null ? convCall.body : "";
  check("conversation carries station + source_id", convCallBody.includes("Night FM") && convCallBody.includes("source_id"), convCallBody);
  check("chatwoot auth header used", convCall !== undefined && convCall.headers.api_access_token === "cw-test-token", convCall?.headers);
  const open = await support.openConversationCount();
  check("open conversation count parsed", open.ok && open.count === 3, open);

  // -------------------------------------------------------------- 7 analytics
  section("7. Product analytics (PostHog)");
  responder = () => ({ json: { status: 1 } });
  const captured = await analytics.capture("tune_in", "user-1", { stationId: "s1" });
  const phBody = JSON.parse(calls[0].body);
  check("posts to /capture/", calls[0].url.endsWith("/capture/"), calls[0].url);
  check("body carries event + distinct_id + properties", phBody.event === "tune_in" && phBody.distinct_id === "user-1" && phBody.properties.stationId === "s1", phBody);
  check("capture succeeds", captured.ok, captured);
  check("browser config never exposes the server key", JSON.stringify(analytics.publicAnalyticsConfig()) === "null" || !JSON.stringify(analytics.publicAnalyticsConfig()).includes("ph-test-key"));

  // ------------------------------------------------------------- 8 newsletter
  section("8. Newsletters (beehiiv / Buttondown)");
  responder = () => ({ json: { data: { id: "sub_1" } } });
  check("provider chosen from keys", newsletter.newsletterProvider() === "beehiiv", newsletter.newsletterProvider());
  check("bad address rejected before any request", (await newsletter.subscribeToProvider({ email: "nope" })).ok === false && calls.length === 0);
  check("validEmail gate", newsletter.validEmail("a@b.co") && !newsletter.validEmail("a@b"));
  const sub = await newsletter.subscribeToProvider({ email: "Listener@Test.com", stationName: "Night FM", source: "station-page" });
  const bhBody = JSON.parse(calls[0].body);
  check("beehiiv endpoint targets the publication", calls[0].url === "https://api.beehiiv.com/v2/publications/pub_test/subscriptions", calls[0].url);
  check("beehiiv body carries email + station field + reactivate", bhBody.email === "Listener@Test.com" && bhBody.custom_fields[0].value === "Night FM" && bhBody.reactivate_existing === true, bhBody);
  check("beehiiv bearer auth", calls[0].headers.authorization === "Bearer bh-test-key", calls[0].headers);
  check("subscribe ok", sub.ok && sub.provider === "beehiiv", sub);
  calls.length = 0;
  responder = () => ({ status: 409, json: { errors: [{ message: "exists" }] } });
  check("duplicate is not an error", (await newsletter.subscribeToProvider({ email: "dup@test.com" })).duplicate === true);
  delete process.env.BEEHIIV_API_KEY;
  process.env.BUTTONDOWN_API_KEY = "bd-test-key";
  calls.length = 0;
  responder = () => ({ json: { id: "b1" } });
  const bd = await newsletter.subscribeToProvider({ email: "bd@test.com", stationName: "Night FM" });
  const bdBody = JSON.parse(calls[0].body);
  check("Buttondown used when beehiiv absent", bd.provider === "buttondown" && calls[0].url === "https://api.buttondown.email/v1/subscribers", bd);
  check("Buttondown uses email_address + station tag", bdBody.email_address === "bd@test.com" && bdBody.tags.includes("station:Night FM"), bdBody);
  check("Buttondown token auth", calls[0].headers.authorization === "Token bd-test-key", calls[0].headers);
  delete process.env.BUTTONDOWN_API_KEY;

  // ------------------------------------------------------------------ 9 voice
  section("9. AI voice providers");
  check("priority picks ElevenLabs first", voice.voiceProvider() === "elevenlabs", voice.voiceProvider());
  check("all four providers reported", voice.voiceProviderStatus().length === 4);
  responder = () => ({ binary: new Uint8Array([0xff, 0xfb, 0x90]), contentType: "audio/mpeg" });
  const speech = await voice.synthesize("You are listening to Night FM");
  check("ElevenLabs endpoint + api key header", String(calls[0].url).startsWith("https://api.elevenlabs.io/v1/text-to-speech/") && calls[0].headers["xi-api-key"] === "el-test-key", calls[0].url);
  check("ElevenLabs body carries the text", JSON.parse(calls[0].body).text === "You are listening to Night FM");
  check("audio returned", speech.ok && speech.audio?.length === 3 && speech.provider === "elevenlabs", speech);
  calls.length = 0;
  responder = () => ({ json: [{ id: "v1", name: "Baritone" }] });
  const voices = await voice.listVoices("cartesia");
  check("Cartesia voice list parsed", voices[0]?.name === "Baritone" && calls[0].url === "https://api.cartesia.ai/voices", voices);
  calls.length = 0;
  responder = () => ({ binary: new Uint8Array([1, 2]), contentType: "audio/mpeg" });
  const ct = await voice.synthesize("Cartesia line", { provider: "cartesia" });
  const ctBody = JSON.parse(calls[0].body);
  check("Cartesia bytes endpoint + version header", calls[0].url === "https://api.cartesia.ai/tts/bytes" && Boolean(calls[0].headers["cartesia-version"]), calls[0].url);
  check("Cartesia body uses transcript + voice id", ctBody.transcript === "Cartesia line" && ctBody.voice.id === voice.defaultVoice("cartesia"), ctBody);
  check("Cartesia audio returned", ct.ok && ct.audio?.length === 2, ct);
  check("empty text refused", (await voice.synthesize("   ")).ok === false);

  // --------------------------------------------------------------- 10 call-in
  section("10. AI call-in line");
  check("provider detected", callin.callinProvider() === "vapi" && callin.callinConfigured(), callin.callinProvider());
  check("call-in number exposed", callin.callinNumber() === "+15550100");
  check("token check accepts only the right token", callin.verifyCallinToken("callin-token") && !callin.verifyCallinToken("wrong") && !callin.verifyCallinToken(null));
  const vapi = callin.parseCallin({
    message: {
      type: "end-of-call-report",
      call: { customer: { number: "+15551234" } },
      artifact: { transcript: 'Hi, can you play "Midnight City" please?', recordingUrl: "https://rec.test/1.mp3" },
      analysis: { summary: "Listener requests a song" },
      startedAt: "2026-10-06T10:00:00Z",
      endedAt: "2026-10-06T10:01:00Z",
    },
  });
  check("Vapi shape parsed", vapi.provider === "vapi" && vapi.from === "+15551234" && vapi.durationSecs === 60 && vapi.recordingUrl === "https://rec.test/1.mp3", vapi);
  const retell = callin.parseCallin({
    event: "call_analyzed",
    call: { from_number: "+15559999", transcript: "play some Aphex Twin", call_analysis: { call_summary: "wants Aphex Twin" }, call_duration_ms: 42000 },
  });
  check("Retell shape parsed", retell.provider === "retell" && retell.from === "+15559999" && retell.summary === "wants Aphex Twin" && retell.durationSecs === 42, retell);
  const bland = callin.parseCallin({ status: "completed", from: "+15550001", concatenated_transcript: "I love this station", summary: "shoutout", call_length: 18 });
  check("Bland shape parsed", bland.provider === "bland" && bland.from === "+15550001" && bland.transcript === "I love this station", bland);
  check("quoted title extracted", callin.extractRequest('Hey, can you play "Midnight City" tonight?').track === "Midnight City");
  check("play phrase extracted", callin.extractRequest("play some Daft Punk please").track === "Daft Punk");
  check("shoutout leaves no track", callin.extractRequest("I love this station").track === "");
  check("label marks the caller", callin.callinLabel("+15551234") === "☎ +15551234");

  // ----------------------------------------------------------------- 11 merch
  section("11. Merch (Shopify / Medusa)");
  check("Shopify chosen when configured", merch.merchProvider() === "shopify", merch.merchProvider());
  responder = () => ({
    json: {
      data: {
        products: {
          nodes: [
            {
              id: "gid://1",
              title: "Night FM Tee",
              handle: "night-fm-tee",
              priceRange: { minVariantPrice: { amount: "24.00", currencyCode: "USD" } },
              featuredImage: { url: "https://cdn.test/tee.jpg" },
            },
          ],
        },
      },
    },
  });
  const shopify = await merch.merchProducts(4);
  const gqlBody = JSON.parse(calls[0].body);
  check("storefront endpoint + token header", calls[0].url === "https://shop.test/api/2025-01/graphql.json" && calls[0].headers["x-shopify-storefront-access-token"] === "sf-test-token", calls[0].url);
  check("graphql query + variables sent", gqlBody.variables.first === 4 && gqlBody.query.includes("priceRange"), gqlBody.variables);
  check("product normalised", shopify.products[0]?.price === "24.00" && String(shopify.products[0]?.url).endsWith("/products/night-fm-tee"), shopify.products[0]);
  check("shop url exposed", merch.storefrontUrl() === "https://shop.test", merch.storefrontUrl());
  delete process.env.SHOPIFY_STORE_DOMAIN;
  delete process.env.SHOPIFY_STOREFRONT_TOKEN;
  process.env.MERCH_URL = "https://merch.test/nightfm";
  calls.length = 0;
  const linkOnly = await merch.merchProducts();
  check("plain link store needs no request", linkOnly.ok && linkOnly.provider === "link" && calls.length === 0, linkOnly);

  // ------------------------------------------------------------ 12 enrichment
  section("12. Artist enrichment (Exa)");
  check("configured from EXA_API_KEY", enrich.enrichmentConfigured());
  responder = () => ({
    json: {
      results: [
        { title: "Kavinsky announces tour", url: "https://news.test/kavinsky", text: "Kavinsky will tour Europe.", publishedDate: "2026-09-01" },
        { title: "Kavinsky biography", url: "https://bio.test/kavinsky", text: "French electronic musician." },
      ],
    },
  });
  const artistFacts = await enrich.fetchArtistFacts("Kavinsky");
  const exaBody = JSON.parse(calls[0].body);
  check("exa endpoint + api key header", calls[0].url === "https://api.exa.ai/search" && calls[0].headers["x-api-key"] === "exa-test-key", calls[0].url);
  check("query asks for news + tour", String(exaBody.query).includes("Kavinsky") && String(exaBody.query).includes("tour"), exaBody.query);
  check("facts normalised with digest", artistFacts.facts?.facts.length === 2 && String(artistFacts.facts?.digest).includes("Kavinsky"), artistFacts.facts?.digest);

  // --------------------------------------------------------------- 12b archive
  section("12b. Offsite archive");
  check("five provider presets", archive.storagePresets().length === 5, archive.storagePresets().map((p) => p.id));
  check("presets carry endpoints + regions", archive.storagePresets().every((p) => p.endpoint.includes("http") && p.region !== ""));
  check("object key is station-scoped", archive.archiveKey("st-1", "/data/rec/2026 10 06.mp3") === "archive/recordings/st-1/2026_10_06.mp3");
  check("unconfigured without S3 env", archive.archiveConfigured() === false);
  process.env.S3_ENDPOINT = "https://s3.us-west-004.backblazeb2.com";
  process.env.S3_BUCKET = "nightfm";
  process.env.S3_ACCESS_KEY_ID = "b2-key";
  process.env.S3_SECRET_ACCESS_KEY = "b2-secret";
  check("configured once S3 env is set", archive.archiveConfigured());
  delete process.env.S3_ENDPOINT;
  delete process.env.S3_BUCKET;
  delete process.env.S3_ACCESS_KEY_ID;
  delete process.env.S3_SECRET_ACCESS_KEY;

  // ---------------------------------------------------------- 12c transloadit
  section("12c. Upload normalisation (Transloadit)");
  process.env.TRANSLOADIT_AUTH_KEY = "tl-key";
  process.env.TRANSLOADIT_AUTH_SECRET = "tl-secret";
  check("configured from key + secret", tl.transloaditConfigured());
  const params = tl.buildAssemblyParams({ bitrate: 128 });
  const normalizeStep = params.steps.normalize as { preset: string; ffmpeg: { af: string; ar: string } };
  check("normalises loudness to -16 LUFS", normalizeStep.ffmpeg.af.includes("loudnorm=I=-16"), normalizeStep.ffmpeg.af);
  check("standardises mp3 + 44.1 kHz", normalizeStep.preset === "mp3" && normalizeStep.ffmpeg.ar === "44100");
  const sig = tl.signParams(params);
  check("params signed with HMAC-SHA384 hex", /^[0-9a-f]{96}$/.test(sig), sig.length);
  check("signature deterministic", tl.signParams(params) === sig);
  check("missing file refused before any request", (await tl.normalizeAudio("/tmp/definitely-not-here.mp3")).ok === false && calls.length === 0);

  // ---------------------------------------------------------------- 13 abuse
  section("13. Abuse protection (Fingerprint)");
  check("configured from the secret key", fp.fingerprintConfigured());
  check("hash stable and non-reversible", fp.visitorHash({ ip: "1.2.3.4", userAgent: "UA" }) === fp.visitorHash({ ip: "1.2.3.4", userAgent: "UA" }) && !fp.visitorHash({ ip: "1.2.3.4" }).includes("1.2.3.4"));
  check("hash differs per visitor", fp.visitorHash({ ip: "1.2.3.4" }) !== fp.visitorHash({ ip: "5.6.7.8" }));
  responder = () => ({
    json: {
      products: {
        identification: { data: { visitor_id: "vis_1", confidence: { score: 0.99 } } },
        botd: { data: { bot: { result: "notDetected" } } },
      },
    },
  });
  const visitor = await fp.resolveVisitor("req_123");
  check("EU host + secret query param", calls[0].url === "https://eu.api.fpjs.io/events/req_123?ii=fp-secret", calls[0].url);
  check("visitor id + bot verdict parsed", visitor.ok && visitor.visitorId === "vis_1" && visitor.bot === "notDetected", visitor);
  check("missing request id refused", (await fp.resolveVisitor("")).ok === false);

  // ----------------------------------------------------------- 14 SoundCloud
  section("14. SoundCloud");
  process.env.SOUNDCLOUD_CLIENT_ID = "sc-client-id";
  check("configured from the client id", soundcloud.soundcloudConfigured());
  check(
    "accepts profiles, sets and bare handles",
    music.normalizeMusicUrl("soundcloud", "soundcloud.com/nightfm") === "https://soundcloud.com/nightfm" &&
      music.normalizeMusicUrl("soundcloud", "https://soundcloud.com/nightfm/sets/friday") !== null &&
      music.normalizeMusicUrl("soundcloud", "@nightfm") === "https://soundcloud.com/nightfm",
    music.normalizeMusicUrl("soundcloud", "@nightfm")
  );
  check(
    "rejects other hosts and unsafe schemes",
    music.normalizeMusicUrl("soundcloud", "https://evil.test/nightfm") === null &&
      music.normalizeMusicUrl("soundcloud", "javascript:alert(1)") === null &&
      music.normalizeMusicUrl("soundcloud", "//soundcloud.com/nightfm") === null &&
      music.normalizeMusicUrl("soundcloud", "https://soundcloud.com") === null
  );

  responder = () => ({
    json: {
      kind: "user",
      id: 4242,
      username: "nightfm",
      permalink_url: "https://soundcloud.com/nightfm",
      followers_count: 1200,
      track_count: 87,
    },
  });
  const sc = await soundcloud.resolveSoundCloud("https://soundcloud.com/nightfm");
  check(
    "resolve calls /resolve with the client id",
    calls[0].url.startsWith("https://api.soundcloud.com/resolve?") && calls[0].url.includes("client_id=sc-client-id"),
    calls[0].url
  );
  check(
    "resolve parses the account",
    sc.ok && sc.ref?.kind === "user" && sc.ref.account?.username === "nightfm" && sc.ref.account.followers === 1200,
    sc.ref
  );
  calls.length = 0;
  responder = () => ({
    json: {
      collection: [
        {
          title: "Friday Night Mix",
          permalink_url: "https://soundcloud.com/nightfm/friday",
          duration: 3600000,
          artwork_url: "https://i1.test/a.jpg",
        },
      ],
    },
  });
  const scTracks = await soundcloud.soundcloudTracks("4242", 5);
  check(
    "tracks endpoint uses the user id + limit",
    calls[0].url.startsWith("https://api.soundcloud.com/users/4242/tracks?") && calls[0].url.includes("limit=5"),
    calls[0].url
  );
  check(
    "v2 collection parsed",
    scTracks.ok && scTracks.tracks[0]?.title === "Friday Night Mix" && scTracks.tracks[0].durationMs === 3600000,
    scTracks.tracks
  );
  calls.length = 0;
  responder = () => ({
    json: { title: "Friday Night Mix", author_name: "Night FM", thumbnail_url: "https://i1.test/a.jpg" },
  });
  const scOe = await soundcloud.soundcloudOembed("https://soundcloud.com/nightfm/friday");
  check(
    "oEmbed works with no key",
    scOe.ok && scOe.author === "Night FM" && !calls[0].url.includes("client_id"),
    calls[0].url
  );
  calls.length = 0;
  check(
    "publish refuses without a token",
    (await soundcloud.publishTrackToSoundCloud({ token: "", filePath: "/tmp/definitely-not-here.mp3", title: "x" })).ok === false &&
      calls.length === 0
  );

  // ------------------------------------------------------------- 15 Mixcloud
  section("15. Mixcloud");
  process.env.MIXCLOUD_ACCESS_TOKEN = "mc-app-token";
  check("configured from the app token", mixcloud.mixcloudConfigured());
  check(
    "account name read from a profile or show URL",
    mixcloud.mixcloudUsername("https://www.mixcloud.com/nightfm/") === "nightfm" &&
      mixcloud.mixcloudUsername("https://www.mixcloud.com/nightfm/friday-show/") === "nightfm" &&
      mixcloud.mixcloudUsername("https://www.mixcloud.com/widget/iframe/?feed=x") === null,
    mixcloud.mixcloudUsername("https://www.mixcloud.com/nightfm/")
  );
  responder = () => ({
    json: {
      username: "nightfm",
      name: "Night FM",
      url: "https://www.mixcloud.com/nightfm/",
      follower_count: 340,
      cloudcast_count: 56,
      pictures: { large: "https://pic.test/l.jpg" },
    },
  });
  const mc = await mixcloud.mixcloudUser("https://www.mixcloud.com/nightfm/");
  check(
    "user lookup carries the app token",
    calls[0].url.startsWith("https://api.mixcloud.com/nightfm/?format=json") &&
      calls[0].headers.authorization === "Bearer mc-app-token",
    calls[0].url
  );
  check(
    "profile parsed",
    mc.ok && mc.user?.followers === 340 && mc.user.pictureUrl === "https://pic.test/l.jpg",
    mc.user
  );
  calls.length = 0;
  responder = () => ({
    json: {
      data: [
        {
          name: "Friday Show",
          url: "https://www.mixcloud.com/nightfm/friday-show/",
          created_time: "2026-09-01T10:00:00Z",
          play_count: 900,
          audio_length: 5400,
        },
      ],
      paging: {},
    },
  });
  const mcCasts = await mixcloud.mixcloudCloudcasts("https://www.mixcloud.com/nightfm/", 5);
  check(
    "cloudcasts endpoint",
    calls[0].url.startsWith("https://api.mixcloud.com/nightfm/cloudcasts/?") && calls[0].url.includes("limit=5"),
    calls[0].url
  );
  check(
    "data[] parsed",
    mcCasts.ok && mcCasts.cloudcasts[0]?.name === "Friday Show" && mcCasts.cloudcasts[0].lengthSecs === 5400,
    mcCasts.cloudcasts
  );
  calls.length = 0;
  responder = () => ({ json: { title: "Friday Show", author_name: "Night FM" } });
  const mcOe = await mixcloud.mixcloudOembed("https://www.mixcloud.com/nightfm/friday-show/");
  check(
    "oEmbed works with no token",
    mcOe.ok && mcOe.title === "Friday Show" && !calls[0].url.includes("access_token"),
    calls[0].url
  );
  calls.length = 0;
  check(
    "upload refuses without a token",
    (await mixcloud.publishCloudcast({ token: "", filePath: "/tmp/definitely-not-here.mp3", name: "x" })).ok === false &&
      calls.length === 0
  );

  // ------------------------------------------------ 14/15 public page embeds
  section("14/15. Embeds & per-station config");
  const embeds = music.musicPlatformLinksFor({
    soundcloudUrl: "https://soundcloud.com/nightfm",
    mixcloudUrl: "https://www.mixcloud.com/nightfm/",
  });
  check("two embeds built", embeds.length === 2, embeds.map((e) => e.platform));
  check(
    "SoundCloud widget URL",
    embeds[0].embedUrl.startsWith("https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fnightfm"),
    embeds[0].embedUrl
  );
  check(
    "Mixcloud widget carries the feed",
    embeds[1].embedUrl.startsWith("https://www.mixcloud.com/widget/iframe/?") && embeds[1].embedUrl.includes("feed="),
    embeds[1].embedUrl
  );
  check(
    "an unlinked station renders no player",
    music.musicPlatformLinksFor({ soundcloudUrl: null, mixcloudUrl: null }).length === 0
  );
  check(
    "config reports the token without ever returning it",
    !JSON.stringify(
      music.musicPlatformConfig({ soundcloudUrl: "https://soundcloud.com/nightfm", soundcloudToken: "secret-token" })
    ).includes("secret-token")
  );

  // ------------------------------------------------- the credential store
  //
  // The panel's own screen is where a key is meant to be entered now, so the
  // promise worth checking is not "process.env works" (it always did) but that a
  // value saved *in the panel* is what the integration reads, that a server
  // variable still wins over it, and that a secret never comes back out.
  section("The credential store (Admin → Integrations)");
  const envFile = store.integrationEnvPath();
  const hadFile = fs.existsSync(envFile);
  const before = hadFile ? fs.readFileSync(envFile, "utf8") : null;
  const restoreStore = () => {
    try {
      if (before === null) fs.rmSync(envFile, { force: true });
      else fs.writeFileSync(envFile, before, { mode: 0o600 });
    } catch {
      /* nothing more this script can do about it */
    }
  };

  try {
    // SENTRY_DSN and KNOCK_API_KEY are deliberately not among the keys set above:
    // they stand in for a value that can only have come from the panel.
    check("nothing is configured before anything is saved", store.integrationValue("SENTRY_DSN") === "");
    const savedResult = store.saveIntegrationValues({
      SENTRY_DSN: "https://dsn.example.com/1",
      KNOCK_API_KEY: "knock-test-key",
      DATABASE_URL: "postgres://not-allowed",
      NOT_A_REAL_KEY: "x",
    });
    check("a catalogued key is saved", savedResult.saved.includes("SENTRY_DSN") && savedResult.saved.includes("KNOCK_API_KEY"), savedResult);
    check("an unknown name is ignored, not written", savedResult.ignored.includes("NOT_A_REAL_KEY"), savedResult.ignored);
    check("and so is the panel's own database URL", savedResult.ignored.includes("DATABASE_URL"), savedResult.ignored);
    check("the saved value is what the module reads", errors.sentryConfigured() === true);
    check("the file is written where the panel says it is", fs.existsSync(envFile) && envFile.endsWith("integrations.env"), envFile);
    check("and is readable only by its owner", (fs.statSync(envFile).mode & 0o777) === 0o600, (fs.statSync(envFile).mode & 0o777).toString(8));

    const sentry = store.integrationKeyStates().find((k) => k.env === "SENTRY_DSN");
    check("the admin form is told the value came from the panel", sentry?.source === "panel" && sentry?.set === true, sentry);
    check("a secret is reported as set, never echoed back", sentry?.secret === true && sentry?.value === "", sentry);
    const knock = store.integrationKeyStates().find((k) => k.env === "KNOCK_API_KEY");
    check("no secret value appears anywhere in that state", !JSON.stringify(store.integrationKeyStates()).includes("knock-test-key"), knock);
    const zone = store.integrationKeyStates().find((k) => k.env === "CLOUDFLARE_ZONE_ID");
    check("a non-secret value is shown so it can be edited", zone?.secret === false && typeof zone?.value === "string", zone);

    // Precedence: the server's own environment wins, and the form says so.
    process.env.SENTRY_DSN = "https://from-server.example.com/1";
    check("a server variable beats the saved value", store.integrationValue("SENTRY_DSN") === "https://from-server.example.com/1");
    check(
      "and the form reports it as a server value",
      store.integrationValueSource("SENTRY_DSN") === "server" &&
        store.integrationKeyStates().find((k) => k.env === "SENTRY_DSN")?.source === "server"
    );
    delete process.env.SENTRY_DSN;
    check("removing the server variable leaves the saved value in force", store.integrationValue("SENTRY_DSN") === "https://dsn.example.com/1");

    // A value with spaces, quotes and a hash has to survive the file format.
    const awkward = 'a b "quoted" #tail\\slash';
    store.saveIntegrationValues({ CLOUDFLARE_ZONE_ID: awkward });
    check("an awkward value round-trips exactly", store.integrationValue("CLOUDFLARE_ZONE_ID") === awkward, store.integrationValue("CLOUDFLARE_ZONE_ID"));
    check("a newline cannot end up in a value", (() => {
      store.saveIntegrationValues({ CLOUDFLARE_ZONE_ID: "line1\nline2" });
      return store.integrationValue("CLOUDFLARE_ZONE_ID") === "line1 line2";
    })());

    const cleared = store.clearIntegrationValues(["SENTRY_DSN", "KNOCK_API_KEY", "CLOUDFLARE_ZONE_ID"]);
    check("clearing removes exactly what was asked", cleared.saved.length === 3, cleared);
    check("the integration switches back off", errors.sentryConfigured() === false);
    check("and reports itself as unset", store.integrationValueSource("SENTRY_DSN") === "none");

    // The catalogue and the registry describe the same products.
    const catalogueIds = new Set(INTEGRATION_KEYS.map((k) => k.integration));
    const orphanKeys = INTEGRATION_KEYS.filter((k) => !registryMod.INTEGRATIONS.some((i) => i.id === k.integration));
    check("every catalogue key belongs to a known integration", orphanKeys.length === 0, orphanKeys.map((k) => k.env));
    check("no key is listed twice", new Set(INTEGRATION_KEYS.map((k) => k.env)).size === INTEGRATION_KEYS.length);
    check(
      "every integration either has fields or says where it is configured",
      registryMod.INTEGRATIONS.every((i) => catalogueIds.has(i.id) || Boolean(i.panelManaged)),
      registryMod.INTEGRATIONS.filter((i) => !catalogueIds.has(i.id) && !i.panelManaged).map((i) => i.id)
    );
  } finally {
    restoreStore();
  }
  check("the store was left as it was found", hadFile ? fs.existsSync(envFile) : !fs.existsSync(envFile));

  // -------------------------------------------------------------- registry
  section("Registry");
  const ids: string[] = registryMod.INTEGRATIONS.map((i) => i.id);
  check(
    "every expected feature id present",
    ([
      "database",
      "uptime",
      "heartbeat",
      "video",
      "search",
      "support",
      "analytics",
      "newsletter",
      "voice",
      "callin",
      "merch",
      "enrichment",
      "archive",
      "abuse",
      "soundcloud",
      "mixcloud",
      "recognition",
      "metadata",
      "lyrics",
      "cloudflare",
      "payments",
      "notifications",
      "mobilepush",
      "transcription",
      "errors",
      "ssl",
    ]).every((id: string) => ids.includes(id)),
    ids
  );
  check("required keys are names, never values", registryMod.integrationSnapshot().every((i) => i.requiredKeys.every((k) => !k.includes("="))));

  // -------------------------------------------------------------- the screens
  //
  // "Every credential lives in Admin → Integrations" is a routing promise, not a
  // library one, and the pages are what an operator actually clicks — so they are
  // read here. This is also where the billing modules' move into the tab is
  // pinned: an old bookmark has to land on the tab, and the tab bar must not
  // grow a second home for the same screen again.
  section("One screen for every credential");
  const read = (rel: string) => {
    try {
      return fs.readFileSync(`${process.cwd()}/${rel}`, "utf8");
    } catch {
      return "";
    }
  };
  const tabPage = read("src/app/admin/integrations/page.tsx");
  const panel = read("src/components/integrations-panel.tsx");
  const billingPage = read("src/app/admin/billing/page.tsx");
  const provisioningPage = read("src/app/admin/settings/provisioning/page.tsx");
  const settingsTabs = read("src/components/settings-tabs.tsx");
  const adminLayout = read("src/app/admin/layout.tsx");

  check("the admin nav carries the tab", /href: "\/admin\/integrations"/.test(adminLayout), adminLayout ? undefined : "run this from the project root");
  check("the nav has no separate billing entry", !/\/admin\/billing/.test(adminLayout));
  check("the tab renders the panel", tabPage.includes("<IntegrationsPanel />"));
  check("the billing modules are rendered in that panel", panel.includes("<ProvisioningSettings />") && panel.includes("/api/admin/billing?slug="));
  check("and the store it writes to is named on screen", panel.includes("integrations.env") || panel.includes("data.store.file"));
  check("the old billing page redirects into the tab", /redirect\("\/admin\/integrations#billing"\)/.test(billingPage), billingPage.trim().slice(0, 80));
  check("so does the old provisioning tab", /redirect\("\/admin\/integrations#billing"\)/.test(provisioningPage));
  check(
    "the server-settings tab bar no longer offers provisioning",
    !/href: "\/admin\/settings\/provisioning"/.test(settingsTabs) && !/href: "\/admin\/billing"/.test(settingsTabs)
  );

  globalThis.fetch = realFetch;
  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("verification crashed:", err);
  process.exit(1);
});
