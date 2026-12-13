import { asc, eq, inArray, or } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { crewStationIds } from "@/lib/crew";
import { getAiCredential, getAiSettings } from "@/lib/ai-assistant";
import { AI_PROVIDERS } from "@/lib/ai-shared";
import { panelLicenseState } from "@/lib/panel-license";
import { AiDesk } from "@/components/ai-desk";
import { ProFeatureNotice } from "@/components/panel-license";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "AI desk — LetsStreamIt",
  description: "Ask an AI about your stations with your own key from Claude, ChatGPT, Gemini, Grok, Groq or OpenRouter.",
};

/**
 * The account's AI desk.
 *
 * Server-rendered like the API console: the stored key (as a mask), the allowed
 * providers and the station list are one database read, so the page arrives
 * complete. The key itself never leaves the server — `AiDesk` only ever sends a
 * new one.
 */
export default async function DashboardAiPage() {
  const user = await requireUser();
  const crew = await crewStationIds(user.id);
  const [settings, credential, rows, licence] = await Promise.all([
    getAiSettings(),
    getAiCredential(user.id),
    db()
      .select()
      .from(stations)
      .where(crew.length > 0 ? or(eq(stations.userId, user.id), inArray(stations.id, crew)) : eq(stations.userId, user.id))
      .orderBy(asc(stations.createdAt)),
    panelLicenseState(),
  ]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">✨</span>
          AI desk
        </h1>
        <p className="mt-1 text-sm text-muted">
          Ask an AI about your stations with your own key. Groq and OpenRouter have free plans; a paid
          provider bills you directly, and the panel keeps no AI account of its own.
        </p>
      </div>

      {licence.pro ? null : <ProFeatureNotice feature="AI" />}

      <AiDesk
        mode="account"
        initialEnabled={settings.enabled}
        providers={AI_PROVIDERS.map((p) => ({ ...p, allowed: settings.providers.includes(p.id) }))}
        initialCredential={credential}
        stations={rows.map((st) => ({ id: st.id, name: st.name }))}
      />
    </div>
  );
}
