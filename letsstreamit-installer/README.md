# LetsStreamIt installer

Standalone distribution of the LetsStreamIt one-line installer, kept as a third download
host in case the LetsStreamIt domains are unavailable. `install.sh` here is a
byte-identical copy of `public/install.sh` in the panel source; keep the two in sync.

- **Repository:** `uk-mikey/letsstreamit-installer` (default branch `main`)
- **File:** `install.sh` — 3,320 lines, 160,612 bytes
- **Release:** 1.1.5
- **SHA-256:** `baf100eede5bde5c19bb53393c9109ef1d43d13b42ed59f894093fc26cf6c760`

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
# expected: baf100eede5bde5c19bb53393c9109ef1d43d13b42ed59f894093fc26cf6c760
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
| GitHub release (tried first) | `https://github.com/uk-mikey/letsstreamit-panel/releases/download/v1.1.5/letsstreamit-full-backup-2026-11-29.tar.gz` | yes — 1,723,926 bytes, `e4b7a83f…` |
| Google Drive | `https://drive.usercontent.google.com/download?id=1k1iaD80IH2ULnV8iEWjeBaznXunM--cx&export=download&confirm=t` | yes — 1,723,926 bytes, `e4b7a83f…` |
| OneDrive | `https://1drv.ms/u/c/a465a359eb6dceb4/IQAlOB0rn-7YRIjQwE8nnFwMAS7Z-5xjDo5MVDNteANl05A` | no — HTTP 403 "The request is blocked"; browser only |

All three hosts carry the 1.1.5 source this script ships, so the fallback installs the current
release with no warning. The GitHub release asset is tried first: it is a plain CDN download with
no quota and no share-link redirects. Google Drive answers anonymously but can hit its daily quota,
and OneDrive share links are the flakiest for scripts.

A version string proves nothing about the bytes, so `install.sh` also pins the archive's
`sha256` in `SOURCE_SHA256` (next to `SCRIPT_RELEASE`). Every download — primary host and
mirror alike — must match it, or the install stops before anything is unpacked and prints
the digest it expected, the one it got and the file's size. A truncated download, a
provider's HTML error page saved as a `.tar.gz`, or a rebuilt tarball still claiming
`1.1.5` is refused this way. An archive from an older release, accepted only while
`MIRROR_FLOOR=installed`, has no pin and is installed with an explicit warning that its
bytes are unverified. Installing your own build? Pass `SOURCE_SHA256=<its digest>`, or
`SOURCE_SHA256=skip` to turn the check off.

`MIRROR_FLOOR` is the knob for the day a
mirror falls behind: `installed` (default) accepts an older archive with one warning naming both
versions, provided it is not older than the panel already on the host; `release` holds mirrors to
the strict floor.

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
