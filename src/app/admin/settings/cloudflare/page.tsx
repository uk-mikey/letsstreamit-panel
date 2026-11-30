import { requireAdmin } from "@/lib/auth";
import { CloudflareProxyPanel } from "@/components/cloudflare-proxy";
import { SettingsTabs } from "@/components/settings-tabs";

export const dynamic = "force-dynamic";

export default async function AdminCloudflareSettingsPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">⚙️</span>
          Server settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          The Cloudflare proxy (orange cloud) for this panel&apos;s own hostname, and the zone
          SSL/TLS mode that has to match it. It needs <code className="code">CLOUDFLARE_API_TOKEN</code>{" "}
          and <code className="code">CLOUDFLARE_ZONE_ID</code>, saved on the Cloudflare card in{" "}
          <a className="underline" href="/admin/integrations">
            Admin → Integrations
          </a>
          .
        </p>
      </div>
      <SettingsTabs />
      <CloudflareProxyPanel />
    </div>
  );
}
