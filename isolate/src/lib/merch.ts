/**
 * Merch & commerce (feature 11) — Shopify Storefront API or Medusa.
 *
 * A radio station's merch is usually a handful of products on a store that
 * already exists; the panel only needs to show them, and send the listener to
 * the store's own checkout (so payments, tax and shipping stay where they were).
 *
 * Without a store, station pages fall back to a plain "Shop" link when MERCH_URL
 * is set, and to nothing at all when it is not.
 */

import { integrationValue } from "./integration-env";

export type MerchProvider = "shopify" | "medusa" | "link";

export type MerchProduct = {
  id: string;
  title: string;
  url: string | null;
  imageUrl: string | null;
  price: string | null;
  currency: string | null;
};

/** The value in force for one key — a server variable wins over the value saved
 *  in Admin → Integrations (see src/lib/integration-env.ts). */
function env(key: string): string {
  return integrationValue(key);
}

export function merchProvider(): MerchProvider | null {
  if (env("SHOPIFY_STORE_DOMAIN") && env("SHOPIFY_STOREFRONT_TOKEN")) return "shopify";
  if (env("MEDUSA_BACKEND_URL") && env("MEDUSA_PUBLISHABLE_KEY")) return "medusa";
  if (env("MERCH_URL")) return "link";
  return null;
}

export function merchConfigured(): boolean {
  return merchProvider() !== null;
}

/** Where "Shop" should point when there is nothing to list. */
export function storefrontUrl(): string | null {
  const explicit = env("MERCH_URL");
  if (explicit) return explicit;
  const shopify = env("SHOPIFY_STORE_DOMAIN");
  if (shopify) return shopify.startsWith("http") ? shopify : `https://${shopify}`;
  const medusa = env("MEDUSA_BACKEND_URL");
  if (medusa) return medusa.startsWith("http") ? medusa : `https://${medusa}`;
  return null;
}

const SHOPIFY_QUERY = `query Products($first: Int!) {
  products(first: $first, sortKey: CREATED_AT, reverse: true) {
    nodes {
      id
      title
      handle
      onlineStoreUrl
      featuredImage { url }
      priceRange { minVariantPrice { amount currencyCode } }
    }
  }
}`;

/**
 * Products to show on a station page. Returns an empty list (never an error) for
 * a pure "link" store, so the UI can just render the Shop button.
 */
export async function merchProducts(limit = 6): Promise<{
  ok: boolean;
  provider: MerchProvider | null;
  products: MerchProduct[];
  shopUrl: string | null;
  error?: string;
}> {
  const provider = merchProvider();
  const shopUrl = storefrontUrl();
  if (!provider) {
    return {
      ok: false,
      provider: null,
      products: [],
      shopUrl: null,
      error: "Merch is not configured — add a Shopify or Medusa store (or a shop link) in Admin → Integrations.",
    };
  }
  if (provider === "link") return { ok: true, provider, products: [], shopUrl };

  try {
    if (provider === "shopify") {
      const domain = env("SHOPIFY_STORE_DOMAIN").replace(/^https?:\/\//, "").replace(/\/+$/, "");
      const version = env("SHOPIFY_API_VERSION") || "2025-01";
      const res = await fetch(`https://${domain}/api/${version}/graphql.json`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Storefront-Access-Token": env("SHOPIFY_STOREFRONT_TOKEN"),
        },
        body: JSON.stringify({ query: SHOPIFY_QUERY, variables: { first: Math.min(Math.max(limit, 1), 24) } }),
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: {
          products?: {
            nodes?: {
              id: string;
              title: string;
              handle?: string;
              onlineStoreUrl?: string | null;
              featuredImage?: { url?: string } | null;
              priceRange?: { minVariantPrice?: { amount?: string; currencyCode?: string } };
            }[];
          };
        };
        errors?: { message?: string }[];
      };
      if (!res.ok || body.errors?.length) {
        return {
          ok: false,
          provider,
          products: [],
          shopUrl,
          error: body.errors?.[0]?.message || `Shopify error (HTTP ${res.status})`,
        };
      }
      const nodes = body.data?.products?.nodes ?? [];
      return {
        ok: true,
        provider,
        shopUrl,
        products: nodes.map((n) => ({
          id: n.id,
          title: n.title,
          url: n.onlineStoreUrl ?? (n.handle ? `https://${domain}/products/${n.handle}` : null),
          imageUrl: n.featuredImage?.url ?? null,
          price: n.priceRange?.minVariantPrice?.amount ?? null,
          currency: n.priceRange?.minVariantPrice?.currencyCode ?? null,
        })),
      };
    }

    // Medusa v2 storefront API
    const base = env("MEDUSA_BACKEND_URL").replace(/\/+$/, "");
    const res = await fetch(`${base}/store/products?limit=${Math.min(Math.max(limit, 1), 24)}&region_id=&fields=id,title,handle,thumbnail,*variants.calculated_price`, {
      headers: { "x-publishable-api-key": env("MEDUSA_PUBLISHABLE_KEY") },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const body = (await res.json().catch(() => ({}))) as {
      products?: {
        id: string;
        title: string;
        handle?: string;
        thumbnail?: string | null;
        variants?: { calculated_price?: { calculated_amount?: number; currency_code?: string } }[];
      }[];
      message?: string;
    };
    if (!res.ok) {
      return { ok: false, provider, products: [], shopUrl, error: body.message || `Medusa error (HTTP ${res.status})` };
    }
    return {
      ok: true,
      provider,
      shopUrl,
      products: (body.products ?? []).map((p) => {
        const price = p.variants?.[0]?.calculated_price;
        return {
          id: p.id,
          title: p.title,
          url: `${base}/products/${p.handle ?? p.id}`,
          imageUrl: p.thumbnail ?? null,
          price: price?.calculated_amount !== undefined ? (price.calculated_amount / 100).toFixed(2) : null,
          currency: price?.currency_code ?? null,
        };
      }),
    };
  } catch (err) {
    return { ok: false, provider, products: [], shopUrl, error: `${provider} request failed: ${(err as Error).message}` };
  }
}
