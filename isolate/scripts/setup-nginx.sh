#!/bin/sh
# Point this machine's bare-IP entry point (port 80) at the app on the preview
# port, replacing the stock nginx "Welcome to nginx!" page. The app is proxied
# (not redirected to), so a host that publishes only port 80 still serves it.
#
# Idempotent: safe to re-run, and re-running after a sandbox restart restores
# the config. Requires root.
#
#   sudo sh ./scripts/setup-nginx.sh              # app on 3000
#   sudo APP_PORT=8080 sh ./scripts/setup-nginx.sh
set -eu

APP_PORT="${APP_PORT:-3000}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONF_SRC="$ROOT_DIR/deploy/nginx/default.conf"
CONF_DST=/etc/nginx/sites-available/default
CONF_LINK=/etc/nginx/sites-enabled/default

if [ "$(id -u)" != "0" ]; then
  echo "setup-nginx: must run as root (sudo sh ./scripts/setup-nginx.sh)" >&2
  exit 1
fi

if [ ! -f "$CONF_SRC" ]; then
  echo "setup-nginx: missing $CONF_SRC" >&2
  exit 1
fi

case "$APP_PORT" in
  ''|*[!0-9]*)
    echo "setup-nginx: APP_PORT must be a number, got '$APP_PORT'" >&2
    exit 1
    ;;
esac

# Render the port into the template and install it in place of the default site.
sed "s/__APP_PORT__/${APP_PORT}/g" "$CONF_SRC" > "$CONF_DST"
ln -sfn "$CONF_DST" "$CONF_LINK"

# Fail loudly on a broken config rather than reloading into it.
nginx -t

if systemctl is-active --quiet nginx; then
  systemctl reload nginx
else
  systemctl start nginx
fi

echo "setup-nginx: http://<ip>/ now serves the app (proxied to 127.0.0.1:${APP_PORT})"
