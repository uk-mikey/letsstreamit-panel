import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { checkPublicPanelUrl } from "@/lib/panel-url-check";

export const dynamic = "force-dynamic";

/**
 * Admin-only diagnostic: load the panel's public URL from this server and
 * report whether it shows the panel or nginx's stock welcome page.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  try {
    const result = await checkPublicPanelUrl(req);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin] public panel check failed:", err);
    return Response.json({ error: "Could not check the public panel URL." }, { status: 500 });
  }
}
