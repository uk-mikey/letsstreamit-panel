import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { importAsNewStation, pullBundle } from "@/lib/transfer";
import {
  TRANSFER_SECTIONS,
  describeBundle,
  describeCreation,
  isTransferSection,
  parseBundle,
  type TransferBundle,
  type TransferSection,
} from "@/lib/transfer-shared";

/**
 * Import a station package onto *this* panel as a new station — the receiving
 * half of "cross-publish to another panel/host".
 *
 *   POST { bundle } | { url }  [apply, sections]  → creation preview
 *   POST … { apply: true }                        → create it
 *
 * Signed-in users only, and the station is created **for the caller**: an
 * imported package never arrives owned by the account that exported it, which
 * could be an account this panel has never heard of. Secrets and every
 * host-specific value (port, source password, stream key, page address) are
 * allocated fresh here; see src/lib/transfer.ts.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function readSections(raw: unknown): TransferSection[] | null {
  if (raw === undefined || raw === null) return [...TRANSFER_SECTIONS];
  if (!Array.isArray(raw)) return null;
  const chosen = raw.filter(isTransferSection);
  return chosen.length > 0 ? chosen : null;
}

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: { bundle?: unknown; url?: string; apply?: boolean; sections?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const sections = readSections(body.sections);
  if (!sections) return Response.json({ error: "Choose at least one section to import." }, { status: 400 });

  let bundle: TransferBundle;
  const warnings: string[] = [];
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
  const creation = describeCreation(bundle, sections);
  if (body.apply !== true) {
    return Response.json({ summary, creation, warnings }, { headers: NO_STORE });
  }

  const created = await importAsNewStation(bundle, {
    userId: user.id,
    actor: { id: user.id, name: user.name || "Owner" },
    sections,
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
      summary,
      creation,
      warnings,
      station: created.station,
      notes: created.notes,
      outcomes: created.outcome.ok ? created.outcome.outcomes : [],
    },
    { status: 201, headers: NO_STORE }
  );
}
