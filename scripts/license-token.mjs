#!/usr/bin/env node
/**
 * LetsStreamIt — seed the licence-server write token.
 *
 * The token is read from stdin, never from an argument, so it stays out of the
 * shell history and the process list. It is written to the panel's own
 * `settings` table (key `license_api_token`) — the same row the admin form
 * writes — and is never printed.
 *
 *   read -rsp "Licence write token: " LSI_TOKEN; echo
 *   printf '%s' "$LSI_TOKEN" | npm run license:token --silent
 *   unset LSI_TOKEN
 *
 * `--clear` removes the saved token without reading stdin.
 *
 * Uses DATABASE_URL (default: postgres://app@127.0.0.1:5432/letsstreamit) — the
 * same database the panel uses. Run it as the same user the panel runs as, or
 * with a DATABASE_URL that can reach that database.
 */

import pg from "pg";

const { Pool } = pg;

const DEFAULT_URL = "postgres://app@127.0.0.1:5432/letsstreamit";
const DB_URL = process.env.DATABASE_URL || DEFAULT_URL;

/** Mirrors the shape the admin form accepts (src/lib/license-server.ts). */
const TOKEN_RE = /^[A-Za-z0-9._~-]{8,200}$/;

const USAGE = `
LetsStreamIt licence server token

Usage:
  read -rsp "Licence write token: " LSI_TOKEN; echo
  printf '%s' "$LSI_TOKEN" | npm run license:token --silent
  unset LSI_TOKEN

      Save the write-role key the panel issues licences with. Reading it with
      read -s keeps it out of the shell history and the process list.

  npm run license:token -- --clear
      Remove the saved token. Issuing stops until another one is saved.

  node scripts/license-token.mjs
      The same command without npm (stdin is the token).

The token is stored in the panel's settings table and is never printed.
DATABASE_URL selects the database; the default is the panel's local one.
`.trim();

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}

/** Host/db only — never echo DATABASE_URL itself (it can carry a password). */
function dbLabel(url) {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return "DATABASE_URL";
  }
}

async function readToken() {
  if (process.stdin.isTTY) {
    process.stderr.write(
      "Paste the licence write token, then press Ctrl-D.\n" +
        "(The terminal echoes it; prefer the read -s form in --help.)\n"
    );
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main() {
  let clear = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      return;
    }
    if (arg === "--clear") {
      clear = true;
      continue;
    }
    fail(`unknown option ${arg} — try --help`);
  }

  let token = "";
  if (!clear) {
    token = await readToken();
    if (!token) fail("no token on stdin — pipe one in (see --help)");
    if (!TOKEN_RE.test(token)) {
      fail(
        "that does not look like a licence write token (8-200 letters, digits or . _ ~ - characters)"
      );
    }
  }

  const pool = new Pool({
    connectionString: DB_URL,
    max: 1,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 20_000,
  });
  const client = await pool.connect();
  try {
    // The same upsert the settings form performs, so seeding before the panel
    // has ever run still leaves the row the admin page reads.
    await client.query(
      `INSERT INTO settings (key, value) VALUES ('license_api_token', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [token]
    );
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }

  console.log(clear ? "Licence server token cleared." : "Licence server token saved.");
  console.log(`database: ${dbLabel(DB_URL)}`);
  console.log(
    "Open Admin → Server settings → Licence server to check the URL and product id."
  );
}

main().catch((err) => {
  const code = String(err?.code || err?.cause?.code || "");
  const message = String(err?.message || err);
  if (code === "42P01") {
    console.error(
      "The settings table does not exist yet — start the panel once (or run its migrations), then retry."
    );
  } else if (
    ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "28P01", "3D000"].includes(code) ||
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|timeout|password must be a string/i.test(
      message + code
    )
  ) {
    const detail =
      code === "28P01"
        ? " (authentication failed — check DATABASE_URL credentials)"
        : code === "3D000"
          ? " (database does not exist)"
          : "";
    console.error(`Cannot reach the database at ${dbLabel(DB_URL)}${detail}.`);
    console.error("Set DATABASE_URL to the panel's PostgreSQL connection and retry.");
  } else {
    console.error(`licence token command failed: ${message}`);
  }
  process.exit(2);
});
