# LetsStreamIt for HostBill

A HostBill **hosting module** that provisions LetsStreamIt radio stations.

## Install

1. Copy the `letsstreamit` folder into
   `<hostbill>/includes/modules/Hosting/letsstreamit/`.
   The class name must match the file name — `class.letsstreamit.php` declaring
   `class letsstreamit` — which is HostBill's own rule.
2. In the panel: **Admin → Server settings → Provisioning → Generate key**.
3. In HostBill: **Apps → Add new app → LetsStreamIt**, then fill in:
   - **Hostname** — the panel URL (`https://radio.example.com`)
   - **Provisioning key** — the key you generated (this is the module's `field1`,
     re-labelled in `$serverFieldsDescription`)
4. Attach the app to a product under **Products & Services → Connect with module**
   and set the module options below.
5. Order a test service and watch **Extras → Logs**.

## Product options

| Option | What it is |
| --- | --- |
| Plan code | A code from the panel's catalogue: `starter`, `growth`, `pro`, `broadcast`, `enterprise` |
| Engine | Icecast (default) or Shoutcast DNAS |
| Station type | Audio (default) or Video (RTMP / OBS) |
| AutoDJ | Let the station play its media library when nobody is live |
| Delete client account on terminate | Off by default; only when the account owns no other station, and never an admin |

## Per-service fields

The module declares three service details, and the **domain** is the important
one:

| Field | Used for |
| --- | --- |
| `domain` | The service's identity on the panel (`hostbill-<domain>`) and its station name |
| `username` | Fallback identity if no domain is set |
| `password` | Passed to the panel so the client's panel account has the password HostBill generated |

Leave the domain alone after an order is created — changing it makes the panel see
a *different* service (see the caveat below).

## What each command does

| HostBill | Panel | Notes |
| --- | --- | --- |
| `Create()` | `create` | Idempotent per domain: a retried create returns the existing station |
| `Suspend()` | `suspend` | Stops the stream **and locks the station** — the customer cannot restart it |
| `Unsuspend()` | `unsuspend` | Unlocks; the stream stays stopped until the customer starts it |
| `Terminate()` | `terminate` | Deletes the station, its media and its runtime files |
| `ChangePackage()` | `change` | Applies the new plan's listeners and bitrate |
| `TestConnection()` | `ping` | Extra button/method: proves the URL and key work |
| `AdminInfo()` | `info` + `usage` | The facts the admin area shows for a service |

Errors are reported the HostBill way: `$this->addError('…')` and `return false`.
Success adds an informational note (`$this->addInfo()`) and returns `true`.

## Verified against, and what to check on your build

HostBill's module contract is not publicly documented in a way that can be
quoted, so this module is written against the **official sample modules** in
`tallship/oop_devkit` (the `simpleexample` and `advancedexample` hosting modules
and the OpenStack VPS example). Verified from those sources:

- the folder/file/class convention (`includes/modules/Hosting/<name>/class.<name>.php`)
- `extends HostingModule` for non-VPS modules
- the `$options` / `$details` entry shape (`name`, `value`, `type`, `default`)
- `$serverFields` and `$serverFieldsDescription` for App credentials
- `connect($connect)` receiving the app details, and reading per-service values
  from `$this->details` / product values from `$this->options`
- the lifecycle method names `Create`, `Suspend`, `Unsuspend`, `Terminate`,
  `ChangePackage`, and the `addError()` + boolean return convention

**Not verified** (so treat as optional): `$commands`, `$info`, `AdminInfo()` and
`ClientArea()`. The first two are declared here because the OpenStack example
shows their shape and they are harmless; `AdminInfo()`/`ClientArea()` are extras —
if your HostBill build does not call them, nothing else changes. Method-name
casing is inconsistent between the samples (PHP is case-insensitive), so
lowercase callers work too.

## Caveats

- The service **domain is the external id**. Renaming a service's domain in
  HostBill makes the panel see a new service; terminate and re-create instead of
  renaming.
- No password-change action: the panel's one-time sign-in link is how a client
  reaches their panel.
- Requires PHP 7.4+ with `curl` (or URL-aware `file_get_contents`) and a panel
  reachable over HTTPS.
