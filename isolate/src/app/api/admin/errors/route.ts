import { isResponse, requireUserApi } from "@/lib/auth";
import { clearErrors, listErrors, sentryConfigured } from "@/lib/errors";
import { recentNotifications } from "@/lib/notify";

/** Error log (feature 12) — what the panel caught, for Admin → Debug. */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Admins only." }, { status: 403 });

  const [errors, notifications] = await Promise.all([listErrors(100), recentNotifications(25)]);
  return Response.json({ sentryConfigured: sentryConfigured(), errors, notifications });
}

export async function DELETE() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Admins only." }, { status: 403 });
  await clearErrors();
  return Response.json({ ok: true });
}
