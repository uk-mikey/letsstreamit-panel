import { requireAdmin } from "@/lib/auth";
import { AdminLicense } from "@/components/admin-license";
import { ServerSettingsForm } from "@/components/server-settings";
import { MusicDataSettings } from "@/components/music-data-settings";
import { SettingsTabs } from "@/components/settings-tabs";
import { LicenseServerSettings } from "@/components/license-server-settings";
import { licenseIssueDefaults, licenseServerStatus } from "@/lib/license-server";

export const dynamic = "force-dynamic";

export default async function AdminSettingsPage() {
  await requireAdmin();
  const [licenceServer, licenceDefaults] = await Promise.all([
    licenseServerStatus(),
    licenseIssueDefaults(),
  ]);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">⚙️</span>
          Server settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          Port allocation range and server-wide configuration — plus updates, SSL,
          diagnostics and backups in their own tabs.
        </p>
      </div>
      <SettingsTabs />
      <LicenseServerSettings initial={licenceServer} />
      <AdminLicense
        initial={licenceServer}
        licence={licenceDefaults}
        sectionId="customer-keys"
      />
      <div className="space-y-6">
        {/* MusicBrainz, the Cover Art Archive, AcoustID and lyrics (LRCLIB)
            ride in the Server form's Metadata section. */}
        <ServerSettingsForm musicData={<MusicDataSettings />} />
      </div>
    </div>
  );
}
