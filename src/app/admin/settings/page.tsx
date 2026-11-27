import { requireAdmin } from "@/lib/auth";
import { ServerSettingsForm } from "@/components/server-settings";
import { PanelUpdate } from "@/components/panel-update";
import { MusicDataSettings } from "@/components/music-data-settings";
import { SettingsTabs } from "@/components/settings-tabs";

export const dynamic = "force-dynamic";

export default async function AdminSettingsPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Server settings</h1>
        <p className="mt-1 text-sm text-muted">
          Port allocation range and server-wide configuration — plus SSL, diagnostics and
          backups in their own tabs.
        </p>
      </div>
      <SettingsTabs />
      <div className="max-w-2xl space-y-6">
        {/* The panel's own release, and the button that installs the next one
            (src/components/panel-update.tsx): the first thing an operator comes
            to this page for after a new version is announced. */}
        <PanelUpdate />
        <ServerSettingsForm />
        {/* MusicBrainz, the Cover Art Archive, AcoustID and lyrics (LRCLIB) */}
        <MusicDataSettings />
      </div>
    </div>
  );
}
