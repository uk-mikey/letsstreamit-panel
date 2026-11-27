# LetsStreamIt for Blesta

A Blesta 5.x module that provisions LetsStreamIt radio stations: an order creates
the client's account and station, an unpaid invoice takes it off air, and a
cancellation deletes it.

## Install

1. Copy the `letsstreamit` folder to `<blesta>/components/modules/letsstreamit`.
2. In the panel: **Admin → Server settings → Provisioning → Generate key**.
3. In Blesta: **Settings → Company → Modules → Available → LetsStreamIt →
   Install**.
4. **Add a Panel** (that is the module row) with the panel URL and the
   provisioning key. The key is stored encrypted and is never echoed back to the
   browser — the edit form shows `***`.
5. Create a **Package**: Settings → Company → Packages → Add Package → choose the
   LetsStreamIt module, then fill in the module fields:

| Field | What it is |
| --- | --- |
| Plan code | A code from the panel's catalogue: `starter`, `growth`, `pro`, `broadcast`, `enterprise` |
| Engine | `icecast` (default) or `shoutcast` |
| Station type | `audio` (default) or `video` — video publishes over RTMP with OBS |
| AutoDJ | Let the station play its media library when nobody is live |
| Delete the client account on cancel | Off by default; only when the account owns no other station, and never an admin account |

The package's module fields are stored as package meta, so two packages can sell
two different plans.

## Service fields

When a service is added (by you or by the customer at checkout), the module asks
for:

- **Station address / label** — required. It identifies the service on the panel
  and is the client-facing name in Blesta.
- **Station name** — optional; defaults to the address.
- **Plan override** — staff only; overrides the package's plan for this one
  service.

## What each Blesta action does

| Blesta | Panel | Notes |
| --- | --- | --- |
| `addService` | `create` | Idempotent per station address — a retried save returns the existing station rather than a second one |
| `suspendService` | `suspend` | Stops the stream **and locks the station**: the customer's own dashboard cannot restart it |
| `unsuspendService` | `unsuspend` | Unlocks; the stream stays stopped until the customer starts it |
| `cancelService` | `terminate` | Deletes the station, its media and its runtime files |
| `changeServicePackage` | `change` | Applies the new plan's listeners and bitrate |
| `editService` | `change` | Same, for a plan override typed directly on the service |
| `getClientServiceInfo` | `info` | Status, plan, stream link, now-playing, listeners |

Cancelling a service that is already gone is treated as success, so a Blesta cron
retrying a cancellation does not spin on a deleted station.

## Client area

The service information box lists the station's status, plan, stream link and what
is playing, and the management content shows a **Open the radio panel** button.
That button mints a one-time sign-in link (single use, 30 minutes) so the customer
never keeps a second password for the radio panel. Station *source* passwords are
deliberately not stored in Blesta.

## Failure behaviour

Every refusal is a sentence, recorded with `Input::setErrors()` so it appears in
Blesta's UI and again in the module log. Typical ones:

| Panel reply | What it means |
| --- | --- |
| `unauthorized` | The key on the module row does not match the panel's |
| `not_configured` | No provisioning key has been generated on the panel yet |
| `disabled` | Provisioning is paused in the panel's admin settings |
| `not_found` | This station address was never provisioned on the panel |
| `terminated` | This service was cancelled; terminating again is not an error, and any other action on it is refused until it is created afresh |
| `package_unknown` | The plan code is not in the panel's catalogue |

## Notes and limits

- Messages are English-only (no language files); the panel's own sentences are
  what appear in most errors.
- The service address doubles as the panel's external id (`blesta-<address>`), so
  **changing a service's address** after it is created makes the panel see a new
  service. Suspending, unsuspending and cancelling an untouched service work
  normally; if you must rename one, terminate it and add it again.
- `getModuleRow()` is Blesta's own helper; this module reads the row it returns
  (`$row->meta->host`, `$row->meta->api_key`) rather than implementing it.
- Tested against the module API documented for Blesta 5.x. Requires PHP 7.4+ with
  `curl` (or URL-aware `file_get_contents`) and a reachable panel.
