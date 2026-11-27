import { isResponse, requireUserApi } from "@/lib/auth";
import { openHostFirewall } from "@/lib/firewall";

export const dynamic = "force-dynamic";

/**
 * Open the host firewall for every port this install needs.
 *
 * The button behind this sits on the port check card (Admin → Server settings),
 * next to the rows that said a port was not allowed through the firewall — so the
 * sentence an operator reads has an action of its own, not only a command to
 * copy. What it opens, and the two limits (only a running ufw/firewalld, never a
 * provider's security group), are in src/lib/firewall.ts.
 *
 * Admin only: adding firewall rules is a host-wide change, and the panel binds
 * these ports as root already.
 */
export async function POST() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  try {
    return Response.json(await openHostFirewall());
  } catch (err) {
    return Response.json(
      { error: `Could not open the firewall: ${(err as Error).message}` },
      { status: 500 }
    );
  }
}
