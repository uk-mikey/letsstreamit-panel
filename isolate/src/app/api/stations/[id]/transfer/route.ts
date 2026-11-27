import { NextRequest } from "next/server";
import { slugify } from "@/lib/slug";
import { requireStationApi } from "@/lib/stations";
import { panelOrigin } from "@/lib/panel-origin";
import { applyImport, exportBundle, planImport, pullBundle, stationById } from "@/lib/transfer";
import {
  TRANSFER_SECTIONS,
  describeBundle,
  isTransferSection,
  parseBundle,
  type TransferBundle,
  type TransferSection,
} from "@/lib/transfer-shared";

/**
 * A station's portable package — export it, preview an import, apply it.
 *
 *   GET  /api/stations/<id>/transfer            → the package (JSON, inline)
 *   GET  ?download=1                            → same, as a file
 *   GET  ?secrets=1                             → include secrets (owner/admin)
 *   POST { bundle } | { url }  [apply, sections] → plan, or apply with apply:true
 *
 * Ownership-only: moving a station's configuration is an owner/admin action, and
 * a package with secrets is a credential — so `?secrets=1` is behind the same
 * check as the rest of this route.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Section selection: absent = every section, present = exactly those listed. */
function readSections(raw: unknown): TransferSection[] | null {
  if (raw === undefined || raw === null) return [...TRANSFER_SECTIONS];
  if (!Array.isArray(raw)) return null;
  const chosen = raw.filter(isTransferSection);
  return chosen.length > 0 ? chosen : null;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  const params = new URL(req.url).searchParams;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const bundle = await exportBundle(access.st, {
    includeSecrets: params.get("secrets") === "1",
    panel: panelOrigin(host),
  });
  const filename = `${slugify(access.st.name) || "station"}-package.json`;
  return new Response(JSON.stringify(bundle, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": params.get("download") === "1" ? `attachment; filename="${filename}"` : "inline",
      ...NO_STORE,
    },
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  let body: { bundle?: unknown; url?: string; apply?: boolean; sections?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const sections = readSections(body.sections);
  if (!sections)
    return Response.json({ error: "Choose at least one section to import." }, { status: 400 });

  // A package can arrive as JSON (pasted or uploaded) or as a publish link on
  // another panel. Both are validated by the same parser before anything else.
  const warnings: string[] = [];
  let bundle: TransferBundle;
  if (typeof body.url === "string" && body.url.trim()) {
    const pulled = await pullBundle(body.url.trim());
    if (!pulled.ok) return Response.json({ error: pulled.error }, { status: 400 });
    bundle = pulled.bundle;
    warnings.push(...pulled.warnings);
  } else if (body.bundle !== undefined) {
    const parsed = parseBundle(body.bundle);
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
    bundle = parsed.bundle;
    warnings.push(...parsed.warnings);
  } else {
    return Response.json(
      { error: "Paste a station package, choose its file, or give the publish URL from the other panel." },
      { status: 400 }
    );
  }

  const summary = describeBundle(bundle);
  const plan = await planImport(access.st, bundle, { sections });

  if (body.apply !== true) {
    return Response.json({ summary, plan, warnings }, { headers: NO_STORE });
  }

  const result = await applyImport(access.st, bundle, {
    sections,
    actor: { id: access.user.id, name: access.user.name || "Owner" },
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });

  const station = await stationById(access.st.id);
  return Response.json(
    {
      summary,
      plan,
      warnings,
      outcomes: result.outcomes,
      notes: result.notes,
      restartRequired: result.restartRequired,
      station,
    },
    { headers: NO_STORE }
  );
}
