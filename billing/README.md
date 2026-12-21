# Billing platform modules

Sell LetsStreamIt radio hosting through a hosting billing platform. Each folder
here is a drop-in module for one platform; all six speak the same API, so the
behaviour a customer sees is identical whichever one you run.

| Platform | Folder | Type | Service identity |
| --- | --- | --- | --- |
| WHMCS | [`whmcs/`](whmcs/) | PHP server module | `whmcs-<serviceid>` |
| Blesta | [`blesta/`](blesta/) | PHP module (5.x) | `blesta-<station address>` |
| HostBill | [`hostbill/`](hostbill/) | PHP hosting module | `hostbill-<domain>` |
| ClientExec | [`clientexec/`](clientexec/) | PHP server plugin (6.x) | `clientexec-<userPackageId>` |
| FOSSBilling | [`fossbilling/`](fossbilling/) | PHP server manager (0.7/0.8) | `fossbilling-<domain or username>` |
| Upmind | [`upmind/`](upmind/) | Built-in “Generic API” provider — no code to upload | `service_id` returned by create |

They also ship inside the panel source, so a self-hosted install that ran
`curl -fsSL https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh | sh` already has them
under `billing/`.

## The API the modules call

One endpoint, one key, one JSON body.

```
POST https://<your-panel>/api/provisioning
Authorization: Bearer lsi_prov_…
Content-Type: application/json

{"action":"create","panel":"whmcs","externalId":"whmcs-1487","clientEmail":"kim@example.com"}
```

Get the key from **Admin → Integrations → Billing panels → Generate key** (or
set `PROVISIONING_API_KEY` in the environment, which wins and is never displayed).
The same screen lists every service the billing platforms manage and every call
they made, refusals included.

### Actions

| Action | What it does |
| --- | --- |
| `ping` | Is the endpoint alive and is this key accepted? |
| `create` | Create the client account and their station. Idempotent per `externalId` |
| `info` | Status, plan, streams, current listeners, now-playing |
| `suspend` | Stop the stream **and lock the station** |
| `unsuspend` | Release the lock (the stream stays stopped) |
| `terminate` | Delete the station, its media and its runtime files; the service stays on the panel as `terminated` |
| `change` | Apply a plan: listener slots, bitrate, HD sound, AutoDJ, disk allowance, streams |
| `usage` | Disk in MB, 24h listener peak, plan limits — for metering |
| `sso` | A single-use sign-in link for the client area (30 minutes) |

### Replies

Success:

```json
{"ok":true,"action":"create","message":"Created station \"Kiosk FM\" (plan Pro).",
 "service":{"id":"…","panel":"whmcs","externalId":"whmcs-1487","status":"active",
   "package":"pro","station":{"id":"…","status":"running","maxListeners":500,
   "streamUrl":"https://…/api/stations/…/stream","source":{…}}}}
```

Failure — always with a code a module can act on and a sentence a human can read:

```json
{"ok":false,"code":"unauthorized","error":"The provisioning key is missing or does not match this panel's key."}
```

| Code | HTTP | Meaning |
| --- | --- | --- |
| `not_configured` | 503 | No key on the panel yet — set one up |
| `unauthorized` | 401 | Wrong or missing key |
| `disabled` | 403 | Provisioning is paused in the admin |
| `invalid_action` / `missing_param` / `bad_request` | 400 | The body is wrong |
| `not_found` | 404 | No service with that `externalId` |
| `conflict` | 409 | Already exists / the account is unusable |
| `package_unknown` | 400 | That plan code is not in the catalogue |
| `terminated` | 409 | The service was terminated — it cannot be reused |
| `engine` | 502 | The stream engine refused the command |
| `internal` | 500 | Unexpected; the server log has the detail |

The distinction matters in a billing cron: `not_found` means "this panel has no
such service" (already gone — carry on), while `unauthorized` means "everything
will fail until you fix the key". A service that was terminated *is* still there:
it answers `info` as `terminated`, so a retried terminate is not an error and a
cancellation never looks like a service that never existed.

## Plans

A plan is a code plus the limits the panel enforces per station:

```json
{"code":"pro","name":"Pro","maxListeners":500,"bitrate":192,"autodj":true,
 "hdAudio":false,"engine":"icecast","mount":"/stream",
 "diskQuotaMb":25600,"maxStreams":3}
```

The catalogue is edited in **Admin → Integrations → Billing panels** (shipped
defaults: `starter`, `growth`, `pro`, `broadcast`, `enterprise`). **Download plans**
writes it to a JSON file — `{"format":"letsstreamit.plans","version":1,"packages":[…]}`, with
the same codes and limits the API reports — and **Import plans** on another panel
loads that file into its editor, where it is saved like any hand-typed change.
That is how a fleet of panels is kept on one catalogue.

Two honest limits:

- **Listener slots and bitrate are enforced by the engine**, and a change reaches
  a station that is already on air at its next start — the panel says so in the
  reply rather than restarting somebody's live broadcast.
- **The engine and mount are how a station is built.** `engine` is one of
  `icecast`, `icecast-kh`, `shoutcast` or `shoutcast1` (a video order is served by
  the station's video engine, MediaMTX, SRS, Red5 Pro or NGINX RTMP; the plan's audio engine
  does not apply), and `mount` is the Icecast mount
  (DNAS has none of its own). An order that names an engine keeps it; otherwise
  the plan decides. A plan *change* applies the other limits but leaves an
  existing station on the engine it was created on — the reply says so when the
  new plan names a different one, because swapping the engine under a live
  stream is how a panel loses track of what it started.
- **AutoDJ disk and streams are part of a plan.** `diskQuotaMb` is the station's
  own media allowance — the upload guard enforces it, and `null` means "follow
  the panel's server-wide quota" (`MEDIA_QUOTA_MB` / Admin → Server settings).
  `maxStreams` is how many stations (streams) the account may run across its
  plans; the panel's own New station wizard refuses past it with a 403 and the
  `create` action answers `stream_limit`. `usage` still reports the disk a
  station uses, so you can meter and bill it.

## Suspension

`suspend` stops the engine *and* records the service as suspended. The panel's own
start routes (`/api/stations/<id>/start`, AutoDJ start/restart) then refuse with
"this station is suspended" — otherwise a customer with an unpaid invoice could
simply press Start again. Panel admins are exempt, so support can still bring a
station up to look at it.

`unsuspend` releases the lock and deliberately does **not** start the stream: a
customer who settles an invoice should not go on air by surprise.

## One-time sign-in links

`sso` returns a URL that signs the customer in once and expires after 30 minutes
(`/api/provisioning/sso/<token>`, stored hashed, single use). That is how a
billing panel's client area offers "Open the radio panel" without handling a
second password — and why the module READMEs prefer a link to storing station
source credentials in the billing database.

## Testing

No panel required for the contract itself:

```bash
npx tsx scripts/verify-provisioning.ts --pure   # 152 checks — the API contract, pure
php billing/tools/selftest.php                  # 186 checks — all six PHP clients
```

Without `--pure` the same script also runs the real lifecycle against a panel on
`PANEL_URL` (default `http://127.0.0.1:3000`, 172 checks in all) and then reads the
rows it left behind: a repeated `create` must leave exactly one station, and a
terminated service must still be described by `info` rather than reported missing —
the two promises that live in the database rather than in a response body. It mints
the provisioning key if the panel has none and removes it again afterwards.

The PHP self-test loads every module's client, replaces the transport with a stub
and drives success, refusal, non-JSON and unreachable-panel cases through each —
so the six copies of the client cannot quietly drift apart.

Against a running panel (replace the key):

```bash
curl -s https://radio.example.com/api/provisioning \
  -H "Authorization: Bearer lsi_prov_…" -H "content-type: application/json" \
  -d '{"action":"ping"}'
```

A GET on the same URL answers without a key and is a safe way to prove the route
exists before you wire a billing panel up.

## Notes per platform

**Upmind** has no customer-uploadable provisioning provider: what a host can
configure is its built-in **Generic API** integration, which POSTs to
`<base url>/<function>` and expects `{success, message, data}`. The panel
implements exactly that at `/api/provisioning/upmind`, so there is nothing to
upload — see [`upmind/README.md`](upmind/README.md).

**Blesta**, **HostBill** and **ClientExec** module APIs are version-sensitive.
Each README states what was verified against official sources and what to check
on your build before going live. All three are written defensively (they read the
structures their own examples use, and fall back when a value is absent) so a
mismatch is a clear error rather than a wrong action.

**FOSSBilling** server managers live in `src/library/Server/Manager/` in 0.7/0.8 —
*not* under `modules/Servers/`, which is the module layout, not the server-manager
one.

## What is not here

- No metered bandwidth: the panel bills disk, and streams are unmetered by design.
- No per-plan media quota (see above).
- No password change action in the API; a billing panel that resets a client's
  password expects to keep it, and the panel's one-time link exists precisely so
  it does not have to.
