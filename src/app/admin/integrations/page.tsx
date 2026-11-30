import { requireAdmin } from "@/lib/auth";
import { IntegrationsPanel } from "@/components/integrations-panel";

export const dynamic = "force-dynamic";

/**
 * Admin → Integrations: every optional third-party service the panel can use,
 * the fields that turn each one on, the maintenance actions that would otherwise
 * need a shell (sync monitors, rebuild the search index, publish replays, archive
 * now, heartbeat test) — and the billing modules, so one screen holds every
 * credential this install has.
 *
 * Nothing here depends on where the panel is hosted: the values are written to a
 * file on this server, which is also where a host that prefers its own secret
 * store sets the same variables.
 */
export default async function AdminIntegrationsPage() {
  await requireAdmin();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <span aria-hidden className="text-xl leading-none">🔌</span>
          Integrations
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Every optional third-party service the panel can use, with the fields that turn each one on. None of them is
          required: an integration switches on when its credentials are saved here, and the panel keeps its built-in
          behaviour without it. Secrets are stored on this server and are never sent back to the browser.
        </p>
      </div>
      <IntegrationsPanel />
    </div>
  );
}
