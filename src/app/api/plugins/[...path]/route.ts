import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { dispatchPluginRequest } from "@/lib/plugins/registry";
import { loadPlugins, setPluginEnabled } from "@/lib/plugins/loader";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 200 * 1024;

/**
 * Plugin request proxy.
 *
 *   GET|POST|PUT|PATCH|DELETE /api/plugins/<pluginId>/<path…>
 *     → the plugin's request handler
 *
 * The plugin sees a clean, sandboxed request object (no Next.js internals):
 * its own path, the query, a parsed JSON body (≤ 200 KB), and the identity of
 * the caller when the request carried a valid session. Handler errors are
 * caught inside dispatchPluginRequest and become a 500 JSON body, so this
 * route returns whatever the plugin decides and never throws.
 */
async function proxy(req: NextRequest, segments: string[]): Promise<Response> {
  const [id, ...rest] = segments;
  if (!id) return Response.json({ error: "Missing plugin id." }, { status: 404 });

  let rawBody: string | null = null;
  let json: unknown | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const declared = Number(req.headers.get("content-length") || "0");
    if (declared > MAX_BODY_BYTES) {
      return Response.json({ error: "Body too large (200 KB limit)." }, { status: 413 });
    }
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return Response.json({ error: "Body too large (200 KB limit)." }, { status: 413 });
    }
    rawBody = text;
    if ((req.headers.get("content-type") || "").includes("application/json")) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined; // the plugin decides what a non-JSON body means
      }
    }
  }

  // Best-effort identity: the caller may be signed in (anonymous is fine).
  let userEmail: string | null = null;
  let userRole: string | null = null;
  try {
    const caller = await requireUserApi();
    if (!isResponse(caller)) {
      userEmail = caller.email;
      userRole = caller.role;
    }
  } catch {
    /* anonymous caller */
  }

  const dispatched = await dispatchPluginRequest(id, {
    method: req.method,
    path: rest.join("/"),
    query: req.nextUrl.searchParams,
    json,
    rawBody,
    userEmail,
    userRole,
  });

  if (!dispatched) {
    // "No such plugin" and "plugin has no handler" both answer 404, so the
    // endpoint cannot act as an existence oracle for unauthenticated callers.
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  const body = dispatched.body;
  const headers = new Headers(dispatched.headers ?? {});
  if (dispatched.contentType) headers.set("Content-Type", dispatched.contentType);
  else if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json; charset=utf-8");

  // Object bodies are auto-encoded as JSON; strings and Uint8Arrays pass through.
  const payload =
    typeof body === "string" || body === undefined || body instanceof Uint8Array
      ? (body as string | ArrayBuffer | undefined)
      : JSON.stringify(body);

  return new Response(payload as BodyInit, { status: dispatched.status, headers });
}

/* ---------------------------------------------------------------------------
 * Reserved admin id "__admin" — management API, runs before the proxy
 * ------------------------------------------------------------------------ */

/**
 * POST /api/plugins/__admin/rescan  → rescan the plugins directory now
 * POST /api/plugins/__admin/enable  → { id, enabled } flip one plugin
 * POST /api/plugins/__admin/prune   → keep only the newest 200 log rows/plugin
 *
 * Admin-only, JSON answers (the page guards redirect; an API route must not).
 */
async function adminBranch(
  id: string,
  req: NextRequest,
  segments: string[]
): Promise<Response | null> {
  if (id !== "__admin") return null;

  const caller = await requireUserApi();
  if (isResponse(caller)) return caller;
  if (caller.role !== "admin") {
    return Response.json({ error: "Admin access required." }, { status: 403 });
  }

  const sub = segments[1] ?? "";

  if (sub === "rescan") {
    const report = await loadPlugins();
    return Response.json({ ok: true, report });
  }
  if (sub === "enable") {
    const body = (await req.json().catch(() => null)) as { id?: string; enabled?: boolean } | null;
    const pluginId = typeof body?.id === "string" ? body.id.trim() : "";
    if (!pluginId) return Response.json({ error: "Missing plugin id." }, { status: 400 });
    if (pluginId === "__admin") return Response.json({ error: "That id is reserved." }, { status: 400 });
    await setPluginEnabled(pluginId, body?.enabled !== false);
    return Response.json({ id: pluginId, enabled: body?.enabled !== false });
  }
  if (sub === "prune") {
    await db().execute(
      sql`DELETE FROM plugin_log WHERE id IN (
            SELECT id FROM (
              SELECT id, ROW_NUMBER() OVER (PARTITION BY plugin ORDER BY ts DESC) AS rn
              FROM plugin_log
            ) ranked WHERE rn > 200
          )`
    );
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Not found." }, { status: 404 });
}

/* ---------------------------------------------------------------------------
 * Next.js route exports — each verb branches: __admin first, then the proxy
 * ------------------------------------------------------------------------ */

type Ctx = { params: Promise<{ path: string[] }> };

async function handle(req: NextRequest, ctx: Ctx): Promise<Response> {
  const { path: segments } = await ctx.params;
  const list = segments ?? [];
  const admin = await adminBranch(list[0] ?? "", req, list);
  return admin ?? proxy(req, list);
}

export async function GET(req: NextRequest, ctx: Ctx) {
  return handle(req, ctx);
}
export async function POST(req: NextRequest, ctx: Ctx) {
  return handle(req, ctx);
}
export async function PUT(req: NextRequest, ctx: Ctx) {
  return handle(req, ctx);
}
export async function PATCH(req: NextRequest, ctx: Ctx) {
  return handle(req, ctx);
}
export async function DELETE(req: NextRequest, ctx: Ctx) {
  return handle(req, ctx);
}
