import { requireAdmin } from "@/lib/auth";
import { PanelUpdate } from "@/components/panel-update";
import { SettingsTabs } from "@/components/settings-tabs";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Update — Server settings",
  description: "The release this panel runs, and the one-click updater.",
};

export default async function AdminUpdateSettingsPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">⚙️</span>
          Server settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          The release this panel runs, and the one-click updater. Updating refreshes the
          source, rebuilds the panel and restarts it — stations and their streaming engines
          keep running.
        </p>
      </div>
      <SettingsTabs />
      <PanelUpdate />
    </div>
  );
}
