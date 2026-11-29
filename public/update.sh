#!/bin/sh
# LetsStreamIt — update entry point
#
#   curl -fsSL https://onair.letsstreamit.com/update.sh | sudo sh
#
# The install script owns the update logic (refresh the source, reinstall
# dependencies, rebuild, restart the panel). This file is only the stable URL
# for it, so the command above does exactly what
#
#   curl -fsSL https://onair.letsstreamit.com/install.sh | sh -s -- update
#
# does — same environment (MANIFEST_URL, SOURCE_URL, …), same exit status.
# LST_UPDATE_SCRIPT selects another installer, the same variable the panel's
# one-click updater sets (src/lib/panel-update.ts).
set -eu

INSTALLER="${LST_UPDATE_SCRIPT:-https://onair.letsstreamit.com/install.sh}"
TMP="$(mktemp "${TMPDIR:-/tmp}/letsstreamit-update.XXXXXX")" || {
  echo "update.sh: cannot create a temporary file" >&2
  exit 1
}
trap 'rm -f "$TMP"' 0 HUP INT TERM

if ! curl -fsSL "$INSTALLER" -o "$TMP"; then
  echo "update.sh: could not download the installer from $INSTALLER" >&2
  exit 1
fi

# Run it from the downloaded file rather than piping: this script may itself
# have been piped into sh, and fetching first means a failed transfer never
# reaches the installer half-written.
sh "$TMP" update
