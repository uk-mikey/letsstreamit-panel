import { requireAdmin } from "@/lib/auth";
import { EmailSettings } from "@/components/email-settings";
import { SettingsTabs } from "@/components/settings-tabs";

export const dynamic = "force-dynamic";

export default async function AdminEmailSettingsPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Server settings</h1>
        <p className="mt-1 text-sm text-muted">
          Email — the wording of every message the panel sends on its own behalf, with a live
          preview and a test send to yourself. The SMTP server itself is configured in the
          environment.
        </p>
      </div>
      <SettingsTabs />
      <EmailSettings />
    </div>
  );
}
