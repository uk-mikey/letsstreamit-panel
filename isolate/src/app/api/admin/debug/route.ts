import fs from "node:fs";
import path from "node:path";
import { count, sql } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  listenerStats,
  mediaFiles,
  playlists,
  sessions,
  settings,
  stations,
  tokens,
  users,
} from "@/lib/schema";
import { APP_NAME, APP_VERSION } from "@/lib/version";
import {
  BASE_DIR,
  BIN,
  MEDIA_ROOT,
  RUNTIME_ROOT,
  engineAvailabilities,
  reconcile,
  stationStatus,
  tailLog,
} from "@/lib/streams";

export const dynamic = "force-dynamic";

/** Config keys we report *presence* of — values are never returned. */
const ENV_KEYS = [
  "DATABASE_URL",
  "ADMIN_EMAIL",
  "ADMIN_PASSWORD",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASS",
  "EMAIL_FROM",
  "APP_URL",
  "FTP_BIND",
  "FTP_ALLOW_PLAINTEXT",
  "FTP_PASV_HOST",
  "ICECAST_TLS_CERT",
  "ICECAST_TLS_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ZONE_ID",
  "LASTFM_API_KEY",
];

/** Log files each engine may write under <runtime>/stations/<id>/logs/. */
const LOG_FILES = ["stdout.log", "error.log", "autodj.log", "sc_serv.log"];

type DirStats = { files: number; bytes: number; capped: boolean };

/** Bounded recursive walk — never unbounded on a huge media tree. */
function dirStats(root: string, cap = 4000): DirStats {
  let files = 0;
  let bytes = 0;
  let capped = false;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (files >= cap) {
        capped = true;
        stack.length = 0;
        break;
      }
      if (e.isDirectory()) stack.push(path.join(dir, e.name));
      else if (e.isFile()) {
        files += 1;
        try {
          bytes += fs.statSync(path.join(dir, e.name)).size;
        } catch {
          /* race with a delete — ignore */
        }
      }
    }
  }
  return { files, bytes, capped };
}

function dirWritable(root: string): boolean {
  try {
    fs.accessSync(root, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function rowN(query: Promise<{ n: number }[]>): Promise<number> {
  const rows = await query;
  return Number(rows[0]?.n ?? 0);
}

async function snapshot() {
  const t0 = Date.now();

  // --- database -----------------------------------------------------------
  let database: {
    ok: boolean;
    latencyMs: number;
    counts: Record<string, number>;
    migrations: number;
    error?: string;
  } = { ok: false, latencyMs: 0, counts: {}, migrations: 0 };
  try {
    const counts = {
      users: await rowN(db().select({ n: count() }).from(users)),
      sessions: await rowN(db().select({ n: count() }).from(sessions)),
      tokens: await rowN(db().select({ n: count() }).from(tokens)),
      stations: await rowN(db().select({ n: count() }).from(stations)),
      media_files: await rowN(db().select({ n: count() }).from(mediaFiles)),
      playlists: await rowN(db().select({ n: count() }).from(playlists)),
      listener_stats: await rowN(db().select({ n: count() }).from(listenerStats)),
      settings: await rowN(db().select({ n: count() }).from(settings)),
    };
    let migrations = 0;
    try {
      // migrations table is created by src/lib/migrate.ts at boot
      const res = await db().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM migrations`);
      migrations = Number(res.rows[0]?.n ?? 0);
    } catch {
      migrations = 0;
    }
    database = { ok: true, latencyMs: Date.now() - t0, counts, migrations };
  } catch (err) {
    database = {
      ok: false,
      latencyMs: Date.now() - t0,
      counts: {},
      migrations: 0,
      error: (err as Error).message,
    };
  }

  // --- station runtimes + log tails ---------------------------------------
  const allStations = await db().select().from(stations);
  const stationRows = await Promise.all(
    allStations.map(async (st) => {
      const runtime = await stationStatus(st);
      const logs = LOG_FILES.map((f) => ({
        file: f,
        tail: tailLog(path.join(RUNTIME_ROOT, st.id, "logs", f), 12),
      })).filter((l) => l.tail !== null);
      return {
        id: st.id,
        name: st.name,
        engine: st.engine,
        port: st.port,
        status: st.status,
        engineRunning: runtime.engineRunning,
        autodjRunning: runtime.autodjRunning,
        listening: runtime.listening,
        lastError: st.lastError,
        logs,
      };
    })
  );

  const mem = process.memoryUsage();
  const g = globalThis as { __lsiSched?: unknown };

  return {
    now: new Date().toISOString(),
    runtime: {
      app: APP_NAME,
      version: APP_VERSION,
      node: process.version,
      platform: `${process.platform}/${process.arch}`,
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      memoryMb: {
        rss: Math.round(mem.rss / 1048576),
        heapUsed: Math.round(mem.heapUsed / 1048576),
        heapTotal: Math.round(mem.heapTotal / 1048576),
      },
      cwd: process.cwd(),
      dataDir: BASE_DIR,
      mediaRoot: MEDIA_ROOT,
      runtimeRoot: RUNTIME_ROOT,
      dataDirWritable: dirWritable(BASE_DIR),
    },
    scheduler: { running: !!g.__lsiSched },
    engines: { availabilities: engineAvailabilities(), paths: BIN },
    database,
    storage: {
      media: dirStats(MEDIA_ROOT),
      stationRuntime: dirStats(RUNTIME_ROOT),
      mediaRows: database.counts.media_files ?? 0,
    },
    env: ENV_KEYS.map((key) => ({ key, present: !!process.env[key] })),
    stations: stationRows,
    snapshotMs: Date.now() - t0,
  };
}

async function adminGuard(): Promise<Response | null> {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin")
    return Response.json({ error: "Forbidden" }, { status: 403 });
  return null;
}

export async function GET() {
  const guard = await adminGuard();
  if (guard) return guard;
  try {
    return Response.json({ ok: true, ...(await snapshot()) });
  } catch (err) {
    console.error("[admin] debug snapshot failed:", err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

/** Debug actions: { action: "reconcile" } runs the engine reconciler now. */
export async function POST(req: Request) {
  const guard = await adminGuard();
  if (guard) return guard;

  let body: { action?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (body.action !== "reconcile") {
    return Response.json({ error: "Unknown debug action." }, { status: 400 });
  }

  const t0 = Date.now();
  try {
    await reconcile();
    return Response.json({ ok: true, tookMs: Date.now() - t0 });
  } catch (err) {
    console.error("[admin] manual reconcile failed:", err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
