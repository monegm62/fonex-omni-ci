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
  inspect) cat "$F/core-env" 2>/dev/null || exit 1 ;;
  compose) env | grep -E '_DB_(USER|PASSWORD)=' | sort ;;
  exec)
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
POSTGRES_PASSWORD=eeeeeeeeeeeeeeeeeeeeeeee
OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni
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

# --- the size of the server -----------------------------------------------------
new_home size
printf 'POSTGRES_USER=admin\nOMNI_WEB_WORKERS=9\nKEEP=me\n' >"$SITE/.env"
size() { CORES=$1 RAM_MB=$2 bash "$DEPLOY/size-server.sh" "${3:-show}" >"$T/out" 2>&1; }
number() { sed -n "s/^$1=//p" "$T/out"; }
size 24 23985
expect "size: 24 cores and 24 GB" has "$T/out" "OMNI_MESSAGE_WORKERS=10"
expect "size: a quarter of the memory for the database" has "$T/out" "shared_buffers=5996MB"
expect "size: showing changes nothing" has "$SITE/.env" "OMNI_WEB_WORKERS=9"
for machine in "4 8000" "8 16000" "24 23985" "32 64000" "128 256000" "64 32000"; do
  # shellcheck disable=SC2086 # cores and memory
  size $machine
  processes=$(($(number OMNI_WEB_WORKERS) + $(number OMNI_MESSAGE_WORKERS) + $(number OMNI_AI_JOB_WORKERS) + $(number OMNI_BACKGROUND_WORKERS)))
  asked=$(($(number OMNI_WEB_WORKERS) * 5 + $(number OMNI_MESSAGE_WORKERS) * 10 + $(number OMNI_AI_JOB_WORKERS) * 15 + $(number OMNI_BACKGROUND_WORKERS) * 17))
  expect "size: $machine has every kind of worker" [ "$(number OMNI_MESSAGE_WORKERS)" -ge 1 ]
  expect "size: $machine has connections for all" [ "$(number max_connections)" -ge $((asked + 60)) ]
  expect "size: $machine leaves cores for the database" [ "$processes" -le $((${machine% *} * 7 / 10 + 3)) ]
done
size 128 256000
expect "size: a large machine gets many message workers" [ "$(number OMNI_MESSAGE_WORKERS)" -ge 40 ]

# --- service logins in the compose call ---------------------------------------
new_home logins
echo "abc" >"$FONEX_DEPLOY_HOME/state/current"
mkdir -p "$FONEX_DEPLOY_HOME/assets"
cp "$DEPLOY/lib-db.sh" "$FONEX_DEPLOY_HOME/assets/"
echo "POSTGRES_USER=admin" >"$SITE/.env"
dcompose() { PATH="$T/bin:$PATH" bash "$DEPLOY/fonex-deploy.sh" compose ps; }
dcompose >"$T/out" 2>&1
expect "logins: none without a password" hasnt "$T/out" _DB_USER=omni
echo "OMNI_AI_DB_PASSWORD=aaaaaaaaaaaaaaaaaaaa" >>"$SITE/.env"
dcompose >"$T/out" 2>&1
expect "logins: the service with a password uses its own" has "$T/out" OMNI_AI_DB_USER=omni_ai
expect "logins: the others do not" hasnt "$T/out" OMNI_CORE_DB_USER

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

# --- alerts -------------------------------------------------------------------
new_home alert https://test.invalid
echo "ALERT_WEBHOOK_URL=https://hook.invalid/x" >>"$FONEX_DEPLOY_HOME/deploy.conf"
: >"$SITE/.env"
B="$FONEX_DEPLOY_HOME/backups/daily"
mkdir -p "$B"
touch "$B/fonex-20300101-020000.tar.enc"
cert() { openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/key.pem" -out "$T/cert.pem" -days "$1" -subj /CN=test.invalid 2>/dev/null; }
cert 90
printf 'MemTotal: 1000 kB\nMemAvailable: 500 kB\n' >"$T/meminfo"
echo PONG >"$FAKE/ping"
echo "fx-omni-core-1|running|Up 2 hours|False" >"$FAKE/ps"
alert() {
  PATH="$T/bin:$PATH" MEMINFO="$T/meminfo" ALERT_DISK_PERCENT="${DISK:-101}" ALERT_CERT_FILE="$T/cert.pem" \
    bash "$DEPLOY/alert.sh"
}
sent() { if [ -f "$FAKE/sent" ]; then wc -l <"$FAKE/sent" | tr -d ' '; else echo 0; fi; }
forget() { : >"$FAKE/sent"; }
alert >/dev/null 2>&1
expect "alert: nothing to say" test "$(sent)" = 0
echo "fx-omni-core-1|exited|Exited (1)|False" >"$FAKE/ps"
alert >/dev/null 2>&1
alert >/dev/null 2>&1
expect "alert: a stopped container is told once" test "$(sent)" = 1
expect "alert: it names the container" has "$FAKE/sent" "PROBLEM: fx-omni-core-1 is exited"
touch "$FONEX_DEPLOY_HOME/state/in-progress"
alert >/dev/null 2>&1
expect "alert: a deployment says neither" test "$(sent)" = 1
mv "$FONEX_DEPLOY_HOME/state/in-progress" "$FONEX_DEPLOY_HOME/state/was-in-progress"
echo "fx-omni-core-1|running|Up 1 minute|False" >"$FAKE/ps"
alert >/dev/null 2>&1
alert >/dev/null 2>&1
expect "alert: the end is told once" test "$(sent)" = 2
expect "alert: as an end" has "$FAKE/sent" "OK again: fx-omni-core-1 is exited"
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

# --- nginx template -------------------------------------------------------------
# script-src and connect-src differ on purpose: the dev server has an inline script and plain websockets.
csp() { grep -o 'Content-Security-Policy "[^"]*"' "$1" | tr ';' '\n' | sed 's/^Content-Security-Policy "//; s/"$//; s/^ *//' | grep -vE '^(script|connect)-src'; }
paths() { grep -oE '^ *location [^{]+' "$1" | sed 's/^ *//' | grep -v 'admin|realms'; }
expect "nginx: the same page rules as dev" diff <(csp "$ROOT/dev/nginx/dev.conf") <(csp "$DEPLOY/nginx.server.conf.template")
expect "nginx: every dev path is there" diff <(paths "$ROOT/dev/nginx/dev.conf") <(paths "$DEPLOY/nginx.server.conf.template")
expect "nginx: HSTS" has "$DEPLOY/nginx.server.conf.template" "Strict-Transport-Security"
# A real nginx in front of a stand-in: the CI runner has one.
if command -v nginx >/dev/null && command -v python3 >/dev/null; then
  for conf in "$ROOT/dev/nginx/dev.conf" "$DEPLOY/nginx.server.conf.template"; do
    expect "help nginx: ${conf##*/}" bash "$DEPLOY/tests/help-nginx.sh" "$conf"
  done
else
  echo "skip help nginx (nginx is not here)"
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
  expect "compose: omni-ai with its own login" has "$T/c.json" "postgresql+psycopg://omni_ai:ffffffffffffffffffff@postgres"
else
  echo "skip compose (docker is not here)"
fi

# --- database logins, backup, restore ------------------------------------------
if [ "${OPS_TEST_DISPOSABLE_PG:-}" = 1 ]; then
  # shellcheck source=deploy/tests/database.sh
  . "$DEPLOY/tests/database.sh"
else
  echo "skip database tests (set OPS_TEST_DISPOSABLE_PG=1 with a throwaway PostgreSQL)"
fi

echo
[ $FAILS = 0 ] && echo "all passed" || echo "$FAILS failed"
exit $((FAILS > 0))
