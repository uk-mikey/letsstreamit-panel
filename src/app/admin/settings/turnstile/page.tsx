import { requireAdmin } from "@/lib/auth";
import { TurnstileSettings } from "@/components/turnstile-settings";
import { SettingsTabs } from "@/components/settings-tabs";

export const dynamic = "force-dynamic";

export default async function AdminTurnstileSettingsPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">⚙️</span>
          Server settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          Cloudflare Turnstile — the anti-bot check on the sign-in and sign-up forms. Keys can be
          saved here or set in the environment, which wins.
        </p>
      </div>
      <SettingsTabs />
      <TurnstileSettings />
    </div>
  );
}
