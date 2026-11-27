import { NewsletterForm } from "./newsletter-form";
import { SupportWidget } from "./support-widget";
import { merchConfigured, merchProducts } from "@/lib/merch";
import { newsletterConfigured, subscriberCount } from "@/lib/newsletter";
import { callinConfigured, callinNumber } from "@/lib/callin";
import { widgetConfig } from "@/lib/support";
import { artistFacts, enrichmentConfigured } from "@/lib/enrich";

/**
 * The listener-facing side of the integrations (features 6, 8, 10, 11, 12) on a
 * station's public page: newsletter signup, merch, the call-in number, artist
 * news and the support widget.
 *
 * Every block disappears when its service is unconfigured, so a fresh install
 * renders exactly the page it rendered before — no empty shells.
 */
function artistOf(title: string | null | undefined): string | null {
  if (!title) return null;
  const idx = title.indexOf(" - ");
  return idx > 0 ? title.slice(0, idx).trim() : null;
}

export async function StationIntegrations({
  stationId,
  stationName,
  nowPlayingTitle,
}: {
  stationId: string;
  stationName: string;
  nowPlayingTitle?: string | null;
}) {
  const artist = artistOf(nowPlayingTitle);
  const [merch, subscribers, news] = await Promise.all([
    merchConfigured() ? merchProducts(4) : Promise.resolve(null),
    newsletterConfigured() ? subscriberCount(stationId) : Promise.resolve(0),
    enrichmentConfigured() && artist ? artistFacts(artist) : Promise.resolve(null),
  ]);

  const support = widgetConfig();
  const phone = callinConfigured() ? callinNumber() : null;
  const hasAnything = Boolean(merch || newsletterConfigured() || phone || news || support);
  if (!hasAnything) return null;

  return (
    <>
      {support ? (
        <SupportWidget baseUrl={support.baseUrl} websiteToken={support.websiteToken} stationName={stationName} />
      ) : null}

      {news && news.facts.length > 0 ? (
        <div className="mt-6 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted">
              {news.artist} in the news
            </h2>
            <span className="text-[11px] uppercase tracking-wider text-muted">live web search</span>
          </div>
          {news.digest ? <p className="mt-2 text-sm text-foreground">{news.digest}</p> : null}
          <ul className="mt-3 space-y-1.5">
            {news.facts.slice(0, 3).map((fact) => (
              <li key={fact.url || fact.title}>
                <a
                  href={fact.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm text-muted underline decoration-dotted hover:text-foreground"
                >
                  {fact.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {phone ? (
        <div className="mt-6 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Request by phone</h2>
          <p className="mt-2 text-sm text-muted">
            Call{" "}
            <a href={`tel:${phone.replace(/\s+/g, "")}`} className="font-mono text-foreground underline">
              {phone}
            </a>{" "}
            and ask the AI host for a song — requests land straight in the DJ&apos;s queue.
          </p>
        </div>
      ) : null}

      {newsletterConfigured() ? (
        <div className="mt-6 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Newsletter</h2>
            {subscribers > 0 ? (
              <span className="text-[11px] uppercase tracking-wider text-muted">
                {subscribers} listener{subscribers === 1 ? "" : "s"} subscribed
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted">
            Show announcements and the week&apos;s top tracks from {stationName}.
          </p>
          <div className="mt-3">
            <NewsletterForm
              stationId={stationId}
              stationName={stationName}
              blurb="No spam — unsubscribe any time."
            />
          </div>
        </div>
      ) : null}

      {merch && merch.products.length > 0 ? (
        <div className="mt-6 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Merch</h2>
            {merch.shopUrl ? (
              <a
                href={merch.shopUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] uppercase tracking-wider text-muted underline hover:text-foreground"
              >
                Visit the shop
              </a>
            ) : null}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {merch.products.slice(0, 4).map((product) => (
              <a
                key={product.id}
                href={product.url ?? merch.shopUrl ?? "#"}
                target="_blank"
                rel="noreferrer"
                className="group flex items-center gap-3 rounded-xl border border-edge bg-raised p-3 transition hover:border-edge-strong"
              >
                {product.imageUrl ? (
                  // External store images are remote URLs; the store is the source of truth.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={product.imageUrl}
                    alt=""
                    className="h-12 w-12 shrink-0 rounded-lg object-cover"
                    loading="lazy"
                  />
                ) : null}
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">{product.title}</div>
                  {product.price ? (
                    <div className="text-xs text-muted">
                      {product.price} {product.currency ?? ""}
                    </div>
                  ) : null}
                </div>
              </a>
            ))}
          </div>
        </div>
      ) : merch && merch.shopUrl ? (
        <div className="mt-6 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Merch</h2>
          <a
            href={merch.shopUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-block text-sm text-foreground underline"
          >
            Shop {stationName} merch →
          </a>
        </div>
      ) : null}
    </>
  );
}
