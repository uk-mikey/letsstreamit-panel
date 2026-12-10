import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { collectMigrationSource, listRemoteStations, migrationBundle } from "@/lib/migration";
import {
  decodeMigrationSource,
  isMigrationProvider,
  migrationSourceInfo,
  resolveMigrationSections,
} from "@/lib/migrate-sources";
import { importAsNewStation } from "@/lib/transfer";
import { describeBundle, describeCreation } from "@/lib/transfer-shared";

/**
 * Migrate a station from another broadcasting panel.
 *
 *   POST { provider, source, action: "stations" }            → what can be picked
 *   POST { provider, source, stationId }                     → import preview
 *   POST { … , apply: true, sections }                       → create the station
 *
 * A migration is not a special kind of import: the adapter turns the foreign
 * API into the same station *package* another LetsStreamIt panel would export
 * (src/lib/migration.ts), and from that point on this route is the one at
 * /api/stations/import — same preview shape, same apply, same audit trail.
 *
 * Credentials are used for the request and then dropped: nothing here stores
 * them, and none of the remote panel's passwords or keys reach the package
 * (the new station gets a port and passwords of its own).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: {
    provider?: unknown;
    source?: unknown;
    stationId?: unknown;
    action?: unknown;
    sections?: unknown;
    apply?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!isMigrationProvider(body.provider))
    return Response.json(
      { error: "Choose a source panel: AzuraCast, Radio.co, Live365, Centova Cast or Shoutcast 1.9.8." },
      { status: 400 }
    );
  const provider = body.provider;
  const info = migrationSourceInfo(provider);

  const decoded = decodeMigrationSource(provider, body.source);
  if (!decoded.ok) return Response.json({ error: decoded.error }, { status: 400 });

  const action = body.action === "stations" ? "stations" : "import";

  if (action === "stations") {
    const listed = await listRemoteStations(provider, decoded.source);
    if (!listed.ok) return Response.json({ error: listed.error }, { status: 400 });
    return Response.json(
      {
        provider,
        label: info.label,
        stations: listed.stations,
        capabilities: info.capabilities,
        limitation: info.limitation,
        warnings: listed.warnings,
      },
      { headers: NO_STORE }
    );
  }

  const sections = resolveMigrationSections(provider, body.sections);
  if (!sections.ok) return Response.json({ error: sections.error }, { status: 400 });

  const stationId = typeof body.stationId === "string" ? body.stationId.trim() : null;
  const collected = await collectMigrationSource(provider, decoded.source, { stationId });
  if (!collected.ok) return Response.json({ error: collected.error }, { status: 400 });

  // The foreign API is read once, here, and folded into a package. Everything
  // below this line is the ordinary import path.
  const bundle = migrationBundle(collected);
  const summary = describeBundle(bundle);
  const creation = describeCreation(bundle, sections.sections);
  const warnings = [...collected.warnings];
  if (sections.ignored.length > 0)
    warnings.push(`${info.label} has no API for ${sections.ignored.join(", ")}, so ${sections.ignored.length === 1 ? "it was" : "they were"} left out of the import.`);

  const remote = {
    provider,
    label: info.label,
    origin: collected.origin,
    stationId: collected.remoteId,
    stationName: collected.remoteName,
    capabilities: info.capabilities,
    limitation: info.limitation,
  };

  if (body.apply !== true) {
    return Response.json({ remote, summary, creation, warnings, sections: sections.sections }, { headers: NO_STORE });
  }

  const created = await importAsNewStation(bundle, {
    userId: user.id,
    actor: { id: user.id, name: user.name || "Owner" },
    sections: sections.sections,
  });
  if (!created.ok) {
    const locked = created.code === "license_required";
    return Response.json(
      { error: created.error, ...(locked ? { code: "license_required" } : {}) },
      { status: locked ? 402 : 500, headers: NO_STORE }
    );
  }

  return Response.json(
    {
      remote,
      summary,
      creation,
      warnings,
      sections: sections.sections,
      station: created.station,
      notes: created.notes,
      outcomes: created.outcome.ok ? created.outcome.outcomes : [],
    },
    { status: 201, headers: NO_STORE }
  );
}
