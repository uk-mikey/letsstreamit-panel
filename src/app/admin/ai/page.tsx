import { asc } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getAiCredential, getAiSettings, listAiCredentials } from "@/lib/ai-assistant";
import { AI_PROVIDERS } from "@/lib/ai-shared";
import { panelLicenseState } from "@/lib/panel-license";
import { AiDesk } from "@/components/ai-desk";
import { ProFeatureNotice } from "@/components/panel-license";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "AI console — LetsStreamIt",
  description: "The panel's AI switch, allowed providers and every account's stored key.",
};

/**
 * Admin → AI.
 *
 * The same desk the customer uses, plus the two controls only an administrator
 * has: the panel switch with the provider allow-list, and the list of accounts
 * that have added a key. An admin can revoke any stored key, because a support
 * case sometimes needs exactly that.
 */
export default async function AdminAiPage() {
  const admin = await requireAdmin();
  const [settings, credential, credentials, rows, licence] = await Promise.all([
    getAiSettings(),
    getAiCredential(admin.id),
    listAiCredentials(),
    db().select().from(stations).orderBy(asc(stations.createdAt)),
    panelLicenseState(),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">✨</span>
          AI console
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          The panel&apos;s AI section: the switch, the providers an account may use, and every account
          that has added its own key. Customer keys are encrypted and never shown to administrators.
        </p>
      </div>

      {licence.pro ? null : <ProFeatureNotice feature="AI" />}

      <AiDesk
        mode="admin"
        initialEnabled={settings.enabled}
        providers={AI_PROVIDERS.map((p) => ({ ...p, allowed: settings.providers.includes(p.id) }))}
        initialCredential={credential}
        initialCredentials={credentials}
        stations={rows.map((st) => ({ id: st.id, name: st.name }))}
        currentUserId={admin.id}
      />
    </div>
  );
}
