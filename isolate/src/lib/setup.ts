import { and, count, eq, sql } from "drizzle-orm";
import { db } from "./db";
import { ensureMigrations } from "./migrate";
import { sessions, tokens, users } from "./schema";
import { hashPassword } from "./auth";

/** Flatten an error chain (drizzle wraps the driver error in `cause`). */
export function describeError(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current; depth++) {
    const e = current as { code?: string; message?: string; cause?: unknown };
    if (e.code) parts.push(String(e.code));
    if (e.message) parts.push(e.message);
    current = e.cause;
  }
  const text = [...new Set(parts)].join(" · ") || String(err);
  // node-postgres reports a connection string WITHOUT a password as a SCRAM
  // type error — translate it into the actual fix instead of the raw SASL text.
  if (text.includes("client password must be a string")) {
    return (
      text + " → DATABASE_URL is missing its password. It must look like " +
      "postgres://user:PASSWORD@host:5432/dbname (URL-encode special characters), " +
      "or re-run install.sh to repair this server's own .env.local automatically."
    );
  }
  return text;
}

/** Admin-account state of the database — the checker behind GET /api/setup. */
export type SetupState = {
  /** No active admin: first-run setup (or admin recovery) may proceed. */
  available: boolean;
  /** At least one non-suspended admin exists. */
  hasAdmin: boolean;
  /** Non-suspended admin accounts. */
  admins: number;
  /** All accounts. */
  users: number;
};

/**
 * The admin-account checker: who is admin, how many accounts exist, and whether
 * first-run setup (or recovery) is open.
 *
 * Setup is available when NO active admin exists — which covers a fresh
 * database (no users) and the broken states that used to dead-end the panel:
 * every admin deleted, or all admins suspended, or users who signed up before
 * any admin existed. A healthy install (an active admin present) always
 * reports `available: false`, exactly like the old "any user exists" lock.
 *
 * Runs the bundled migrations first (idempotent, shared across callers), so a
 * brand-new server with an empty database reports "available" instead of
 * failing on a missing `users` table. This must stay the single source of
 * truth for both `/api/setup` and `/api/install`.
 */
export async function setupState(): Promise<SetupState> {
  let migrationError: unknown = null;
  try {
    await ensureMigrations();
  } catch (err) {
    // A migration can fail on an unusual or older database. Do not dead-end the
    // wizard for that: if the schema is already usable we can still answer, and
    // if it is not, the count below fails — and we report the migration error,
    // which is the actual root cause, alongside it.
    migrationError = err;
    console.error("[setup] migrations failed:", err);
  }

  try {
    const rows = await db()
      .select({
        users: count(),
        admins: sql<number>`count(*) filter (where ${users.role} = 'admin' and not ${users.suspended})`,
      })
      .from(users);
    const usersTotal = Number(rows[0]?.users ?? 0);
    const adminsActive = Number(rows[0]?.admins ?? 0);
    return {
      available: adminsActive === 0,
      hasAdmin: adminsActive > 0,
      admins: adminsActive,
      users: usersTotal,
    };
  } catch (err) {
    if (migrationError) {
      throw new Error(
        `running migrations failed: ${describeError(migrationError)}; then the users query failed: ${describeError(err)}`
      );
    }
    throw err;
  }
}

/** Whether first-run setup is still open — see {@link setupState}. */
export async function setupAvailable(): Promise<boolean> {
  return (await setupState()).available;
}

/**
 * Creates the first-run admin account, or reclaims an existing address.
 *
 * Setup only runs while no active admin exists, but the target email may
 * already belong to a regular or suspended account — recovery after the last
 * admin was removed, or a user who signed up before setup ran. In that case
 * the account is promoted to admin (unsuspended, verified) with the new
 * password instead of failing the unique-email constraint with a misleading
 * "setup is already complete". Promoting revokes that account's sessions and
 * unused password-reset tokens, so the new password is the only way in.
 */
export async function ensureAdmin(opts: {
  email: string;
  /** Name for a newly created account; an existing account keeps its own name. */
  name: string;
  password: string;
}): Promise<{ id: string; email: string; name: string; role: string; created: boolean }> {
  const email = opts.email.trim().toLowerCase();
  const passwordHash = await hashPassword(opts.password);

  const existing = await db()
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existing[0]) {
    const [row] = await db()
      .update(users)
      .set({ role: "admin", suspended: false, emailVerified: true, passwordHash })
      .where(eq(users.id, existing[0].id))
      .returning({ id: users.id, email: users.email, name: users.name, role: users.role });
    await db().delete(sessions).where(eq(sessions.userId, row.id));
    await db()
      .delete(tokens)
      .where(and(eq(tokens.userId, row.id), eq(tokens.purpose, "reset")));
    return { ...row, created: false };
  }

  const [row] = await db()
    .insert(users)
    .values({
      email,
      name: opts.name,
      passwordHash,
      role: "admin",
      emailVerified: true,
    })
    .returning({ id: users.id, email: users.email, name: users.name, role: users.role });
  return { ...row, created: true };
}
