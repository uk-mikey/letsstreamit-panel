# LetsStreamIt installer

Standalone distribution of the LetsStreamIt one-line installer, kept as a third download
host in case the LetsStreamIt domains are unavailable. `install.sh` here is a
byte-identical copy of `public/install.sh` in the panel source; keep the two in sync.

- **Repository:** `uk-mikey/letsstreamit-installer` (default branch `main`)
- **File:** `install.sh` — 3,272 lines, 157,588 bytes
- **Release:** 1.1.5
- **SHA-256:** `e77172a2a615e25e280d92650872a76a926d52da6eec6c609181debcea5425d6`

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh | sudo sh
```

```sh
# update an existing install
curl -fsSL https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh | sudo sh -s -- update

# uninstall (prints the plan unless UNINSTALL=yes)
curl -fsSL https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh | sudo sh -s -- uninstall
```

## Verify before running

```sh
curl -fsSL -o install.sh https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh
sha256sum install.sh
# expected: e77172a2a615e25e280d92650872a76a926d52da6eec6c609181debcea5425d6
```

## Download hosts

| Host | URL |
| --- | --- |
| Primary | `https://onair.letsstreamit.com/install.sh` |
| Third host | `https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh` |

If the primary domain does not answer, the script uses its own source-tarball fallback, so
a normal install needs only one reachable URL to start.

## Backup source archives

The tarball fallback tries these in order when a download from `DEFAULT_SOURCE_URL` fails
(`BACKUP_SOURCE_URLS` in `install.sh`):

| Host | URL | Fetchable by `curl` |
| --- | --- | --- |
| Google Drive | `https://drive.usercontent.google.com/download?id=1k1iaD80IH2ULnV8iEWjeBaznXunM--cx&export=download&confirm=t` | yes — 3,492,006 bytes, `8b63a9a0…` |
| OneDrive | `https://1drv.ms/u/c/a465a359eb6dceb4/IQAlOB0rn-7YRIjQwE8nnFwMAS7Z-5xjDo5MVDNteANl05A` | no — HTTP 403 "The request is blocked"; browser only |
| Google Drive (2026-11-28 snapshot) | `https://drive.usercontent.google.com/download?id=1eJPcTe_MKBAlSQn5oUzYfEP4nqqRXpMa&export=download&confirm=t` | yes — 3,420,754 bytes, `4e3f48d7…` |

Both mirrored archives carry `package.json` version 1.1.1 while this script ships 1.1.5, and
the fallback still works: a mirror is allowed below the release floor (`MIRROR_FLOOR=installed`,
the default) — the script prints one warning naming both versions and installs the 1.1.1 source,
because an older reachable panel beats a failed install while the primary host is paused.

The safety property that remains: an archive older than the panel already on the host is still
refused, so a mirror can never downgrade a machine, and the primary host and any `SOURCE_URL`
you name are held to the 1.1.5 floor exactly as before. `MIRROR_FLOOR=release` restores the
strict floor for mirrors too.

## Notes

- A normal install needs root: pipe into `sudo sh`.
- Opt out of the install counter with `INSTALL_REPORT=0`; override its endpoint with
  `INSTALL_REPORT_URL=…`.
- No credentials are embedded in the script. `TUNNEL_TOKEN` is read from your environment
  and is only needed for `PROXY_MODE=tunnel`.
- Every option (`APP_DIR`, `SOURCE_URL`, `PANEL_PORT`, `PROXY_MODE`, engine selections) is
  documented in the comment header at the top of `install.sh`.
- To refresh this copy later, overwrite `install.sh` from the panel's `public/install.sh`
  and update the SHA-256 above in the same commit.
