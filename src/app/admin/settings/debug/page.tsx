import { requireAdmin } from "@/lib/auth";
import { AdminDebug } from "@/components/admin-debug";
import { SettingsTabs } from "@/components/settings-tabs";
import { HeadingIcon } from "@/components/heading-icon";
import { listErrors, sentryConfigured } from "@/lib/errors";
import { knockConfigured, recentNotifications } from "@/lib/notify";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Debug — Server settings",
  description: "Runtime diagnostics for this panel install.",
};

/**
 * Debug tab (feature 12) — runtime diagnostics plus the panel's own error log
 * and notification log (what would have gone out through Knock).
 */
export default async function AdminDebugSettingsPage() {
  await requireAdmin();
  const [errors, notifications] = await Promise.all([listErrors(50), recentNotifications(25)]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">⚙️</span>
          Server settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          Runtime diagnostics, captured errors and recent notifications.
        </p>
      </div>
      <SettingsTabs />
      <AdminDebug />

      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🐞" />Error log</h2>
          <span className="text-xs text-muted">
            {sentryConfigured() ? "Forwarding to Sentry" : "Local only — add SENTRY_DSN to forward"}
          </span>
        </div>
        <p className="mt-1 text-sm text-muted">
          Everything the panel caught: scheduler failures, storage errors, API exceptions.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr><th>When</th><th>Level</th><th>Where</th><th>Message</th></tr>
            </thead>
            <tbody>
              {errors.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap text-sm text-muted">
                    {new Date(e.ts).toLocaleString()}
                  </td>
                  <td><span className={e.level === "warning" ? "badge badge-ember" : "badge badge-error"}>{e.level}</span></td>
                  <td className="code text-xs">{e.path || "—"}</td>
                  <td className="max-w-md truncate">{e.message}</td>
                </tr>
              ))}
              {errors.length === 0 ? (
                <tr><td colSpan={4} className="text-muted">No errors captured — nice and quiet.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔔" />Notifications</h2>
          <span className="text-xs text-muted">
            {knockConfigured() ? "Delivering via Knock" : "Logged only — add KNOCK_API_KEY to deliver"}
          </span>
        </div>
        <p className="mt-1 text-sm text-muted">
          Show reminders, artist alerts and membership events.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr><th>When</th><th>Event</th><th>Channel</th><th>Status</th></tr>
            </thead>
            <tbody>
              {notifications.map((n) => (
                <tr key={n.id}>
                  <td className="whitespace-nowrap text-sm text-muted">
                    {new Date(n.ts).toLocaleString()}
                  </td>
                  <td>{n.event}</td>
                  <td>{n.channel}</td>
                  <td><span className={n.status === "sent" ? "badge badge-ok" : "badge"}>{n.status}</span></td>
                </tr>
              ))}
              {notifications.length === 0 ? (
                <tr><td colSpan={4} className="text-muted">Nothing sent yet.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
