#!/usr/bin/env bash
# keycloak-update.sh with real containers. First a Keycloak as the first server has it: version 26.0.8, every account inside
# the container. Then one of the same version that is on PostgreSQL already.
# `bash deploy/tests/keycloak-update.sh`; needs docker, jq and curl, and a Linux host that reaches container addresses.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
T=$(mktemp -d)
P=fxmv
OLD=quay.io/keycloak/keycloak:26.0.8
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
  KEYCLOAK_ADMIN_PASSWORD OMNI_AI_CONTEXT_KEY; do echo "$name=$(openssl rand -hex 32)"; done >"$SITE/.env"
echo OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET=dev-only-change-in-production >>"$SITE/.env"
printf 'POSTGRES_USER=admin\nPOSTGRES_DB=product\nOMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni' >>"$SITE/.env"
good_site() { printf 'services:\n  nginx:\n    ports: !reset []\n' >"$SITE/docker-compose.site.yml"; }
good_site
compose() { "$FONEX_DEPLOY_HOME/fonex-deploy.sh" compose "$@"; }
finish() {
  [ $FAILS = 0 ] || for c in $P-keycloak-1 $P-postgres-1; do echo "--- $c"; docker logs --tail 60 $c 2>&1; done
  docker rm -f -v $P-keycloak-1 $P-postgres-1 $P-kc-rehearsal $P-kc-rehearsal-db >/dev/null 2>&1
  docker volume rm ${P}_postgres_data >/dev/null 2>&1
  docker network rm ${P}_default >/dev/null 2>&1
  docker rmi fonex-keycloak-before-update fonex-keycloak-old fonex-keycloak-old:26.0.8 >/dev/null 2>&1
  rm -rf "$T"
}
trap finish EXIT
check() { if [ "$2" = "$3" ]; then echo "ok   keycloak update: $1"; else echo "FAIL keycloak update: $1 (wanted $2, got $3)"; FAILS=1; fi; }
stop() { echo "FAIL keycloak update: $*"; FAILS=1; exit 1; }
until_ready() { for _ in $(seq 1 60); do "$@" >/dev/null 2>&1 && return 0; sleep 5; done; return 1; }
kc() { # kc <wanted result> <command>: prints the result, and what the script said when it is not the wanted one
  local wanted=$1
  shift
  PATH="$T/bin:$PATH" bash "$FONEX_DEPLOY_HOME/assets/keycloak-update.sh" "$@" >"$T/out" 2>&1
  local rc=$?
  [ $rc = "$wanted" ] || sed 's/^/     /' "$T/out" >&2
  echo $rc
}

# The old way: only the development file, so no KC_DB and no volume.
printf 'services:\n  keycloak:\n    ports: !reset []\n' >"$T/old.yml"
KEYCLOAK_IMAGE="$OLD" KEYCLOAK_ADMIN_PASSWORD="" docker compose --progress quiet -p $P -f "$ROOT/dev/docker-compose.yml" -f "$T/old.yml" up -d --no-deps keycloak ||
  stop "the old Keycloak does not start"
compose up -d --no-deps postgres || stop "PostgreSQL does not start"
until_ready docker exec $P-postgres-1 pg_isready -h 127.0.0.1 -U admin -d product || stop "PostgreSQL is not ready"
kc_url() { echo "http://$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $P-keycloak-1):8080/auth/realms/fonex-omni"; }
answers() { until_ready curl -fsS -m 5 "$(kc_url)/.well-known/openid-configuration" || stop "the realm does not answer"; }
answers

# shellcheck source=deploy/lib-db.sh
. "$ROOT/deploy/lib-db.sh"
SITE_DIR=$SITE
in_keycloak() { env_value KEYCLOAK_ADMIN_PASSWORD | { cat; echo; } | docker exec -i $P-keycloak-1 bash -c "$KC_LOGIN
r=fonex-omni
$1" >"$T/in" 2>&1 || { cat "$T/in"; stop "a command inside Keycloak failed"; }; }
PEOPLE='kc create clients -r $r -s clientId=probe -s publicClient=true -s directAccessGrantsEnabled=true
kc create groups -r $r -s name=shop
for n in 1 2 3; do
  kc create users -r $r -s username=p$n@example.com -s email=p$n@example.com -s emailVerified=true -s enabled=true -s firstName=A -s lastName=B
  kc set-password -r $r --username p$n@example.com --new-password Known-pass-$n
done
kc add-roles -r $r --uusername p1@example.com --rolename omni_supervisor'
in_keycloak "$PEOPLE"
token() { # token <what> <form data>...: from the answer of the token endpoint
  local what=$1 args=() d
  shift
  for d in "$@"; do args+=(--data-urlencode "$d"); done
  curl -s "${args[@]}" "$(kc_url)/protocol/openid-connect/token" | jq -r ".$what // .error"
}
sign_in() { # sign_in <person>: ok when the password works
  [[ "$(token access_token grant_type=password client_id=probe "username=p$1@example.com" "password=Known-pass-$1")" != ey* ]] || echo ok
}
# An account as an invitation makes it: omni-core's own login asks the admin API (keycloak_admin_client.rb).
invite() { # invite <person>: the answer
  local t
  t=$(token access_token grant_type=client_credentials client_id=omni-backend client_secret=dev-only-change-in-production)
  curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $t" -H 'Content-Type: application/json' \
    -d "{\"username\":\"p$1@example.com\",\"email\":\"p$1@example.com\",\"emailVerified\":true,\"enabled\":true,\"firstName\":\"I\",\"lastName\":\"N\",\"credentials\":[{\"type\":\"password\",\"value\":\"Known-pass-$1\",\"temporary\":false}]}" \
    "$(kc_url | sed 's#/realms/#/admin/realms/#')/users"
}
same() { docker inspect -f '{{.Id}} {{.State.StartedAt}}' $P-keycloak-1; }
inside() { if accounts_in_container $P-keycloak-1; then echo inside; else echo postgres; fi; }
version() { keycloak_version $P-keycloak-1; }
NEW=$(compose config --format json | jq -r .services.keycloak.image)
NEW=${NEW##*:}
left() { docker ps -aq --filter name=$P-kc-rehearsal; docker images -q fonex-keycloak-rehearsal; ls -d "$FONEX_DEPLOY_HOME"/.kc-move.* 2>/dev/null; }
no_docker_for() { # from now docker fails for a command with these words
  printf '#!/usr/bin/env bash\n[[ "$*" != *"%s"* ]] || exit 1\nexec %s "$@"\n' "$1" "$(command -v docker)" >"$T/bin/docker"
  chmod +x "$T/bin/docker"
}

# --- 1. every account inside the container ------------------------------------------
check "the old version" 26.0.8 "$(version)"
check "a person signs in" ok "$(sign_in 1)"
check "an invitation makes an account" 201 "$(invite 7)"
check "and that person signs in" ok "$(sign_in 7)"
check "the accounts are inside the container" inside "$(inside)"
bash "$FONEX_DEPLOY_HOME/assets/keycloak-harden.sh" >"$T/out" 2>&1
check "the check names the hole of 'forgot password'" 1 "$(grep -c 'FAIL.*CVE-2026-18963' "$T/out")"
BEFORE=$(same)

check "no update without a rehearsal" 1 "$(kc 1 update)"
printf 'services:\n  keycloak:\n    command: ["start-dev", "--import-realm"]\n    image: %s\n' "$OLD" >"$SITE/docker-compose.site.yml"
check "a site file that keeps the old settings is refused" 1 "$(kc 1 rehearse)"
check "it says which" 1 "$(grep -c 'take these settings of keycloak out .*: image, command' "$T/out")"
good_site
mkdir "$FONEX_DEPLOY_HOME/.kc-move.abcdef" # as after a power cut
check "the rehearsal" 0 "$(kc 0 rehearse)"
check "it compares the accounts twice: moved, and new version" 2 "$(grep -c 'accounts before, .* after: the same' "$T/out")"
check "the running one was never restarted" "$BEFORE" "$(same)"
check "nothing of the rehearsal is left" "" "$(left)"
check ".env is as before" 0 "$(grep -c 'KEYCLOAK_DB\|KEYCLOAK_IMAGE' "$SITE/.env")"

no_docker_for "keycloak import" # after Keycloak was stopped
check "an update that fails half way" 1 "$(kc 1 update)"
rm "$T/bin/docker"
answers
check "the same container again" "${BEFORE% *}" "$(docker inspect -f '{{.Id}}' $P-keycloak-1)"
check "with its accounts" ok "$(sign_in 2)"

# The last step fails: the old container is gone already. Its terminal closes, and somebody presses Ctrl-C twice.
last_step_fails() {
  cat >"$T/bin/docker" <<SH
#!/usr/bin/env bash
$(command -v docker) "\$@" || exit
[[ "\$*" != *" up -d --no-build --no-deps keycloak" ]] || [ -e "$T/failed-once" ] || { touch "$T/failed-once"; exit 1; }
SH
  chmod +x "$T/bin/docker"
  rm -f "$T/failed-once" "$T/result"
  local log="$FONEX_DEPLOY_HOME/logs/keycloak-update.log" script
  mkdir -p "${log%/*}"
  : >"$log"
  # shellcheck disable=SC2016 # for the inner shell
  (PATH="$T/bin:$PATH" bash -c 'echo $$ >"$1/pid"; exec bash "$2" update' _ "$T" "$FONEX_DEPLOY_HOME/assets/keycloak-update.sh" 2>&1
    echo $? >"$T/result") | head -n 1 >/dev/null &
  for _ in $(seq 1 600); do ! grep -q 'going back' "$log" && [ ! -e "$T/result" ] || break; sleep 1; done
  script=$(cat "$T/pid")
  kill -HUP "$script" 2>/dev/null
  kill -INT "$script" 2>/dev/null
  sleep 1
  kill -INT "$script" 2>/dev/null
  wait
  rm "$T/bin/docker"
  tail -4 "$log" | sed 's/^/     /'
  answers
}
last_step_fails
check "the last step fails: said so" 1 "$(cat "$T/result")"
check "it went back by itself, without a terminal" "26.0.8 inside ok" "$(version) $(inside) $(sign_in 7)"
check "nothing is left of it" "" "$(left)"
check "rehearsed again" 0 "$(kc 0 rehearse)" # it is another container now

sed -i 's#^PUBLIC_URL=.*#PUBLIC_URL=https://other.example.com#' "$FONEX_DEPLOY_HOME/deploy.conf"
check "another address than the one of the tokens is refused" 1 "$(kc 1 update)"
sed -i 's#^PUBLIC_URL=.*#PUBLIC_URL=https://support.example.com#' "$FONEX_DEPLOY_HOME/deploy.conf"

check "the update" 0 "$(kc 0 update)"
sed 's/^/     /' "$T/out"
check "the new version" "$NEW" "$(version)"
check "the accounts are in PostgreSQL" postgres "$(inside)"
for n in 1 2 3 7; do check "person $n signs in with the same password" ok "$(sign_in $n)"; done
check "invitations still work" 201 "$(invite 8)"
check "a role is still there" 1 "$(token access_token grant_type=password client_id=probe username=p1@example.com password=Known-pass-1 | cut -d. -f2 | tr '_-' '/+' | base64 -d 2>/dev/null | grep -c omni_supervisor)"
check "the last line of .env was not broken" https://support.example.com/auth/realms/fonex-omni "$(env_value OMNI_OIDC_ISSUER)"
check "there is nothing more to do" 0 "$(kc 0 rehearse)"
check "it says so" 1 "$(grep -c 'up to date' "$T/out")"
page=$(curl -s "$(kc_url)/protocol/openid-connect/auth?client_id=omni-web&response_type=code&scope=openid&redirect_uri=http%3A%2F%2Flocalhost%3A8088%2Fapp%2Fauth%2Fcallback&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256")
check "our sign-in page" 2 "$(grep -c 'kc-form-login\|fonex-login.css' <<<"$page")"

check "back" 0 "$(kc 0 back)"
check "the old version again" 26.0.8 "$(version)"
check "the accounts are inside again" inside "$(inside)"
check "and sign in" ok "$(sign_in 7)"
check "what was made since the update is kept" 1 "$(find "$FONEX_DEPLOY_HOME/keycloak-before-update" -name 'written-since-*.dump' -size +0 | wc -l)"

# --- 2. on PostgreSQL already -----------------------------------------------------------
docker rm -f -v $P-keycloak-1 >/dev/null
rm "$FONEX_DEPLOY_HOME/state/keycloak-way-back"
docker exec $P-postgres-1 psql -q -U admin -d postgres -c 'DROP DATABASE keycloak WITH (FORCE)' -c 'CREATE DATABASE keycloak' >/dev/null
bash "$FONEX_DEPLOY_HOME/assets/db-roles.sh" apply >/dev/null || stop "no login for Keycloak"
KEYCLOAK_IMAGE=$OLD compose up -d --no-deps keycloak || stop "the old version does not start on PostgreSQL"
answers
in_keycloak "$PEOPLE"
bash "$FONEX_DEPLOY_HOME/assets/keycloak-invitations.sh" >"$T/out" 2>&1 # its last question goes to a public name that is not here
refresh=$(token refresh_token grant_type=password client_id=probe username=p3@example.com password=Known-pass-3)
check "2: the old version, on PostgreSQL" "26.0.8 postgres" "$(version) $(inside)"
if compose up -d --no-deps keycloak >"$T/out" 2>&1; then echo "FAIL keycloak update: 2: compose may not change the version"; FAILS=1; else echo "ok   keycloak update: 2: compose may not change the version"; fi
check "2: the rehearsal" 0 "$(kc 0 rehearse)"
check "2: the database is still the old one" 26.0.8 "$(docker exec $P-postgres-1 psql -qAtX -U admin -d keycloak -c 'SELECT version FROM keycloak.migration_model ORDER BY update_time DESC LIMIT 1')"

cat >"$T/bin/docker" <<SH
#!/usr/bin/env bash
[ "\$1 \$2" != "stop $P-kc-rehearsal" ] || exit 1 # after the new version has changed the database
exec $(command -v docker) "\$@"
SH
chmod +x "$T/bin/docker"
check "2: an update that fails after the database changed" 1 "$(kc 1 update)"
rm "$T/bin/docker"
answers
check "2: the old version with its database" "26.0.8 ok" "$(version) $(sign_in 1)"

last_step_fails
check "2: the last step fails: said so" 1 "$(cat "$T/result")"
check "2: it went back by itself, with its database" "26.0.8 postgres ok" "$(version) $(inside) $(sign_in 1)"
check "2: rehearsed again" 0 "$(kc 0 rehearse)"
check "2: the update" 0 "$(kc 0 update)"
sed 's/^/     /' "$T/out"
check "2: the new version" "$NEW" "$(version)"
check "2: a person signs in" ok "$(sign_in 2)"
fresh=$(token refresh_token grant_type=refresh_token client_id=probe "refresh_token=$refresh")
check "2: who was signed in still is" ey "${fresh:0:2}"
check "2: back" 0 "$(kc 0 back)"
check "2: the old version again" "26.0.8 ok" "$(version) $(sign_in 3)"
check "2: compose keeps it now" 1 "$(grep -c '^KEYCLOAK_IMAGE=fonex-keycloak-old:26.0.8$' "$SITE/.env")"
check "2: rehearsed and updated again" "0 0" "$(kc 0 rehearse) $(kc 0 update)"
check "2: the pin is gone" "$NEW 0" "$(version) $(grep -c '^KEYCLOAK_IMAGE=' "$SITE/.env")"
check "nothing is left" "" "$(left)"
exit $FAILS
