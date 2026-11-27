import { asc, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations, users } from "@/lib/schema";

export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const rows = await db()
    .select({
      id: stations.id,
      userId: stations.userId,
      ownerEmail: users.email,
      name: stations.name,
      engine: stations.engine,
      mount: stations.mount,
      port: stations.port,
      status: stations.status,
      autodjEnabled: stations.autodjEnabled,
      maxListeners: stations.maxListeners,
      lastError: stations.lastError,
      createdAt: stations.createdAt,
    })
    .from(stations)
    .leftJoin(users, eq(stations.userId, users.id))
    .orderBy(asc(stations.createdAt));
  return Response.json({ stations: rows });
}
