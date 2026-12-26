#!/usr/bin/env bash
# The help centre behind a real nginx: the blocks between the help-centre markers of a config, in front
# of a stand-in for omni-core. `bash deploy/tests/help-nginx.sh [config]`; needs nginx and python3.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CONF=${1:-$ROOT/deploy/nginx.server.conf.template}
NGINX=$(command -v nginx || echo /usr/sbin/nginx)
PORT=${HELP_NGINX_PORT:-18431}
export UPSTREAM_PORT=$((PORT + 1))
T=$(mktemp -d)
STUB=
cleanup() {
  if [ -f "$T/nginx.pid" ]; then kill "$(cat "$T/nginx.pid")" || true; fi
  if [ -n "$STUB" ]; then kill "$STUB" || true; fi
  rm -rf "$T"
}
trap cleanup EXIT

block() { sed -n "/# help-centre $1: begin/,/# help-centre $1: end/p" "$CONF"; }
{
  echo "pid $T/nginx.pid; error_log $T/error.log; events {}"
  echo "http {"
  echo "  access_log off; client_body_temp_path $T/body; proxy_temp_path $T/proxy;"
  echo "  fastcgi_temp_path $T/fastcgi; uwsgi_temp_path $T/uwsgi; scgi_temp_path $T/scgi;"
  block http | sed "s#/tmp/omni-help-cache#$T/cache#"
  echo "  server { listen 127.0.0.1:$PORT;"
  block server
  echo "  }"
  echo "}"
} | sed "s#omni-core:3000#127.0.0.1:$UPSTREAM_PORT#g" >"$T/nginx.conf"

python3 -I "$ROOT/deploy/tests/help-upstream.py" &
STUB=$!
"$NGINX" -p "$T" -c "$T/nginx.conf"
python3 -I "$ROOT/deploy/tests/help-nginx.py" "http://127.0.0.1:$PORT" "http://127.0.0.1:$UPSTREAM_PORT"
