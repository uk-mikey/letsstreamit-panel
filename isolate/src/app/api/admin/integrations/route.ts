import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { recordings, stations } from "@/lib/schema";
import { isResponse, requireUserApi } from "@/lib/auth";
import { databaseFacts, integrationSnapshot } from "@/lib/integrations";
import { heartbeatStatus, pingHeartbeat } from "@/lib/heartbeat";
import { accountDetails, listMonitors, syncMonitors, uptimeConfigured } from "@/lib/uptime";
import { monitorTargets, statusSnapshot } from "@/lib/status";
import { reindex, searchConfigured, searchHealth } from "@/lib/search";
import { voiceProvider, voiceProviderStatus } from "@/lib/voice";
import { openConversationCount, supportConfigured } from "@/lib/support";
import { newsletterProvider, recentSubscribers, subscriberCount } from "@/lib/newsletter";
import { merchProvider, storefrontUrl } from "@/lib/merch";
import { analyticsConfigured } from "@/lib/analytics";
import { muxConfigured, publishRecordingFile } from "@/lib/mux";
import { archiveConfigured, archiveSummary } from "@/lib/archive";
import { callinNumber, callinProvider, recentCallins } from "@/lib/callin";
import { enrichmentConfigured } from "@/lib/enrich";
import { fingerprintConfigured, flagCount, recentFlags } from "@/lib/fingerprint";
import { transloaditConfigured } from "@/lib/transloadit";
import { availableProviders, recognitionConfigured, recognitionProvider, recognizeStation } from "@/lib/shazam";
import { commitArchive, commitRecordingMux } from "@/lib/integrations-actions";
import {
  clearIntegrationValues,
  integrationEnvPath,
  integrationKeyStates,
  saveIntegrationValues,
} from "@/lib/integration-env";
import { billingModuleSummaries } from "@/lib/billing-modules";

/**
 * Admin → Integrations. GET reports the state of every service — plus one entry
 * per credential the panel can hold, with where each value comes from — without
 * ever echoing a secret; POST either saves credentials (`save-keys`,
 * `clear-keys`) or runs the maintenance actions that would otherwise need a
 * shell (sync monitors, rebuild the index, publish replays, archive now,
 * heartbeat test).
 */
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

export async function GET(req: NextRequest) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;

  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const [snapshot, monitorAccount, search, subscriberTotal, archive, flags, callins, subscribers, monitors, abuse24h] =
    await Promise.all([
      statusSnapshot(host),
      uptimeConfigured() ? accountDetails() : Promise.resolve({ ok: true as const }),
      searchConfigured() ? searchHealth() : Promise.resolve({ ok: false, error: "Not configured" }),
      subscriberCount(),
      archiveSummary(),
      recentFlags(10),
      recentCallins(10),
      recentSubscribers(undefined, 10),
      uptimeConfigured()
        ? listMonitors()
        : Promise.resolve({ ok: false, monitors: [], error: "Not configured" }),
      // The true 24-hour total, not the length of the page above: auth failures
      // now land here too, and an attack must not read as "10".
      flagCount(24),
    ]);

  return Response.json({
    integrations: integrationSnapshot(),
    // The credential form: every key the panel can hold, its label and hint, and
    // whether the value in force was saved here or set on the server. A secret is
    // reported as set/not set — its value never leaves the server.
    keys: integrationKeyStates(),
    store: { file: integrationEnvPath() },
    billing: { modules: billingModuleSummaries() },
    database: databaseFacts(),
    heartbeat: heartbeatStatus(),
    video: { configured: muxConfigured() },
    search: { configured: searchConfigured(), health: search },
    uptime: {
      configured: uptimeConfigured(),
      account: monitorAccount,
      monitors: monitors.monitors.map((m) => ({
        id: m.id,
        name: m.friendly_name,
        url: m.url,
        status: m.status,
        uptime: m.uptime ?? null,
      })),
      error: monitors.error,
      summary: snapshot.uptime,
    },
    support: {
      configured: supportConfigured(),
      open: supportConfigured() ? await openConversationCount() : { ok: false, count: 0 },
    },
    analytics: { configured: analyticsConfigured() },
    newsletter: {
      provider: newsletterProvider(),
      subscribers: subscriberTotal,
      recent: subscribers.map((s) => ({ email: s.email, stationId: s.stationId, at: s.createdAt })),
    },
    voice: { provider: voiceProvider(), providers: voiceProviderStatus(), normalization: transloaditConfigured() },
    callin: { provider: callinProvider(), number: callinNumber(), recent: callins },
    merch: { provider: merchProvider(), shopUrl: storefrontUrl() },
    enrichment: { configured: enrichmentConfigured() },
    archive: { configured: archiveConfigured(), summary: archive },
    abuse: { configured: fingerprintConfigured(), flags: abuse24h, recent: flags },
    // Safer than the registry's env-only check: this is the provider the station
    // pages will actually use, including a key saved in Admin → Server settings.
    recognition: {
      configured: await recognitionConfigured(),
      provider: await recognitionProvider(),
      providers: await availableProviders(),
    },
  });
}

export async function POST(req: NextRequest) {
  const user = await requireAdmin();
  if (user instanceof Response) return user;

  let body: {
    action?: string;
    recordingId?: string;
    /** save-keys: environment-variable name → value (empty string clears it). */
    values?: Record<string, unknown>;
    /** clear-keys: the names to remove from the stored file. */
    keys?: string[];
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");

  switch (body.action) {
    case "save-keys": {
      const values = body.values && typeof body.values === "object" ? body.values : {};
      const names = Object.keys(values);
      if (names.length === 0) {
        return Response.json({ error: "No credential values were sent." }, { status: 400 });
      }
      try {
        const result = saveIntegrationValues(values);
        return Response.json({
          ok: true,
          saved: result.saved,
          ignored: result.ignored,
          message:
            result.ignored.length > 0
              ? `Saved ${result.saved.length} value(s). Ignored ${result.ignored.join(", ")} — not a credential this panel holds (the database connection stays a server setting).`
              : `Saved ${result.saved.length} value(s) on this server.`,
        });
      } catch (err) {
        return Response.json(
          {
            error: `Could not write the credentials file (${(err as Error).message}). Check that ${integrationEnvPath()} is writable.`,
          },
          { status: 500 }
        );
      }
    }
    case "clear-keys": {
      const names = Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === "string") : [];
      if (names.length === 0) return Response.json({ error: "No credential names were sent." }, { status: 400 });
      try {
        const result = clearIntegrationValues(names);
        return Response.json({
          ok: true,
          cleared: result.saved,
          message:
            result.saved.length > 0
              ? `Removed ${result.saved.length} stored value(s). A server environment variable, if set, still applies.`
              : "Nothing was stored for those names; a server environment variable, if set, still applies.",
        });
      } catch (err) {
        return Response.json({ error: `Could not update the credentials file: ${(err as Error).message}` }, { status: 500 });
      }
    }
    case "sync-monitors": {
      const result = await syncMonitors(await monitorTargets(host));
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }
    case "reindex": {
      const result = await reindex();
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }
    case "test-heartbeat": {
      const result = await pingHeartbeat("complete", "test ping from Admin → Integrations");
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }
    case "test-search": {
      const result = await searchHealth();
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }
    case "archive-now": {
      const result = await commitArchive(body.recordingId);
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }
    case "test-recognition": {
      if (!(await recognitionConfigured())) {
        return Response.json(
          {
            error:
              "Song recognition is not configured — save a SoundHound, Shazam or AudD key in Admin → Server settings → Music data & lyrics.",
          },
          { status: 503 }
        );
      }
      // Prove the whole path — sample the stream, call the provider, parse the
      // answer — against a station that is actually on air.
      const running = await db().select().from(stations).where(eq(stations.status, "running")).limit(20);
      const target = running.find((s) => s.kind !== "video") ?? running[0];
      if (!target) {
        return Response.json({ error: "No station is on air — start one and try again." }, { status: 404 });
      }
      const outcome = await recognizeStation(target, { fresh: true });
      return Response.json(
        { ok: outcome.status === "matched", station: target.name, ...outcome },
        { status: outcome.status === "error" ? 502 : 200 }
      );
    }
    case "publish-mux": {
      if (!muxConfigured()) {
        return Response.json(
          { error: "Mux is not configured — add its credentials in Admin → Integrations." },
          { status: 503 }
        );
      }
      const rows = await db().select().from(recordings).orderBy(desc(recordings.createdAt)).limit(24);
      const target = body.recordingId
        ? rows.find((r) => r.id === body.recordingId)
        : rows.find((r) => !r.muxPlaybackId);
      if (!target) return Response.json({ error: "No recording to publish." }, { status: 404 });

      const published = await publishRecordingFile(target.filePath, { passthrough: target.id });
      if (!published.ok) return Response.json({ error: published.error }, { status: 502 });
      await commitRecordingMux(target.id, published.assetId ?? "", published.playbackId ?? "");
      return Response.json({
        ok: true,
        recording: target.title,
        assetId: published.assetId,
        playbackId: published.playbackId,
        playbackUrl: published.playbackId ? `https://stream.mux.com/${published.playbackId}.m3u8` : null,
      });
    }
    default:
      return Response.json(
        {
          error:
            "Unknown action. Use save-keys, clear-keys, sync-monitors, reindex, test-heartbeat, test-search, archive-now, publish-mux or test-recognition.",
        },
        { status: 400 }
      );
  }
}
