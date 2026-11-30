import { asc } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";

export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const rows = await db()
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      suspended: users.suspended,
      emailVerified: users.emailVerified,
      streamingEngine: users.streamingEngine,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt));
  return Response.json({ users: rows });
}
