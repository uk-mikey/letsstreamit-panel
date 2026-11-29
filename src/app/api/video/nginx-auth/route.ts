import { nginxPublishAllowed, type NginxPublishHook } from "@/lib/video";

/**
 * nginx-rtmp's on_publish hook.
 *
 * nginx sends an application/x-www-form-urlencoded body (`app=live`, `name=…`,
 * `addr=…`) and allows the publish only when this endpoint answers 2xx. The URL
 * carries a loopback-only secret generated with the nginx config; the stream
 * name is checked against the current nginx video stations, so rotating a key
 * takes effect on the next connection without rewriting nginx's config.
 */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  try {
    const raw = await req.text();
    if (!raw || raw.length > 16_384) return new Response(null, { status: 403 });
    const form = new URLSearchParams(raw);
    const body: NginxPublishHook = {
      app: form.get("app") ?? undefined,
      name: form.get("name") ?? undefined,
    };
    const allowed = await nginxPublishAllowed(token, body);
    return new Response(null, { status: allowed ? 200 : 403 });
  } catch {
    // A failed lookup and a malformed body are both a refusal. nginx will deny
    // the publish; the detail belongs in the panel log, not in this response.
    return new Response(null, { status: 403 });
  }
}
