import { NextRequest } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { isResponse, requireUserApi, validEmail } from "@/lib/auth";
import { db } from "@/lib/db";
import { sessions, stations, users } from "@/lib/schema";
import { isAudioEngine } from "@/lib/engines";
import { deleteStationRuntime } from "@/lib/streams";
import { ensureIngest, stopTestSignal } from "@/lib/video";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await ctx.params;
  if (id === user.id) {
    // prevent self-lockout on role/suspend changes
  }

  let body: {
    role?: string;
    suspended?: boolean;
    name?: string;
    email?: string;
    emailVerified?: boolean;
    streamingEngine?: string;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const patch: Partial<typeof users.$inferInsert> = {};

  // Profile fields an admin may correct on somebody's behalf: a display name, an
  // address that was typed wrong, and "confirm this email" for an account whose
  // verification mail never arrived (or went to a mailbox that no longer exists).
  if (typeof body.name === "string") {
    const name = body.name.trim().slice(0, 80);
    if (!name) return Response.json({ error: "A name cannot be empty." }, { status: 400 });
    patch.name = name;
  }
  if (typeof body.email === "string") {
    const email = body.email.trim().toLowerCase();
    if (!validEmail(email))
      return Response.json({ error: "That does not look like an email address." }, { status: 400 });
    // Uniqueness is checked here so the answer is a sentence rather than a
    // unique-violation from the database.
    const taken = await db()
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`)
      .limit(1);
    if (taken[0] && taken[0].id !== id)
      return Response.json({ error: "Another account already uses that address." }, { status: 409 });
    patch.email = email;
    // An address corrected by an admin has not been proven to belong to the
    // account, so the verified flag is only kept when the admin says so.
    if (body.emailVerified === undefined) patch.emailVerified = false;
  }
  if (typeof body.emailVerified === "boolean") patch.emailVerified = body.emailVerified;
  if (typeof body.role === "string") {
    if (body.role !== "user" && body.role !== "admin")
      return Response.json({ error: "Role must be user or admin." }, { status: 400 });
    if (id === user.id && body.role !== "admin")
      return Response.json({ error: "You cannot demote yourself." }, { status: 400 });
    patch.role = body.role;
  }
  if (typeof body.suspended === "boolean") {
    if (id === user.id && body.suspended)
      return Response.json({ error: "You cannot suspend yourself." }, { status: 400 });
    patch.suspended = body.suspended;
  }
  // The streaming server this account's new radio stations are built on.
  // Empty is a real answer — "let them choose" — and anything else is checked
  // here because the value is forced onto a station later: a typo must not
  // quietly become Icecast 2. Video stations keep their own ingest choice.
  if (body.streamingEngine !== undefined) {
    const engine = typeof body.streamingEngine === "string" ? body.streamingEngine.trim() : null;
    if (engine === null || (engine !== "" && !isAudioEngine(engine)))
      return Response.json(
        {
          error:
            "Choose a streaming server from the list, or an empty value to let the account choose.",
        },
        { status: 400 }
      );
    patch.streamingEngine = engine;
  }
  if (Object.keys(patch).length === 0)
    return Response.json({ error: "Nothing to update." }, { status: 400 });

  try {
    const rows = await db().select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
    if (!rows[0]) return Response.json({ error: "User not found." }, { status: 404 });

    const [updated] = await db().update(users).set(patch).where(eq(users.id, id)).returning({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      suspended: users.suspended,
      emailVerified: users.emailVerified,
      streamingEngine: users.streamingEngine,
    });

    // suspending kills all sessions immediately
    if (patch.suspended === true) {
      await db().delete(sessions).where(eq(sessions.userId, id));
    }
    return Response.json({ user: updated });
  } catch (err) {
    console.error("[admin] user update failed:", err);
    return Response.json({ error: "Update failed." }, { status: 500 });
  }
}

/**
 * DELETE /api/admin/users/<id> — remove an account.
 *
 * Engine processes are stopped and runtime dirs removed first (a plain row
 * delete would cascade the station away and leak live Icecast/Shoutcast
 * processes). Deleting the user then cascades sessions, tokens and their
 * station rows through the schema's onDelete rules.
 *
 * Lockout safety: the last *active* admin may only be removed when no other
 * accounts remain (zero users reopens the /setup wizard). Otherwise another
 * admin must exist first — recovery for a fully locked panel is also
 * `npm run admin -- reset`.
 */
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await ctx.params;
  const rows = await db().select().from(users).where(eq(users.id, id)).limit(1);
  const target = rows[0];
  if (!target) return Response.json({ error: "User not found." }, { status: 404 });

  if (target.role === "admin" && !target.suspended) {
    const activeAdmins = await db()
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "admin"), eq(users.suspended, false)));
    const otherAdmins = activeAdmins.filter((a) => a.id !== id);
    const allUsers = await db().select({ id: users.id }).from(users);
    if (otherAdmins.length === 0 && allUsers.length > 1) {
      return Response.json(
        {
          error:
            "This is the last active admin while other accounts remain. Make another account admin (or remove the others) first.",
        },
        { status: 409 }
      );
    }
  }

  try {
    // Shut down this user's engines before the cascade removes their rows.
    const owned = await db().select().from(stations).where(eq(stations.userId, id));
    const videoEngines = new Set<string>();
    for (const st of owned) {
      if (st.kind === "video") videoEngines.add(st.engine);
      stopTestSignal(st.id);
      // stops the engines first, then removes the runtime + media dirs
      await deleteStationRuntime(st.id);
    }

    // Cascade removes sessions, tokens and the station/media rows.
    await db().delete(users).where(eq(users.id, id));

    // Rewrite each ingest's publish configuration now that these stations are
    // gone (MediaMTX needs its path list regenerated; SRS checks the database,
    // so its call is only to keep a running SRS config in sync).
    for (const engine of videoEngines) await ensureIngest(engine);

    return Response.json({
      ok: true,
      user: { id: target.id, email: target.email, name: target.name },
      stationsRemoved: owned.length,
    });
  } catch (err) {
    console.error("[admin] user delete failed:", err);
    return Response.json({ error: "Delete failed." }, { status: 500 });
  }
}
