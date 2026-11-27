# LetsStreamIt for FOSSBilling

A FOSSBilling **server manager** (0.7.x / 0.8.x) that provisions LetsStreamIt
radio stations.

## Install

Server managers are *not* modules. In FOSSBilling 0.7/0.8 they live in
`src/library/Server/Manager/`, next to the built-in `Cwp`, `Directadmin`, `Whm`
and friends — the `modules/Servers/` tree is for regular modules and is the wrong
place for this adapter.

1. Copy both files into `<fossbilling>/src/library/Server/Manager/`:
   - `Letsstreamit.php` (the adapter — class `Server_Manager_Letsstreamit`)
   - `LetsstreamitClient.php` (the HTTP client)
2. In the panel: **Admin → Server settings → Provisioning → Generate key**.
3. In FOSSBilling: **System → Servers → New server**, choose **LetsStreamIt** as
   the manager, and fill in:

| Field | What it is |
| --- | --- |
| Panel URL | `https://radio.example.com` |
| Provisioning key | The `lsi_prov_…` key (stored as the server's `accesshash`) |
| Default plan code | Used when the product does not name one (`growth` by default) |

4. Create a product that uses the server, and put the plan code in the product's
   module configuration (`plan_code`, or `plan`) to sell different plans from
   different products.

## What each method does

| FOSSBilling server manager | Panel |
| --- | --- |
| `testConnection()` | `ping` |
| `createAccount()` | `create` — creates the client account and the station |
| `synchronizeAccount()` | `info` — pulls the panel's status back into FOSSBilling |
| `suspendAccount()` | `suspend` — stream stopped **and** station locked |
| `unsuspendAccount()` | `unsuspend` |
| `cancelAccount()` | `terminate` — station, media and runtime deleted |
| `changeAccountPackage()` | `change` — listener slots, bitrate, AutoDJ |
| `getLoginUrl()` | `sso` — a single-use sign-in link (30 minutes) |

Failures throw `Server_Exception` with a sentence worth reading, which is how
FOSSBilling's own managers report errors.

Two methods deliberately refuse instead of pretending:

- `changeAccountUsername()` and `changeAccountDomain()` throw an explanation,
  because a station is identified by its address on the panel — renaming it would
  silently orphan the service. Terminate and re-create instead.
- `changeAccountIp()` throws: stations do not have their own IP.

## Verified against, and what to check on your build

Checked against the tagged FOSSBilling **0.7.0** and **0.8.0** sources:

- the adapter location `src/library/Server/Manager/<Name>.php`
- the global, un-namespaced base class `Server_Manager` and the
  `Server_Manager_<Name>` naming convention (as in `Whm.php` →
  `Server_Manager_Whm`)
- the constructor taking an options array and calling `init()`
- the lifecycle signatures: `createAccount`, `synchronizeAccount`,
  `suspendAccount`, `unsuspendAccount`, `cancelAccount`, `changeAccountPassword`,
  `changeAccountUsername`, `changeAccountDomain`, `changeAccountIp`,
  `changeAccountPackage`, `getLoginUrl`, `getResellerLoginUrl`, `testConnection`
- `static getForm()` for the manager's own form fields
- `Server_Exception` for errors

Because FOSSBilling's 0.x series moves quickly, the adapter reads options through
both shapes it may arrive in (`$this->getOption('host')` or `$this->options['host']`)
and only uses `Server_Account` / `Server_Package` methods that exist, checked with
`method_exists`. If your build renamed something, the failure is a clear
`Server_Exception`, not a wrong action.

## Caveats

- The service **domain is the external id** (`fossbilling-<domain or username>`).
  Changing a service's domain in FOSSBilling makes the panel see a new service.
- No password change: the panel's one-time sign-in link is how a customer reaches
  their panel.
- No per-product media quota: the panel's media budget is a server-wide setting
  (`usage` still reports the disk a station uses, so you can meter it).
- Requires PHP 7.4+ with `curl` (or URL-aware `file_get_contents`) and a panel
  reachable over HTTPS.
