import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { consumeToken } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
import { readJsonBody } from "@/lib/request-body";

export async function POST(req: NextRequest) {
  const read = await readJsonBody<{ token?: string }>(req, 4 * 1024);
  if (!read.ok) return read.response;
  const body = read.body;
  const token = body.token || "";
  if (!token) return Response.json({ error: "Missing token." }, { status: 400 });

  try {
    const userId = await consumeToken(token, "verify");
    if (!userId) return Response.json({ error: "This verification link is invalid or expired." }, { status: 400 });
    await db().update(users).set({ emailVerified: true }).where(eq(users.id, userId));
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[auth] verify failed:", err);
    return Response.json({ error: "Could not verify the email." }, { status: 500 });
  }
}
