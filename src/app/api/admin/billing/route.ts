import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  archiveFileName,
  billingModuleSummaries,
  billingPlatform,
  moduleArchive,
} from "@/lib/billing-modules";

/**
 * Admin → Billing modules.
 *
 *   GET /api/admin/billing                → the registry, with what each archive holds
 *   GET /api/admin/billing?slug=whmcs     → that module as a .tar.gz download
 *
 * The archive is built from the copy of `billing/` that ships with this install,
 * so the file an operator uploads into WHMCS (or Blesta, HostBill, ClientExec,
 * FOSSBIlling) is the same code this panel documents — not a stale build.
 *
 * Admin-only, and only admin: the modules are not secret, but the listing names
 * the server's paths, and there is no reason for a customer to browse them.
 */
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

export async function GET(req: NextRequest) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;

  const slug = req.nextUrl.searchParams.get("slug");
  if (!slug) return Response.json({ modules: billingModuleSummaries() });

  const platform = billingPlatform(slug);
  if (!platform) return Response.json({ error: "Unknown billing platform." }, { status: 404 });

  const archive = moduleArchive(platform);
  if (!archive) {
    return Response.json(
      {
        error:
          platform.folder
            ? `The ${platform.label} module is not on this server (expected ${platform.folder}).`
            : `${platform.label} has nothing to upload — ${platform.note}`,
      },
      { status: 404 }
    );
  }

  return new Response(new Uint8Array(archive), {
    headers: {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="${archiveFileName(platform)}"`,
      "content-length": String(archive.length),
      "cache-control": "private, no-store",
    },
  });
}
