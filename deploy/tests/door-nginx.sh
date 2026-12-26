#!/usr/bin/env bash
# The whole server template in a real nginx, in front of a stand-in for every service.
# `bash deploy/tests/door-nginx.sh`; needs nginx, python3, openssl and curl.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
NGINX=$(command -v nginx || echo /usr/sbin/nginx)
PORT=${DOOR_NGINX_PORT:-18441}
export UPSTREAM_PORT=$((PORT + 1))
T=$(mktemp -d)
STUB=
FAILS=0
cleanup() {
  if [ -f "$T/nginx.pid" ]; then kill "$(cat "$T/nginx.pid")" || true; fi
  if [ -n "$STUB" ]; then kill "$STUB" || true; fi
  rm -rf "$T"
}
trap cleanup EXIT
check() { # check <name> <wanted> <found>
  if [ "$2" = "$3" ]; then echo "ok   door nginx: $1"; else echo "FAIL door nginx: $1 (wanted $2, got $3)"; FAILS=1; fi
}

openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/key.pem" -out "$T/cert.pem" -days 2 -subj /CN=shop.example.com 2>/dev/null
# `http2 on` needs nginx 1.25, which a CI machine may not have.
sed -e "s#__DOMAIN__#shop.example.com hooks.example.com#g; s#__TLS_CERT__#$T/cert.pem#; s#__TLS_KEY__#$T/key.pem#" \
  -e "s#listen 443 ssl#listen 127.0.0.1:$PORT ssl#; s#listen 80;#listen 127.0.0.1:$((PORT + 2));#; /http2 on;/d" \
  -e "s#/tmp/omni-help-cache#$T/cache#" \
  -e "s#http://\(omni-core:3000\|omni-ai:8001\|keycloak:8080\|omni-web:5173\|omni-flows:8002\|omni-voice:8003\|widget:5174\)#http://127.0.0.1:$UPSTREAM_PORT#" \
  -e "s#^worker_processes auto;#worker_processes 1; pid $T/nginx.pid; error_log $T/error.log;#" \
  -e "s#^http {#http { access_log off; client_body_temp_path $T/body; proxy_temp_path $T/proxy; fastcgi_temp_path $T/fastcgi; uwsgi_temp_path $T/uwsgi; scgi_temp_path $T/scgi;#" \
  "$ROOT/deploy/nginx.server.conf.template" >"$T/nginx.conf"

python3 -I "$ROOT/deploy/tests/help-upstream.py" &
STUB=$!
"$NGINX" -p "$T" -c "$T/nginx.conf" || { echo "FAIL door nginx: the template is not valid"; exit 1; }

SITE="https://shop.example.com:$PORT"
ask() { curl -sk -m 20 --retry 5 --retry-connrefused --resolve "shop.example.com:$PORT:127.0.0.1" -o "$T/answer" -w '%{http_code}' "$@"; }
for _ in $(seq 1 50); do curl -s "http://127.0.0.1:$UPSTREAM_PORT/seen-by-upstream" >/dev/null && break; sleep 0.1; done

head -c 3000000 /dev/zero >"$T/photo"
head -c 12000000 /dev/zero >"$T/large"
API=$SITE/api/omni/v1
check "a photo of 3 MB in web chat" 200 "$(ask --data-binary "@$T/photo" "$API/widget/token/messages")"
check "a photo of 3 MB from an agent" 200 "$(ask --data-binary "@$T/photo" "$API/inbox/conversations/7/messages")"
check "a knowledge file of 12 MB" 200 "$(ask --data-binary "@$T/large" "$SITE/ai/v1/knowledge-bases")"
check "a ticket picture of 12 MB is too large" 413 "$(ask --data-binary "@$T/large" "$API/tickets/uploads")"
check "3 MB to any other address is too large" 413 "$(ask --data-binary "@$T/photo" "$API/webhooks/meta/comments")"

check "the right name" 200 "$(ask "$SITE/auth/realms/fonex-omni/account")"
check "the second name, for Meta" 200 "$(ask -H 'Host: hooks.example.com' "$SITE/webhooks/whatsapp")"
check "http goes to the first name" "https://shop.example.com/app/" \
  "$(curl -s -o /dev/null -w '%{redirect_url}' -H 'Host: other.example.com' "http://127.0.0.1:$((PORT + 2))/app/")"
check "another name gets no answer" 000 "$(ask -H 'Host: other.example.com' "$SITE/auth/realms/fonex-omni/account")"
check "a path with a semicolon" 404 "$(ask "$SITE/auth/realms;x/master/account")"
check "the administrator's pages" 403 "$(ask "$SITE/auth/admin/")"
check "the administrator's realm" 403 "$(ask "$SITE/auth/realms/master")"

codes=$(for _ in $(seq 1 260); do echo "url = \"$SITE/auth/realms/fonex-omni/login-actions/authenticate\""; echo "output = /dev/null"; done |
  curl -sk --resolve "shop.example.com:$PORT:127.0.0.1" -d 'password=x' -w '%{http_code}\n' -K - | sort | uniq -c | awk '{print $2}' | tr '\n' ' ')
check "many passwords from one address are held back" "200 429 " "$codes"
check "the sign-in page itself is not" 200 "$(ask "$SITE/auth/realms/fonex-omni/login-actions/authenticate")"
exit $FAILS
