# LetsStreamIt for Upmind

Upmind has **no customer-uploadable provisioning provider**: the framework its
own integrations are built with (`upmind/provision-provider-base`) is developed
locally and shipped by Upmind, not uploaded into your account. What a host *can*
configure is Upmind's built-in **Generic API** integration, which calls a remote
HTTP API.

So this folder contains no PHP to install. The panel implements the Generic API
provider's exact contract at `/api/provisioning/upmind`, and you point Upmind at
it.

> If you expected a PHP provider package here: none is shipped on purpose. Public
> material does not show a supported way to install a customer-written provider
> into a hosted Upmind account, so a folder of provider classes would be
> unusable. The Generic API route below is the path that works today.

## Configure Upmind

1. In the panel: **Admin → Integrations → Billing panels → Generate key** and
   copy the key.
2. In Upmind: **Settings → Integrations → Add Integration → Generic API** (the
   provider is named *Generic API* / *RPC*).
3. Set:

| Field | Value |
| --- | --- |
| Base URL | `https://radio.example.com/api/provisioning/upmind` |
| Authorization header | `Bearer lsi_prov_…` (the provisioning key) |
| Skip SSL verification | **off** — the panel serves a real certificate |

The provider appends the function name to the base URL and POSTs JSON:
`…/upmind/create`, `…/upmind/getInfo`, `…/upmind/suspend`, `…/upmind/unsuspend`,
`…/upmind/terminate`, `…/upmind/changePackage`.

## What Upmind sends, and what comes back

| Upmind function | Panel action | Notes |
| --- | --- | --- |
| `create` | `create` | Sends `customer_email`, `customer_first_name/last_name`, `package_identifier`, optional `service_identifier`. The panel returns `data.service_id` — Upmind uses that as the service's identity from then on |
| `getInfo` | `info` | Sends `service_id` |
| `suspend` / `unsuspend` | `suspend` / `unsuspend` | Suspension locks the station so the customer cannot restart it |
| `terminate` | `terminate` | Station, media and runtime deleted |
| `changePackage` | `change` | `package_identifier` is the new plan; applies listener slots, bitrate, AutoDJ |
| `customFunction` | — | Refused politely: this provider exposes only the six functions above |

The response is Upmind's envelope:

```json
{"success":true,"message":"Created station \"Kiosk FM\" (plan Pro).",
 "data":{"service_id":"upmind-…","service_identifier":"kiosk-fm",
   "service_status":"active","extra":{"stream_url":"https://…","embed_url":"https://…",
   "panel_url":"https://…/s/kiosk-fm","engine":"icecast","max_listeners":500,
   "bitrate":192,"username":"kim@example.com","package":"pro","running":true}}}
```

Field mapping uses the names Upmind's own `CreateParams`/`ServiceInfo` classes
define, so a Blueprint can read `extra.stream_url` and friends directly.

**`extra` wins over the top level.** Anything you put in the order's `extra`
(`maxListeners`, `bitrate`, `autodj`, `engine`, `kind`, `stationName`, `domain`,
`password`) is honoured, which is how a Blueprint can pin a station's type or
overpower the plan on a specific order.

Refusals are HTTP 200 with `"success": false` and a readable `message` — the
provider reads the flag, and a 4xx/5xx would surface as a transport error with no
explanation.

## Blueprint example (create)

```json
{
  "customer_id": "{{ customer.id }}",
  "customer_email": "{{ customer.email }}",
  "customer_first_name": "{{ customer.first_name }}",
  "customer_last_name": "{{ customer.last_name }}",
  "package_identifier": "{{ product.plan_code }}",
  "service_identifier": "{{ contract_product.identifier }}",
  "extra": {
    "stationName": "{{ contract_product.name }}",
    "domain": "{{ contract_product.domain }}",
    "engine": "icecast",
    "kind": "audio",
    "autodj": true
  }
}
```

## Webhooks (optional)

Upmind can also POST events to an endpoint you configure
(**Settings → Webhooks**), with an `X-Webhook-Signature` HMAC header. The
provisioning calls above already cover the lifecycle, so webhooks are only useful
for your own automations (for example, kicking a customer out of a *complimentary*
trial when `Invoice paid` arrives). If you build that, verify the signature before
acting on the payload:

```php
$expected = hash_hmac('sha256', $rawBody, $webhookSecret);
if (!hash_equals($expected, $_SERVER['HTTP_X_WEBHOOK_SIGNATURE'] ?? '')) {
    http_response_code(400);
    exit('bad signature');
}
```

`billing/tools/selftest.php` covers the five PHP modules; the Upmind wire format is
covered by `npx tsx scripts/verify-provisioning.ts` (the `Upmind ·` sections),
which checks the function names, the body translation — including `extra` winning
over the top level — and the response envelope.

## If you develop against Upmind's framework

The Generic API provider is itself an open-source example of the framework
(`upmind/provision-provider-generic-api`), built on
`upmind/provision-provider-base`: a category declares the callable functions
(`create`, `getInfo`, `suspend`, `unsuspend`, `terminate`, `changePackage`), a
provider implements them, and the two are registered in a Laravel service
provider. The operations this panel exposes line up one-to-one with that
category, so a provider package would be a thin translation layer over the same
six calls — the panel's own tests for that translation are in
`scripts/verify-provisioning.ts`, and the wire contract is documented above.

If Upmind adds a self-service route for installing custom providers, this folder
is where that package belongs.
