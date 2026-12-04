# LetsStreamIt installer

Standalone distribution of the LetsStreamIt one-line installer, kept as a third download
host in case the LetsStreamIt domains are unavailable. `install.sh` here is a
byte-identical copy of `public/install.sh` in the panel source; keep the two in sync.

- **Repository:** `uk-mikey/letsstreamit-installer` (default branch `main`)
- **File:** `install.sh` — 3,250 lines, 157,854 bytes
- **Release:** 1.1.6
- **SHA-256:** `d6ba81b74b69bfe7a2821778335b89908c9a09f03a76ada0dd4c4f0c9cbbdaa7`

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
# expected: d6ba81b74b69bfe7a2821778335b89908c9a09f03a76ada0dd4c4f0c9cbbdaa7
```

## Download hosts

| Host | URL |
| --- | --- |
| Primary | `https://onair.letsstreamit.com/install.sh` |
| GitHub | `https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh` |
| Google Drive (folder) | `https://drive.google.com/drive/folders/1UsP1SUdmcH2Sv1mPWFtWKhyvCKuQ9xWr` |
| Google Drive (file) | `https://drive.usercontent.google.com/download?id=1gomcgdsBJlyl0bYitwRJl2udt5O3qKoe&export=download&confirm=t` |

All three serve the same bytes (157,854 bytes, `d6ba81b7…`). The script names the folder
rather than the file, because a Drive file id changes on every upload. If the primary domain does not
answer, the script uses its own source-tarball fallback, so a normal install needs only one
reachable URL to start.

## Backup source archives

The tarball fallback tries these in order when a download from `DEFAULT_SOURCE_URL` fails
(`BACKUP_SOURCE_URLS` in `install.sh`):

| Host | URL | Fetchable by `curl` |
| --- | --- | --- |
| GitHub release (tried first) | `https://github.com/uk-mikey/letsstreamit-panel/releases/download/v1.1.6/letsstreamit-full-backup-2026-11-30.tar.gz` | yes — 1,727,738 bytes, `470c97bf…` |
| OneDrive | `https://1drv.ms/u/c/a465a359eb6dceb4/IQBZlzkAVMpyTZMrkfXGeLznAS4kko9vZNHQTHeB6PmyOTE` | no — HTTP 403 "The request is blocked"; browser only |

Both hosts carry the 1.1.6 source this script ships, so the fallback installs the current
release with no warning. The GitHub release asset is tried first: it is a plain CDN download with
no quota and no share-link redirects, and OneDrive share links are the flakiest for scripts.

**Google Drive is not a fallback right now.** Its file still holds the previous 1.1.6 archive, so a
download from it would fail the `SOURCE_SHA256` pin; `install.sh` leaves the URL out until that
file is replaced with this release's tarball (1,727,738 bytes, `470c97bf…`), then it can be added
back to `BACKUP_SOURCE_URLS`.

A version string proves nothing about the bytes, so `install.sh` also pins the archive's
`sha256` in `SOURCE_SHA256` (next to `SCRIPT_RELEASE`). Every download — primary host and
mirror alike — must match it, or the install stops before anything is unpacked and prints
the digest it expected, the one it got and the file's size. A truncated download, a
provider's HTML error page saved as a `.tar.gz`, or a rebuilt tarball still claiming
`1.1.6` is refused this way. An archive from an older release, accepted only while
`MIRROR_FLOOR=installed`, has no pin and is installed with an explicit warning that its
bytes are unverified. Installing your own build? Pass `SOURCE_SHA256=<its digest>`, or
`SOURCE_SHA256=skip` to turn the check off.

The `install.sh` embedded in the source archive cannot contain its own digest, so that copy uses `SOURCE_SHA256=skip`; use the published installer above when you want the archive hash enforced.

`MIRROR_FLOOR` is the knob for the day a
mirror falls behind: `installed` (default) accepts an older archive with one warning naming both
versions, provided it is not older than the panel already on the host; `release` holds mirrors to
the strict floor.

The safety property that remains: an archive older than the panel already on the host is still
refused, so a mirror can never downgrade a machine, and the primary host and any `SOURCE_URL`
you name are held to the 1.1.6 floor exactly as before. `MIRROR_FLOOR=release` restores the
strict floor for mirrors too.

## Release preflight

Before uploading an archive or this installer, run the panel's release gate:

```sh
npm run verify:release
```

It builds the archive with `SOURCE_SHA256=skip` in its embedded copy, runs both
that copy's and this installer's version/checksum guards against the archive, and
requires all three installer copies to pin the same SHA-256. The verified archive
is written to `.backup-staging/<archive-name>` for upload.

The default run never edits tracked files: a stale pin fails the check and prints
the new digest. Add `--write-pin` to write that digest into all three
`SOURCE_SHA256` lines, rebuild and verify in one pass:

```sh
npm run verify:release -- --write-pin
```

## Notes

- A normal install needs root: pipe into `sudo sh`.
- No credentials are embedded in the script. `TUNNEL_TOKEN` is read from your environment
  and is only needed for `PROXY_MODE=tunnel`.
- Every option (`APP_DIR`, `SOURCE_URL`, `PANEL_PORT`, `PROXY_MODE`, engine selections) is
  documented in the comment header at the top of `install.sh`.
- To refresh this copy later, overwrite `install.sh` from the panel's `public/install.sh`
  and update the SHA-256 above in the same commit.
