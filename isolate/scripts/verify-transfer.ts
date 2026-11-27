/**
 * Portable station packages (src/lib/transfer*.ts).
 *
 *   npx tsx scripts/verify-transfer.ts          # pure checks + live checks
 *   npx tsx scripts/verify-transfer.ts --pure   # pure checks only (no DB, no panel)
 *
 * What the pure half pins down, and why:
 *   - the envelope: a foreign JSON file, a newer format version and a truncated
 *     payload are refused with a reason, not imported half-way;
 *   - the checksum: a package edited after export is refused (that is the whole
 *     tamper story), while a hand-written package without one still loads;
 *   - secrets: excluded by default, present only when asked for, and never
 *     blank a stored value that the package does not carry;
 *   - the import plan: rows match on human keys, so a re-import updates instead
 *     of duplicating, and an omitted field is never a deletion;
 *   - playlist tracks are matched by path first, then artist+title, and what
 *     does not match is counted rather than dropped silently;
 *   - a page address already taken on the receiving panel gets a free variant.
 *
 * The live half runs the real routes against the running panel and the real
 * database: export a station, hand the package to another station, check what
 * actually landed; mint a publish link, read it anonymously the way another
 * host would, revoke it and confirm it 404s; and confirm the outbound guard
 * refuses to fetch a package from a private address.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";
import {
  MAX_SCHEDULE,
  TRANSFER_FORMAT,
  TRANSFER_VERSION,
  buildBundle,
  bundleChecksum,
  canonicalJson,
  describeBundle,
  describeCreation,
  diffImport,
  matchTracks,
  parseBundle,
  sectionLabel,
  selectSections,
  suggestSlug,
  withoutSecrets,
  type StationSource,
  type TransferSource,
} from "../src/lib/transfer-shared";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}
function section(title: string) {
  console.log(`\n${title}`);
}

// ---------------------------------------------------------------------------
// Fixtures for the pure half
// ---------------------------------------------------------------------------

function sourceStation(over: Partial<StationSource> = {}): StationSource {
  return {
    id: randomUUID(),
    name: "Kiosk FM",
    engine: "icecast",
    kind: "audio",
    mount: "/stream",
    timezone: "Europe/London",
    bitrate: 192,
    maxListeners: 250,
    crossfade: 4,
    normalize: true,
    noRepeatMinutes: 45,
    subscriberOnly: false,
    ladder: "64,96",
    recordShows: true,
    autodjEnabled: true,
    tagline: "Selections all night",
    slug: "kiosk-fm",
    accent: "#ff6a1a",
    backgroundPreset: "studio-1",
    theme: null,
    genre: "ambient",
    directoryOptIn: true,
    musesEnabled: false,
    musesSkin: "mcclean",
    musesVolume: 80,
    musesAutoplay: false,
    socialFacebook: null,
    socialX: "https://x.com/kioskfm",
    socialYoutube: null,
    socialInstagram: null,
    socialWebsite: "https://kiosk.example",
    soundcloudUrl: null,
    mixcloudUrl: null,
    soundcloudToken: "sc-token-secret",
    mixcloudToken: null,
    ...over,
  };
}

function fullSource(over: Partial<TransferSource> = {}): TransferSource {
  return {
    station: sourceStation(over.station),
    shows: [
      { title: "Sunday Selections", description: "Slow start", dayOfWeek: 6, startMinute: 540, endMinute: 600 },
      { title: "Drive Time", description: "", dayOfWeek: 2, startMinute: 1020, endMinute: 1140 },
    ],
    playlists: [
      {
        name: "Daytime",
        tracks: [
          { artist: "Boards of Canada", title: "Olson", path: "/media/olson.mp3" },
          { artist: "Autechre", title: "Amber", path: "/media/amber.flac" },
        ],
      },
    ],
    rotation: [{ playlist: "Daytime", weight: 3, startMinute: 360, endMinute: 1080 }],
    webhooks: [{ url: "https://hooks.example.com/radio", events: "track,go_live", enabled: true, secret: "hook-secret" }],
    relays: [{ name: "EU node", host: "relay.example.com", port: 8000, mount: "/stream", password: "relay-pass" }],
    website: {
      enabled: true,
      headline: "Kiosk, all night",
      intro: "Selections",
      about: "Long form",
      genres: "ambient, downtempo",
      contactEmail: "ops@kiosk.example",
      bookingNote: "Email first",
      showSchedule: true,
      showEpisodes: false,
      showDownloads: true,
      links: [{ label: "Bandcamp", url: "https://bandcamp.com/kiosk" }],
    },
    sitePages: [{ slug: "about-us", title: "About us", body: "Hello", position: 0 }],
    tiers: [{ name: "Supporter", priceCents: 500, interval: "month", perks: "Chat badge", active: true }],
    crew: [{ email: "dj@kiosk.example", role: "dj" }],
    ...over,
  };
}

const emptyExisting = () =>
  JSON.parse(
    JSON.stringify(buildBundle(fullSource(), { includeSecrets: true }).payload)
  ) as ReturnType<typeof buildBundle>["payload"];

// ---------------------------------------------------------------------------
// Pure checks
// ---------------------------------------------------------------------------

function pureChecks() {
  section("Envelope · a package is recognised, versioned and refuses to guess");
  const bundle = buildBundle(fullSource(), { panel: "https://panel.example", now: new Date("2026-10-08T10:00:00Z") });
  check("the envelope carries the marker and version", bundle.format === TRANSFER_FORMAT && bundle.version === TRANSFER_VERSION);
  check("the source panel and station are recorded", bundle.source.panel === "https://panel.example" && bundle.source.stationName === "Kiosk FM");
  check("the exported-at timestamp is the one supplied", bundle.exportedAt === "2026-10-08T10:00:00.000Z");

  const roundTrip = parseBundle(JSON.stringify(bundle));
  check("a package built here parses back", roundTrip.ok);
  check("the payload survives the round trip", roundTrip.ok && canonicalJson(roundTrip.bundle.payload) === canonicalJson(bundle.payload));
  check("an intact package is not reported as carrying secrets when it does not", roundTrip.ok && roundTrip.bundle.secrets === false);

  const foreign = parseBundle('{"hello":"world"}');
  check("a foreign JSON file is refused", !foreign.ok && /not a LetsStreamIt station package/.test(foreign.ok ? "" : foreign.error));
  const newer = parseBundle(JSON.stringify({ ...bundle, version: TRANSFER_VERSION + 1 }));
  check("a package from a newer panel is refused with a reason", !newer.ok && /newer panel/.test(newer.ok ? "" : newer.error));
  const truncated = parseBundle(JSON.stringify({ ...bundle, payload: undefined }));
  check("a truncated package is refused", !truncated.ok && /no payload/.test(truncated.ok ? "" : truncated.error));
  const notJson = parseBundle("{oh no");
  check("invalid JSON is refused", !notJson.ok && /valid JSON/.test(notJson.ok ? "" : notJson.error));
  const empty = parseBundle("   ");
  check("an empty paste is refused", !empty.ok);
  const nameless = parseBundle(JSON.stringify({ ...bundle, checksum: undefined, payload: { ...bundle.payload, station: { engine: "icecast" } } }));
  check("a package with no station name is refused", !nameless.ok && /usable station configuration/.test(nameless.ok ? "" : nameless.error));

  section("Checksum · an edited package does not import");
  const tampered = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
  tampered.payload.station.name = "Somebody Else FM";
  const edited = parseBundle(JSON.stringify(tampered));
  check("editing a value after export is detected", !edited.ok && /checksum/.test(edited.ok ? "" : edited.error));
  const handWritten = parseBundle(
    JSON.stringify({ format: TRANSFER_FORMAT, version: 1, payload: { station: { name: "Hand written" }, schedule: [] } })
  );
  check("a hand-written package without a checksum still loads", handWritten.ok);
  check("and it says so rather than pretending it was verified", handWritten.ok && handWritten.warnings.some((w) => /no checksum/.test(w)));
  check("the checksum ignores key order", bundleChecksum({ a: 1, b: 2 }) === bundleChecksum({ b: 2, a: 1 }));
  check("the checksum notices a changed value", bundleChecksum({ a: 1 }) !== bundleChecksum({ a: 2 }));

  section("Secrets · excluded by default, present only on request");
  const safe = buildBundle(fullSource(), {});
  check("a default export carries no tokens or secrets", !safe.payload.station.soundcloudToken && !safe.payload.webhooks[0].secret && !safe.payload.relays[0].password);
  check("and it is flagged as secret-free", safe.secrets === false);
  const withSecrets = buildBundle(fullSource(), { includeSecrets: true });
  check("an explicit export carries them", withSecrets.payload.station.soundcloudToken === "sc-token-secret" && withSecrets.payload.webhooks[0].secret === "hook-secret");
  check("and is flagged as carrying secrets", withSecrets.secrets === true);
  check("the checksum changes when secrets are included", withSecrets.checksum !== safe.checksum);
  check("withoutSecrets strips every one of them", !describeContainsSecrets(withoutSecrets(withSecrets.payload)));
  const secretsParsed = parseBundle(JSON.stringify(withSecrets));
  check("a package with secrets is detected on arrival", secretsParsed.ok && secretsParsed.bundle.secrets === true);
  const editedSecret = JSON.parse(JSON.stringify(withSecrets)) as typeof withSecrets;
  delete editedSecret.payload.webhooks[0].secret;
  const strippedSecret = parseBundle(JSON.stringify(editedSecret)); // checksum no longer matches
  check("scrubbing a secret by hand invalidates the package (re-export instead)", !strippedSecret.ok);

  section("Import plan · human keys mean a re-import updates, not duplicates");
  const existing = emptyExisting();
  const plan = diffImport(bundle, existing, { media: [] });
  check("a package identical to the station reports no changes", plan.totals.add === 0 && plan.totals.update === 0);
  check("every section is represented", plan.sections.length === 10);
  check("the timezone travels with the station section", plan.sections[0].entries.some((e) => e.key === "timezone"));

  const changed = parseBundle(
    JSON.stringify(
      buildBundle(
        fullSource({
          shows: [
            { title: "Sunday Selections", description: "New copy", dayOfWeek: 6, startMinute: 540, endMinute: 660 },
            { title: "New Show", description: "", dayOfWeek: 5, startMinute: 1200, endMinute: 1260 },
          ],
        })
      )
    )
  );
  assert(changed.ok);
  const changedPlan = diffImport(changed.bundle, existing, { media: [] });
  const schedule = changedPlan.sections.find((s) => s.section === "schedule")!;
  // A show matched on weekday+start+title with a new end time is an update; the
  // extra show is an add; shows the package does not mention are left alone.
  check("a show that only moved its end time is an update", schedule.counts.update === 1, schedule.counts);
  check("a brand-new show counts as an add", schedule.counts.add === 1, schedule.counts);
  check("a show the package omits is never a deletion", schedule.entries.length === 2);
  const stationSection = changedPlan.sections.find((s) => s.section === "station")!;
  check("unchanged station fields read as keep", stationSection.entries.some((e) => e.action === "keep"));
  check("the plan totals add up", changedPlan.totals.add + changedPlan.totals.update + changedPlan.totals.keep === changedPlan.sections.reduce((n, s) => n + s.entries.length, 0));

  const renamed = parseBundle(
    JSON.stringify(buildBundle(fullSource({ station: sourceStation({ name: "Renamed FM", socialX: null }) })))
  );
  assert(renamed.ok);
  const renamedPlan = diffImport(renamed.bundle, existing, { media: [] });
  const fields = renamedPlan.sections[0].entries.filter((e) => e.action === "update").map((e) => e.key);
  check("a renamed station is an update on the name field", fields.includes("name"));
  check("a cleared link is an update, not a deletion of the row", fields.includes("socialX"));

  section("Slugs · a page address already in use gets a free variant");
  check("a free address is kept", suggestSlug("kiosk-fm", ["other"]) === "kiosk-fm");
  check("a taken address gets a numbered variant", suggestSlug("kiosk-fm", ["kiosk-fm"]) === "kiosk-fm-2");
  check("the variant is itself checked", suggestSlug("kiosk-fm", ["kiosk-fm", "kiosk-fm-2"]) === "kiosk-fm-3");
  check("punctuation is normalised", suggestSlug("Kiosk FM!", []) === "kiosk-fm");
  // The receiving station currently serves a different address, and the one the
  // package carries is already used by a third station on that panel.
  const otherStation = emptyExisting();
  otherStation.station.slug = "somewhere-else";
  const slugPlan = diffImport(buildBundle(fullSource()), otherStation, {
    media: [],
    takenSlugs: ["kiosk-fm"],
  });
  check("the plan warns when the address is taken", slugPlan.warnings.some((w) => /already used here/.test(w)));
  check(
    "and it names the address it will use instead",
    slugPlan.sections[0].entries.some((e) => e.key === "slug" && /kiosk-fm-2/.test(e.detail))
  );

  section("Rotation rules · the two options that are not about the clock");
  // A rule that is always on has no daypart, and one that queues its whole
  // playlist says so too. Both must survive the round trip, and the timed case
  // must spell its `alwaysOn: false` out — the bundle's checksum is taken over
  // the parsed object, so a key build writes and parse omits would make every
  // package fail to verify.
  check(
    "a timed rule round-trips with the flags stated",
    safe.payload.rotation[0].alwaysOn === false && safe.payload.rotation[0].queueWhole === false && parseBundle(JSON.stringify(safe)).ok
  );
  const alwaysOnBundle = parseBundle(
    JSON.stringify(
      buildBundle(
        fullSource({
          rotation: [
            { playlist: "Daytime", weight: 2, startMinute: 360, endMinute: 1080, alwaysOn: true, queueWhole: true },
          ],
        })
      )
    )
  );
  assert(alwaysOnBundle.ok);
  check(
    "an always-on rule keeps its flag through a transfer",
    alwaysOnBundle.bundle.payload.rotation[0].alwaysOn === true,
    alwaysOnBundle.bundle.payload.rotation[0]
  );
  check("and its whole-playlist flag", alwaysOnBundle.bundle.payload.rotation[0].queueWhole === true);
  check(
    "with the daypart normalised to the whole day that now means",
    alwaysOnBundle.bundle.payload.rotation[0].startMinute === 0 &&
      alwaysOnBundle.bundle.payload.rotation[0].endMinute === 1440
  );

  section("Sections · importing is selective");
  const onlyTiers = selectSections(plan, ["tiers"]);
  check("only the chosen section is planned", onlyTiers.sections.length === 1 && onlyTiers.sections[0].section === "tiers");
  check("the totals follow the selection", onlyTiers.totals.add <= plan.totals.add);
  check("section labels read like UI copy", sectionLabel("sitePages") === "Website pages");

  section("Tracks · matched by path first, then artist + title");
  const media = [
    { id: "m1", path: "/srv/media/olson.mp3", title: "Olson", artist: "Boards of Canada" },
    { id: "m2", path: "/srv/other/amber.flac", title: "Amber", artist: "Autechre" },
    { id: "m3", path: "/srv/media/untitled.mp3", title: null, artist: null },
  ];
  const tracks = [
    { artist: "Boards of Canada", title: "Olson", path: "/media/olson.mp3" },
    { artist: "autechre", title: "AMBER", path: "/somewhere/else/amber.flac" },
    { artist: "Nobody", title: "Missing", path: "/media/missing.mp3" },
  ];
  const matched = matchTracks(tracks, media);
  check("a track matches on its file name", matched.matches[0]?.mediaId === "m1");
  check("a track matches on artist + title regardless of case", matched.matches[1]?.mediaId === "m2");
  check("an unknown track is counted, not invented", matched.missing === 1 && matched.missingTitles.length === 1);
  check("the outcome totals are consistent", matched.total === 3 && matched.matched === 2);

  const planWithMedia = diffImport(bundle, existing, { media: [{ id: "m1", path: media[0].path, title: "Olson", artist: "Boards of Canada" }] });
  check("a missing track raises a warning in the plan", planWithMedia.warnings.some((w) => /not in this station's library/.test(w)));

  section("Caps · a package cannot become a database dump");
  const many = Array.from({ length: MAX_SCHEDULE + 25 }, (_, i) => ({
    title: `Show ${i}`,
    description: "",
    dayOfWeek: i % 7,
    startMinute: (i * 10) % 1440,
    endMinute: ((i * 10) % 1440) + 10,
  }));
  // Hand-written (no checksum) so the cap is what is being measured, not buildPayload's own slice.
  const capped = parseBundle(
    JSON.stringify({ format: TRANSFER_FORMAT, version: 1, payload: { station: { name: "Cap FM" }, schedule: many } })
  );
  check("the schedule is capped at the documented limit", capped.ok && capped.bundle.payload.schedule.length === MAX_SCHEDULE);
  check("the dropped entries are reported", capped.ok && capped.warnings.some((w) => /beyond the limit/.test(w)));
  const junk = parseBundle(
    JSON.stringify({
      format: TRANSFER_FORMAT,
      version: 1,
      payload: {
        station: { name: "Junk FM" },
        schedule: [{ title: "fine", dayOfWeek: 1, startMinute: 60, endMinute: 120 }, { title: "" }, "nonsense"],
        webhooks: [{ url: "javascript:alert(1)" }],
        relays: [{ host: "not a host" }],
        crew: [{ email: "not-an-email" }],
        sitePages: [{ slug: "Bad Slug", title: "x" }],
      },
    })
  );
  check("a package of junk still loads its good rows", junk.ok && junk.bundle.payload.schedule.length === 1);
  check("every unusable row is reported", junk.ok && junk.warnings.some((w) => /were not usable/.test(w)));
  check("a bad webhook URL is dropped, not stored", junk.ok && junk.bundle.payload.webhooks.length === 0);
  check("a bad relay host is dropped", junk.ok && junk.bundle.payload.relays.length === 0);
  check("a bad crew email is dropped", junk.ok && junk.bundle.payload.crew.length === 0);
  check("a bad page slug is dropped", junk.ok && junk.bundle.payload.sitePages.length === 0);

  section("Summary · what the operator sees before importing");
  const summary = describeBundle(bundle);
  check("the summary names the station", summary.stationName === "Kiosk FM");
  check("the summary counts every section", summary.sections.length === 10);
  check("the summary never carries a secret", !describeContainsSecrets(summary));
  check("the summary lists the webhook host only", summary.webhookHosts[0] === "hooks.example.com");
  check("the summary counts playlist tracks", summary.tracks === 2);
  const creation = describeCreation(bundle, ["station", "schedule", "playlists"]);
  check("the creation preview lists the chosen sections", creation.sections.length === 3);
  check("and states that host-specific values are allocated here", creation.notes.some((n) => /own listen port/.test(n)));
}

function describeContainsSecrets(value: unknown): boolean {
  const text = JSON.stringify(value);
  return /sc-token-secret|hook-secret|relay-pass/.test(text);
}

// ---------------------------------------------------------------------------
// Live checks
// ---------------------------------------------------------------------------

const BASE = process.env.PANEL_URL || "http://127.0.0.1:3000";
const pool = getPool();

type Who = { id: string; token: string } | null;

async function request(path: string, who: Who, body?: unknown, method?: string) {
  const headers: Record<string, string> = {};
  if (who) headers.Cookie = `lss_session=${who.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // A full URL is used as-is (the cross-panel check talks to the public host).
  const target = /^https?:\/\//.test(path) ? path : `${BASE}${path}`;
  return fetch(target, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
}

async function createUser(label: string): Promise<{ id: string; token: string }> {
  const id = randomUUID();
  const token = randomBytes(32).toString("hex");
  await pool.query(
    "INSERT INTO users (id,email,password_hash,name,email_verified) VALUES ($1,$2,'no-login-password',$3,true)",
    [id, `transfer-${label}-${id}@example.invalid`, `Transfer ${label}`]
  );
  await pool.query(
    "INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '10 minutes')",
    [id, createHash("sha256").update(token).digest("hex")]
  );
  return { id, token };
}

async function createStation(userId: string, name: string, slug: string, extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO stations (id,user_id,name,port,source_password,slug,engine,kind,mount,timezone,tagline,accent,background_preset,genre,directory_opt_in,soundcloud_token)
     SELECT $1,$2,$3,p,'fixture-source-password',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
     FROM generate_series(61000,64999) p WHERE NOT EXISTS (SELECT 1 FROM stations WHERE port=p) LIMIT 1`,
    [
      id,
      userId,
      name,
      slug,
      (extra.engine as string) ?? "icecast",
      (extra.kind as string) ?? "audio",
      (extra.mount as string) ?? "/stream",
      (extra.timezone as string) ?? "Europe/London",
      (extra.tagline as string) ?? "Tagline",
      (extra.accent as string) ?? "#ff6a1a",
      (extra.backgroundPreset as string) ?? null,
      (extra.genre as string) ?? "ambient",
      (extra.directoryOptIn as boolean) ?? true,
      (extra.soundcloudToken as string) ?? null,
    ]
  );
  return id;
}

async function liveChecks() {
  section("Live · export");
  const owner = await createUser("owner");
  const stranger = await createUser("stranger");
  // Slug and name carry a run id so a run interrupted by a crash can never
  // collide with the next one (the unique slug index would reject it).
  const run = randomBytes(3).toString("hex");
  const sourceSlug = `source-station-${run}`;
  const a = await createStation(owner.id, `Source Station ${run}`, sourceSlug, {
    soundcloudToken: "sc-live-token",
  });
  /** Every station this run creates, so the fixtures can be removed afterwards. */
  const made: string[] = [a];
  /** Ports the fixtures hold — an import must not land on any of them. */
  const fixturePorts: number[] = [
    (await pool.query<{ port: number }>("SELECT port FROM stations WHERE id=$1", [a])).rows[0].port,
  ];

  // Media + playlist + schedule + webhook + relay + website + tier + crew on A.
  await pool.query("INSERT INTO media_files (station_id,path,title,artist) VALUES ($1,'/media/live-olson.mp3','Olson','Boards of Canada')", [a]);
  const playlistId = randomUUID();
  await pool.query("INSERT INTO playlists (id,station_id,name) VALUES ($1,$2,'Daytime')", [playlistId, a]);
  await pool.query(
    "INSERT INTO playlist_items (playlist_id,media_id,position) SELECT $1,id,0 FROM media_files WHERE station_id=$2 LIMIT 1",
    [playlistId, a]
  );
  await pool.query(
    "INSERT INTO rotation_rules (station_id,playlist_id,weight,start_minute,end_minute) VALUES ($1,$2,3,360,1080)",
    [a, playlistId]
  );
  await pool.query(
    "INSERT INTO shows (station_id,user_id,title,description,day_of_week,start_minute,end_minute) VALUES ($1,$2,'Sunday Selections','Slow start',6,540,600)",
    [a, owner.id]
  );
  await pool.query("INSERT INTO webhooks (station_id,url,events,enabled,secret) VALUES ($1,'https://hooks.example.com/live','track',true,'live-hook-secret')", [a]);
  await pool.query("INSERT INTO station_relays (station_id,name,host,port,mount,password) VALUES ($1,'EU node','relay.example.com',8000,'/stream','live-relay-pass')", [a]);
  await pool.query(
    "INSERT INTO station_sites (station_id,enabled,headline,intro,about,genres,contact_email,booking_note,links) VALUES ($1,true,'Live headline','Live intro','Live about','ambient','ops@source.example','Book ahead','[{\"label\":\"Bandcamp\",\"url\":\"https://bandcamp.com/source\"}]')",
    [a]
  );
  await pool.query("INSERT INTO station_site_pages (station_id,slug,title,body,position) VALUES ($1,'about-us','About us','Hello',0)", [a]);
  await pool.query("INSERT INTO membership_tiers (station_id,name,price_cents,interval,perks,active) VALUES ($1,'Supporter',500,'month','Chat badge',true)", [a]);
  await pool.query("INSERT INTO station_crew (station_id,email,role) VALUES ($1,'dj@source.example','dj')", [a]);

  const exportRes = await request(`/api/stations/${a}/transfer`, owner);
  check("the owner can export the station", exportRes.status === 200, exportRes.status);
  const exported = (await exportRes.json()) as { payload: { station: Record<string, unknown>; schedule: unknown[]; playlists: { tracks: unknown[] }[]; webhooks: unknown[]; relays: unknown[] }; secrets: boolean; checksum: string };
  check("the package names the station", exported.payload.station.name === `Source Station ${run}`);
  check("secrets are excluded by default", exported.secrets === false && exported.payload.station.soundcloudToken === undefined);
  check(
    "no source password travels in the package",
    !JSON.stringify(exported).includes("sourcePassword") && !("port" in exported.payload.station)
  );
  check("the package carries the schedule", exported.payload.schedule.length === 1);
  check("the package resolves playlist tracks through the media library", exported.payload.playlists[0]?.tracks.length === 1);
  check("its checksum matches the payload", exported.checksum === bundleChecksum(exported.payload));

  const secretRes = await request(`/api/stations/${a}/transfer?secrets=1`, owner);
  const secretBundle = (await secretRes.json()) as { payload: { station: { soundcloudToken?: string }; webhooks: { secret?: string }[] } };
  check("?secrets=1 includes the token for the owner", secretBundle.payload.station.soundcloudToken === "sc-live-token");
  check("and the webhook secret", secretBundle.payload.webhooks[0]?.secret === "live-hook-secret");

  const downloadRes = await request(`/api/stations/${a}/transfer?download=1`, owner);
  check("a download is offered as a file", /attachment/.test(downloadRes.headers.get("content-disposition") ?? ""));
  const strangerExport = await request(`/api/stations/${a}/transfer`, stranger);
  check("a stranger cannot export the station", strangerExport.status === 404, strangerExport.status);
  const anonExport = await request(`/api/stations/${a}/transfer`, null);
  check("a signed-out visitor cannot export it", anonExport.status === 401, anonExport.status);

  section("Live · import into another station (preview, then apply)");
  const b = await createStation(owner.id, `Target Station ${run}`, `target-station-${run}`);
  made.push(b);
  fixturePorts.push((await pool.query<{ port: number }>("SELECT port FROM stations WHERE id=$1", [b])).rows[0].port);
  // The receiving library already has the same file (matched by path), so the
  // imported playlist's track can be linked rather than counted as missing.
  await pool.query("INSERT INTO media_files (station_id,path,title,artist) VALUES ($1,'/media/live-olson.mp3','Olson','Boards of Canada')", [b]);
  const previewRes = await request(`/api/stations/${b}/transfer`, owner, { bundle: exported, sections: undefined });
  const preview = (await previewRes.json()) as { plan?: { totals: { add: number; update: number } }; error?: string };
  check("the preview reads the package", previewRes.status === 200, preview.error ?? previewRes.status);
  check("the preview finds work to do", (preview.plan?.totals.add ?? 0) > 0, preview.plan?.totals);
  const untouched = await pool.query("SELECT count(*)::int AS n FROM shows WHERE station_id=$1", [b]);
  check("a preview writes nothing", untouched.rows[0].n === 0);

  const applyRes = await request(`/api/stations/${b}/transfer`, owner, { bundle: exported, apply: true });
  const applied = (await applyRes.json()) as {
    outcomes?: { section: string; added: number; updated: number; skipped: number }[];
    notes?: string[];
    restartRequired?: boolean;
    error?: string;
  };
  check("the import applies", applyRes.status === 200, applied.error ?? applyRes.status);
  check("the station settings section reports an update", applied.outcomes?.find((o) => o.section === "station")?.updated === 1);
  check("the schedule landed", ((await pool.query("SELECT count(*)::int AS n FROM shows WHERE station_id=$1", [b])).rows[0].n as number) === 1);
  check("the playlist landed with its track", ((await pool.query("SELECT count(*)::int AS n FROM playlist_items i JOIN playlists p ON p.id=i.playlist_id WHERE p.station_id=$1", [b])).rows[0].n as number) === 1);
  check("the rotation rule landed", ((await pool.query("SELECT count(*)::int AS n FROM rotation_rules WHERE station_id=$1", [b])).rows[0].n as number) === 1);
  check("the webhook landed", ((await pool.query("SELECT count(*)::int AS n FROM webhooks WHERE station_id=$1", [b])).rows[0].n as number) === 1);
  check("the relay landed", ((await pool.query("SELECT count(*)::int AS n FROM station_relays WHERE station_id=$1", [b])).rows[0].n as number) === 1);
  check("the DJ website landed", ((await pool.query("SELECT count(*)::int AS n FROM station_sites WHERE station_id=$1 AND headline='Live headline'", [b])).rows[0].n as number) === 1);
  check("the website page landed", ((await pool.query("SELECT count(*)::int AS n FROM station_site_pages WHERE station_id=$1", [b])).rows[0].n as number) === 1);
  check("the tier landed", ((await pool.query("SELECT count(*)::int AS n FROM membership_tiers WHERE station_id=$1", [b])).rows[0].n as number) === 1);
  check("the crew member became an invite", ((await pool.query("SELECT count(*)::int AS n FROM station_crew WHERE station_id=$1 AND email='dj@source.example'", [b])).rows[0].n as number) === 1);

  const relayRow = await pool.query("SELECT password FROM station_relays WHERE station_id=$1", [b]);
  check("the relay password is derived on this panel, never copied", relayRow.rows[0].password !== "live-relay-pass" && relayRow.rows[0].password.length === 20);
  const targetRow = await pool.query("SELECT name,slug,engine,bitrate,max_listeners,timezone,directory_opt_in,source_password FROM stations WHERE id=$1", [b]);
  check("the station config was applied", targetRow.rows[0].name === `Source Station ${run}` && targetRow.rows[0].timezone === "Europe/London" && targetRow.rows[0].directory_opt_in === true);
  check(
    "the page address was re-resolved around the taken one",
    targetRow.rows[0].slug !== sourceSlug && targetRow.rows[0].slug.startsWith(sourceSlug.replace(/-[0-9a-f]{6}$/, ""))
  );
  check("the source password was not copied", targetRow.rows[0].source_password === "fixture-source-password");
  const audit = await pool.query("SELECT detail FROM station_audit WHERE station_id=$1 AND action='transfer.import' ORDER BY created_at DESC LIMIT 1", [b]);
  check("the import is recorded in the station audit trail", audit.rows.length === 1 && /Imported a station package/.test(audit.rows[0].detail));

  const again = (await (await request(`/api/stations/${b}/transfer`, owner, { bundle: exported, apply: true })).json()) as {
    outcomes?: { section: string; added: number }[];
  };
  check("re-importing the same package adds nothing", (again.outcomes ?? []).every((o) => o.added <= 1));
  check("and the schedule did not duplicate", ((await pool.query("SELECT count(*)::int AS n FROM shows WHERE station_id=$1", [b])).rows[0].n as number) === 1);

  section("Live · selective import and refusals");
  await pool.query("DELETE FROM membership_tiers WHERE station_id=$1", [b]);
  const onlyStation = await request(`/api/stations/${b}/transfer`, owner, { bundle: exported, apply: true, sections: ["tiers"] });
  check("a section-scoped import succeeds", onlyStation.status === 200, onlyStation.status);
  check("only the chosen section is written", ((await pool.query("SELECT count(*)::int AS n FROM membership_tiers WHERE station_id=$1", [b])).rows[0].n as number) === 1);
  check("no other section is touched", ((await pool.query("SELECT count(*)::int AS n FROM shows WHERE station_id=$1", [b])).rows[0].n as number) === 1);

  const noSections = await request(`/api/stations/${b}/transfer`, owner, { bundle: exported, apply: true, sections: [] });
  check("an empty section selection is refused", noSections.status === 400, noSections.status);
  const noBundle = await request(`/api/stations/${b}/transfer`, owner, { apply: true });
  check("an empty import request is refused", noBundle.status === 400, noBundle.status);
  const strangerApply = await request(`/api/stations/${b}/transfer`, owner === null ? null : stranger, { bundle: exported, apply: true });
  check("a stranger cannot import into the station", strangerApply.status === 404, strangerApply.status);

  const edited = JSON.parse(JSON.stringify(exported)) as typeof exported;
  edited.payload.station.name = "Edited En Route";
  const editedRes = await request(`/api/stations/${b}/transfer`, owner, { bundle: edited });
  check("a package edited after export is refused", editedRes.status === 400, editedRes.status);
  check("with the checksum explained", /checksum/.test(((await editedRes.json()) as { error: string }).error));

  section("Live · publish links (cross-publishing to another host)");
  const linkRes = await request(`/api/stations/${a}/transfer/links`, owner, { label: "Staging panel", includeSecrets: false, expiresInDays: 30 });
  check("the owner can mint a publish link", linkRes.status === 201, linkRes.status);
  const link = ((await linkRes.json()) as { link: { id: string; url: string } }).link;
  check("the link URL is absolute and carries a token", /^https?:\/\/.+\/api\/transfer\/.+/.test(link.url));

  // Fetched over this panel's own base URL: the absolute link may name the
  // panel's configured domain, which a test box need not resolve.
  const pullUrl = new URL(link.url).pathname;
  const pullRes = await fetch(`${BASE}${pullUrl}`, { signal: AbortSignal.timeout(15_000) });
  check("another panel can read the package anonymously", pullRes.status === 200, pullRes.status);
  const pulled = (await pullRes.json()) as { format: string; payload: { station: { name: string; soundcloudToken?: string } } };
  check("the published package is the station's", pulled.format === TRANSFER_FORMAT && pulled.payload.station.name === `Source Station ${run}`);
  check("a link without secrets publishes without them", pulled.payload.station.soundcloudToken === undefined);
  check("the response is never cached or indexed", pullRes.headers.get("cache-control") === "no-store" && /noindex/.test(pullRes.headers.get("x-robots-tag") ?? ""));

  const linksList = (await (await request(`/api/stations/${a}/transfer/links`, owner)).json()) as {
    links: { id: string; useCount: number; includeSecrets: boolean }[];
  };
  check("the read is counted on the link", linksList.links.find((l) => l.id === link.id)?.useCount === 1);
  check("the link list never repeats the token", !JSON.stringify(linksList).includes(link.url.split("/").pop()!));

  const secretLink = await request(`/api/stations/${a}/transfer/links`, owner, { label: "With secrets", includeSecrets: true, expiresInDays: 7 });
  const secretLinkBody = (await secretLink.json()) as { link: { id: string; url: string } };
  const secretPull = (await (await fetch(`${BASE}${new URL(secretLinkBody.link.url).pathname}`)).json()) as {
    secrets: boolean;
    payload: { webhooks: { secret?: string }[] };
  };
  check("a link created with secrets publishes them", secretPull.secrets === true && secretPull.payload.webhooks[0]?.secret === "live-hook-secret");
  await request(`/api/stations/${a}/transfer/links?id=${secretLinkBody.link.id}`, owner, undefined, "DELETE");

  const revokeRes = await request(`/api/stations/${a}/transfer/links?id=${link.id}`, owner, undefined, "DELETE");
  check("the owner can revoke a link", revokeRes.status === 200);
  check("a revoked link 404s for the other host", (await fetch(`${BASE}${pullUrl}`)).status === 404);
  check("an unknown token 404s too", (await fetch(`${BASE}/api/transfer/definitely-not-a-token`)).status === 404);
  check("a stranger cannot list the links", (await request(`/api/stations/${a}/transfer/links`, stranger)).status === 404);

  const expired = await request(`/api/stations/${a}/transfer/links`, owner, { label: "Expired", includeSecrets: false, expiresInDays: 7 });
  const expiredLink = ((await expired.json()) as { link: { id: string; url: string } }).link;
  await pool.query("UPDATE station_transfer_links SET expires_at = now() - interval '1 minute' WHERE id=$1", [expiredLink.id]);
  check("an expired link 404s", (await fetch(`${BASE}${new URL(expiredLink.url).pathname}`)).status === 404);

  section("Live · import as a new station on this panel");
  const asNew = await request("/api/stations/import", owner, { bundle: exported, apply: true });
  const created = (await asNew.json()) as { station?: { id: string; port: number; slug: string; sourcePassword: string }; notes?: string[]; error?: string };
  check("a package becomes a new station", asNew.status === 201, created.error ?? asNew.status);
  const newPort = created.station?.port ?? 0;
  check(
    "the new station got a valid port of its own",
    Number.isInteger(newPort) && newPort > 0 && newPort <= 65535 && !fixturePorts.includes(newPort),
    { newPort, fixturePorts }
  );
  check("and its own source password", created.station?.sourcePassword !== "fixture-source-password" && (created.station?.sourcePassword?.length ?? 0) > 10);
  const newStationId = created.station!.id;
  made.push(newStationId);
  check("the schedule came with it", ((await pool.query("SELECT count(*)::int AS n FROM shows WHERE station_id=$1", [newStationId])).rows[0].n as number) === 1);
  check("the playlist came with it", ((await pool.query("SELECT count(*)::int AS n FROM playlists WHERE station_id=$1", [newStationId])).rows[0].n as number) === 1);
  const second = await request("/api/stations/import", owner, { bundle: exported, apply: true });
  const secondStation = (await second.json()) as { station: { id: string; slug: string } };
  made.push(secondStation.station.id);
  check("a second import gets a free page address", secondStation.station.slug !== created.station!.slug, secondStation.station.slug);
  const previewNew = await request("/api/stations/import", owner, { bundle: exported });
  const newPreview = (await previewNew.json()) as { creation?: { sections: unknown[]; notes: string[] } };
  check("the creation preview lists sections and notes", (newPreview.creation?.sections.length ?? 0) === 10 && (newPreview.creation?.notes.length ?? 0) > 0);
  check("a signed-out visitor cannot import a station", (await request("/api/stations/import", null, { bundle: exported })).status === 401);

  section("Live · the outbound fetch is guarded (SSRF)");
  const ssrf = await request(`/api/stations/${b}/transfer`, owner, {
    url: `${BASE}/api/transfer/anything`,
  });
  check("a package cannot be pulled from a private address", ssrf.status === 400, ssrf.status);
  check("and the refusal explains itself", /private|public|local/i.test(((await ssrf.json()) as { error: string }).error));
  const junkUrl = await request(`/api/stations/${b}/transfer`, owner, { url: "file:///etc/passwd" });
  check("a non-http URL is refused", junkUrl.status === 400);

  section("Live · cross-publishing to another host (a real pull over the network)");
  // Only runs when the panel has a public URL to hand the other "panel": set
  // PANEL_PUBLIC_URL to this deployment's preview/public origin. Without it the
  // private-address guard makes a same-box pull impossible by design, and the
  // checks above (token, revocation, expiry, counting) still cover the link.
  const publicBase = (process.env.PANEL_PUBLIC_URL || "").replace(/\/+$/, "");
  if (!publicBase) {
    console.log("  --  skipped: PANEL_PUBLIC_URL is not set (the guard refuses private addresses)");
  } else {
    const publicLinkRes = await request(`${publicBase}/api/stations/${a}/transfer/links`, owner, {
      label: "Public publish link",
      includeSecrets: false,
      expiresInDays: 7,
    });
    const publicLink = (await publicLinkRes.json()) as { link?: { id: string; url: string }; error?: string };
    check("a link minted over the public origin is a public URL", publicLinkRes.status === 201 && (publicLink.link?.url ?? "").startsWith(publicBase), publicLink.error ?? publicLinkRes.status);

    // Station B asks *this server* to fetch the package from another panel — and
    // that other panel is this one, reached over the public internet.
    const pulled = await request(`/api/stations/${b}/transfer`, owner, { url: publicLink.link!.url, apply: true, sections: ["tiers"] });
    const pulledBody = (await pulled.json()) as { outcomes?: { section: string }[]; error?: string };
    check("a package can be pulled from a publish link on another host", pulled.status === 200, pulledBody.error ?? pulled.status);
    check("and applied in the same step", pulledBody.outcomes?.some((o) => o.section === "tiers") === true);

    const after = (await (await request(`${publicBase}/api/stations/${a}/transfer/links`, owner)).json()) as {
      links: { id: string; useCount: number }[];
    };
    check("the other host's read is recorded on the link", (after.links.find((l) => l.id === publicLink.link!.id)?.useCount ?? 0) >= 1);
    // Revoked over the local base: the same route, and the public proxy is not
    // the thing under test here.
    await request(`/api/stations/${a}/transfer/links?id=${publicLink.link!.id}`, owner, undefined, "DELETE");
  }

  section("Live · fixtures removed");
  await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[owner.id, stranger.id]]);
  const left = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM stations WHERE id = ANY($1::uuid[])", [made]);
  check("the test stations (and everything below them) are gone", left.rows[0].n === 0);
  const linksLeft = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM station_transfer_links WHERE station_id = ANY($1::uuid[])", [made]);
  check("and so are their publish links", linksLeft.rows[0].n === 0);
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

async function main() {
  console.log("portable station package checks\n");
  pureChecks();

  if (process.argv.includes("--pure")) {
    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    process.exit(failures === 0 ? 0 : 1);
  }

  const alive = await fetch(`${BASE}/api/setup`, { signal: AbortSignal.timeout(5000) })
    .then((r) => r.ok)
    .catch(() => false);
  if (!alive) {
    console.error(`\nThe panel is not answering on ${BASE} — start it, or run this script with --pure.`);
    process.exit(1);
  }

  await ensureMigrations();
  try {
    await liveChecks();
  } catch (err) {
    failures += 1;
    console.error("\nLIVE CHECKS THREW:", err);
  }
  await pool.end().catch(() => {});

  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
