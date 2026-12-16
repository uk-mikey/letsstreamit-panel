import { NextRequest } from "next/server";
import { createSession, passwordIssues, validEmail } from "@/lib/auth";
import { setSetting } from "@/lib/settings";
import { ensureAdmin, setupAvailable } from "@/lib/setup";
import { readJsonBody } from "@/lib/request-body";
import { RateWindow } from "@/lib/rate-window";
import { clientIp } from "@/lib/turnstile";
import { normalizeHostname } from "@/lib/hostname";

/** Install steps are a handful of calls; a script that loops them is not an install. */
const perCaller = new RateWindow(60_000, 20);

/** GET: is first-run install still available? (locked once an active admin exists) */
export async function GET() {
  try {
    return Response.json({ available: await setupAvailable() });
  } catch (err) {
    console.error("[install] availability check failed:", err);
    const reason = err instanceof Error ? err.message : String(err);
    return Response.json(
      { error: `Could not check whether install is still available: ${reason}` },
      { status: 503 }
    );
  }
}

type InstallBody = {
  step: "database" | "host" | "admin";
  databaseSource?: string;
  databaseUrl?: string;
  domainName?: string;
  publicIp?: string;
  adminName?: string;
  adminEmail?: string;
  adminPassword?: string;
};

export async function POST(req: NextRequest) {
  try {
    // Install wizard is locked once an active admin exists (parity with /api/setup).
    if (!(await setupAvailable())) {
      return Response.json({ error: "Install is already complete." }, { status: 403 });
    }
    if (!perCaller.hit(clientIp(req.headers) || "0.0.0.0")) {
      return Response.json({ error: "Too many install attempts — try again in a minute." }, { status: 429 });
    }

    const read = await readJsonBody<InstallBody>(req);
    if (!read.ok) return read.response;
    const body = read.body;
    const step = body.step;
    if (step !== "database" && step !== "host" && step !== "admin") {
      return Response.json({ error: "Unknown install step." }, { status: 400 });
    }

    if (step === "database") {
      const source = (body.databaseSource || "default").trim();
      if (source !== "default" && source !== "env" && source !== "override") {
        return Response.json({ error: "Unknown database mode." }, { status: 400 });
      }
      const url = (body.databaseUrl || "").trim();
      if (source === "override" && !/^postgres(ql)?:\/\//.test(url)) {
        return Response.json(
          { error: "Enter a valid Postgres URL (postgres://…)." },
          { status: 400 }
        );
      }
      await setSetting("database_source", source);
      if (source === "override") await setSetting("database_url", url);
      return Response.json({ ok: true });
    }

    if (step === "host") {
      const domain = normalizeHostname(body.domainName || "");
      const ip = (body.publicIp || "").trim();
      if (!domain) return Response.json({ error: "Enter a valid domain name." }, { status: 400 });
      await setSetting("domain_name", domain);
      await setSetting("public_ip", ip);
      return Response.json({ ok: true });
    }

    // step === "admin"
    const email = (body.adminEmail || "").trim().toLowerCase();
    const password = body.adminPassword || "";
    const name = (body.adminName || "").trim();

    if (!validEmail(email)) {
      return Response.json({ error: "Enter a valid email." }, { status: 400 });
    }
    const issue = passwordIssues(password);
    if (issue) return Response.json({ error: issue }, { status: 400 });

    const row = await ensureAdmin({
      email,
      name: name || email.split("@")[0],
      password,
    });

    await createSession(
      {
        id: row.id,
        email: row.email,
        name: row.name,
        role: "admin",
        suspended: false,
        emailVerified: true,
      },
      req.headers.get("user-agent")
    );
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[install] failed:", err);
    return Response.json({ error: "Install step failed." }, { status: 500 });
  }
}
