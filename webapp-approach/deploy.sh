#!/usr/bin/env bash
# bandAssemble — build and upload to the VPS. Runs on YOUR machine (Git Bash is fine).
#
#   ./deploy.sh web     build the app, copy dist/ to the web root (as the deploy user)
#   ./deploy.sh relay   ship relay.js + ws to the VPS and restart the relay (as admin, asks for sudo)
#   ./deploy.sh all     both
#
# Config via env:  HOST=vps4c8gb  WEB_HOST=deploy@vps4c8gb
# Uses scp, not rsync (rsync is missing in Git Bash and on the VPS).
# First-time server setup is manual: see DEPLOY.md.
set -euo pipefail

HOST="${HOST:-vps4c8gb}"                 # ssh target for admin steps (sudo)
WEB_HOST="${WEB_HOST:-deploy@$HOST}"     # unprivileged user that owns the web root
WEBROOT=/srv/bandassemble/web
RELAY_DIR=/srv/bandassemble/relay
APP_DIR="$(cd "$(dirname "$0")/app" && pwd)"

deploy_web() {
  echo "==> Building the app ($APP_DIR)"
  cd "$APP_DIR"
  npm ci
  npm run build
  echo "==> Uploading dist/ -> $WEB_HOST:$WEBROOT"
  scp -r dist/. "$WEB_HOST:$WEBROOT/"
}

deploy_relay() {
  echo "==> Packing the relay (relay.js + ws, no npm needed on the server)"
  cd "$APP_DIR"
  [ -d node_modules/ws ] || npm ci
  local stage
  stage="$(mktemp -d)"
  mkdir -p "$stage/node_modules"
  cp relay.js "$stage/"
  cp -r node_modules/ws "$stage/node_modules/"
  printf '{ "private": true, "type": "module" }\n' >"$stage/package.json"
  tar -C "$stage" -czf "$stage.tgz" .
  rm -rf "$stage"

  echo "==> Uploading to $HOST and restarting bandassemble-relay (sudo may ask for your password)"
  scp "$stage.tgz" "$HOST:/tmp/bandassemble-relay.tgz"
  rm -f "$stage.tgz"
  ssh -t "$HOST" "set -e
    sudo mkdir -p $RELAY_DIR
    sudo tar -C $RELAY_DIR -xzf /tmp/bandassemble-relay.tgz
    sudo chown -R root:root $RELAY_DIR
    rm -f /tmp/bandassemble-relay.tgz
    sudo systemctl restart bandassemble-relay
    systemctl is-active bandassemble-relay"
}

case "${1:-}" in
  web) deploy_web ;;
  relay) deploy_relay ;;
  all) deploy_relay; deploy_web ;;
  *) echo "usage: $0 web|relay|all" >&2; exit 1 ;;
esac
echo "==> Done."
