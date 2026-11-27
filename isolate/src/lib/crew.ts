/**
 * Station crew — the DJs an owner invites to *operate* a station.
 *
 * The owner is `stations.user_id`. Everyone else who works on a station lives
 * in `station_crew`, which grants access to the operational side: the media
 * library, playlists, schedule, rotation, going live and the stats. Ownership
 * actions (settings, branding, membership/billing, integrations, deleting the
 * station) stay with the owner and site admins.
 *
 * An invite to an email that already has an account becomes usable
 * immediately; otherwise the row is *pending* and carries a one-time link the
 * owner can hand over. Claiming it clears `invite_token_hash`, so a shared link
 * cannot be replayed.
 */
import { randomBytes } from "node:crypto";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "./db";
import { stationCrew, stations, users } from "./schema";
import { sha256, validEmail, type SessionUser } from "./auth";

export type CrewRole = "dj";

export type CrewMember = {
  id: string;
  userId: string | null;
  email: string;
  role: CrewRole;
  invitedAt: Date;
  acceptedAt: Date | null;
  /** Still waiting to be claimed (no account, link not used yet). */
  pending: boolean;
};

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function toMember(row: typeof stationCrew.$inferSelect): CrewMember {
  return {
    id: row.id,
    userId: row.userId,
    email: row.email,
    role: "dj",
    invitedAt: row.invitedAt,
    acceptedAt: row.acceptedAt,
    pending: !row.acceptedAt,
  };
}

/** Station ids where this user is an *accepted* crew member. */
export async function crewStationIds(userId: string): Promise<string[]> {
  const rows = await db()
    .select({ id: stationCrew.stationId })
    .from(stationCrew)
    .where(and(eq(stationCrew.userId, userId), isNotNull(stationCrew.acceptedAt)));
  return rows.map((r) => r.id);
}

export async function listCrew(stationId: string): Promise<CrewMember[]> {
  const rows = await db()
    .select()
    .from(stationCrew)
    .where(eq(stationCrew.stationId, stationId))
    .orderBy(asc(stationCrew.invitedAt));
  return rows.map(toMember);
}

/** Accepted crew who have a display name, for the public line-up. */
export async function publicCrew(stationId: string): Promise<{ name: string }[]> {
  const rows = await db()
    .select({ name: users.name })
    .from(stationCrew)
    .innerJoin(users, eq(users.id, stationCrew.userId))
    .where(
      and(
        eq(stationCrew.stationId, stationId),
        isNotNull(stationCrew.acceptedAt),
        isNotNull(users.name)
      )
    )
    .orderBy(asc(stationCrew.invitedAt));
  const names = rows
    .map((r) => (r.name ?? "").trim())
    .filter((n) => n.length > 0);
  return names.map((name) => ({ name }));
}

export type InviteResult =
  | { ok: true; member: CrewMember; inviteToken: string | null }
  | { ok: false; error: string };

/**
 * Invite an email to a station. Re-inviting the same address refreshes the row
 * (and mints a new link) instead of failing on the unique index.
 */
export async function inviteCrew(input: {
  stationId: string;
  email: string;
  invitedBy: string;
}): Promise<InviteResult> {
  const email = normalizeEmail(input.email);
  if (!validEmail(email)) return { ok: false, error: "Enter a valid email address." };
  if (email.length > 200) return { ok: false, error: "That email address is too long." };

  const owner = await db()
    .select({ email: users.email })
    .from(stations)
    .innerJoin(users, eq(users.id, stations.userId))
    .where(eq(stations.id, input.stationId))
    .limit(1);
  if (owner[0] && normalizeEmail(owner[0].email) === email)
    return { ok: false, error: "That is the station owner's own account." };

  const existing = await db()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  const userId = existing[0]?.id ?? null;

  const rawToken = userId ? null : randomBytes(32).toString("base64url");
  const values = {
    stationId: input.stationId,
    email,
    role: "dj" as const,
    userId,
    invitedBy: input.invitedBy,
    inviteTokenHash: rawToken ? sha256(rawToken) : null,
    invitedAt: new Date(),
    acceptedAt: userId ? new Date() : null,
  };

  const [row] = await db()
    .insert(stationCrew)
    .values(values)
    .onConflictDoUpdate({
      target: [stationCrew.stationId, stationCrew.email],
      set: {
        userId: values.userId,
        invitedBy: values.invitedBy,
        inviteTokenHash: values.inviteTokenHash,
        invitedAt: values.invitedAt,
        acceptedAt: values.acceptedAt,
      },
    })
    .returning();

  return { ok: true, member: toMember(row), inviteToken: rawToken };
}

/** Drop a crew member. Returns false when nothing matched. */
export async function removeCrew(stationId: string, crewId: string): Promise<boolean> {
  const rows = await db()
    .delete(stationCrew)
    .where(and(eq(stationCrew.id, crewId), eq(stationCrew.stationId, stationId)))
    .returning({ id: stationCrew.id });
  return rows.length > 0;
}

export type AcceptResult =
  | { ok: true; stationId: string; stationName: string; alreadyMember: boolean }
  | { ok: false; error: string };

/** Claim a pending invite link as the signed-in user. */
export async function acceptCrewInvite(user: SessionUser, token: string): Promise<AcceptResult> {
  const raw = token.trim();
  if (!raw) return { ok: false, error: "This invite link is incomplete." };

  const rows = await db()
    .select()
    .from(stationCrew)
    .where(eq(stationCrew.inviteTokenHash, sha256(raw)))
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: "This invite link is no longer valid." };

  const station = await db()
    .select({ id: stations.id, name: stations.name })
    .from(stations)
    .where(eq(stations.id, row.stationId))
    .limit(1);
  if (!station[0]) return { ok: false, error: "That station no longer exists." };

  if (row.acceptedAt) {
    if (row.userId === user.id)
      return {
        ok: true,
        stationId: station[0].id,
        stationName: station[0].name,
        alreadyMember: true,
      };
    return { ok: false, error: "This invite has already been claimed." };
  }

  if (normalizeEmail(user.email) !== row.email)
    return {
      ok: false,
      error: `This invite was sent to ${row.email}. Sign in with that address, or ask the owner for a new link.`,
    };

  await db()
    .update(stationCrew)
    .set({ userId: user.id, acceptedAt: new Date(), inviteTokenHash: null })
    .where(eq(stationCrew.id, row.id));

  return { ok: true, stationId: station[0].id, stationName: station[0].name, alreadyMember: false };
}

/** Pending invites addressed to this email — claimed automatically on sign-in. */
export async function claimPendingInvites(user: SessionUser): Promise<number> {
  const email = normalizeEmail(user.email);
  const rows = await db()
    .update(stationCrew)
    .set({ userId: user.id, acceptedAt: new Date(), inviteTokenHash: null })
    .where(
      and(
        eq(stationCrew.email, email),
        isNull(stationCrew.acceptedAt),
        isNull(stationCrew.userId)
      )
    )
    .returning({ id: stationCrew.id });
  return rows.length;
}
