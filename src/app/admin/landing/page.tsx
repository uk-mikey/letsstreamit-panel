import { requireAdmin } from "@/lib/auth";
import { LandingEditor } from "@/components/landing-editor";
import { MAX_ENGINES } from "@/lib/landing";

export const dynamic = "force-dynamic";

export default async function AdminLandingPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">🎨</span>
          Landing page
        </h1>
        <p className="mt-1 text-sm text-muted">
          Edit the public page at <code className="rounded bg-raised px-1.5 py-0.5 text-xs">/</code> —
          headline, sections, features, CTA and changeable background. Saved changes are live
          immediately.
        </p>
      </div>
      <LandingEditor maxEngines={MAX_ENGINES} />
    </div>
  );
}
