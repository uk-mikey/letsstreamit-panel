import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { consumeToken, hashPassword, passwordIssues } from "@/lib/auth";
import { db } from "@/lib/db";
import { sessions, users } from "@/lib/schema";
import { readJsonBody } from "@/lib/request-body";

export async function POST(req: NextRequest) {
  const read = await readJsonBody<{ token?: string; password?: string }>(req, 4 * 1024);
  if (!read.ok) return read.response;
  const body = read.body;
  const token = body.token || "";
  const password = body.password || "";
  if (!token) return Response.json({ error: "Missing reset token." }, { status: 400 });
  const issue = passwordIssues(password);
  if (issue) return Response.json({ error: issue }, { status: 400 });

  try {
    const userId = await consumeToken(token, "reset");
    if (!userId) return Response.json({ error: "This reset link is invalid or expired." }, { status: 400 });

    await db()
      .update(users)
      .set({ passwordHash: await hashPassword(password) })
      .where(eq(users.id, userId));
    // Invalidate all existing sessions for safety
    await db().delete(sessions).where(eq(sessions.userId, userId));
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[auth] reset failed:", err);
    return Response.json({ error: "Could not reset the password." }, { status: 500 });
  }
}
