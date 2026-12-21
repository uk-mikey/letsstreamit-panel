#!/bin/sh
# LetsStreamIt — update entry point
#
#   curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh -s -- update
#
# The install script owns the update logic (refresh the source, reinstall
# dependencies, rebuild, restart the panel). This file is only a stable entry
# point for it (served at /update.sh by each panel), so running it does exactly
# what the command above does — same environment (MANIFEST_URL, SOURCE_URL, …),
# same exit status. Backup copies of install.sh live on GitHub, Google Drive and
# OneDrive, as listed in install.sh.
# LST_UPDATE_SCRIPT selects another installer, the same variable the panel's
# one-click updater sets (src/lib/panel-update.ts).
set -eu

# Backup copies of install.sh: GitHub raw, Google Drive and OneDrive (see install.sh).
INSTALLER="${LST_UPDATE_SCRIPT:-https://onair.letsstreamit.com/install.sh}"
# This script runs as root: only an https URL with no embedded credentials or
# shell characters is accepted.
case "$INSTALLER" in
  https://*) ;;
  *) echo "update.sh: LST_UPDATE_SCRIPT must be an https:// URL" >&2; exit 1 ;;
esac
case "$INSTALLER" in
  *://*@*) echo "update.sh: LST_UPDATE_SCRIPT must not include credentials" >&2; exit 1 ;;
esac
if [ -n "$(printf '%s' "$INSTALLER" | tr -d 'A-Za-z0-9._~:/?#@&=+,;%-')" ]; then
  echo "update.sh: LST_UPDATE_SCRIPT contains unsafe characters" >&2
  exit 1
fi
umask 077
TMP="$(mktemp "${TMPDIR:-/tmp}/letsstreamit-update.XXXXXX")" || {
  echo "update.sh: cannot create a temporary file" >&2
  exit 1
}
trap 'rm -f "$TMP"' 0 HUP INT TERM

if ! curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -o "$TMP" "$INSTALLER"; then
  echo "update.sh: could not download the installer from $INSTALLER" >&2
  exit 1
fi

# Run it from the downloaded file rather than piping: this script may itself
# have been piped into sh, and fetching first means a failed transfer never
# reaches the installer half-written.
sh "$TMP" update
