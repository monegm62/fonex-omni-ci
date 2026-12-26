#!/usr/bin/env bash
# The compose files, the server realm and the two Keycloak scripts with a real, throwaway Keycloak.
# `bash deploy/tests/keycloak.sh`; needs docker, jq and curl, and a Linux host that reaches container addresses.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DEPLOY="$ROOT/deploy"
T=$(mktemp -d)
export FONEX_DEPLOY_HOME="$T/home"
SITE="$T/site"
FAILS=0
mkdir -p "$FONEX_DEPLOY_HOME" "$SITE"
printf 'SITE_DIR="%s"\nPROJECT=fxkc\n' "$SITE" >"$FONEX_DEPLOY_HOME/deploy.conf"
set_env() { sed -i "/^$1=/d" "$SITE/.env"; echo "$1=$2" >>"$SITE/.env"; }
: >"$SITE/.env"
for name in SECRET_KEY_BASE OMNI_SECRETS_KEY OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET OMNI_AI_CONTEXT_KEY POSTGRES_PASSWORD \
  KEYCLOAK_ADMIN_PASSWORD KEYCLOAK_DB_PASSWORD; do set_env "$name" "$(openssl rand -hex 32)"; done
set_env POSTGRES_USER admin
set_env POSTGRES_DB product
set_env OMNI_OIDC_ISSUER https://support.example.com/auth/realms/fonex-omni
dc() {
  TAG=t IMAGE_PREFIX=fx PUBLIC_URL=https://support.example.com docker compose --progress quiet -p fxkc \
    -f "$ROOT/dev/docker-compose.yml" -f "$DEPLOY/docker-compose.server.yml" --env-file "$SITE/.env" "$@"
}
finish() {
  [ $FAILS = 0 ] || docker logs --tail 60 fxkc-keycloak-1 2>&1
  dc down -v >/dev/null 2>&1
  rm -r "$T"
}
trap finish EXIT
check() { if [ "$2" = "$3" ]; then echo "ok   keycloak: $1"; else echo "FAIL keycloak: $1 (wanted $2, got $3)"; FAILS=1; fi; }
stop() { echo "FAIL keycloak: $*"; FAILS=1; exit 1; }
until_ready() { for _ in $(seq 1 60); do "$@" >/dev/null 2>&1 && return 0; sleep 5; done; return 1; }

dc up -d --no-deps postgres || stop "PostgreSQL does not start"
until_ready docker exec fxkc-postgres-1 pg_isready -h 127.0.0.1 -U admin -d product || stop "PostgreSQL is not ready"
bash "$DEPLOY/db-roles.sh" apply || stop "no database login"
dc up -d --no-deps keycloak || stop "Keycloak does not start"
KC=http://$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' fxkc-keycloak-1):8080/auth/realms/fonex-omni
until_ready curl -fsS -m 5 "$KC/.well-known/openid-configuration" || stop "the realm does not answer"
BEFORE=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' fxkc-keycloak-1)

check "its address is its own, whatever a caller says" https://support.example.com/auth/realms/fonex-omni \
  "$(curl -s -H 'X-Forwarded-Host: stranger.invalid' "$KC/.well-known/openid-configuration" | jq -r .issuer)"
# From here the scripts must reach it without a public name.
set_env OMNI_OIDC_ISSUER "$KC"
# There is no nginx here, which refuses the administrator's realm to everybody (door-nginx.sh): this curl does.
mkdir "$T/bin"
cat >"$T/bin/curl" <<CURL
#!/usr/bin/env bash
if [[ "\$*" = */realms/master* ]]; then printf 403; else exec $(command -v curl) "\$@"; fi
CURL
chmod +x "$T/bin/curl"
harden() { PATH="$T/bin:$PATH" bash "$DEPLOY/keycloak-harden.sh" "$@" >"$T/out" 2>&1; echo $?; }
check "a clean server is closed" 0 "$(harden)"
[ $FAILS = 0 ] || cat "$T/out"

# Now as a server that started with the development realm, long ago.
# shellcheck source=deploy/lib-db.sh
. "$DEPLOY/lib-db.sh"
SITE_DIR=$SITE
env_value KEYCLOAK_ADMIN_PASSWORD | { cat; echo; } | docker exec -i fxkc-keycloak-1 bash -c "$KC_LOGIN"'
r=fonex-omni
kc update realms/$r -s bruteForceProtected=false -s "passwordPolicy=" -s eventsEnabled=false
kc create clients -r $r -s clientId=omni-e2e-dev -s publicClient=true -s directAccessGrantsEnabled=true
kc create clients -r $r -s clientId=probe -s publicClient=true -s directAccessGrantsEnabled=true
for name in admin@demo.local real@example.com; do
  kc create users -r $r -s username=$name -s email=$name -s emailVerified=true -s enabled=true -s firstName=A -s lastName=B
  kc set-password -r $r --username $name --new-password Known-pass-1
done' >"$T/open" 2>&1 || { cat "$T/open"; stop "could not open the realm"; }
set_env KEYCLOAK_ADMIN_PASSWORD "$(openssl rand -hex 32)"
# The status and the error. Since 26.6 a refused person is 400, as is a request that is wrong in itself: the error tells
# them apart (invalid_grant is the person, invalid_client or invalid_request would be a mistake of this test).
sign_in() {
  local body
  body=$(curl -s -w '\n%{http_code}' -d grant_type=password -d client_id=probe -d "username=$1" -d "password=$2" "$KC/protocol/openid-connect/token")
  echo "${body##*$'\n'} $(jq -r '.error // "signed in"' <<<"${body%$'\n'*}")"
}
check "an open one is refused" 1 "$(harden)"
check "the demo account signs in" "200 signed in" "$(sign_in admin@demo.local Known-pass-1)"
check "apply closes it" 0 "$(harden apply)"
[ $FAILS = 0 ] || cat "$T/out"
check "the demo account is gone" "400 invalid_grant" "$(sign_in admin@demo.local Known-pass-1)"
check "a real person still signs in" "200 signed in" "$(sign_in real@example.com Known-pass-1)"
for _ in $(seq 1 16); do sign_in real@example.com wrong >/dev/null; done
check "after many wrong passwords the right one has to wait" "400 invalid_grant" "$(sign_in real@example.com Known-pass-1)"
check "apply again is fine" 0 "$(harden apply)"
bash "$DEPLOY/keycloak-invitations.sh" >"$T/out" 2>&1
check "the invitation script works" 0 $?
[ $FAILS = 0 ] || cat "$T/out"
check "the container is the same, never restarted" "$BEFORE" "$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' fxkc-keycloak-1)"
exit $FAILS
