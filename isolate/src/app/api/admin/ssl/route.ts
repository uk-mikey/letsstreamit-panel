import { NextRequest } from "next/server";
import { isResponse, requireUserApi, validEmail } from "@/lib/auth";
import {
  acmeDefaults,
  cancelManualOrder,
  certificatePaths,
  checkHttpReachability,
  checkPendingDns,
  checkPendingDnsPublic,
  finishManualOrder,
  getCertStatus,
  issuingInProgress,
  issueCertificate,
  pendingChallenge,
  removeCertificate,
  saveAcmeSettings,
  startManualOrder,
  type CertificateAuthority,
  type ChallengeMethod,
  type DirectoryKey,
  type IssueInput,
} from "@/lib/acme";
import {
  authorityLabel,
  certificateAuthority,
  challengeMethod,
  parseIdentifiers,
  validDirectory,
} from "@/lib/acme-shared";
import { applyCertificateToServices, detectWebServers, onAirStations } from "@/lib/web-services";
import { panelTlsReport } from "@/lib/panel-listener";

/**
 * Admin → Server settings → SSL.
 *
 * One route, several actions, because issuing a certificate now has three
 * shapes: `issue` runs the whole flow and returns when the certificate is
 * installed (http-01 and Cloudflare DNS), while the manual DNS method is
 * deliberately two requests — `start-manual` publishes the TXT record a person
 * has to create, and `finish-manual` completes it later. `check-http` and
 * `check-dns` are the preflights that make a failure explainable *before* a
 * validation attempt is spent.
 *
 * Two rules worth keeping:
 *
 *   * **a bad name is refused with the reason**, not with "unauthorized" from
 *     Let's Encrypt 30 seconds later — `parseIdentifiers` runs first and its
 *     message goes straight back;
 *   * **`finish-manual` will not silently claim success while the TXT record is
 *     invisible here**, but it does not block either: the CA's resolvers are the
 *     authority, and a lagging local resolver is not the operator's fault, so a
 *     `force` retry is one click away.
 */
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

async function payload() {
  const defaults = await acmeDefaults();
  const pending = await pendingChallenge();
  return {
    cert: await getCertStatus(),
    ...defaults,
    pending,
    // The panel treats "a manual order is waiting" as in-progress work, the same
    // as a running request.
    issuing: issuingInProgress() || pending !== null,
    paths: certificatePaths(),
    // The reverse proxies on this host, so the page can say which one a reload
    // would touch instead of offering a blind button.
    services: detectWebServers(),
    // And the panel's own https listener: the answer to "my domain has no https"
    // on a host with no proxy in front of it, which is the state that certificate
    // issuance alone used to leave an operator in.
    panelTls: panelTlsReport(),
    // Stations still on air: Icecast only reads `current.pem` at station start,
    // so these are the ones the reload cannot reach and a restart has to.
    onAir: await onAirStations(),
  };
}

export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  return Response.json(await payload());
}

type Body = {
  action?: "issue" | "start-manual" | "finish-manual" | "cancel-manual" | "check-http" | "check-dns" | "save-settings" | "apply";
  domain?: string;
  email?: string;
  directory?: string;
  method?: string;
  /** Which free CA issues it: letsencrypt | zerossl | googletrust. */
  ca?: string;
  force?: boolean;
};

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const defaults = await acmeDefaults();
  const cert = await getCertStatus();
  const method: ChallengeMethod = challengeMethod(body.method) ?? defaults.challenge;
  // An unknown CA id is not an error to shout about: the form's own default is
  // the saved one, so a stale page or a typo lands on "what this install uses"
  // rather than on a dead end.
  const ca: CertificateAuthority = certificateAuthority(body.ca) ?? defaults.ca;
  const domain = (body.domain || cert?.domain || defaults.suggestedDomain || "").trim().toLowerCase();
  const email = (body.email || defaults.email || "").trim();
  const directory: DirectoryKey = validDirectory(body.directory) ? body.directory : defaults.directory;

  // The preflights and the manual-cancel action do not need the form to be valid:
  // they exist precisely to explain a domain that does not work yet.
  if (body.action === "check-http") {
    try {
      const results = await checkHttpReachability(domain, method);
      return Response.json({ ...(await payload()), results, ok: results.every((r) => r.verdict.ok) });
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  }
  if (body.action === "check-dns") {
    try {
      // The Check DNS button asks the public resolvers too — Cloudflare, Google
      // and OpenDNS — because "invisible to this server's own resolver" is not
      // the same as "not propagated".
      const result = await checkPendingDnsPublic();
      return Response.json({ ...(await payload()), dns: result });
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  }
  if (body.action === "apply") {
    // Write the certificate to the services that serve it: reload the reverse
    // proxy in front of the panel, and restart the stations that are on air so
    // a renewed certificate is used immediately. No form fields are involved,
    // which is why it is handled before the domain/email checks below.
    const { steps, message } = await applyCertificateToServices();
    return Response.json({
      ...(await payload()),
      ok: true,
      steps,
      message,
    });
  }
  if (body.action === "cancel-manual") {
    await cancelManualOrder();
    return Response.json({
      ...(await payload()),
      ok: true,
      message: `The waiting DNS challenge was cancelled. ${authorityLabel(ca)} forgets the order on its own.`,
    });
  }
  if (body.action === "finish-manual") {
    if (!body.force) {
      const dns = await checkPendingDns().catch(() => null);
      if (dns && !dns.visible && !dns.error) {
        return Response.json(
          {
            ...(await payload()),
            error: `The TXT record at ${dns.recordName} is not visible from this server yet${
              dns.found.length > 0 ? ` — it holds ${dns.found.length} other value(s)` : ""
            }. DNS can take a few minutes to propagate.`,
            needsForce: true,
          },
          { status: 409 }
        );
      }
    }
    try {
      const info = await finishManualOrder({ force: body.force === true });
      return Response.json({
        ...(await payload()),
        ok: true,
        message: `Certificate issued for ${(info.identifiers ?? [info.domain]).join(", ")} via DNS-01 — trusted by browsers now.`,
      });
    } catch (err) {
      return Response.json({ error: (err as Error).message, ...(await payload()) }, { status: 502 });
    }
  }

  // Everything below works on the certificate itself, so the form has to be sound.
  const parsed = parseIdentifiers(domain, method);
  if (!parsed.ok) {
    const hint =
      method === "http-01" && domain.includes("*")
        ? " A wildcard name can only be validated with a DNS method — pick one above."
        : "";
    return Response.json({ error: `${parsed.error}${hint}` }, { status: 400 });
  }
  if (!validEmail(email)) {
    return Response.json(
      { error: `Enter a valid contact email — ${authorityLabel(ca)} sends expiry notices to it.` },
      { status: 400 }
    );
  }

  await saveAcmeSettings(email, directory, method, ca);
  const input: IssueInput = { domain, email, directory, method, ca };

  try {
    if (body.action === "start-manual" || method === "dns-manual") {
      const pending = await startManualOrder(input);
      return Response.json({
        ...(await payload()),
        ok: true,
        pending,
        message:
          pending.entries.length === 0
            ? `${authorityLabel(ca)} already has a valid authorization for these names — press Verify to finish.`
            : `Create the TXT record${pending.entries.length > 1 ? "s" : ""} below at your DNS provider, then press Verify.`,
      });
    }

    const info = await issueCertificate(input);
    return Response.json({
      ...(await payload()),
      ok: true,
      message: `Certificate issued for ${(info.identifiers ?? [info.domain]).join(", ")} via ${info.challenge} — trusted by browsers now.`,
    });
  } catch (err) {
    return Response.json({ error: (err as Error).message, ...(await payload()) }, { status: 502 });
  }
}

export async function DELETE() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  await removeCertificate();
  return Response.json(await payload());
}
