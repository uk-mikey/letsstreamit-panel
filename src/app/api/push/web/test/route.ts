import { isResponse, requireUserApi } from "@/lib/auth";
import { RateWindow } from "@/lib/rate-window";
import { sendWebPush } from "@/lib/web-push";
import { listUserSubscriptions, removeSubscriptionById } from "@/lib/web-push-store";

export const dynamic = "force-dynamic";

/**
 * Send a test notification to the caller's own browsers.
 *
 * Rate limited to one every 30 seconds per account: the button is harmless
 * when pressed twice, and a stuck loop on the page should not become a stream
 * of notifications on someone's phone.
 */
const testWindow = new RateWindow(30_000, 1, 1_000);

export async function POST() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  if (!testWindow.hit(user.id)) {
    return Response.json({ error: "Wait 30 seconds before sending another test." }, { status: 429 });
  }

  const subs = await listUserSubscriptions(user.id);
  if (subs.length === 0) {
    return Response.json({ error: "No browser is registered for alerts on this account yet." }, { status: 400 });
  }

  let sent = 0;
  let expired = 0;
  let failed = 0;
  for (const sub of subs) {
    const result = await sendWebPush(
      { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
      {
        title: "LetsStreamIt alerts are on",
        body: "This is a test notification from your panel.",
        url: "/dashboard",
        tag: "test",
      },
      { ttlSeconds: 300 }
    );
    if (result.ok) {
      sent += 1;
    } else if (result.gone) {
      expired += 1;
      await removeSubscriptionById(sub.id).catch(() => {});
    } else {
      failed += 1;
    }
  }
  return Response.json({ ok: sent > 0, sent, expired, failed });
}
