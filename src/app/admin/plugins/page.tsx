import { requireAdmin } from "@/lib/auth";
import { pluginSnapshots } from "@/lib/plugins/registry";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { PluginConsole } from "@/components/plugin-console";

export const dynamic = "force-dynamic";

/**
 * Admin → Plugins: the plugin store.
 *
 * The list, the settings each plugin has saved, the latest line it logged and
 * the stations a scope can name are all read here, on the server, and handed to
 * the console as its first paint — so a host opening this page sees what is
 * installed and what needs setting up immediately, not a spinner and then a
 * fetch. Every action afterwards answers with the refreshed snapshot of the
 * plugin it touched, and the console redraws from that.
 */
export default async function AdminPluginsPage() {
  await requireAdmin();
  const [plugins, stationRows] = await Promise.all([
    pluginSnapshots(),
    db()
      .select({ id: stations.id, name: stations.name, slug: stations.slug })
      .from(stations)
      .orderBy(stations.name),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <span aria-hidden className="text-xl leading-none">🧩</span>
          Plugins
        </h1>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted">
          Features you switch on for the stations you run. Installing one takes a press: the panel
          ships these plugins with it, so there is nothing to upload — installing records the choice,
          turns the plugin on and gives you its settings, which is the whole difference between a
          folder sitting in <code className="code">plugins/</code> and a feature your stations have.
          Every plugin is a plain, readable file on your own server, and one that misbehaves is
          paused from here in a single press.
        </p>
      </div>
      <PluginConsole initial={plugins} stations={stationRows} />
    </div>
  );
}
