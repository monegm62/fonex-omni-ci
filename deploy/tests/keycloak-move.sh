#!/usr/bin/env bash
# keycloak-move.sh with real containers: a Keycloak as the first server has it (development mode, every account inside
# the container), rehearsed, moved to PostgreSQL, and back.
# `bash deploy/tests/keycloak-move.sh`; needs docker, jq and curl, and a Linux host that reaches container addresses.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
T=$(mktemp -d)
P=fxmv
export FONEX_DEPLOY_HOME="$T/home"
SITE="$T/site"
FAILS=0
mkdir -p "$FONEX_DEPLOY_HOME"/{state,releases,assets} "$SITE" "$T/bin"
printf 'SITE_DIR="%s"\nPROJECT=%s\nIMAGE_PREFIX=fx\nPUBLIC_URL=https://support.example.com\nREPO_SSH=x\nCI_REPO=x\nBRANCH=x\n' \
  "$SITE" "$P" >"$FONEX_DEPLOY_HOME/deploy.conf"
cp "$ROOT"/deploy/*.sh "$FONEX_DEPLOY_HOME/assets/"
cp "$ROOT/deploy/fonex-deploy.sh" "$FONEX_DEPLOY_HOME/"
chmod +x "$FONEX_DEPLOY_HOME/fonex-deploy.sh"
ln -s "$ROOT" "$FONEX_DEPLOY_HOME/releases/abc"
echo abc >"$FONEX_DEPLOY_HOME/state/current"
for name in SECRET_KEY_BASE OMNI_SECRETS_KEY OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET POSTGRES_PASSWORD \
  KEYCLOAK_ADMIN_PASSWORD; do echo "$name=$(openssl rand -hex 32)"; done >"$SITE/.env"
printf 'POSTGRES_USER=admin\nPOSTGRES_DB=product\nOMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni' >>"$SITE/.env"
good_site() { printf 'services:\n  nginx:\n    ports: !reset []\n' >"$SITE/docker-compose.site.yml"; }
good_site
compose() { "$FONEX_DEPLOY_HOME/fonex-deploy.sh" compose "$@"; }
finish() {
  [ $FAILS = 0 ] || for c in $P-keycloak-1 $P-postgres-1; do echo "--- $c"; docker logs --tail 60 $c 2>&1; done
  docker rm -f -v $P-keycloak-1 $P-postgres-1 $P-kc-rehearsal $P-kc-rehearsal-db >/dev/null 2>&1
  docker volume rm ${P}_postgres_data >/dev/null 2>&1
  docker network rm ${P}_default >/dev/null 2>&1
  docker rmi fonex-keycloak-before-move >/dev/null 2>&1
  rm -rf "$T"
}
trap finish EXIT
check() { if [ "$2" = "$3" ]; then echo "ok   move: $1"; else echo "FAIL move: $1 (wanted $2, got $3)"; FAILS=1; fi; }
stop() { echo "FAIL move: $*"; FAILS=1; exit 1; }
until_ready() { for _ in $(seq 1 60); do "$@" >/dev/null 2>&1 && return 0; sleep 5; done; return 1; }
move() { # move <command>: prints the result, and what the script said when it is not the wanted one
  local wanted=$1
  shift
  PATH="$T/bin:$PATH" bash "$FONEX_DEPLOY_HOME/assets/keycloak-move.sh" "$@" >"$T/out" 2>&1
  local rc=$?
  [ $rc = "$wanted" ] || sed 's/^/     /' "$T/out" >&2
  echo $rc
}

# The old way: only the development file, so no KC_DB and no volume.
printf 'services:\n  keycloak:\n    ports: !reset []\n' >"$T/old.yml"
KEYCLOAK_ADMIN_PASSWORD="" docker compose --progress quiet -p $P -f "$ROOT/dev/docker-compose.yml" -f "$T/old.yml" up -d --no-deps keycloak ||
  stop "the old Keycloak does not start"
compose up -d --no-deps postgres || stop "PostgreSQL does not start"
until_ready docker exec $P-postgres-1 pg_isready -h 127.0.0.1 -U admin -d product || stop "PostgreSQL is not ready"
kc_url() { echo "http://$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $P-keycloak-1):8080/auth/realms/fonex-omni"; }
until_ready curl -fsS -m 5 "$(kc_url)/.well-known/openid-configuration" || stop "the realm does not answer"

# shellcheck source=deploy/lib-db.sh
. "$ROOT/deploy/lib-db.sh"
SITE_DIR=$SITE
env_value KEYCLOAK_ADMIN_PASSWORD | { cat; echo; } | docker exec -i $P-keycloak-1 bash -c "$KC_LOGIN"'
r=fonex-omni
kc create clients -r $r -s clientId=probe -s publicClient=true -s directAccessGrantsEnabled=true
kc create groups -r $r -s name=shop
for n in 1 2 3; do
  kc create users -r $r -s username=p$n@example.com -s email=p$n@example.com -s emailVerified=true -s enabled=true -s firstName=A -s lastName=B
  kc set-password -r $r --username p$n@example.com --new-password Known-pass-$n
done' >"$T/open" 2>&1 || { cat "$T/open"; stop "could not make accounts"; }
sign_in() { curl -s -o /dev/null -w '%{http_code}' -d grant_type=password -d client_id=probe -d "username=p$1@example.com" -d "password=Known-pass-$1" "$(kc_url)/protocol/openid-connect/token"; }
same() { docker inspect -f '{{.Id}} {{.State.StartedAt}}' $P-keycloak-1; }
inside() { if accounts_in_container $P-keycloak-1; then echo inside; else echo postgres; fi; }
check "an account signs in" 200 "$(sign_in 1)"
check "the accounts are inside the container" inside "$(inside)"
BEFORE=$(same)

check "no move without a rehearsal" 1 "$(move 1 move)"
printf 'services:\n  keycloak:\n    command: ["start-dev", "--import-realm"]\n' >"$SITE/docker-compose.site.yml"
check "a site file that keeps the old settings is refused" 1 "$(move 1 rehearse)"
check "it says which" 1 "$(grep -c 'take these settings of keycloak out .*: command' "$T/out")"
good_site
mkdir "$FONEX_DEPLOY_HOME/.kc-move.abcdef" # as after a power cut
check "the rehearsal" 0 "$(move 0 rehearse)"
check "it compares the accounts" 1 "$(grep -c 'accounts before, .* after: the same' "$T/out")"
check "the running one was never restarted" "$BEFORE" "$(same)"
check "nothing of the rehearsal is left" "" "$(docker ps -aq --filter name=$P-kc-rehearsal; docker images -q fonex-keycloak-rehearsal; ls -d "$FONEX_DEPLOY_HOME"/.kc-move.* 2>/dev/null)"
check ".env is as before" 0 "$(grep -c KEYCLOAK_DB "$SITE/.env")"

# The import fails after Keycloak was stopped.
cat >"$T/bin/docker" <<SH
#!/usr/bin/env bash
[[ "\$*" != *"keycloak import"* ]] || exit 1
exec $(command -v docker) "\$@"
SH
chmod +x "$T/bin/docker"
check "a move that fails" 1 "$(move 1 move)"
rm "$T/bin/docker"
until_ready curl -fsS -m 5 "$(kc_url)/.well-known/openid-configuration" || stop "the old Keycloak did not start again"
check "the same container again" "${BEFORE% *}" "$(docker inspect -f '{{.Id}}' $P-keycloak-1)"
check "with its accounts" 200 "$(sign_in 2)"

check "the move" 0 "$(move 0 move)"
sed 's/^/     /' "$T/out"
check "the accounts are in PostgreSQL" postgres "$(inside)"
for n in 1 2 3; do check "account $n signs in with its password" 200 "$(sign_in $n)"; done
check "the last line of .env was not broken" https://support.example.com/auth/realms/fonex-omni "$(env_value OMNI_OIDC_ISSUER)"
check "there is nothing more to move" 1 "$(move 1 move)"

check "back" 0 "$(move 0 back)"
check "the accounts are inside again" inside "$(inside)"
check "and sign in" 200 "$(sign_in 3)"
check "rehearsed again" 0 "$(move 0 rehearse)"
check "moved again" 0 "$(move 0 move)"
check "and an account signs in" 200 "$(sign_in 1)"
exit $FAILS
