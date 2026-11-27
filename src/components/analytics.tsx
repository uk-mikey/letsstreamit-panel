import Script from "next/script";
import { publicAnalyticsConfig } from "@/lib/analytics";

/**
 * Product analytics (feature 7) — the browser half.
 *
 * Renders nothing unless NEXT_PUBLIC_POSTHOG_KEY is set, so a self-hosted
 * install ships no third-party script by default. When it is set, PostHog
 * captures pageviews (including client-side navigations) and exposes
 * `window.posthog` for the occasional client-side event.
 */
export function Analytics() {
  const config = publicAnalyticsConfig();
  if (!config) return null;

  return (
    <Script id="lsi-analytics" strategy="afterInteractive">
      {`
        !function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t
        ,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array
        .prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p
        .async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js"
        ,(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u
        =e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"
        !==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people
        (stub)"},o="capture identify alias people.set people.set_once set_config register register_once
        unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset isFeatureEnabled
        onFeatureFlags getFeatureFlag getFeatureFlagPayload reloadFeatureFlags group updateEarlyAccessFeatureEnrollment
        getEarlyAccessFeatures on getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey".split(" "),
        n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
        posthog.init(${JSON.stringify(config.key)}, { api_host: ${JSON.stringify(config.host)}, capture_pageview: true, persistence: "localStorage" });
      `}
    </Script>
  );
}
