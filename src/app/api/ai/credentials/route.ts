import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { AiError, deleteAiCredential, getAiSettings, saveAiCredential } from "@/lib/ai-assistant";
import { isAiProvider } from "@/lib/ai-shared";

/**
 * The account's own AI key (the AI section on `/dashboard/ai`).
 *
 *   POST   — save a key, or change the model of the one already stored.
 *   DELETE — remove the key, which also switches the assistant off for the
 *            account.
 *
 * There is no GET: the page is rendered with the stored key's mask, and nothing
 * in the browser needs a second copy of it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: { provider?: string; apiKey?: string; model?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const settings = await getAiSettings();
  if (!isAiProvider(body.provider) || !settings.providers.includes(body.provider)) {
    return Response.json({ error: "This panel does not allow that provider. Pick another one." }, { status: 400 });
  }

  try {
    const credential = await saveAiCredential({
      userId: user.id,
      provider: String(body.provider ?? ""),
      apiKey: body.apiKey,
      model: body.model,
    });
    return Response.json({ ok: true, credential });
  } catch (err) {
    if (err instanceof AiError) return Response.json({ error: err.message }, { status: err.status });
    throw err;
  }
}

export async function DELETE() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const removed = await deleteAiCredential(user.id);
  if (!removed) return Response.json({ error: "There is no key to remove." }, { status: 404 });
  return Response.json({ ok: true });
}
