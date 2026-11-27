#!/usr/bin/env tsx
/**
 * Scratch diagnostic (not shipped): does each radio's dashboard render its own
 * Mobile push tab, with its own devices in it?
 *
 * Creates two accounts with real sessions and a station, registers one device
 * that covers every station and one scoped to somebody else's, then fetches
 * `/dashboard/stations/<id>/push` exactly as a browser does and reads the HTML.
 * Also checks the ownership gate (a foreign account gets the 404 page).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getPool } from "../src/lib/db";
import { ensureMigrations } from "../src/lib/migrate";

const BASE = process.env.PANEL_URL || "http://127.0.0.1:3000";
const PUSH_PATH = "/api/v1/push";
let failures = 0;

function check(label: string, ok: boolean, extra?: unknown) {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok || extra === undefined ? "" : ` — ${JSON.stringify(extra)}`}`);
}

async function get(path: string, cookie?: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(cookie ? { Cookie: `lss_session=${cookie}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(45_000),
  });
  return { status: res.status, text: await res.text() };
}

async function main() {
  await ensureMigrations();
  const pool = getPool();

  const owner = { id: randomUUID(), token: randomBytes(32).toString("hex") };
  const stranger = { id: randomUUID(), token: randomBytes(32).toString("hex") };
  const station = randomUUID();
  const elsewheresStation = randomUUID();
  const mine = randomBytes(24).toString("hex");
  const theirs = randomBytes(24).toString("hex");
  const name = "Diag Push FM";

  try {
    for (const [i, p] of [owner, stranger].entries()) {
      await pool.query(
        "INSERT INTO users (id,email,password_hash,name,email_verified) VALUES ($1,$2,'no-login-password',$3,true)",
        [p.id, `diag-push-tab-${i}-${p.id}@example.invalid`, `Diag push ${i}`]
      );
      await pool.query(
        "INSERT INTO sessions (user_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '30 minutes')",
        [p.id, createHash("sha256").update(p.token).digest("hex")]
      );
    }
    await pool.query(
      "INSERT INTO stations(id,user_id,name,slug,port,source_password,status) SELECT $1,$2,$3,$4,p,'diag-secret','stopped' FROM generate_series(65000,66000) p WHERE NOT EXISTS(SELECT 1 FROM stations WHERE port=p) LIMIT 1",
      [station, owner.id, name, `diag-push-${station.slice(0, 8)}`]
    );

    // A device set to every station (the default) and one scoped elsewhere.
    const first = await get(`${PUSH_PATH}/devices`, owner.token, {
      token: mine,
      platform: "android",
      app: "com.example.radio",
      deviceName: "Diag Phone",
    });
    check("a covering device registers through the API", first.status === 201, first.status);
    const second = await get(`${PUSH_PATH}/devices`, owner.token, {
      token: theirs,
      platform: "ios",
      app: "com.example.radio",
      deviceName: "Elsewhere Phone",
      stations: [elsewheresStation],
    });
    check("a device scoped to another station registers too", second.status === 201, second.status);

    const page = await get(`/dashboard/stations/${station}/push`, owner.token);
    check("the station's own push dashboard renders", page.status === 200, page.status);
    check("it is the Mobile push console", page.text.includes("Mobile push"));
    check(
      "and it names the radio it belongs to",
      page.text.includes(`Devices subscribed to ${name}`) && page.text.includes(`Send a push from ${name}`),
      page.text.slice(0, 200)
    );
    check("the covering device is listed", page.text.includes(mine.slice(0, 8)), mine.slice(0, 8));
    check(
      "a device scoped to another station is not",
      !page.text.includes(theirs.slice(0, 8)),
      theirs.slice(0, 8)
    );
    check("the whole token is never rendered", !page.text.includes(mine));

    // The account-wide console still renders after moving its send rows onto the
    // shared mapper (pushSendView).
    const console_ = await get("/dashboard/api", owner.token);
    check("the account's API console still renders", console_.status === 200, console_.status);
    check("it still shows the account-wide Mobile push section", console_.text.includes("Registered devices"));

    // The tab bar the user actually clicks, on the station's own dashboard.
    const overview = await get(`/dashboard/stations/${station}`, owner.token);
    check("the station dashboard offers the Push tab", overview.text.includes(`/dashboard/stations/${station}/push`));

    const foreign = await get(`/dashboard/stations/${station}/push`, stranger.token);
    check("another account gets the 404 page, not the console", foreign.status === 404, foreign.status);

    // Sending from the page's own form: an announcement about this station.
    const sent = await get(`${PUSH_PATH}/notifications`, owner.token, {
      stationId: station,
      event: "announcement",
      title: "Diag from the station dashboard",
      body: "Sent through the station's own push tab.",
      audience: "test",
    });
    check("the page's own send reaches the API", sent.status === 201, sent.status);
    const after = await get(`/dashboard/stations/${station}/push`, owner.token);
    check("and its history shows what this station pushed", after.text.includes("Diag from the station dashboard"));
  } finally {
    await pool.query("DELETE FROM push_devices WHERE token = ANY($1)", [[mine, theirs]]);
    await pool.query("DELETE FROM push_notifications WHERE station_id = $1", [station]);
    await pool.query("DELETE FROM stations WHERE id = $1", [station]);
    await pool.query("DELETE FROM users WHERE id = ANY($1)", [[owner.id, stranger.id]]);
  }

  console.log(failures === 0 ? "\nALL DIAG CHECKS PASSED" : `\n${failures} DIAG CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
