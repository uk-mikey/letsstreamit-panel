import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  checkTemplate,
  customisedIds,
  templateById,
  templateWarnings,
  type EmailTemplateId,
  type EmailTemplates,
} from "@/lib/email-templates";
import { setSetting } from "@/lib/settings";
import {
  appName,
  appUrlInfo,
  emailTemplates,
  mailSettingsForAdmin,
  mailTransport,
  normalizeAppUrl,
  previewVars,
  resetEmailTemplate,
  saveEmailTemplate,
  sendTemplateTest,
  storedEmailTemplates,
} from "@/lib/mailer";

/**
 * Admin → Server settings → Email.
 *
 * The wording of the three messages the panel sends (verification, password
 * reset, station started) is editable here. GET reports the transport, the
 * templates in force, which of them have been customised and the preview values
 * for this administrator; POST saves one template, resets one back to the
 * shipped default, or sends one to the admin who asked.
 *
 * Two things worth knowing about this route:
 *
 *   * **The test send goes to the caller, always.** A `to` in the request body
 *     is ignored, because an authenticated form that mails an address of the
 *     caller's choosing is a spam relay with extra steps.
 *   * **A missing link placeholder is a warning, not a rejection.** The text is
 *     the operator's; the panel shows what will be sent and says what looks
 *     wrong, in the same spirit as the Turnstile key-shape hints.
 */
export const dynamic = "force-dynamic";

async function requireAdmin() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
  return user;
}

type Status = {
  transport: Awaited<ReturnType<typeof mailTransport>>;
  saved: Awaited<ReturnType<typeof mailSettingsForAdmin>>;
  appName: string;
  appUrl: string;
  /** The saved panel address, without the environment's value. */
  appUrlSaved: string;
  /** True when APP_URL is set and overrides the saved address. */
  appUrlFromEnv: boolean;
  adminEmail: string;
  templates: EmailTemplates;
  /** Ids whose saved text differs from the shipped default. */
  customised: EmailTemplateId[];
  /** Per-template warnings about the text in force. */
  warnings: Record<string, string[]>;
  /** Values the panel renders its preview with (real app URL, real recipient). */
  preview: Record<string, Record<string, string>>;
};

async function status(admin: { email: string; name: string }): Promise<Status> {
  const templates = await emailTemplates();
  const ids = Object.keys(templates) as EmailTemplateId[];
  const warnings: Record<string, string[]> = {};
  const preview: Record<string, Record<string, string>> = {};
  for (const id of ids) {
    warnings[id] = templateWarnings(id, templates[id]);
    preview[id] = await previewVars(id, { name: admin.name, email: admin.email });
  }
  const address = await appUrlInfo();
  return {
    transport: await mailTransport(),
    // What the panel sends with when it is only kept in the database: the form
    // needs it to show the saved values, and never the password.
    saved: await mailSettingsForAdmin(),
    appName: appName(),
    appUrl: address.url,
    appUrlSaved: address.saved,
    appUrlFromEnv: address.fromEnv,
    adminEmail: admin.email,
    templates,
    // Computed from the *stored* map, not the merged one: a template that has
    // been saved with the shipped wording is not "customised".
    customised: customisedIds(await storedEmailTemplates()),
    warnings,
    preview,
  };
}

export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;
  return Response.json(await status(admin));
}

type Body = {
  action?: string;
  id?: EmailTemplateId;
  subject?: string;
  body?: string;
  /** save-transport fields */
  host?: string;
  port?: number | string;
  secure?: boolean;
  user?: string;
  password?: string;
  clearPassword?: boolean;
  from?: string;
  /** Public panel address used in links (blank = fall back to localhost). */
  appUrl?: string;
};

/**
 * Save the SMTP transport settings.
 *
 * The password is write-only: an empty `password` leaves the stored one alone,
 * so saving the form after changing only the from-address does not wipe the
 * credential, and `clearPassword` is how it is deliberately removed.
 */
async function saveTransport(body: Body): Promise<void> {
  const host = (body.host ?? "").trim();
  if (host && !/^[a-z0-9.-]+$/i.test(host))
    throw new Error("The SMTP host should be a hostname such as smtp.example.com (no scheme, no port).");
  const portText = String(body.port ?? "").trim();
  if (portText && !/^\d{1,5}$/.test(portText)) throw new Error("The SMTP port must be a number.");
  const port = portText ? Number(portText) : 0;
  if (port && (port < 1 || port > 65535)) throw new Error("The SMTP port must be between 1 and 65535.");
  const from = (body.from ?? "").trim();
  if (from && !/^[^@\s]+@[^@\s]+$|^.+<[^@\s]+@[^@\s]+>$/.test(from))
    throw new Error("The From address should be an address, optionally with a display name (Radio <hi@example.com>).");
  const panelUrl = normalizeAppUrl(body.appUrl ?? "");

  await setSetting("smtp_host", host);
  await setSetting("smtp_port", port ? String(port) : "");
  await setSetting("smtp_secure", body.secure ? "1" : "");
  await setSetting("smtp_user", (body.user ?? "").trim());
  await setSetting("email_from", from);
  // `undefined` means an older caller that does not know about the field;
  // clearing it requires an explicit empty string from the form.
  if (body.appUrl !== undefined) await setSetting("app_url", panelUrl);
  const password = (body.password ?? "").trim();
  if (body.clearPassword) await setSetting("smtp_pass", "");
  else if (password) await setSetting("smtp_pass", password);
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (admin instanceof Response) return admin;

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action === "save-transport") {
    try {
      await saveTransport(body);
      const fresh = await status(admin);
      const overridden = fresh.transport.envOverrides;
      return Response.json({
        ...fresh,
        ok: true,
        message:
          fresh.transport.mode === "smtp"
            ? `Saved. Mail goes out through ${fresh.transport.host}:${fresh.transport.port} from ${fresh.transport.from}.${
                overridden.length > 0 ? ` (${overridden.join(", ")} still comes from the environment and wins.)` : ""
              }`
            : "Saved. With no host the panel keeps writing messages to the server log instead of sending them.",
      });
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  }

  const id = body.id;
  if (body.action !== "test" && !knownId(id)) {
    return Response.json({ error: "Unknown email template." }, { status: 400 });
  }

  try {
    switch (body.action) {
      case "save": {
        const checked = checkTemplate({ subject: body.subject, body: body.body });
        if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });

        await saveEmailTemplate(id as EmailTemplateId, checked.template);
        const fresh = await status(admin);
        const label = templateById(id as EmailTemplateId).label;
        const warnings = fresh.warnings[id as string] ?? [];
        return Response.json({
          ...fresh,
          ok: true,
          message:
            warnings.length > 0
              ? `${label} saved — check the warnings below before it goes out.`
              : `${label} saved. The next one sent uses this wording.`,
        });
      }

      case "reset": {
        await resetEmailTemplate(id as EmailTemplateId);
        const fresh = await status(admin);
        return Response.json({
          ...fresh,
          ok: true,
          message: `${templateById(id as EmailTemplateId).label} is back to the shipped default.`,
        });
      }

      case "test": {
        if (!knownId(id)) return Response.json({ error: "Unknown email template." }, { status: 400 });
        const result = await sendTemplateTest(id as EmailTemplateId, admin.email, admin.name);
        const fresh = await status(admin);
        if (!result.ok) {
          return Response.json(
            { error: `SMTP refused the message: ${result.error || "unknown error"}. Check the SMTP_* settings.` },
            { status: 502 }
          );
        }
        return Response.json({
          ...fresh,
          ok: true,
          delivered: result.mode,
          message:
            result.mode === "smtp"
              ? `Sent to ${admin.email} via ${fresh.transport.host}: “${result.rendered.subject}”.`
              : `No SMTP server is configured, so it was written to the server log instead of sent — subject “${result.rendered.subject}”.`,
        });
      }

      default:
        return Response.json(
          { error: "Unknown action. Use save, reset, test or save-transport." },
          { status: 400 }
        );
    }
  } catch (err) {
    console.error("[email] admin action failed:", err);
    return Response.json({ error: "That change could not be saved." }, { status: 500 });
  }
}

function knownId(id: unknown): boolean {
  if (typeof id !== "string") return false;
  try {
    templateById(id as EmailTemplateId);
    return true;
  } catch {
    return false;
  }
}
