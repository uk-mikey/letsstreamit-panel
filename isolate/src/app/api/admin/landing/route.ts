import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { getLanding, saveLanding } from "@/lib/landing";

/** GET: current landing content (defaults merged over stored JSON). */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  try {
    return Response.json(await getLanding());
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

/** PATCH: save edited landing content (admin only). */
export async function PATCH(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const saved = await saveLanding(body);
    return Response.json({ ok: true, content: saved });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
