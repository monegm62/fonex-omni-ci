#!/usr/bin/env bash
# Tests of the server scripts. `bash deploy/tests/run.sh` needs bash, openssl and jq.
# With OPS_TEST_DISPOSABLE_PG=1 and PGHOST/PGUSER/PGPASSWORD of a THROWAWAY PostgreSQL superuser it also
# tests the database logins, the backup and the restore: restore replaces every database of that server.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DEPLOY="$ROOT/deploy"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
FAILS=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAILS=$((FAILS + 1)); }
# expect writes its own log: a following check can still read $T/out, which refuse fills.
expect() { local name=$1; shift; if "$@" >"$T/log" 2>&1; then ok "$name"; else bad "$name"; sed 's/^/     /' "$T/log"; fi; }
refuse() { local name=$1; shift; if "$@" >"$T/out" 2>&1; then bad "$name"; else ok "$name"; fi; }
has() { grep -qF -- "$2" "$1"; }
hasnt() { ! grep -qF -- "$2" "$1"; }

new_home() { # a deployment home with its settings in $T/<name>
  export FONEX_DEPLOY_HOME="$T/$1/home"
  SITE="$T/$1/site"
  mkdir -p "$FONEX_DEPLOY_HOME/state" "$FONEX_DEPLOY_HOME/releases" "$SITE"
  printf 'SITE_DIR="%s"\nPROJECT=fx\nIMAGE_PREFIX=fx\nPUBLIC_URL=%s\nREPO_SSH=x\nCI_REPO=x\nBRANCH=x\n' \
    "$SITE" "${2:-http://test.invalid}" >"$FONEX_DEPLOY_HOME/deploy.conf"
}

# --- syntax -----------------------------------------------------------------
for f in "$DEPLOY"/*.sh "$DEPLOY"/tests/*.sh; do expect "syntax ${f##*/}" bash -n "$f"; done
expect "image: omni-core starts after a power cut" grep -q "rm -f tmp/pids/server.pid" "$DEPLOY/../dev/docker/omni-core.Dockerfile"
if command -v shellcheck >/dev/null; then
  expect "shellcheck" shellcheck -x -S warning "$DEPLOY"/*.sh
else
  echo "skip shellcheck (not installed)"
fi

# --- a fake docker, curl ----------------------------------------------------
mkdir -p "$T/bin" "$T/fake"
cat >"$T/bin/docker" <<'SH'
#!/usr/bin/env bash
F=$FAKE
case "$1" in
  ps) cat "$F/ps" 2>/dev/null ;;
  inspect)
    case "${*: -1}" in
      *omni-code*) cat "$F/code" 2>/dev/null || exit 1 ;;
      *keycloak*) cat "$F/keycloak" 2>/dev/null || exit 1 ;;
      *) cat "$F/core-env" 2>/dev/null || exit 1 ;;
    esac ;;
  port) cat "$F/port-$2" 2>/dev/null ;;
  compose)
    [[ "$*" != *"config --services" ]] || { printf '%s\n' postgres redis keycloak nginx omni-core omni-worker; exit; }
    env | grep -E '_DB_(USER|PASSWORD)=' | sort ;;
  exec)
    if [ "${*: -1}" = dist/code/check.js ]; then cat "$F/code-check"; ! grep -q "does not" "$F/code-check"; exit; fi
    if [[ "$*" = *version.txt* ]]; then echo "Keycloak - Version $(cat "$F/kc-version" 2>/dev/null || echo 26.8.4)"; exit; fi
    if [[ "$*" = *"nginx -v"* ]]; then echo "nginx version: nginx/$(cat "$F/nginx-version" 2>/dev/null || echo 1.30.9)"; exit; fi
    if [[ "$*" = *" df "* ]]; then cat "$F/database-disk" 2>/dev/null; exit; fi
    if [[ "$*" = *public.messages* ]]; then cat "$F/messages" 2>/dev/null; exit; fi
    if [[ "$*" = *"SHOW max_connections"* ]]; then echo "${MAX_CONNECTIONS:-300}"; exit; fi
    if [ "$2" = -i ]; then # the Keycloak scripts: the password, then the commands after the login part
      read -r password
      echo "$password" >>"$F/kc-passwords"
      commands=$(sed '1,/cannot sign in/d' <<<"$6")
      shift 7
      if [[ "$commands" = *test_client* ]]; then cat "$F/kc-state"; else echo "$commands | $*" >>"$F/kc-changes"; fi
      exit
    fi
    [ "$3" != nginx ] || { echo "$*" >>"$F/nginx-calls"; exit; }
    shift
    while [ "$1" != redis-cli ]; do shift; done
    shift 3 # redis-cli -n <db>
    case "$1" in
      ping) cat "$F/ping" ;;
      scard) echo 1 ;;
      smembers) cat "$F/queues" 2>/dev/null ;;
      lindex) cat "$F/job-${2//:/_}" 2>/dev/null ;;
    esac ;;
esac
SH
cat >"$T/bin/curl" <<'SH'
#!/usr/bin/env bash
cat >/dev/null
for a in "$@"; do case "$a" in '{'*) echo "$a" >>"$FAKE/sent" ;; esac; done
case "$*" in
  *http_code*/token*) cat "$FAKE/kc-dev-secret" 2>/dev/null || echo 401 ;;
  *http_code*/realms/master*) cat "$FAKE/kc-master" 2>/dev/null || echo 403 ;;
  *http_code*) cat "$FAKE/kc-answer" 2>/dev/null || echo 200 ;;
esac
[[ "$*" != *"test.invalid$(cat "$FAKE/silent" 2>/dev/null || echo :nothing)"* ]] || exit 22
[[ "$*" != *"${LISTENS_TO:-nothing}: "* ]] || echo '{"issuer":"https://stranger.invalid/auth/realms/fonex-omni"}'
exit "$(cat "$FAKE/curl-rc" 2>/dev/null || echo 0)"
SH
chmod +x "$T/bin/docker" "$T/bin/curl"
export FAKE="$T/fake"

# --- production check --------------------------------------------------------
new_home check
good_env() {
  cat >"$SITE/.env" <<'E'
SECRET_KEY_BASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
OMNI_SECRETS_KEY=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
OMNI_SERVICE_TOKEN_SECRET=cccccccccccccccccccccccccccccccc
OMNI_FLOWS_SERVICE_TOKEN_SECRET=dddddddddddddddddddddddddddddddd
OMNI_AI_CONTEXT_KEY=YWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWE=
POSTGRES_PASSWORD=eeeeeeeeeeeeeeeeeeeeeeee
OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni
KEYCLOAK_ADMIN_PASSWORD=99999999999999999999999999999999
KEYCLOAK_DB_PASSWORD=88888888888888888888888888888888
E
}
pcheck() { PATH="$T/bin:$PATH" bash "$DEPLOY/production-check.sh"; }
good_env
grep -E '^(SECRET_KEY_BASE|OMNI_SECRETS_KEY)=' "$SITE/.env" >"$FAKE/core-env"
expect "check: ready with the running keys" pcheck
sed -i 's/^OMNI_SECRETS_KEY=.*/OMNI_SECRETS_KEY=ffffffffffffffffffffffffffffffff/' "$SITE/.env"
refuse "check: refuses a changed key" pcheck
expect "check: names it" has "$T/out" "FAIL OMNI_SECRETS_KEY in .env is not the value"
expect "check: prints no value" hasnt "$T/out" ffffffff
good_env
echo "OMNI_SECRETS_KEY=dev_only_secrets_key_change_me" >"$FAKE/core-env"
refuse "check: a server on the development key stops" pcheck
expect "check: says why" has "$T/out" "development key"
mv "$FAKE/core-env" "$FAKE/core-env.off"
expect "check: a new server is ready" pcheck
sed -i 's#^OMNI_OIDC_ISSUER=.*#OMNI_OIDC_ISSUER=http://localhost:8088/auth#' "$SITE/.env"
refuse "check: refuses a localhost issuer" pcheck
good_env
sed -i '/^SECRET_KEY_BASE=/d' "$SITE/.env"
refuse "check: refuses a missing secret" pcheck
good_env
sed -i '/^OMNI_AI_CONTEXT_KEY=/d' "$SITE/.env"
refuse "check: refuses a server without the key that signs the customer for AI tools" pcheck
good_env
sed -i 's/^OMNI_AI_CONTEXT_KEY=.*/OMNI_AI_CONTEXT_KEY=short/' "$SITE/.env"
refuse "check: refuses a signing key that is none" pcheck
expect "check: says how to make it" has "$T/out" "openssl rand -base64 32"

good_env
sed -i 's/^KEYCLOAK_ADMIN_PASSWORD=.*/KEYCLOAK_ADMIN_PASSWORD=admin_dev_only/' "$SITE/.env"
refuse "check: refuses the development password of Keycloak" pcheck
good_env

# --- code in flows -------------------------------------------------------------
echo OMNI_FLOWS_SANDBOX=local >>"$SITE/.env"
refuse "code: refuses a server without a sandbox around it" pcheck
expect "code: says what it may be" has "$T/out" "must be off or container"
good_env
echo OMNI_FLOWS_SANDBOX=container >>"$SITE/.env"
refuse "code: refuses a switch without its container" pcheck
expect "code: says what is missing" has "$T/out" "COMPOSE_PROFILES=code"
echo "the code sandbox works (container)" >"$FAKE/code-check"
code_container() { echo "true $1 true false [ALL] [no-new-privileges:true] $2" >"$FAKE/code"; }
code_container none "CAP_KILL CAP_SETGID CAP_SETUID "
expect "code: ready in its own container" pcheck
code_container none "SETUID SETGID KILL "
expect "code: ready, as an older Docker names the rights" pcheck
code_container bridge "CAP_KILL CAP_SETGID CAP_SETUID "
refuse "code: refuses a network" pcheck
code_container none "CAP_KILL CAP_SETGID CAP_SETUID CAP_SYS_ADMIN "
refuse "code: refuses more rights" pcheck
code_container none "CAP_KILL CAP_SETGID CAP_SETUID "
echo "the sandbox does not run code (off)" >"$FAKE/code-check"
refuse "code: refuses one that does not answer" pcheck
expect "code: says why" has "$T/out" "does not run code (off)"
rm "$FAKE/code" "$FAKE/code-check"
good_env
sed -i 's/^OMNI_FLOWS_SERVICE_TOKEN_SECRET=.*/OMNI_FLOWS_SERVICE_TOKEN_SECRET=dddddddddddddddd/' "$SITE/.env"
refuse "check: refuses a short service secret" pcheck
good_env
echo OMNI_MESSAGE_WORKERS=6 >>"$SITE/.env"
MAX_CONNECTIONS=100 pcheck >"$T/out" 2>&1
expect "check: too few database connections are told" has "$T/out" "takes 100 connections and the services may ask for 202"
pcheck >"$T/out" 2>&1
expect "check: enough are not" hasnt "$T/out" "connections"
good_env

# --- the sign-in of a running server --------------------------------------------
echo "5432/tcp -> 0.0.0.0:5432" >"$FAKE/port-fx-postgres-1"
echo "6379/tcp -> 127.0.0.1:6379" >"$FAKE/port-fx-redis-1"
refuse "check: refuses a published database" pcheck
expect "check: names it" has "$T/out" "FAIL postgres is published to the network"
expect "check: this computer alone is not the network" hasnt "$T/out" "redis is published"
rm "$FAKE/port-fx-postgres-1"

kc_state() { # kc_state <login> <realm settings> <test client> <people>
  echo "{\"login\":\"$1\",\"realm\":{\"realm\":\"fonex-omni\"$2},\"test_client\":[${3:-}],\"demo\":[${4:-}]}" >"$FAKE/kc-state"
}
CLOSED=',"bruteForceProtected":true,"permanentLockout":false,"passwordPolicy":"length(12)","eventsEnabled":true'
echo "KC_DB=postgres" >"$FAKE/keycloak"
kc_state env "$CLOSED"
expect "sign-in: a closed one is ready" pcheck
if LISTENS_TO=X-Forwarded-Host pcheck >"$T/out" 2>&1; then bad "sign-in: refuses a chosen address"; else ok "sign-in: refuses a chosen address"; fi
expect "sign-in: names the header" has "$T/out" "with the header X-Forwarded-Host"
pcheck >"$T/out" 2>&1
expect "sign-in: accounts in PostgreSQL need no warning" hasnt "$T/out" WARN
echo "KC_DB=dev-file" >"$FAKE/keycloak"
pcheck >"$T/out" 2>&1
expect "sign-in: accounts inside the container are told" has "$T/out" WARN
echo 200 >"$FAKE/kc-dev-secret"
refuse "sign-in: refuses the public secret of omni-backend" pcheck
expect "sign-in: says what to run" has "$T/out" "keycloak-invitations.sh"
echo 000 >"$FAKE/kc-dev-secret"
refuse "sign-in: no answer about the secret is not a good answer" pcheck
rm "$FAKE/kc-dev-secret"
echo 000 >"$FAKE/kc-answer"
refuse "sign-in: an address that does not answer is not ready" pcheck
expect "sign-in: says so" has "$T/out" "does not answer"
rm "$FAKE/kc-answer"
echo 200 >"$FAKE/kc-master"
refuse "sign-in: refuses open pages of the administrator" pcheck
expect "sign-in: names them" has "$T/out" "/auth/realms/master"
rm "$FAKE/kc-master"
sed -i 's/^KEYCLOAK_ADMIN_PASSWORD=.*/KEYCLOAK_ADMIN_PASSWORD=short-but-works/' "$SITE/.env"
refuse "sign-in: refuses a short password that Keycloak accepts" pcheck
expect "sign-in: in both scripts" test "$(grep -c '16 characters' "$T/out")" = 2
good_env
printf 'KC_DB=postgres\nKC_DB_URL_DATABASE=product\n' >"$FAKE/keycloak"
echo POSTGRES_DB=product >>"$SITE/.env"
pcheck >"$T/out" 2>&1
expect "sign-in: accounts beside the product's data are told" has "$T/out" "WARN Keycloak shares"
printf 'KC_DB=postgres\nKC_DB_URL=jdbc:postgresql://postgres:5432/product?x=1\n' >"$FAKE/keycloak"
pcheck >"$T/out" 2>&1
expect "sign-in: also by a whole address" has "$T/out" "WARN Keycloak shares"
printf 'KC_DB=postgres\nKC_DB_URL_DATABASE=keycloak\n' >"$FAKE/keycloak"
pcheck >"$T/out" 2>&1
expect "sign-in: with its own database nothing is told" hasnt "$T/out" WARN
good_env

harden() { PATH="$T/bin:$PATH" bash "$DEPLOY/keycloak-harden.sh" "$@"; }
kc_state old '' '{"id":"client-1"}' \
  '{"id":"user-1","username":"admin@demo.local","email":"admin@demo.local"},{"id":"user-2","username":"x@demo.local.example.com","email":"x@demo.local.example.com"}'
refuse "sign-in: an open one is refused" pcheck
for text in "administrator still has" "nobody stops wrong passwords" "any password is accepted" "events are not kept" \
  "omni-e2e-dev exists" "admin@demo.local exists"; do
  expect "sign-in: tells '$text'" has "$T/out" "$text"
done
expect "sign-in: a real person is not a demo account" hasnt "$T/out" "x@demo.local.example.com"
expect "sign-in: looking changes nothing" test ! -e "$FAKE/kc-changes"
harden apply >"$T/out" 2>&1
for text in 'reset-password' 'bruteForceProtected=true -s permanentLockout=false' 'passwordPolicy=' 'eventsEnabled=true' \
  '"clients/$2" -r "$1" | fonex-omni client-1' '"users/$2" -r "$1" | fonex-omni user-1'; do
  expect "sign-in: apply sends $text" has "$FAKE/kc-changes" "$text"
done
expect "sign-in: apply leaves real people" hasnt "$FAKE/kc-changes" user-2
expect "sign-in: the password is on no command line" hasnt "$FAKE/kc-changes" 99999999
rm "$FAKE/kc-changes"
kc_state env "$CLOSED"
expect "sign-in: apply again is fine" harden apply
expect "sign-in: and changes nothing, also not a stricter rule" test ! -e "$FAKE/kc-changes"
rm -f "$FAKE/kc-changes"
kc_state env "$CLOSED,\"resetPasswordAllowed\":true"
harden >"$T/out" 2>&1
expect "forgot password: on, with a repaired version" has "$T/out" "ok   Keycloak: sign-in is closed"
for version in 26.0.8 26.4.14 26.5.7 26.6.5 26.7.1; do
  echo $version >"$FAKE/kc-version"
  refuse "forgot password: $version gives accounts away" harden
  expect "forgot password: $version, and the check says why" has "$T/out" "CVE-2026-18963"
done
for version in 26.4.15 26.6.6 26.7.2 26.10.0 27.0.0; do
  echo $version >"$FAKE/kc-version"
  expect "forgot password: $version is repaired" harden
done
echo 26.0.8 >"$FAKE/kc-version"
refuse "forgot password: cannot be switched on there" harden forgot-password on
harden apply >/dev/null 2>&1
expect "forgot password: apply switches it off" has "$FAKE/kc-changes" "resetPasswordAllowed=false"
kc_state env "$CLOSED,\"resetPasswordAllowed\":false"
expect "forgot password: off is accepted for a while" harden
harden >"$T/out" 2>&1
expect "forgot password: and the old version is told" has "$T/out" "WARN Keycloak: version 26.0.8"
rm "$FAKE/kc-version" "$FAKE/kc-changes"
expect "forgot password: on again after the update" harden forgot-password on
expect "forgot password: is sent" has "$FAKE/kc-changes" "resetPasswordAllowed=true"
echo 1.27.5 >"$FAKE/nginx-version"
kc_state env "$CLOSED"
refuse "check: an old nginx" pcheck
expect "check: says so" has "$T/out" "nginx 1.27.5 has holes"
rm "$FAKE/nginx-version"
rm "$FAKE/keycloak"
realm="$DEPLOY/keycloak/realm-fonex-omni.json"
expect "server realm: no people, no test client, no secret" jq -e '(has("users") | not) and ([.clients[].clientId] == ["omni-web"]) and ([.. | objects | select(has("secret"))] == [])' "$realm"
expect "server realm: closed from the start" jq -e '.bruteForceProtected and (.permanentLockout | not) and (.passwordPolicy | test("length")) and .eventsEnabled' "$realm"
expect "server realm: no address of a developer" hasnt "$realm" localhost
expect "server realm: else as in development" diff \
    <(jq -S 'del(.users, .clients) | del(.. | nulls)' "$ROOT/dev/keycloak/realm-fonex-omni.json") \
    <(jq -S 'del(.clients, .bruteForceProtected, .permanentLockout, .failureFactor, .waitIncrementSeconds, .minimumQuickLoginWaitSeconds, .maxFailureWaitSeconds, .maxDeltaTimeSeconds, .passwordPolicy, .eventsEnabled, .eventsExpiration)' "$realm")

# --- the accounts of Keycloak before and after the move -----------------------------
eval "$(sed -n '/^accounts()/,/^}/p; /^people()/p; /^same_accounts()/,/^}/p' "$DEPLOY/keycloak-update.sh")"
log() { echo "$*"; }
realm_file() { # realm_file <people> [key]
  echo "{\"users\":[$1],\"clients\":[{\"clientId\":\"c\",\"redirectUris\":[\"b\",\"a\"]}],\"components\":{\"org.keycloak.keys.KeyProvider\":[{\"id\":\"${2:-k}\"}]}}"
}
one='{"id":"1","username":"a","credentials":[{"secretData":"x"}],"realmRoles":["r","s"]}' two='{"id":"2","username":"b"}'
realm_file "$one,$two" >"$T/before.json"
realm_file "$two,${one/'"r","s"'/'"s","r"'}" >"$T/after.json"
expect "move: the same accounts in another order" same_accounts "$T/before.json" "$T/after.json"
same_accounts "$T/before.json" "$T/after.json" >"$T/out"
expect "move: counts them" has "$T/out" "2 accounts before, 2 after"
realm_file "$two,${one/x/y}" >"$T/after.json"
refuse "move: another password is seen" same_accounts "$T/before.json" "$T/after.json"
expect "move: no password is shown" hasnt "$T/out" secretData
realm_file "$one" >"$T/after.json"
refuse "move: a missing account is seen" same_accounts "$T/before.json" "$T/after.json"
expect "move: with the numbers" has "$T/out" "2 before, 1 after"
realm_file "$one,$two" other >"$T/after.json"
refuse "move: another signing key is seen" same_accounts "$T/before.json" "$T/after.json"
realm_file "" >"$T/after.json"
refuse "move: an empty Keycloak is no success" same_accounts "$T/after.json" "$T/after.json"
unset -f accounts people same_accounts log

# --- the size of the server -----------------------------------------------------
new_home size
printf 'POSTGRES_USER=admin\nOMNI_WEB_WORKERS=9\nKEEP=me\n' >"$SITE/.env"
size() { CORES=$1 RAM_MB=$2 bash "$DEPLOY/size-server.sh" >"$T/out" 2>&1; }
number() { sed -n "s/^$1=//p" "$T/out"; }
size 24 23985
expect "size: 24 cores and 24 GB" [ "$(number OMNI_WEB_WORKERS) $(number OMNI_MESSAGE_WORKERS) $(number OMNI_AI_JOB_WORKERS) $(number OMNI_BACKGROUND_WORKERS)" = "6 6 1 2" ]
expect "size: a quarter of the memory for the database" has "$T/out" "shared_buffers=5996MB"
expect "size: showing changes nothing" has "$SITE/.env" "OMNI_WEB_WORKERS=9"
for machine in "4 8000" "8 16000" "24 23985" "32 64000" "128 256000" "64 32000"; do
  # shellcheck disable=SC2086 # cores and memory
  size $machine
  processes=$(($(number OMNI_WEB_WORKERS) + $(number OMNI_MESSAGE_WORKERS) + $(number OMNI_AI_JOB_WORKERS) + $(number OMNI_BACKGROUND_WORKERS)))
  asked=$(($(number OMNI_WEB_WORKERS) * 5 + $(number OMNI_MESSAGE_WORKERS) * 10 + $(number OMNI_AI_JOB_WORKERS) * 15 + $(number OMNI_BACKGROUND_WORKERS) * 17 + $(number OMNI_FLOWS_PROCESSES) * 10))
  expect "size: $machine has every kind of worker" [ "$(number OMNI_MESSAGE_WORKERS)" -ge 1 ]
  expect "size: $machine has connections for all" [ "$(number max_connections)" -ge $((asked + 60)) ]
  expect "size: $machine leaves cores for the database" [ "$processes" -le $((${machine% *} * 7 / 10 + 3)) ]
done
for machine in "4 8000 2" "8 16000 2" "16 32000 4" "32 64000 8" "40 40000 10" "40 16000 3" "128 256000 16"; do # the last has the cores but not the memory
  # shellcheck disable=SC2086
  size $machine
  expect "size: web processes for ${machine% *}" test "$(number OMNI_WEB_WORKERS)" = "${machine##* }"
done
size 128 256000
expect "size: more processes of omni-flows get more memory" [ "$(number OMNI_FLOWS_PROCESSES) $(number OMNI_FLOWS_MEM_LIMIT) $(number OMNI_CODE_MEM_LIMIT)" = "4 2560m 2304m" ]
expect "size: a large machine gets many message workers" [ "$(number OMNI_MESSAGE_WORKERS)" -ge 40 ]

# --- service logins in the compose call ---------------------------------------
new_home logins
echo "abc" >"$FONEX_DEPLOY_HOME/state/current"
mkdir -p "$FONEX_DEPLOY_HOME/assets"
cp "$DEPLOY/lib-db.sh" "$FONEX_DEPLOY_HOME/assets/"
echo "POSTGRES_USER=admin" >"$SITE/.env"
mkdir -p "$FONEX_DEPLOY_HOME/releases/abc/dev/keycloak" "$FONEX_DEPLOY_HOME/releases/abc/deploy"
cp -r "$ROOT/dev/keycloak/themes" "$FONEX_DEPLOY_HOME/releases/abc/dev/keycloak/"
cp -r "$DEPLOY/keycloak" "$FONEX_DEPLOY_HOME/releases/abc/deploy/"
dcompose() { PATH="$T/bin:$PATH" bash "$DEPLOY/fonex-deploy.sh" compose ps; }
dcompose >"$T/out" 2>&1
expect "logins: none without a password" hasnt "$T/out" _DB_USER=omni
echo "OMNI_AI_DB_PASSWORD=aaaaaaaaaaaaaaaaaaaa" >>"$SITE/.env"
dcompose >"$T/out" 2>&1
expect "logins: the service with a password uses its own" has "$T/out" OMNI_AI_DB_USER=omni_ai
expect "logins: the others do not" hasnt "$T/out" OMNI_CORE_DB_USER

# --- a command must not delete the accounts of Keycloak --------------------------
: >"$SITE/.env"
fx() { PATH="$T/bin:$PATH" bash "$DEPLOY/fonex-deploy.sh" compose "$@"; }
echo "KC_DB=dev-file" >"$FAKE/keycloak"
refuse "accounts: up of everything" fx up -d
refuse "accounts: up with the services it needs" fx up -d omni-core
refuse "accounts: up of everything without --no-deps meaning a thing" fx up --no-deps -d
for words in "up -d --no-deps --scale omni-worker=3" "up -d --no-deps --timeout 60" "up -d --no-deps --pull never" \
  "--profile x up -d" "--progress plain up -d" "scale omni-core=2" "watch" "create" "up -d --no-deps keycloak omni-core" \
  "rm -sf" "rm -sf keycloak" "run --rm omni-core true --no-deps"; do
  # shellcheck disable=SC2086 # words
  refuse "accounts: $words" fx $words
done
expect "accounts: more workers, by name" fx up -d --no-deps --scale omni-worker=3 omni-worker
expect "accounts: one service away" fx rm -sf omni-worker
expect "keycloak: a new installation starts with a repaired version" grep -qE 'keycloak/keycloak:26\.8\.4' "$ROOT/dev/docker-compose.yml"
refuse "accounts: Keycloak itself" fx up -d --no-deps keycloak
refuse "accounts: down" fx down
refuse "accounts: run with the services it needs" fx run --rm omni-core true
expect "accounts: run alone" fx run --rm --no-deps omni-core true
expect "accounts: logs" fx logs -f keycloak
: >"$FAKE/nginx-calls"
expect "accounts: named services alone" fx up -d --no-build --no-deps omni-core omni-worker
expect "nginx reads the new addresses" has "$FAKE/nginx-calls" "exec fx-nginx-1 nginx -s reload"
printf 'KC_DB=dev-file\nmount /opt/keycloak/data\n' >"$FAKE/keycloak"
expect "accounts: with a data folder outside, all is allowed" fx up -d
echo "KC_DB=postgres" >"$FAKE/keycloak"
expect "accounts: with their own database, too" fx up -d
rm "$FAKE/keycloak"
expect "keycloak files: any command puts missing ones there" test -f "$FONEX_DEPLOY_HOME/keycloak/realm-fonex-omni.json"
expect "keycloak files: and the sign-in page" test -d "$FONEX_DEPLOY_HOME/keycloak/themes/fonex-omni/login"

# Without a name, compose means every service, also Keycloak.
eval "$(sed -n '/^app_services()/,/^}/p; /^start_apps()/,/^}/p; /^remove_apps()/,/^}/p' "$DEPLOY/fonex-deploy.sh")"
STATEFUL="postgres redis keycloak nginx"
log() { :; }
reload_nginx() { echo reload >>"$T/dc"; }
dc() { shift; if [ "$1" = config ]; then printf '%b' "$NAMES"; else echo "$*" >>"$T/dc"; fi; }
: >"$T/dc"
for NAMES in "" 'postgres\nkeycloak\n'; do
  refuse "deploy: starts nothing without names" start_apps new
  refuse "deploy: removes nothing without names" remove_apps new
done
expect "deploy: and asked compose for nothing" test ! -s "$T/dc"
NAMES='postgres\nomni-core\nkeycloak\nomni-ai\n'
expect "deploy: starts the apps" start_apps new
expect "deploy: by name" has "$T/dc" "up -d --no-build --no-deps omni-ai omni-core"
expect "deploy: nginx reads the addresses after each start" has "$T/dc" reload
unset -f dc log reload_nginx app_services start_apps remove_apps

# --- the deployment refuses other keys ----------------------------------------
# The function alone: a whole deployment needs images and a running system.
eval "$(sed -n '/^check_keys()/,/^}/p' "$DEPLOY/fonex-deploy.sh")"
# shellcheck source=deploy/lib-db.sh
. "$DEPLOY/lib-db.sh"
dc() { if [ "$2" = config ]; then printf '{"services":{"omni-core":{"environment":{"OMNI_SECRETS_KEY":"%s"}}}}' "$PLANNED"; else echo id; fi; }
container_env() { echo 'OMNI_SECRETS_KEY=ab$cd'; }
PLANNED='ab$$cd' # compose writes a $ twice
expect "deploy: the same key goes on" check_keys old new
PLANNED='other'
refuse "deploy: another key stops it" check_keys old new
expect "deploy: names the key" has "$T/out" OMNI_SECRETS_KEY
expect "deploy: not its value" hasnt "$T/out" 'ab$cd'
unset -f dc container_env

# --- whole deployments ------------------------------------------------------------
# shellcheck source=deploy/tests/deploy.sh
. "$DEPLOY/tests/deploy.sh"
# shellcheck source=deploy/tests/acceptance.sh
. "$DEPLOY/tests/acceptance.sh"
expect "deploy: a version without its web chat script is not healthy" has "$DEPLOY/lib-db.sh" " /widget/fonex-omni-widget.iife.js "

# --- old deployment dumps: data of erased people --------------------------------
eval "$(sed -n '/^old_dumps()/,/^}/p;/^go_back()/,/^}/p' "$DEPLOY/fonex-deploy.sh")"
BACKUPS="$T/dumps" STATE="$T/dumps-state"
mkdir -p "$BACKUPS" "$STATE"
dump_days() { touch -d "$1 days ago" "$BACKUPS/$1-before-x.dump"; }
left() { (cd "$BACKUPS" && LC_ALL=C && echo *); }
dump_days 90; dump_days 70
old_dumps
expect "dumps: the newest stays, however old" [ "$(left)" = "70-before-x.dump" ]
for d in 1 2 3 4 5 6 57; do dump_days "$d"; done
old_dumps
expect "dumps: five at most" [ "$(left)" = "1-before-x.dump 2-before-x.dump 3-before-x.dump 4-before-x.dump 5-before-x.dump" ]
rm -f "$BACKUPS"/[2345]-*; dump_days 55; dump_days 57
old_dumps
expect "dumps: none older than 56 days" [ "$(left)" = "1-before-x.dump 55-before-x.dump" ]
echo "$BACKUPS/70-before-x.dump" >"$STATE/previous-dump"
dump_days 70
for d in 2 3 4 5 6 7; do dump_days "$d"; done
for d in 1 50 57; do touch -d "$d days ago" "$BACKUPS/$d-written-since.dump"; done
touch "$BACKUPS/x.dump.part"
old_dumps
expect "dumps: the one that a rollback needs stays, and five others" [ "$(left)" = "1-before-x.dump 1-written-since.dump 2-before-x.dump 3-before-x.dump 4-before-x.dump 5-before-x.dump 50-written-since.dump 70-before-x.dump" ]
log() { echo "$*"; }
remove_apps() { :; }; restore_db() { :; }; start_apps() { :; }; update_theme() { :; }; pg() { :; }; db_admin() { :; }
echo x >"$T/x.dump"
go_back new old "$T/x.dump" "" >"$T/out"
expect "rollback: says that erased people are back" has "$T/out" "omni:privacy:repeat_erases"
unset -f log remove_apps restore_db start_apps update_theme pg db_admin

# --- a long change of the message ids -----------------------------------------
ids_test() ( # ids_test <answer of the database>
  eval "$(sed -n '/^ids_fit()/,/^}/p' "$DEPLOY/fonex-deploy.sh")"
  REPO="$T/ids.git" answer=$1
  sql() { echo "$answer"; }; db_name() { echo x; }
  ids_fit "${2:-HEAD~1}" HEAD
)
git init -q "$T/ids"
idsfile=chatwoot/engines/omni_core/db/migrate/20270110000001_widen_message_ids.rb
idsgit() { git -C "$T/ids" -c user.name=t -c user.email=t@example.com "$@"; }
idsgit commit -q --allow-empty -m old
mkdir -p "$T/ids/${idsfile%/*}" && echo x >"$T/ids/$idsfile" && idsgit add . && idsgit commit -q -m new
git clone -q --bare "$T/ids" "$T/ids.git"
expect "message ids: a small table is no question" ids_test 5
expect "message ids: allowed, or no table" ids_test ""
expect "message ids: the running version has them already" ids_test 90 HEAD
if ids_test 90 >"$T/out"; then bad "message ids: a long stop is refused"; else ok "message ids: a long stop is refused"; fi
expect "message ids: with the minutes" has "$T/out" "about 90 minutes"
expect "message ids: asked before anything stops" test "$(sed -n '/^deploy()/,/^}/p' "$DEPLOY/fonex-deploy.sh" | grep -nE 'ids_fit| stop ' | head -1 | grep -c ids_fit)" = 1

# --- alerts -------------------------------------------------------------------
new_home alert https://test.invalid
printf 'ALERT_WEBHOOK_URL=https://hook.invalid/x\nBACKUP_COPY_TO=x@y.invalid:/z\n' >>"$FONEX_DEPLOY_HOME/deploy.conf"
: >"$SITE/.env"
B="$FONEX_DEPLOY_HOME/backups/daily"
mkdir -p "$B"
touch "$B/fonex-20300101-020000.tar.enc"
cert() { openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/key.pem" -out "$T/cert.pem" -days "$1" -subj /CN=test.invalid 2>/dev/null; }
cert 90
printf 'MemTotal: 1000 kB\nMemAvailable: 500 kB\n' >"$T/meminfo"
echo PONG >"$FAKE/ping"
printf 'Filesystem Blocks Used Available Capacity Mounted\n/dev/x 9 1 8 11%% /\n' >"$FAKE/database-disk"
echo "fx-omni-core-1|running|Up 2 hours|False" >"$FAKE/ps"
alert() {
  PATH="$T/bin:$PATH" MEMINFO="$T/meminfo" ALERT_DISK_PERCENT="${DISK:-101}" ALERT_CERT_FILE="$T/cert.pem" \
    bash "$DEPLOY/alert.sh"
}
sent() { if [ -f "$FAKE/sent" ]; then wc -l <"$FAKE/sent" | tr -d ' '; else echo 0; fi; }
forget() { : >"$FAKE/sent"; }
alert >/dev/null 2>&1
expect "alert: nothing to say" test "$(sent)" = 0
echo "499000000|536000000000" >"$FAKE/messages"
alert >/dev/null 2>&1
expect "alert: the messages still fit in one table" test "$(sent)" = 0
echo "20000000|536870912000" >"$FAKE/messages"
alert >/dev/null 2>&1
expect "alert: 500 GB of messages are told" has "$FAKE/sent" "the table of messages has 20 million rows and 500 GB"
echo "500000000|1000" >"$FAKE/messages"
alert >/dev/null 2>&1
expect "alert: and once, also with 500 million" test "$(sent)" = 1
rm "$FAKE/messages"
alert >/dev/null 2>&1
forget
echo "fx-omni-core-1|exited|Exited (1)|False" >"$FAKE/ps"
alert >/dev/null 2>&1
alert >/dev/null 2>&1
expect "alert: a stopped container is told once" test "$(sent)" = 1
expect "alert: it names the container" has "$FAKE/sent" "PROBLEM: fx-omni-core-1 is exited"
touch "$FONEX_DEPLOY_HOME/state/in-progress"
alert >/dev/null 2>&1
expect "alert: a deployment says neither" test "$(sent)" = 1
AST="$FONEX_DEPLOY_HOME/state"
forget
touch -d '61 minutes ago' "$AST/in-progress"
alert >/dev/null 2>&1
expect "alert: a deployment that does not end is told" has "$FAKE/sent" "an update has not ended for 60 minutes"
touch "$AST/in-progress"
alert >/dev/null 2>&1
forget
echo /app/ >"$FAKE/silent"
echo "the restore failed" >"$AST/needs-help"
alert >/dev/null 2>&1
alert >/dev/null 2>&1
expect "alert: a failed way back is told at once" has "$FAKE/sent" "an update needs a person: the restore failed"
expect "alert: and silences nothing" has "$FAKE/sent" "the site does not answer: /app/"
rm "$AST/needs-help" "$AST/in-progress" "$FAKE/silent"
alert >/dev/null 2>&1
forget
echo "fx-omni-core-1|running|Up 1 minute|False" >"$FAKE/ps"
alert >/dev/null 2>&1
alert >/dev/null 2>&1
expect "alert: the end is told once" test "$(sent)" = 1
expect "alert: as an end" has "$FAKE/sent" "OK again: fx-omni-core-1 is exited"
forget
git init -q "$T/alert-repo"
git -C "$T/alert-repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m x
git clone -q --bare "$T/alert-repo" "$FONEX_DEPLOY_HOME/repo.git"
sha=$(git -C "$T/alert-repo" rev-parse HEAD)
sed -i "s#^BRANCH=.*#BRANCH=$(git -C "$T/alert-repo" branch --show-current)#" "$FONEX_DEPLOY_HOME/deploy.conf"
mkdir -p "$AST/failed" "$FONEX_DEPLOY_HOME/backups"
echo "2030-01-01 10:00:00 build failed" >"$AST/failed/$sha"
echo "$sha has no room: 3 GB are free, it needs 9" >"$AST/waiting"
touch "$FONEX_DEPLOY_HOME/backups/1-written-since.dump"
rm "$FAKE/database-disk"
alert >/dev/null 2>&1
expect "alert: the newest version failed" has "$FAKE/sent" "the newest version ${sha:0:8} could not be installed: 2030-01-01 10:00:00 build failed"
expect "alert: an update without room" has "$FAKE/sent" "has no room: 3 GB are free, it needs 9"
expect "alert: data that is only in a dump" has "$FAKE/sent" "is only in: 1-written-since.dump"
expect "alert: a database that does not answer is not an empty disk" has "$FAKE/sent" "it cannot be read how full the disk of the database is"
echo "2030-01-01 10:00:00 rolled back by hand" >"$AST/failed/$sha"
rm "$AST/waiting" "$FONEX_DEPLOY_HOME/backups/1-written-since.dump"
printf 'Filesystem Blocks Used Available Capacity Mounted\n/dev/x 9 1 8 11%% /\n' >"$FAKE/database-disk"
forget
alert >/dev/null 2>&1
expect "alert: a rollback by hand is no failure, and all is well again" test "$(sent)" = 4
echo "FAILED $(($(date +%s) - 50000)) started and not finished" >"$AST/verify-status"
alert >/dev/null 2>&1
expect "alert: a test restore that was killed" has "$FAKE/sent" "the last verify FAILED: started and not finished"
rm "$AST/verify-status"
alert >/dev/null 2>&1
forget
echo /api/omni/v1/health >"$FAKE/silent"
alert >/dev/null 2>&1
expect "alert: one silent moment of the site is no news" test "$(sent)" = 0
alert >/dev/null 2>&1
alert >/dev/null 2>&1
expect "alert: the second one is, once" test "$(sent)" = 1
expect "alert: it names the address" has "$FAKE/sent" "the site does not answer: /api/omni/v1/health"
rm "$FAKE/silent"
alert >/dev/null 2>&1
expect "alert: the site is back" has "$FAKE/sent" "OK again: the site"
forget
sed -i '/^BACKUP_COPY_TO=/d' "$FONEX_DEPLOY_HOME/deploy.conf"
alert >/dev/null 2>&1
expect "alert: backups on this server alone" has "$FAKE/sent" "every backup is on this server alone"
echo BACKUP_COPY_TO=x@y.invalid:/z >>"$FONEX_DEPLOY_HOME/deploy.conf"
alert >/dev/null 2>&1
forget
echo 7 >"$FAKE/curl-rc"
touch -d '30 hours ago' "$B/fonex-20300101-020000.tar.enc"
alert >/dev/null 2>&1
echo 0 >"$FAKE/curl-rc"
alert >/dev/null 2>&1
alert >/dev/null 2>&1
expect "alert: an old backup, sent again only until it arrives" test "$(sent)" = 2
expect "alert: says the age" has "$FAKE/sent" "the newest backup is 30 hours old"
touch "$B/fonex-20300101-020000.tar.enc"
alert >/dev/null 2>&1
forget
DISK=0 alert >/dev/null 2>&1
expect "alert: full disk" has "$FAKE/sent" "the disk is"
alert >/dev/null 2>&1
forget
cert 2
alert >/dev/null 2>&1
expect "alert: certificate near its end" has "$FAKE/sent" "the certificate ends"
cert 90
alert >/dev/null 2>&1
forget
echo default >"$FAKE/queues"
echo '{"jid":"1"}' >"$FAKE/job-queue_default"
echo "ALERT_QUEUE_STUCK_MIN=0" >>"$FONEX_DEPLOY_HOME/deploy.conf"
alert >/dev/null 2>&1
expect "alert: a job just seen is not stuck" test "$(sent)" = 0
alert >/dev/null 2>&1
expect "alert: the same job next again is stuck" has "$FAKE/sent" "the queue default has not moved"
forget
: >"$FAKE/job-queue_default"
alert >/dev/null 2>&1
expect "alert: the queue moved" has "$FAKE/sent" "OK again: the queue default"
forget
echo "{\"jid\":\"2\",\"enqueued_at\":$(($(date +%s) - 7000)).5}" >"$FAKE/job-queue_default"
alert >/dev/null 2>&1
expect "alert: a queue that moves, but is hours behind" has "$FAKE/sent" "a job in the queue default has waited 116 minutes"
: >"$FAKE/job-queue_default"
alert >/dev/null 2>&1
forget
# omni-ai: the time is in the headers, and a note that waits further back is in a list of its own.
echo "{\"headers\":{\"enqueued_at\":$(($(date +%s) - 7000)).5}}" >"$FAKE/job-omni_ai_voice"$'\x06\x16'"6"
alert >/dev/null 2>&1
expect "alert: a voice note that waits far back" has "$FAKE/sent" "a job in the queue omni_ai_voice has waited 116 minutes"
rm -f "$FAKE"/job-omni_ai_voice*
alert >/dev/null 2>&1
forget
sed -i '/^ALERT_WEBHOOK_URL=/d' "$FONEX_DEPLOY_HOME/deploy.conf"
echo "fx-omni-core-1|exited|Exited (1)|False" >"$FAKE/ps"
alert >/dev/null 2>&1
expect "alert: no address, nothing sent" test "$(sent)" = 0
expect "alert: the problem is in the status file" has "$FONEX_DEPLOY_HOME/state/alert-status.txt" "fx-omni-core-1 is exited"

# --- backup retention ----------------------------------------------------------
new_home prune
B="$T/prune/b"
mkdir -p "$B"
for i in $(seq 0 99); do
  d=$(date -d "2030-06-30 -$i day" +%Y%m%d)
  touch "$B/fonex-$d-020000.tar.enc" "$B/fonex-$d-020000.tar.enc.sha256"
done
touch "$B/fonex-20300630-010000.tar.enc" "$B/notes.txt"
: >"$SITE/.env"
BACKUP_DIR="$B" bash "$DEPLOY/backup.sh" prune
# 30 June 2030 is a Sunday: 14 days reach back over 2 weeks, so 6 older weeks add one each.
expect "retention: 14 daily and 8 weekly" test "$(find "$B" -name '*.tar.enc' | wc -l)" = 20
expect "retention: the newest of a day stays" test -f "$B/fonex-20300630-020000.tar.enc"
expect "retention: the older of that day goes" test ! -f "$B/fonex-20300630-010000.tar.enc"
expect "retention: other files stay" test -f "$B/notes.txt"

(
  eval "$(sed -n '/^send()/,/^}/p' "$DEPLOY/alert.sh")"
  STATE="$T" ALERT_WEBHOOK_URL=https://hook.invalid/x ALERT_EMAIL="" MAIL_FAILED=""
  curl() { cat >/dev/null; echo hook; }; owner_emails() { echo a@example.com; }; owner_mail() { echo mail; return 1; }; mail_result() { :; }
  for n in 1 2 3 4 5; do send "problem $n" || echo "not told $n"; done
) >"$T/out" 2>&1
expect "alert: a silent mail server keeps nothing from the webhook" test "$(grep -c '^hook' "$T/out")" = 5
expect "alert: and is asked once in a run" test "$(grep -c '^mail' "$T/out")" = 1
expect "alert: what the mail did not take is told again" test "$(grep -c '^not told' "$T/out")" = 5

# --- a backup from before Keycloak moved to PostgreSQL ----------------------------------
if (
  eval "$(sed -n '/^accounts_left_out()/,/^}/p; /^has_container()/p' "$DEPLOY/backup.sh")"
  PATH="$T/bin:$PATH" WORK="$T/oldset" KEYCLOAK_CONTAINER=fx-keycloak-1 SITE_DIR="$SITE"
  mkdir -p "$WORK/set/db" "$T/kcdata/data/h2"
  echo KEYCLOAK_DB_NAME=keycloak >"$SITE/.env"
  touch "$T/kcdata/data/h2/keycloakdb.mv.db"
  tar -C "$T/kcdata" -cf "$WORK/set/keycloak-data.tar" data
  echo KC_DB=postgres >"$FAKE/keycloak"
  accounts_left_out || { echo "not seen"; exit 1; }
  touch "$WORK/set/db/keycloak.dump"
  ! accounts_left_out || { echo "a newer backup is not one"; exit 1; }
  rm "$WORK/set/db/keycloak.dump"
  echo KC_DB=dev-file >"$FAKE/keycloak"
  ! accounts_left_out || { echo "the old Keycloak reads its file"; exit 1; }
) >"$T/out" 2>&1; then ok "restore: an old backup without usable accounts is seen"; else bad "restore: an old backup without usable accounts is seen"; cat "$T/out"; fi
rc=0
(
  stop_message_cleanup() { echo "clean-up turned off"; }
  eval "$(sed -n '/^restore()/,/^}/p' "$DEPLOY/backup.sh")"
  WORK="$T/oldset2" STORAGE_DIR="" PROJECT=fx CORE_CONTAINER=fx-core-1 KEYCLOAK_CONTAINER=fx-keycloak-1 OPENED=old.tar.enc
  mkdir -p "$WORK/set/db"; touch "$WORK/set/globals.sql" "$WORK/set/storage.tar"
  open_set() { :; }; non_empty() { :; }; has_container() { return 0; }; pg() { :; }; db_admin() { echo postgres; }
  docker() { case "$*" in "cp - fx-keycloak-1:"*) tar -tf - >"$T/kcfiles" ;; esac; }
  mkdir -p "$T/kcmounted/data/import" "$T/kcmounted/data/h2"
  touch "$T/kcmounted/data/import/realm.json" "$T/kcmounted/data/h2/keycloakdb.mv.db"
  tar -C "$T/kcmounted" -cf "$WORK/set/keycloak-data.tar" data
  replace_db() { :; }; log() { echo "$*"; }; die() { echo "$*"; exit 1; }
  accounts_left_out() { return 0; }
  touch "$WORK/set/db/one.dump"
  restore old.tar.enc --overwrite
) >"$T/out" 2>&1 || rc=$?
expect "restore: without usable accounts it ends with 44, a warning for new-server.sh" test "$rc" = 44
expect "restore: the clean-up of old messages is off" grep -q "clean-up turned off" "$T/out"
expect "restore: and says so" grep -q "WITHOUT the sign-in accounts" "$T/out"
expect "restore: Keycloak's files go back" grep -q "data/h2/keycloakdb" "$T/kcfiles"
expect "restore: but not over the realm file that is mounted" test "$(grep -c "data/import" "$T/kcfiles")" = 0
rm -f "$FAKE/keycloak"

# --- nginx template -------------------------------------------------------------
# script-src and connect-src differ on purpose: the dev server has an inline script and plain websockets.
csp() { grep -o 'Content-Security-Policy "[^"]*"' "$1" | tr ';' '\n' | sed 's/^Content-Security-Policy "//; s/"$//; s/^ *//' | grep -vE '^(script|connect)-src'; }
paths() { grep -oE '^ *location [^{]+' "$1" | sed 's/^ *//' | grep -v 'admin|realms'; }
expect "nginx: the same page rules as dev" diff <(csp "$ROOT/dev/nginx/dev.conf") <(csp "$DEPLOY/nginx.server.conf.template")
expect "nginx: every dev path is there" diff <(paths "$ROOT/dev/nginx/dev.conf") <(paths "$DEPLOY/nginx.server.conf.template")
number_of() { sed -n "s/^ *$1 \([0-9]*\);.*/\1/p" "$DEPLOY/nginx.server.conf.template"; }
expect "nginx: room for many open chats" test "$(number_of worker_connections)" -ge 8192
# A chat holds two connections of nginx, and every connection is an open file.
expect "nginx: files for all its connections" test "$(number_of worker_rlimit_nofile)" -ge "$((2 * $(number_of worker_connections)))"
expect "nginx: HSTS" has "$DEPLOY/nginx.server.conf.template" "Strict-Transport-Security"
expect "nginx: another name gets no answer" has "$DEPLOY/nginx.server.conf.template" "listen 443 ssl default_server;"
if command -v python3 >/dev/null; then
  for conf in "$ROOT/dev/nginx/dev.conf" "$DEPLOY/nginx.server.conf.template"; do
    expect "nginx: sizes and sign-in, ${conf##*/}" python3 -I "$DEPLOY/tests/nginx-paths.py" "$conf" "$ROOT"
  done
else
  echo "skip nginx sizes (python3 is not here)"
fi
# A real nginx in front of a stand-in: the CI runner has one.
if command -v nginx >/dev/null && command -v python3 >/dev/null; then
  for conf in "$ROOT/dev/nginx/dev.conf" "$DEPLOY/nginx.server.conf.template"; do
    expect "help nginx: ${conf##*/}" bash "$DEPLOY/tests/help-nginx.sh" "$conf"
  done
  expect "door nginx: the template" bash "$DEPLOY/tests/door-nginx.sh"
else
  echo "skip help nginx (nginx is not here)"
fi

# --- web chat image --------------------------------------------------------------
if docker info >/dev/null 2>&1; then
  expect "web chat image: answers for any domain name" bash "$DEPLOY/tests/widget-image.sh"
else
  echo "skip web chat image (docker is not here)"
fi

# --- compose --------------------------------------------------------------------
if docker compose version >/dev/null 2>&1; then
  : >"$T/empty.env"
  compose() { # compose <env file>
    env -i PATH="$PATH" HOME="$HOME" TAG=t IMAGE_PREFIX=fx PUBLIC_URL=https://support.example.com \
      docker compose -f "$ROOT/dev/docker-compose.yml" -f "$DEPLOY/docker-compose.server.yml" --env-file "$1" config --format json
  }
  refuse "compose: no start without secrets" compose "$T/empty.env"
  expect "compose: says which" has "$T/out" "must be set in the server .env"
  new_home compose
  good_env
  echo "POSTGRES_USER=admin" >>"$SITE/.env"
  compose "$SITE/.env" >"$T/c.json" 2>"$T/out" || cat "$T/out"
  q() { jq -r "$1" "$T/c.json"; }
  for s in omni-core omni-worker omni-worker-ai omni-worker-background; do
    expect "compose: $s can send e-mail" test "$(q ".services[\"$s\"].environment | has(\"SMTP_ADDRESS\") and has(\"MAILER_SENDER_EMAIL\")")" = true
    expect "compose: $s is in production" test "$(q ".services[\"$s\"].environment.RAILS_ENV")" = production
    expect "compose: $s keeps the administrator login" test "$(q ".services[\"$s\"].environment.POSTGRES_USERNAME")" = admin
  done
  { echo OMNI_AI_DB_USER=omni_ai; echo OMNI_AI_DB_PASSWORD=ffffffffffffffffffff; } >>"$SITE/.env"
  compose "$SITE/.env" >"$T/c.json"
  expect "compose: only nginx is published" test "$(q '[.services | to_entries[] | select(.key != "nginx" and ((.value.ports // []) | length) > 0) | .key] | join(" ")')" = ""
  expect "compose: Keycloak with the server's realm" hasnt "$T/c.json" "dev/keycloak/realm-fonex-omni.json"
  expect "compose: Keycloak not in development mode" test "$(q '.services.keycloak.command[0]')" = start
  expect "compose: Keycloak knows its address" test "$(q '.services.keycloak.environment.KC_HOSTNAME')" = https://support.example.com/auth
  expect "compose: Keycloak has the administrator's password" test "$(q '.services.keycloak.environment.KC_BOOTSTRAP_ADMIN_PASSWORD')" = 99999999999999999999999999999999
  expect "compose: the limit per address is passed on" test "$(q '.services["omni-core"].environment.RACK_ATTACK_LIMIT')" = 3000
  uploads() { q ".services[\"$1\"] | .environment.OMNI_AI_DATA_DIR as \$dir | .volumes[] | select(.target == \$dir) | .source"; }
  expect "compose: knowledge files have a place that lasts" test -n "$(uploads omni-ai)"
  expect "compose: the worker reads them there" test "$(uploads omni-ai)" = "$(uploads omni-ai-worker)"
  for s in "omni-worker messages" "omni-worker-ai ai" "omni-worker-background background"; do
    wait=$(sed -n 's/^:timeout: //p' "$ROOT/chatwoot/engines/omni_core/config/sidekiq/${s#* }.yml")
    grace=$(q ".services[\"${s% *}\"].stop_grace_period" | tr -dc 0-9)
    expect "compose: ${s% *} may finish its jobs" test "${grace:-0}" -gt "$wait"
  done
  expect "compose: omni-ai, omni-flows and omni-voice are in production" test "$(q '[.services | (.["omni-ai", "omni-ai-worker", "omni-ai-voice-worker"].environment.APP_ENV), (.["omni-flows", "omni-voice"].environment.NODE_ENV)] | unique | join(" ")')" = production
  expect "compose: every process of omni-ai has the settings it checks" test "$(q '[.services["omni-ai", "omni-ai-worker", "omni-ai-voice-worker"].environment | (.OMNI_OIDC_ISSUER, .OMNI_OIDC_JWKS_URL, .OMNI_OIDC_CLIENT_ID, .OMNI_AI_CONTEXT_KEY, .OMNI_SECRETS_KEY) | select(. == null or . == "")] | length')" = 0
  expect "compose: photos go to the AI model only from this server" test "$(q '.services["omni-ai"].environment.OMNI_AI_IMAGE_HOSTS')" = https://support.example.com,
  { cat "$SITE/.env"; echo OMNI_AI_IMAGE_HOSTS=files.example.com; } >"$T/hosts.env"
  compose "$T/hosts.env" >"$T/hosts.json"
  expect "compose: and from the hosts that .env adds" test "$(jq -r '.services["omni-ai"].environment.OMNI_AI_IMAGE_HOSTS' "$T/hosts.json")" = https://support.example.com,files.example.com
  sed '/^OMNI_AI_CONTEXT_KEY=/d' "$SITE/.env" >"$T/nokey.env"
  refuse "compose: no start without the key that signs the customer" compose "$T/nokey.env"
  expect "compose: it says how to make it" has "$T/out" "openssl rand -base64 32"
  { cat "$SITE/.env"; echo OMNI_SERVICES_ENV=development; } >"$T/back.env"
  compose "$T/back.env" >"$T/back.json"
  expect "compose: one line in .env takes the three back" test "$(jq -r '[.services["omni-ai"].environment.APP_ENV, .services["omni-flows"].environment.NODE_ENV, .services["omni-voice"].environment.NODE_ENV] | join(" ")' "$T/back.json")" = "development development development"
  expect "compose: code in flows is off" test "$(q '.services["omni-flows"].environment.OMNI_FLOWS_SANDBOX')" = off
  expect "compose: and its container is not there" test "$(q '.services | has("omni-code")')" = false
  { echo OMNI_FLOWS_SANDBOX=container; echo COMPOSE_PROFILES=code; } >>"$SITE/.env"
  compose "$SITE/.env" >"$T/code.json"
  expect "compose: two lines in .env turn it on" test \
    "$(jq -r '.services["omni-flows"].environment.OMNI_FLOWS_SANDBOX + " " + .services["omni-code"].network_mode' "$T/code.json")" = "container none"
  expect "compose: it gets no setting and no secret" test "$(jq -r '.services["omni-code"].environment // {} | length' "$T/code.json")" = 0
  expect "compose: omni-ai with its own login" has "$T/c.json" "postgresql+psycopg://omni_ai:ffffffffffffffffffff@postgres"
else
  echo "skip compose (docker is not here)"
fi

# --- a real Keycloak ------------------------------------------------------------
if [ "${OPS_TEST_KEYCLOAK:-}" = 1 ]; then
  expect "a real Keycloak" bash "$DEPLOY/tests/keycloak.sh"
  expect "a real Keycloak is updated, with its accounts" bash "$DEPLOY/tests/keycloak-update.sh"
else
  echo "skip Keycloak (set OPS_TEST_KEYCLOAK=1; it starts containers)"
fi

# --- a real code sandbox --------------------------------------------------------
if [ "${OPS_TEST_CODE:-}" = 1 ]; then
  expect "a real code sandbox" bash "$DEPLOY/tests/code-sandbox.sh"
else
  echo "skip the code sandbox (set OPS_TEST_CODE=1; it builds an image and starts containers)"
fi

# --- what the owner chose in the product ------------------------------------------
# shellcheck source=deploy/tests/owner.sh
. "$DEPLOY/tests/owner.sh"

# --- database logins, backup, restore ------------------------------------------
if [ "${OPS_TEST_DISPOSABLE_PG:-}" = 1 ]; then
  # shellcheck source=deploy/tests/database.sh
  . "$DEPLOY/tests/database.sh"
  # shellcheck source=deploy/tests/owner-database.sh
  . "$DEPLOY/tests/owner-database.sh"
else
  echo "skip database tests (set OPS_TEST_DISPOSABLE_PG=1 with a throwaway PostgreSQL)"
fi

echo
[ $FAILS = 0 ] && echo "all passed" || echo "$FAILS failed"
exit $((FAILS > 0))
