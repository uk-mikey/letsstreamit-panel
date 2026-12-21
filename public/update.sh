#!/bin/sh
# LetsStreamIt — update entry point
#
#   curl -fsSL https://onair.letsstreamit.com/install.sh | sudo sh -s -- update
#
# The install script owns the update logic (refresh the source, reinstall
# dependencies, rebuild, restart the panel). This file is only a stable entry
# point for it (served at /update.sh by each panel), so running it does exactly
# what the command above does — same environment (MANIFEST_URL, SOURCE_URL, …),
# same exit status.
#
# The onair installer is tried first. When it fails, the GitHub, Google Drive
# and OneDrive copies are tried in that order, using the same URLs as
# BACKUP_INSTALL_URLS in install.sh. OneDrive needs a browser user agent and a
# cookie jar, so download_installer handles that link itself.
# LST_UPDATE_SCRIPT selects another installer, the same variable the panel's
# one-click updater sets (src/lib/panel-update.ts). An explicit LST_UPDATE_SCRIPT
# is used alone; when it fails, update.sh does not fall back to the backups.
set -eu

PRIMARY_INSTALLER="https://onair.letsstreamit.com/install.sh"
BACKUP_INSTALLERS="
https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh
https://drive.usercontent.google.com/download?id=1aCDu6SNNMICDVpPwFfzw_RgqTSLSvkgq&export=download&confirm=t
https://1drv.ms/u/c/a465a359eb6dceb4/IQBWOrpabVHJQpwbEe-J9YxwAVgbOTrPXqIeepRskqLVb-E?download=1
"
ONEDRIVE_UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

INSTALLER="${LST_UPDATE_SCRIPT:-$PRIMARY_INSTALLER}"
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
JAR="$TMP.cookies"
trap 'rm -f "$TMP" "$JAR"' 0 HUP INT TERM

download_installer() {
  DL_URL="$1"
  DL_OUT="$2"
  case "$DL_URL" in
    https://1drv.ms/*|https://onedrive.live.com/*)
      case "$DL_URL" in
        *"?"*) ;;
        *) DL_URL="$DL_URL?download=1" ;;
      esac
      : > "$JAR"
      if curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL \
        -A "$ONEDRIVE_UA" -c "$JAR" -b "$JAR" -o "$DL_OUT" "$DL_URL" </dev/null; then
        return 0
      fi
      return 1
      ;;
  esac
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -o "$DL_OUT" "$DL_URL" </dev/null
}

try_installer() {
  rm -f "$TMP"
  if ! download_installer "$1" "$TMP"; then
    echo "update.sh: could not download the installer from $1" >&2
    return 1
  fi
  # A host can answer HTTP 200 with an HTML error or sign-in page. Do not give
  # that page to sh as a script; treat it as a failed host and try the next one.
  if ! grep -q '^#!/bin/sh' "$TMP" || ! grep -q '^SCRIPT_RELEASE=' "$TMP"; then
    echo "update.sh: $1 did not return install.sh" >&2
    return 1
  fi
  return 0
}

if try_installer "$INSTALLER"; then
  :
elif [ -n "${LST_UPDATE_SCRIPT:-}" ]; then
  echo "update.sh: could not download a valid installer from LST_UPDATE_SCRIPT" >&2
  exit 1
else
  echo "update.sh: onair installer failed — trying backup installers" >&2
  FOUND=0
  for BACKUP_INSTALLER in $BACKUP_INSTALLERS; do
    echo "update.sh: trying $BACKUP_INSTALLER" >&2
    if try_installer "$BACKUP_INSTALLER"; then
      FOUND=1
      break
    fi
  done
  if [ "$FOUND" != "1" ]; then
    echo "update.sh: could not download a valid installer from onair or any backup" >&2
    exit 1
  fi
fi

# Run it from the downloaded file rather than piping: this script may itself
# have been piped into sh, and fetching first means a failed transfer never
# reaches the installer half-written.
sh "$TMP" update
