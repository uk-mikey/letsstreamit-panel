#!/usr/bin/env node
/**
 * LetsStreamIt — admin account checker & regenerator.
 *
 *   npm run admin -- check                     show admin/user status (exit 1 when no active admin)
 *   npm run admin -- reset                     create the admin if missing, else regenerate its password
 *   npm run admin -- reset --email a@b.c       target (or create) this address
 *   npm run admin -- reset --password 'Str1ng!'  set an explicit password
 *   npm run admin -- reset --name 'Admin'      name used when creating an account
 *   add --json to either command for machine-readable output
 *
 * A generated password is printed ONCE and never stored anywhere else.
 * `reset` revokes the account's sessions and unused reset tokens, so the new
 * password is immediately the only way in.
 *
 * Uses DATABASE_URL (default: postgres://app@127.0.0.1:5432/letsstreamit) —
 * the same database the panel uses.
 */

import { randomBytes, randomInt } from "node:crypto";
import pg from "pg";
import bcrypt from "bcryptjs";

const { Pool } = pg;

const DEFAULT_URL = "postgres://app@127.0.0.1:5432/letsstreamit";
const DB_URL = process.env.DATABASE_URL || DEFAULT_URL;

const USAGE = `
LetsStreamIt admin account tool

Usage:
  npm run admin -- check [--json]
      Report users and admins. Exits 0 when an active admin exists, 1 when not.

  npm run admin -- reset [--email <address>] [--name <name>] [--password <pw>] [--json]
      Create the admin account when none exists, otherwise regenerate the
      current admin's password (printed once) and revoke its sessions.
      --email    target an existing address (promoted to admin if it is not
                 one yet) or the address to create; default: ADMIN_EMAIL from
                 the environment, else admin@letsstreamit.local
      --name     name used when creating an account (default: Admin)
      --password set an explicit password instead of a generated one

Exit codes: 0 ok · 1 (check) no active admin · 2 error
`;

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(2);
}

// Mirrors passwordIssues() in src/lib/auth.ts so a password accepted here is
// accepted by the panel, and vice versa.
function passwordIssues(password) {
  if (password.length < 10) return "Password must be at least 10 characters.";
  if (!/[a-zA-Z]/.test(password)) return "Password must contain a letter.";
  if (!/[0-9]/.test(password)) return "Password must contain a number.";
  return null;
}

/** Same shape as the setup wizard's generator: always passes passwordIssues. */
function generatePassword() {
  return `lsi-${randomBytes(6).toString("hex")}${randomInt(1000, 9999)}`;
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

async function check(client, asJson) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS users,
            count(*) FILTER (WHERE role = 'admin')::int AS admins_total,
            count(*) FILTER (WHERE role = 'admin' AND NOT suspended)::int AS admins_active
       FROM users`
  );
  const totals = rows[0];
  const admins = (
    await client.query(
      `SELECT email, name, suspended FROM users WHERE role = 'admin' ORDER BY created_at`
    )
  ).rows;
  const ok = totals.admins_active > 0;

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok,
          users: totals.users,
          admins: totals.admins_total,
          activeAdmins: totals.admins_active,
          accounts: admins,
        },
        null,
        2
      )
    );
  } else {
    console.log(`database:    ${dbLabel(DB_URL)}`);
    console.log(`users:       ${totals.users}`);
    console.log(`admins:      ${totals.admins_total} total, ${totals.admins_active} active`);
    for (const a of admins) {
      console.log(`  - ${a.email}${a.name ? ` (${a.name})` : ""}${a.suspended ? " [suspended]" : ""}`);
    }
    console.log(
      ok
        ? "status:      admin account present"
        : "status:      NO ACTIVE ADMIN — run: npm run admin -- reset"
    );
  }
  process.exit(ok ? 0 : 1);
}

async function reset(client, flags, asJson) {
  const email = (flags.email || process.env.ADMIN_EMAIL || "admin@letsstreamit.local")
    .trim()
    .toLowerCase();
  const password = flags.password || generatePassword();
  const issue = passwordIssues(password);
  if (issue) fail(issue);

  // Target: --email when given, else the oldest active admin, else any admin,
  // else nothing (create).
  let target = null;
  if (flags.email) {
    const { rows } = await client.query(
      `SELECT id, email, name, role, suspended FROM users WHERE lower(email) = $1 LIMIT 1`,
      [email]
    );
    target = rows[0] || null;
  }
  if (!target) {
    const { rows } = await client.query(
      `SELECT id, email, name, role, suspended FROM users
        WHERE role = 'admin'
        ORDER BY (suspended = false) DESC, created_at
        LIMIT 1`
    );
    target = rows[0] || null;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  let action;
  let account;
  let revoked = 0;

  if (target) {
    const sets = [
      `role = 'admin'`,
      `suspended = false`,
      `email_verified = true`,
      `password_hash = $1`,
    ];
    const params = [passwordHash];
    if (flags.name) {
      params.push(flags.name);
      sets.push(`name = $${params.length}`);
    }
    params.push(target.id);
    const { rows } = await client.query(
      `UPDATE users SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING email, name`,
      params
    );
    account = rows[0];
    action =
      target.role === "admin" && !target.suspended && !flags.name
        ? "regenerated"
        : target.role === "admin" && !target.suspended
          ? "updated"
          : "promoted";
    const killed = await client.query(`DELETE FROM sessions WHERE user_id = $1`, [target.id]);
    revoked = killed.rowCount ?? 0;
    await client.query(
      `DELETE FROM tokens WHERE user_id = $1 AND purpose = 'reset' AND used_at IS NULL`,
      [target.id]
    );
  } else {
    const { rows } = await client.query(
      `INSERT INTO users (email, name, password_hash, role, email_verified)
       VALUES ($1, $2, $3, 'admin', true) RETURNING email, name`,
      [email, flags.name || "Admin", passwordHash]
    );
    account = rows[0];
    action = "created";
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          action,
          email: account.email,
          name: account.name,
          password,
          sessionsRevoked: revoked,
        },
        null,
        2
      )
    );
  } else {
    console.log(`admin account ${action}`);
    console.log(`  email:    ${account.email}`);
    console.log(`  name:     ${account.name}`);
    console.log(`  password: ${password}`);
    if (revoked > 0) console.log(`  sessions revoked: ${revoked}`);
    console.log(``);
    console.log(`This password is shown once — store it now. Sign in with the email or the username.`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") {
      flags.json = true;
    } else if (a === "--email" || a === "--name" || a === "--password") {
      const value = argv[++i];
      if (value === undefined) fail(`${a} needs a value`);
      flags[a.slice(2)] = value;
    } else if (a === "--help" || a === "-h") {
      console.log(USAGE.trim());
      process.exit(0);
    } else if (a.startsWith("--")) {
      fail(`unknown option ${a} — try --help`);
    } else {
      positional.push(a);
    }
  }

  const command = positional[0] || "check";
  if (positional.length > 1) fail(`unexpected arguments: ${positional.slice(1).join(" ")}`);
  if (command !== "check" && command !== "reset") {
    fail(`unknown command "${command}" — use: check | reset (see --help)`);
  }

  const pool = new Pool({
    connectionString: DB_URL,
    max: 1,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 20_000,
    idle_in_transaction_session_timeout: 10_000,
  });
  const client = await pool.connect();
  try {
    if (command === "check") await check(client, !!flags.json);
    else await reset(client, flags, !!flags.json);
  } finally {
    client.release();
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  const code = String(err?.code || err?.cause?.code || "");
  const message = String(err?.message || err);
  if (["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "28P01", "3D000"].includes(code) ||
      /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|timeout|password must be a string/i.test(message + code)) {
    const detail =
      code === "28P01"
        ? " (authentication failed — check DATABASE_URL credentials)"
        : code === "3D000"
          ? " (database does not exist)"
          : "";
    console.error(`Cannot reach the database at ${dbLabel(DB_URL)}${detail}.`);
    console.error("Set DATABASE_URL to the panel's PostgreSQL connection and retry.");
  } else {
    console.error(`admin command failed: ${message}`);
  }
  process.exit(2);
});
