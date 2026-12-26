#!/usr/bin/env bash
# Builds the web chat image and asks it for the script the way a company's site does: with a real domain name.
# `bash deploy/tests/widget-image.sh`; needs docker and curl.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
IMAGE=widget-image-test-$$
T=$(mktemp -d)
ID=
cleanup() {
  if [ -n "$ID" ]; then docker rm -f "$ID" >/dev/null || true; fi
  docker rmi "$IMAGE" >/dev/null 2>&1 || true
  rm -rf "$T"
}
trap cleanup EXIT

docker build -q -t "$IMAGE" -f "$ROOT/dev/docker/widget.Dockerfile" "$ROOT/widget" >/dev/null
ID=$(docker run -d -p 127.0.0.1::5174 "$IMAGE")
URL="http://$(docker port "$ID" 5174/tcp | head -1)"
ask() { curl -fsS -H 'Host: support.example.com' "$@"; }

ask --retry 20 --retry-delay 1 --retry-all-errors -D "$T/head" -o "$T/plain.js" "$URL/fonex-omni-widget.iife.js"
grep -q FonexOmniWidget "$T/plain.js"
grep -qi '^content-type: .*javascript' "$T/head"
# The name of the file never changes, so a browser may keep it for a short time only.
grep -qi '^cache-control: public, max-age=300' "$T/head"
grep -qi '^etag:' "$T/head"
ask -H 'Accept-Encoding: gzip' -D "$T/head" -o "$T/packed.gz" "$URL/fonex-omni-widget.iife.js"
grep -qi '^content-encoding: gzip' "$T/head"
gzip -dc "$T/packed.gz" | cmp - "$T/plain.js"
ask -o /dev/null "$URL/mobile.html"
test "$(curl -s -o /dev/null -w '%{http_code}' "$URL/nothing-here.js")" = 404
