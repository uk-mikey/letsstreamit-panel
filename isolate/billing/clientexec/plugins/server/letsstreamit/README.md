# LetsStreamIt for ClientExec (6.x)

A ClientExec **server plugin** that provisions LetsStreamIt radio stations.

## Install

1. Copy the `letsstreamit` folder to
   `<clientexec>/plugins/server/letsstreamit/`
   (lowercase, alphanumeric — ClientExec's own rule; the file is
   `PluginLetsstreamit.php` and the class is `PluginLetsstreamit`).
2. In the panel: **Admin → Server settings → Provisioning → Generate key**.
3. In ClientExec: **Settings → Servers → Add Server**, choose the
   **LetsStreamIt** plugin, and fill in the plugin variables below.
4. Create a product that uses that server, order a test service, and watch the
   ClientExec log.

## Server variables

| Variable | What it is |
| --- | --- |
| Panel URL | `https://radio.example.com` (no trailing slash) |
| API Key | The provisioning key (`lsi_prov_…`). Encrypted at rest, never displayed again |
| Plan Code | Default plan: `starter`, `growth`, `pro`, `broadcast`, `enterprise` |
| Engine | `icecast` (default) or `shoutcast` |
| Station Type | `audio` (default) or `video` (RTMP / OBS) |
| AutoDJ | Let the station play its media library when nobody is live |
| Delete Account On Delete | Off by default; only when the account owns no other station, and never an admin |

A product's own `plan` value (if you set one on the package) overrides the server's
Plan Code for that product.

## Registered actions

| ClientExec | Plugin method | Panel |
| --- | --- | --- |
| Create | `doCreate()` → `create()` | `create` (idempotent per user package id) |
| Suspend | `doSuspend()` → `suspend()` | `suspend` — stream stopped **and** station locked |
| UnSuspend | `doUnSuspend()` → `unsuspend()` | `unsuspend` |
| Delete | `doDelete()` → `delete()` | `terminate` — station, media and runtime deleted |
| Update | `doUpdate()` → `update()` | `change` — a package change reaches the panel |
| Test connection | `testConnection()` / `validateCredentials()` | `ping` |
| Login to panel | `dopanellogin()` / `getDirectLink()` | `sso` — a single-use sign-in link |

Errors are raised the ClientExec way: `throw new CE_Exception('a sentence')`, which
the admin UI and the log both surface. A `not_found` on suspend/delete is treated
as success, so a retried cron does not spin.

The plugin also stores the station id and stream URL on the user package (via
`setCustomField`, when the build supports it) so the client area and later calls
have them to hand. That is an optimisation only — every action can still be
resolved from the user package id.

## Notes

- **Identity**: `clientexec-<userPackageId>`, which is stable for the life of the
  order — that is what makes a retried Create harmless.
- `getDirectLink($userPackage, false)` returns the panel's own address (for
  admin-side links that should not mint a token), while the default returns a
  one-time sign-in URL.
- `changeAccountUsername`-style operations do not exist on the panel: a station is
  identified by its address, so rename by terminating and re-ordering.
- The variable names used by `getVariables()` follow the ClientExec sample plugin.
  If a future ClientExec release renames an action wrapper, only the tiny `do…`
  methods need touching — every one of them is a one-line delegation.
- Requires PHP 7.4+ with `curl` (or URL-aware `file_get_contents`) and a panel
  reachable over HTTPS.
