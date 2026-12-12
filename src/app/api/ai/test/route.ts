import { isResponse, requireUserApi } from "@/lib/auth";
import { AiError, testAiKey } from "@/lib/ai-assistant";
import { panelLicenseFeatureGate } from "@/lib/panel-license";

/**
 * One tiny request with the account's saved key, so the owner can check the key
 * before asking a real question. No station data is sent and nothing is stored;
 * any 2xx answer means the provider accepts the key and the model.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  const licenceBlocked = await panelLicenseFeatureGate("ai");
  if (licenceBlocked) return licenceBlocked;

  try {
    const result = await testAiKey(user.id);
    return Response.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof AiError) return Response.json({ error: err.message }, { status: err.status });
    console.error("[ai] key test failed:", (err as Error).message);
    return Response.json({ error: "The key could not be tested. Try again." }, { status: 500 });
  }
}
