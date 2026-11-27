# LetsStreamIt for WHMCS

A WHMCS **server module** that provisions LetsStreamIt radio stations: an order
creates the customer's account and station, an unpaid invoice takes it off air,
and a cancellation deletes it.

## Install

1. Copy this whole `letsstreamit` folder to `<whmcs>/modules/servers/letsstreamit`
   (the folder name must stay `letsstreamit`).
2. In the panel: **Admin → Server settings → Provisioning → Generate key**, and
   copy the key.
3. In WHMCS: **System Settings → Products/Services → Create a New Product**.
   - **Module Settings** tab → **Module Name**: `LetsStreamIt Radio Hosting`.
   - Fill in the settings below (they live on the product, so you can sell
     different plans from different products).
4. Under **Custom Fields**, optionally add:
   - `Station Name` — what the customer's station is called (default: the order's
     domain, else the client's name).
   - `Plan` — overrides the product's plan code for this one service.
5. Create a test order and watch **Utilities → Logs → Module Log**.

## Settings

| Setting | What it is |
| --- | --- |
| Panel URL | This panel's origin, e.g. `https://radio.example.com` (no trailing slash) |
| Provisioning key | `lsi_prov_…` from the panel's Provisioning settings |
| Plan code | A code from the panel's catalogue (`starter`, `growth`, `pro`, `broadcast`, `enterprise`) |
| Engine | `icecast` (default) or `shoutcast` |
| Station type | `audio` (default) or `video` — video stations publish over RTMP with OBS |
| AutoDJ | Let the station play its media library when nobody is live |
| Delete the client account on terminate | Off by default; the account is only removed when it owns no other station, and never when it is an admin |

## What each WHMCS action does

| WHMCS | Panel | Notes |
| --- | --- | --- |
| Create | `create` | Idempotent — the external id is `whmcs-<serviceid>`, so a retried Create returns the existing station instead of a second one |
| Suspend | `suspend` | Stops the stream **and locks the station**: the customer's own dashboard cannot restart it |
| Unsuspend | `unsuspend` | Unlocks; the stream stays stopped until the customer starts it |
| Terminate | `terminate` | Deletes the station, its media and its runtime files |
| Change Package | `change` | Applies the new plan's listeners/bitrate. If the station is on air the limits apply on the next start, which is what the panel reports back |
| Usage Update | `usage` | Feeds WHMCS's usage billing with media disk (MB). A brief outage reports *nothing* rather than 0 MB |
| Client Area | `info` + `sso` | Status, now-playing and a one-time sign-in link (single use, 30 minutes) |

## Admin buttons

On the service page under **Admin → Clients → their service**: `Test Connection`,
`Sign-in link` (mints a link you can click), `Suspend Stream`, `Unsuspend Stream`.

## Failure behaviour

Every call returns a sentence explaining the refusal, and the module logs the
request (with the password removed) and the response to the WHMCS module log. The
panel never returns a bare "error": `unauthorized` means the key is wrong,
`not_found` means the service is not on the panel, `not_configured` means the
panel has no key yet.

Terminate treats a missing service as success, because a WHMCS cron that retries
a cancellation should not spin forever on an already-deleted station.

## Requirements

- WHMCS 8.x (the module API used here is stable back to 7.x).
- PHP 7.4+ with either `curl` (recommended) or URL-aware `file_get_contents`.
- The panel reachable over HTTPS from the WHMCS server.
