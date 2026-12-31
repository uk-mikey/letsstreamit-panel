# LetsStreamIt installer

Standalone distribution of the LetsStreamIt one-line installer. The primary download
host is `https://onair.letsstreamit.com/install.sh`. This repository is a byte-identical
backup mirror: `install.sh` and `version.json` here are copies of `public/install.sh` and
`version.json` in the panel source, so keep them in sync.

- **Repository:** `uk-mikey/letsstreamit-installer` (default branch `main`)
- **Files:** `install.sh` — installer script (same bytes as `public/install.sh`); `version.json` — release feed
- **Release:** 1.1.13 Beta
- **Size and SHA-256:** listed in the release's `SHA256SUMS.txt`

## Install

```sh
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh
```

```sh
# update an existing install (part 1: source and dependencies, then part 2: build)
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh -s -- update

# run part 2 alone after a failed build (use the APP_DIR the update printed)
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo APP_DIR=/root/letsstreamit sh -s -- build

# print the build log's path and its last 30 lines, without guessing the folder
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh -s -- logs

# uninstall (prints the plan unless UNINSTALL=yes)
curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh -s -- uninstall
```

## Verify before running

```sh
curl -fsSL -o install.sh https://onair.letsstreamit.com/install.sh
sha256sum install.sh
# compare with the install.sh line in the release's SHA256SUMS.txt
```

## Release feed

The panel checks two GitHub raw copies of `version.json` (a bare JSON document with
`version`, `notes` and `url`):

- `https://raw.githubusercontent.com/uk-mikey/letsstreamit-panel/main/version.json` (primary)
- `https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/version.json` (backup)

Both files must carry the same bytes and name the current release. Update both in the
same release.

## Download hosts

| Host | `install.sh` URL |
| --- | --- |
| Primary (onair) | `https://onair.letsstreamit.com/install.sh` |
| Backup (GitHub) | `https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh` |
| Backup (Google Drive) | `https://drive.usercontent.google.com/download?id=1aCDu6SNNMICDVpPwFfzw_RgqTSLSvkgq&export=download&confirm=t` |
| Backup (OneDrive) | `https://1drv.ms/u/c/a465a359eb6dceb4/IQBWOrpabVHJQpwbEe-J9YxwAVgbOTrPXqIeepRskqLVb-E?download=1` |

All four copies serve byte-identical bytes; the release's `SHA256SUMS.txt` lists their
size and sha256. `install.sh` keeps the primary in `INSTALL_URL` and the three backups in
`BACKUP_INSTALL_URLS`, and prints all four update lines in its summary. `update.sh` tries
the onair installer first and falls back to the GitHub, Google Drive and OneDrive copies
when onair fails. Update the Drive file in place so its file id and URL stay stable.

## Source archive hosts

`install.sh` downloads `DEFAULT_SOURCE_URL` first:

`https://onair.letsstreamit.com/source`

If that fails, it tries the hosts in `BACKUP_SOURCE_URLS` in order:

| Host | Source archive URL |
| --- | --- |
| GitHub release | `https://github.com/uk-mikey/letsstreamit-panel/releases/download/v1.1.13/letsstreamit-full-backup-2026-12-31-1.1.13.tar.gz` |
| Google Drive | `https://drive.usercontent.google.com/download?id=1jhs_aRMwTs8BwoiGEd4sCkJ49B7p9kUH&export=download&confirm=t` |
| OneDrive | `https://1drv.ms/u/c/a465a359eb6dceb4/IQCwohSsuKjESJhfQWTkTWIgAQp1cW5LZne96HTsd50gbaQ?download=1` |

All four copies must serve the same bytes. OneDrive share links return an HTML page to a
plain `curl`; `fetch_https` fetches `1drv.ms` links with a browser user agent and a
throwaway cookie jar so the download is the real archive. Google Drive files are updated
in place, so their ids and direct links stay stable.

The 1.1.13 archive and installer are also in the OneDrive folder "LetsStreamIt Backup
2026-12-31": `https://onedrive.live.com?cid=A465A359EB6DCEB4&id=A465A359EB6DCEB4!sc206e06e4922467aaf2cb82301bc2268`.

A version string proves nothing about the bytes, so `install.sh` also pins the archive's
`sha256` in `SOURCE_SHA256` (next to `SCRIPT_RELEASE`). Every download — primary host and
backup alike — must match it, or the install stops before anything is unpacked and prints
the digest it expected, the one it got and the file's size. A truncated download, a
provider's HTML error page saved as a `.tar.gz`, or a rebuilt tarball still claiming
`1.1.13` is refused this way. An archive from an older release, accepted only while
`MIRROR_FLOOR=installed`, has no pin and is installed with an explicit warning that its
bytes are unverified. Installing your own build? Pass `SOURCE_SHA256=<its digest>`, or
`SOURCE_SHA256=skip` to turn the check off.

The `install.sh` embedded in the source archive cannot contain its own digest, so that copy uses `SOURCE_SHA256=skip`; use the published installer above when you want the archive hash enforced.

`MIRROR_FLOOR` is the knob for the day a backup falls behind: `installed` (default)
accepts an older archive with one warning naming both versions, provided it is not older
than the panel already on the host; `release` holds backups to the strict floor.

The safety property that remains: an archive older than the panel already on the host is still
refused, so a backup can never downgrade a machine, and the primary host and any `SOURCE_URL`
you name are held to the 1.1.13 floor exactly as before. `MIRROR_FLOOR=release` restores the
strict floor for backups too.

## Release preflight

Before uploading an archive or this installer, run the panel's release gate:

```sh
npm run verify:release
```

It builds the archive with `SOURCE_SHA256=skip` in its embedded copy, runs both
that copy's and this installer's version/checksum guards against the archive,
requires all three local installer copies to pin the same SHA-256,
requires `version.json` to name the release and match
`letsstreamit-installer/version.json`, and downloads
the live onair installer from `INSTALL_URL` to require its
`SOURCE_SHA256` to match that archive too. The verified archive is written to
`.backup-staging/<archive-name>` for upload only after every check passes.

The default run never edits tracked files: a stale pin fails the check and prints
the new digest. Add `--write-pin` to write that digest into all three local
`SOURCE_SHA256` lines and rebuild. When the digest changes, upload the new
`install.sh` to `onair.letsstreamit.com` and the new `letsstreamit-installer/install.sh`
and `version.json` to the GitHub installer repo, then run
`npm run verify:release` again so the live copy is checked before the archive is
written:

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
  and update the SHA-256 in the release's `SHA256SUMS.txt` in the same release.
