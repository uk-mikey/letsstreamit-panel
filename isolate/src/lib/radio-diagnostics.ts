import { Resolver } from "node:dns/promises";
import { PUBLIC_DNS_RESOLVERS } from "./acme-shared";
import { resolvePublicHost } from "./net-guard";
export async function publicRadioDiagnostics(host: string, origin: string, stationId: string) {
 const allowed = await resolvePublicHost(host);
 if (!allowed.ok) return { host, dns: [], https: { ok: false, detail: allowed.error } };
 const dns = await Promise.all(PUBLIC_DNS_RESOLVERS.map(async (def) => {
  const resolver = new Resolver({ timeout: 2000, tries: 1 }); resolver.setServers(def.servers);
  const timer = setTimeout(() => resolver.cancel(), 4500);
  try { const records = await resolver.resolve4(host); return { label: def.label, records, error: null }; }
  catch (e) { return { label: def.label, records: [], error: (e as NodeJS.ErrnoException).code || "Lookup failed" }; }
  finally { clearTimeout(timer); }
 }));
 const url = new URL(origin);
 // Never fetch an arbitrary request Host header: only the published, validated hostname.
 if (url.hostname !== host || url.protocol !== "https:") return { host, dns, https: { ok: false, detail: "Open the panel on its published HTTPS hostname to test the stream proxy." } };
 try {
  const response = await fetch(`${url.origin}/api/stations/${stationId}/stream`, { redirect: "error", signal: AbortSignal.timeout(5000), cache: "no-store" });
  const audio = response.ok && /audio\//i.test(response.headers.get("content-type") || "");
  await response.body?.cancel();
  return { host, dns, https: { ok: audio, detail: audio ? "HTTPS certificate accepted and proxy returned an audio content type." : `HTTPS answered HTTP ${response.status}; audio not confirmed. Subscriber-only streams require sign-in.` } };
 } catch { return { host, dns, https: { ok: false, detail: "HTTPS stream could not be reached or certificate validation failed. NAT hairpin/firewalls can also block this server's own public URL." } }; }
}
