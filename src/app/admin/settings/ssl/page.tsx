import { requireAdmin } from "@/lib/auth";
import { SslManager } from "@/components/ssl-manager";
import { SettingsTabs } from "@/components/settings-tabs";

export const dynamic = "force-dynamic";

export default async function AdminSslSettingsPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">⚙️</span>
          Server settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          TLS certificates for this server. Let&apos;s Encrypt can be convinced three ways — a token fetched over
          HTTP-01, a <code className="code">_acme-challenge</code> TXT record created in Cloudflare, or one you add at
          your own DNS provider — and each has a preflight so a failure says what is wrong.
        </p>
      </div>
      <SettingsTabs />
      <SslManager />
    </div>
  );
}
