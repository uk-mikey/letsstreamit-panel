import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { catalogFor, pluginSnapshots, registry, savePluginConfig } from "@/lib/plugins/registry";
import { installPlugin, loadPlugins, setPluginEnabled, uninstallPlugin } from "@/lib/plugins/loader";
import { missingRequired, normalizeConfig } from "@/lib/plugins/catalog-shared";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

/**
 * Admin → Plugins: everything the plugin console does to the panel.
 *
 * One verb per action, each answering with a sentence written for the host:
 *
 *   install    Put a plugin to work: record the install, switch it on, seed its
 *              declared settings. The panel ships the plugin's folder, so this
 *              is the whole install — no upload, no shell, no restart.
 *   uninstall  Stop it and delete what it stored here (settings, state, log).
 *              The files stay on disk, so reinstalling is one press.
 *   enable     Pause or resume an installed plugin without losing its settings.
 *   config     Save its settings form. Validated against the plugin's own
 *              catalog.json, not against what the browser sent.
 *   rescan     Re-read the plugins folder (for a plugin dropped in by hand).
 *   prune      Trim every plugin's log to its newest 200 lines.
 *
 * The request proxy next door (`/api/plugins/__admin`) still answers rescan,
 * enable and prune — it is the older, narrower surface. This route is what the
 * console calls, because management actions belong with the panel's other admin
 * APIs, and because installing is more than flipping a switch.
 *
 * Admins only. Every action returns the refreshed snapshot of the plugin it
 * touched, so the console redraws from the server rather than from its own
 * optimism.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireAdmin(): Promise<{ id: string } | Response> {
  const caller = await requireUserApi();
  if (isResponse(caller)) return caller;
  if (caller.role !== "admin") return Response.json({ error: "Admin access required." }, { status: 403 });
  return caller;
}

/** The one snapshot the console needs back after an action. */
async function snapshotOf(id: string) {
  const all = await pluginSnapshots();
  return all.find((p) => p.id === id) ?? null;
}

export async function GET() {
  const caller = await requireAdmin();
  if (isResponse(caller)) return caller;
  return Response.json(
    { plugins: await pluginSnapshots() },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const caller = await requireAdmin();
  if (isResponse(caller)) return caller;

  const body = (await req.json().catch(() => null)) as
    | { action?: string; id?: string; enabled?: boolean; config?: unknown }
    | null;
  const action = String(body?.action ?? "");
  const id = typeof body?.id === "string" ? body.id.trim() : "";

  const known = (): boolean => registry().manifests.has(id);

  if (action === "rescan") {
    const report = await loadPlugins();
    return Response.json({
      ok: true,
      report,
      note: `Rescan: ${report.loaded.length} running, ${report.disabled.length} paused, ${report.available.length} available${
        report.failed.length ? `, ${report.failed.length} failed` : ""
      }.`,
      plugins: await pluginSnapshots(),
    });
  }

  if (!id) return Response.json({ error: "Which plugin?" }, { status: 400 });
  if (!known()) {
    return Response.json(
      { error: `No plugin called "${id}" was found in the plugins folder. Press Rescan if you just added one.` },
      { status: 404 }
    );
  }

  if (action === "install") {
    await installPlugin(id);
    // Reload, so the answer describes the panel as it is now: a freshly
    // installed plugin's hooks are live by the time the page redraws.
    const report = await loadPlugins();
    const snapshot = await snapshotOf(id);
    return Response.json({
      ok: true,
      snapshot,
      report,
      note: snapshot?.missing.length
        ? `${snapshot.name} is installed. It still needs: ${snapshot.missing.join(", ")}.`
        : `${snapshot?.name ?? id} is installed and running. Its hooks are live now.`,
    });
  }

  if (action === "uninstall") {
    await uninstallPlugin(id);
    const report = await loadPlugins();
    const snapshot = await snapshotOf(id);
    return Response.json({
      ok: true,
      snapshot,
      report,
      note: `${snapshot?.name ?? id} is uninstalled: it receives nothing, and the data it stored here is deleted. Its code is still in the plugins folder, so installing it again is one press.`,
    });
  }

  if (action === "enable") {
    const enabled = body?.enabled !== false;
    await setPluginEnabled(id, enabled);
    const snapshot = await snapshotOf(id);
    return Response.json({
      ok: true,
      snapshot,
      note: `${snapshot?.name ?? id} is ${enabled ? "running again" : "paused"}. ${
        enabled
          ? "Its hooks receive new events from here on."
          : "It keeps its settings and state, and stops receiving events."
      }`,
    });
  }

  if (action === "config") {
    const catalog = catalogFor(id);
    const normalised = normalizeConfig(catalog, body?.config ?? {});
    if (!normalised.ok) return Response.json({ error: normalised.error }, { status: 400 });
    await savePluginConfig(id, normalised.config);
    const snapshot = await snapshotOf(id);
    return Response.json({
      ok: true,
      snapshot,
      note: snapshot?.missing.length
        ? `Saved, but it still needs: ${snapshot.missing.join(", ")}.`
        : "Saved. The next event this plugin handles uses the new settings.",
    });
  }

  if (action === "prune") {
    await db().execute(
      sql`DELETE FROM plugin_log WHERE id IN (
            SELECT id FROM (
              SELECT id, ROW_NUMBER() OVER (PARTITION BY plugin ORDER BY ts DESC) AS rn
              FROM plugin_log
            ) ranked WHERE rn > 200
          )`
    );
    return Response.json({ ok: true, note: "Logs trimmed to the newest 200 lines per plugin." });
  }

  return Response.json({ error: `Unknown action "${action}".` }, { status: 400 });
}
