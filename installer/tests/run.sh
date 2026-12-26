#!/usr/bin/env bash
# Tests of the installer. Docker, systemd, apt and the network are stand-ins that write down what they are asked; Git, openssl
# and the scripts are the real ones. Nothing outside a temporary folder is touched, and no root is needed.
# `bash installer/tests/run.sh`; needs git, jq, openssl, zstd. The test with real Docker is whole.sh.
# shellcheck disable=SC2016 # the quoted text is written into files
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT
FAILS=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAILS=$((FAILS + 1)); }
expect() { local name=$1; shift; if "$@" >"$T/log" 2>&1; then ok "$name"; else bad "$name"; sed 's/^/     /' "$T/log" | tail -25; fi; }
refuse() { local name=$1; shift; if "$@" >"$T/out" 2>&1; then bad "$name"; else ok "$name"; fi; }
has() { grep -qF -- "$2" "$1"; }
hasnt() { ! grep -qF -- "$2" "$1"; }

# --- the scripts themselves -------------------------------------------------------------
SCRIPTS=("$ROOT"/installer/*.sh "$ROOT/installer/omnictl" "$ROOT"/installer/tests/*.sh "$ROOT"/packer/*.sh "$ROOT"/packer/files/*.sh)
for f in "${SCRIPTS[@]}"; do expect "syntax ${f##*/}" bash -n "$f"; done
if command -v shellcheck >/dev/null; then
  expect "shellcheck" shellcheck -x -P "$ROOT" -S warning "${SCRIPTS[@]}"
else
  echo "skip shellcheck (not installed)"
fi

JQ=$(command -v jq) # for the test itself
# --- the stand-ins ------------------------------------------------------------------------
B="$T/bin" F="$T/fake"
mkdir -p "$B" "$F"
cat >"$B/docker" <<'SH'
#!/usr/bin/env bash
F=$FAKE
echo "$*" | tr '\n' ' ' >>"$F/calls"; echo >>"$F/calls"
drain() { cat >>"$F/stdin"; echo >>"$F/stdin"; }
last=${*: -1}
case "$1" in
  compose)
    shift
    while [[ "$1" = -* ]]; do case "$1" in --progress | -p | -f | --env-file | --profile) shift 2 ;; *) shift ;; esac; done
    case "$*" in
      "version --short") cat "$F/compose-version" 2>/dev/null || echo 2.40.3 ;;
      "config --services") printf '%s\n' postgres redis keycloak nginx omni-core omni-worker omni-worker-ai omni-worker-background omni-ai omni-ai-worker omni-flows omni-voice omni-web widget ;;
      "config --format json") jq -Rn '{services: {"omni-core": {environment: ([inputs | capture("^(?<key>[^=]+)=(?<value>.*)$")] | from_entries)}}}' "$FONEX_USER_HOME/fonex-omni-deploy/site/.env" ;;
      "config --images") printf 'fonex-omni/omni-core:%s\n' "$TAG" ;;
      config*) ;;
      ps*) echo "$last" ;;
      *"alembic current"* | *"alembic heads"*) echo rev1 ;;
      *set_owner*)
        [ ! -e "$F/owner-fails" ] || { echo "Keycloak: no" >&2; exit 1; }
        echo owner@example.com >"$F/owner"
        printf 'Installation owner: owner@example.com\nTemporary password (shown once, must be changed at first sign-in): Omni-FirstSecret9a\n' ;;
      up*) for s in "$@"; do echo "$TAG" >"$F/tag-$s"; [ "$s" != nginx ] || : >"$F/nginx-runs"; done ;;
      "run "*"$(cat "$F/broken" 2>/dev/null || echo nothing-is-broken)"*) exit 1 ;;
    esac ;;
  load) cat >/dev/null; : >"$F/loaded" ;;
  image) # image inspect
    case "$*" in *-f*) echo ;; *) [ -e "$F/loaded" ] ;; esac ;;
  images) echo "fonex-omni/omni-core:x" ;;
  volume)
    case "$2" in inspect) [ -e "$F/volume" ] ;; ls) echo fonex_postgres_data ;; rm) echo "$*" >>"$F/removed" ;; esac ;;
  network) [ "$2" != ls ] || echo net1 ;;
  ps) case "$*" in *-q*) [ ! -e "$F/nginx-runs" ] || echo id1 ;; *) printf 'fonex-%s-1\n' postgres redis keycloak nginx ;; esac ;;
  inspect)
    case "$*" in
      *Health*) echo healthy ;;
      *State.Running*nginx*) [ -e "$F/nginx-runs" ] && echo true ;;
      *RestartCount*) echo 0 ;;
      *Config.Image*) echo "fonex-omni/x:$(cat "$F/tag-$last")" ;;
      *Config.Env*omni-core*) cat "$FONEX_USER_HOME/fonex-omni-deploy/site/.env" ;;
      *keycloak*) printf 'KC_DB=postgres\nKC_DB_URL_DATABASE=keycloak\n' ;;
      *nginx*) [ -e "$F/nginx-runs" ] ;;
      *) echo ;;
    esac ;;
  exec)
    case "$*" in
      *"nginx -t"*) [ ! -e "$F/nginx-refuses" ] ;;
      *" df -Pm /dev/shm"*) printf 'x\n/dev/x 1024 1 1000 1%% /\n' ;;
      *" df "*) printf 'x\n/dev/x 9 1 99999999 1%% /\n' ;;
      *pg_isready*) ;;
      *"SHOW max_connections"*) echo 300 ;;
      *"FROM omni.installation"*) cat "$F/owner" 2>/dev/null ;;
      *"FROM pg_database WHERE datname = 'keycloak'"*) [ ! -e "$F/keycloak-database" ] || echo 1 ;;
      *"CREATE DATABASE"*) : >"$F/keycloak-database" ;;
      *pg_database_size*) echo 1 ;;
      *pg_dump*) echo dump ;;
      *test_client*) drain; echo '{"login":"env","realm":{"realm":"fonex-omni","bruteForceProtected":true,"permanentLockout":false,"passwordPolicy":"length(8)","eventsEnabled":true},"test_client":[],"demo":[]}' ;;
      *'kc get "clients/$id"'*) drain; echo '{"id":"7","clientId":"omni-web","redirectUris":["https://old.example.com/app/auth/callback"],"attributes":{"pkce.code.challenge.method":"S256"}}' ;;
      *" -i "*) drain ;;
    esac ;;
  cp) case "$last" in -) printf '' | tar -cf - -T - ;; *) cat >/dev/null ;; esac ;;
  run) # certbot
    [ ! -e "$F/certbot-fails" ] || exit 1
    live="$FONEX_USER_HOME/fonex-omni-deploy/site/letsencrypt/config/live/site"
    mkdir -p "$live" && cp "$F/real.crt" "$live/fullchain.pem" && cp "$F/real.key" "$live/privkey.pem" ;;
esac
SH
cat >"$B/curl" <<'SH'
#!/usr/bin/env bash
echo "curl $*" >>"$FAKE/calls"
data=""
case "$*" in
  *--data*) data=$(cat) ;;
esac
case "$*" in
  *http_code*) # the right secret signs in, the development one does not
    case "$*" in
      */realms/master*) echo 403 ;;
      */token*) case "$data" in *dev-only*) echo 401 ;; *) echo 200 ;; esac ;;
      *) echo 200 ;;
    esac ;;
  */openid-connect/token*) echo '{"access_token":"t"}' ;;
  *) [ ! -e "$FAKE/silent" ] ;;
esac
SH
cat >"$B/runuser" <<'SH'
#!/usr/bin/env bash
shift 3 # -u <name> --
exec "$@"
SH
cat >"$B/install" <<'SH'
#!/usr/bin/env bash
args=()
while [ $# -gt 0 ]; do case "$1" in -o | -g) shift 2 ;; *) args+=("$1"); shift ;; esac; done
exec /usr/bin/install "${args[@]}"
SH
printf '#!/bin/sh\necho "$*" >>"$FAKE/systemctl"\n' >"$B/systemctl"
printf '#!/bin/sh\necho "$0 $*" >>"$FAKE/accounts"\n' | tee "$B/useradd" >"$B/usermod"
printf '#!/bin/sh\ncase "$*" in *:443*) cat "$FAKE/port-443" 2>/dev/null ;; esac\nexit 0\n' >"$B/ss"
printf '#!/bin/sh\necho "${CORES_FOR_TEST:-8}"\n' >"$B/nproc"
printf '#!/bin/sh\ncase "$*" in *Timezone*) echo UTC ;; *) echo yes ;; esac\n' >"$B/timedatectl"
printf '#!/bin/sh\ncase "$*" in *-BM*) echo Avail; echo "${ROOM_MB:-300000}M" ;; *) echo Avail; echo 300G; echo 200G ;; esac\n' >"$B/df"
# These two are real, but write down their arguments: another person on the server can read those.
for tool in openssl jq; do printf '#!/bin/sh\necho "%s $*" >>"$FAKE/calls"\nexec %s "$@"\n' "$tool" "$(command -v $tool)" >"$B/$tool"; done
printf '#!/bin/sh\n' >"$B/sleep"
chmod +x "$B"/*

export FAKE="$F" PATH="$B:$PATH" FONEX_TEST=1 WAIT_STEP=0 FONEX_USER_HOME="$T/home" HOME="$T/home" TMPDIR="$T/tmp"
export FONEX_UNITS="$T/units" FONEX_COMMAND="$T/omnictl" FONEX_LOCK="$T/lock" FONEX_LOG="$T/install.log"
export OS_RELEASE="$T/os" CPUINFO="$T/cpu" MEMINFO="$T/mem" SYSTEMD_RUN="$T"
D="$FONEX_USER_HOME/fonex-omni-deploy" SITE="$FONEX_USER_HOME/fonex-omni-deploy/site"
mkdir -p "$T/home" "$T/tmp" "$T/units"
printf 'ID=ubuntu\nVERSION_ID="24.04"\n' >"$T/os"
echo "flags : popcnt sse4_2 ssse3" >"$T/cpu"
echo "MemTotal: 16000000 kB" >"$T/mem"

# --- the package --------------------------------------------------------------------------------
# From a copy of the work tree, so that the test sees the files as they are now.
mkdir "$T/src"
(cd "$ROOT" && tar -cf - deploy installer dev omni-flows/package.json omni-flows/src/db THIRD_PARTY_NOTICES.md chatwoot/db/migrate chatwoot/engines/omni_core/db/migrate omni-ai/alembic) | tar -x -C "$T/src"
g() { git -C "$T/src" -c user.name=t -c user.email=t@example.com -c core.autocrlf=false "$@"; }
g init -q && g add -A -f && g commit -qm one
openssl genpkey -algorithm ed25519 -out "$T/sign.pem" 2>/dev/null
openssl genpkey -algorithm ed25519 -out "$T/other.pem" 2>/dev/null
pack() { local version=$1; shift; FILES_ONLY=1 bash "$T/src/installer/build-package.sh" "$version" "$T/made" "$@"; }
refuse "package: a typing error in --sign" pack 1.0.0 --sing "$T/sign.pem"
expect "package: and nothing was made" test ! -e "$T/made/fonex-omni-1.0.0.tar"
expect "package: is made" pack 1.0.0 --sign "$T/sign.pem"
P="$T/made/fonex-omni-1.0.0"
tar -C "$T/made" -xf "$P.tar"
first=$(cat "$P/RELEASE")
git init -q --bare "$T/look.git" && git --git-dir="$T/look.git" fetch -q "$P/release.bundle" package:package
git --git-dir="$T/look.git" ls-tree -r --name-only package >"$T/files"
expect "package: one commit, no history" [ "$(git --git-dir="$T/look.git" rev-list --count package)" = 1 ]
for part in deploy/fonex-deploy.sh deploy/migration-adds.pl deploy/keycloak/ dev/docker-compose.yml dev/postgres/init-schemas.sql \
  dev/keycloak/themes/ installer/product.sh installer/systemd/fonex-certificate.timer omni-flows/package.json omni-ai/alembic/versions/ \
  chatwoot/db/migrate/ chatwoot/engines/omni_core/db/migrate/ omni-flows/src/db/migrations/ VERSION; do
  expect "package: has $part" has "$T/files" "$part"
done
expect "package: no tests, no development realm, no development settings" \
  sh -c '! grep -E "/tests/|^dev/keycloak/realm|^dev/seed|\.env|build-package" "$1"' _ "$T/files"
mkdir "$T/again" && FILES_ONLY=1 bash "$T/src/installer/build-package.sh" 1.0.0 "$T/again" >/dev/null && tar -C "$T/again" -xf "$T/again/fonex-omni-1.0.0.tar"
expect "package: the same files are the same version" [ "$(cat "$T/again/fonex-omni-1.0.0/RELEASE")" = "$first" ]

# --- refusals: nothing may have changed -------------------------------------------------------------
GO=(--name support.example.com --owner-email owner@example.com --owner-name "Owner Name")
install_it() { bash "$P/installer/install.sh" "$@" </dev/null; }
echo 'VERSION_ID="22.04"' >>"$T/os"
refuse "server: another Ubuntu" install_it "${GO[@]}"
expect "server: says which one" has "$T/out" "Ubuntu 24.04"
sed -i '$d' "$T/os"
echo "flags : fpu" >"$T/cpu"
refuse "server: a virtual processor that hides what it can" install_it "${GO[@]}"
expect "server: says what to choose" has "$T/out" "processor type 'host'"
echo "flags : popcnt sse4_2 ssse3" >"$T/cpu"
echo "LISTEN 0 511 *:443" >"$F/port-443"
refuse "server: the port is taken" install_it "${GO[@]}"
expect "server: says which" has "$T/out" "port 443 is used"
rm "$F/port-443"
CORES_FOR_TEST=2 refuse "server: too small" install_it "${GO[@]}"
echo 2.20.0 >"$F/compose-version"
refuse "server: an old Docker Compose" install_it "${GO[@]}"
rm "$F/compose-version"
for name in Support.Example.com localhost 127.0.0.1 192.168.1.300 10.1.2 1.2.3.4.5 'a.b;c' "-x.example.com"; do
  refuse "name: $name" install_it --name "$name" --owner-email owner@example.com --owner-name O
done
refuse "questions: without a terminal everything must be given" install_it --name support.example.com
expect "questions: says what is missing" has "$T/out" "E-mail address of the owner"
echo more >"$P/more"
refuse "package: a file too many" install_it "${GO[@]}"
rm "$P/more"
cp "$P/installer/product.sh" "$T/kept"
echo "# x" >>"$P/installer/product.sh"
refuse "package: a changed file" install_it "${GO[@]}"
(cd "$P" && find . -type f ! -name 'SHA256SUMS*' | sort | tr '\n' '\0' | xargs -0 sha256sum >"$T/sums" && cp SHA256SUMS "$T/good-sums" && cp "$T/sums" SHA256SUMS)
refuse "package: a changed file and a list that fits it, but not the signature" install_it "${GO[@]}"
cp "$T/kept" "$P/installer/product.sh" && cp "$T/good-sums" "$P/SHA256SUMS"
expect "refusals: nothing was written" test ! -e "$D"

# Another edition of Docker is here and only jq is missing: Ubuntu's Docker does not go beside it.
printf '#!/bin/sh\necho "$*" >>"$FAKE/apt"\n' >"$B/apt-get" && chmod +x "$B/apt-get"
only_jq() (
  # shellcheck source=installer/lib-install.sh
  . "$ROOT/installer/lib-install.sh"
  eval "$(sed -n '/^compose_is_new() {/,/^}/p; /^install_programs() {/,/^}/p' "$ROOT/installer/install.sh")"
  command() { [ "$1 $2" != "-v jq" ] && builtin command "$@"; }
  # shellcheck disable=SC2034 # used by install_programs
  PACKAGE="$T/programs"
  mkdir -p "$PACKAGE/debs" && : >"$PACKAGE/debs/Packages"
  install_programs
)
expect "programs: only what is missing" only_jq
expect "programs: not Docker again" sh -c 'grep " install " "$1" | grep -q "recommends jq$"' _ "$F/apt"

# --- the installation ----------------------------------------------------------------------------------
: >"$F/calls"
install_it "${GO[@]}" --other-names "hooks.example.com" >"$T/screen" 2>&1
rc=$?
expect "install: ends well" [ $rc = 0 ]
[ $rc = 0 ] || tail -40 "$T/screen"
order() { # order <text>...: these calls happened, in this order
  local want last=0 at
  for want in "$@"; do
    at=$(awk -v w="$want" -v l="$last" 'NR > l && index($0, w) {print NR; exit}' "$F/calls")
    [ -n "$at" ] || { echo "missing after line $last: $want"; return 1; }
    last=$at
  done
}
expect "install: the order" order "load" "up -d --no-deps postgres redis" "CREATE DATABASE" "restart postgres" "up -d --no-deps keycloak" "rails db:prepare" \
  "alembic upgrade head" "migrate:up" "up -d --no-build --no-deps omni-core" "up -d --no-build --no-deps nginx" "omni:set_owner"
expect "install: PostgreSQL does not restart under Keycloak" sh -c '! sed "1,/no-deps keycloak/d" "$1" | grep "restart postgres"' _ "$F/calls"
expect "install: no message that looks like a fault" hasnt "$T/screen" "was not reloaded"
SECRETS="POSTGRES_PASSWORD SECRET_KEY_BASE OMNI_SECRETS_KEY OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET KEYCLOAK_ADMIN_PASSWORD
  KEYCLOAK_DB_PASSWORD OMNI_CORE_DB_PASSWORD OMNI_AI_DB_PASSWORD OMNI_FLOWS_DB_PASSWORD OMNI_VOICE_DB_PASSWORD OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET OMNI_AI_CONTEXT_KEY"
value() { sed -n "s/^$1=//p" "$SITE/.env"; }
every_secret() { local n; for n in $SECRETS; do [ "$(value "$n" | wc -c)" -ge 40 ] || { echo "$n is missing"; return 1; }; done; }
expect "secrets: all are made" every_secret
expect "secrets: all are different" [ "$(for n in $SECRETS; do value "$n"; done | sort -u | wc -l)" = 13 ]
private() { [ "$(stat -c %a "$1")" = 600 ]; }
for f in "$SITE/.env" "$SITE/certs/site.key" "$T/home/.fonex-omni-backup.key" "$T/install.log"; do expect "secrets: only for its owner: ${f##*/}" private "$f"; done
told() { local n; for n in $SECRETS; do ! grep -qF -- "$(value "$n")" "$1" || { echo "$n is in $1"; return 1; }; done; }
for f in "$T/screen" "$T/install.log" "$F/calls"; do expect "secrets: none in ${f##*/}" told "$f"; done
expect "secrets: the first password is on the screen once" [ "$(grep -c Omni-FirstSecret9a "$T/screen")" = 1 ]
expect "secrets: and not in the log" hasnt "$T/install.log" Omni-FirstSecret9a
expect "install: the address of the sign-in" has "$SITE/.env" "OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni"
expect "install: by invitation only" has "$SITE/.env" "OMNI_OIDC_JIT_PROVISION=false"
expect "install: fitted to the server" grep -q '^OMNI_WEB_WORKERS=' "$SITE/.env"
expect "nginx: both names" has "$SITE/nginx.conf" "server_name support.example.com hooks.example.com;"
expect "nginx: no mark is left" sh -c '! grep -q "__[A-Z_]*__" "$1" "$2"' _ "$SITE/nginx.conf" "$SITE/docker-compose.site.yml"
expect "nginx: Let's Encrypt can read its proof" has "$SITE/nginx.conf" "location ^~ /.well-known/acme-challenge/ { root /var/www/acme;"
expect "nginx: the rest of port 80 goes to https" has "$SITE/nginx.conf" 'location / { return 301 https://$server_name$request_uri; }'
expect "nginx: no HSTS with a self-signed certificate" hasnt "$SITE/nginx.conf" "add_header Strict-Transport-Security"
expect "certificate: for both names" sh -c 'openssl x509 -in "$1" -noout -checkhost hooks.example.com | grep -q "does match"' _ "$SITE/certs/site.crt"
direct() { ! grep '^curl' "$F/calls" | grep -E 'https://' | grep -vF -- '--connect-to ::127.0.0.1:'; }
expect "checks: the server asks itself directly, not through its public address" direct
expect "timers: backup" has "$F/systemctl" "enable --now --quiet fonex-backup.timer"
expect "timers: certificate" has "$F/systemctl" "enable --now --quiet fonex-certificate.timer"
expect "timers: updates do not come from a Git server" sh -c '! ls "$1" | grep -q fonex-deploy' _ "$T/units"
expect "timers: with the right account" has "$T/units/fonex-backup.service" "$D/assets/backup.sh run"
expect "install: the check is good" has "$T/screen" "READY for production mode"

# --- again: it repairs, and changes no key ---------------------------------------------------------------
cp "$SITE/.env" "$T/env-before"
cp "$SITE/certs/site.crt" "$T/crt-before"
expect "again: ends well" install_it "${GO[@]}" --other-names "hooks.example.com"
expect "again: the same settings and keys" cmp "$SITE/.env" "$T/env-before"
expect "again: the same certificate" cmp "$SITE/certs/site.crt" "$T/crt-before"
expect "again: no second owner" [ "$(grep -c 'omni:set_owner' "$F/calls")" = 1 ]
refuse "again: another name is another command" install_it --name other.example.com --owner-email owner@example.com --owner-name O
octl() { sh "$T/omnictl" "$@" </dev/null; }
expect "again: without the package" octl setup

# --- omnictl ------------------------------------------------------------------------------------------------
expect "omnictl: help" octl help
expect "omnictl: status" octl status
expect "omnictl: the version" [ "$(octl version)" = 1.0.0 ]
expect "omnictl: check" octl check
refuse "omnictl: an unknown command" octl dance
octl new-password >"$T/out" 2>&1
expect "omnictl: a new password for the owner" grep -qE '^One-time password for owner@example.com: Omni-[0-9a-f]{20}$' "$T/out"
expect "omnictl: it is on no command line" hasnt "$F/calls" "$(sed -n 's/.*: \(Omni-.*\)/\1/p' "$T/out")"

make_cert() { openssl req -x509 -newkey rsa:2048 -nodes -days "$1" -subj /CN=x -addext "subjectAltName=$2" -keyout "$3.key" -out "$3.crt" 2>/dev/null; }
make_cert 90 DNS:support.example.com,DNS:hooks.example.com "$F/real"
make_cert 90 DNS:support.example.com "$T/one-name"
make_cert 90 DNS:support.example.com,DNS:hooks.example.com "$T/other"
refuse "certificate: the key of another one" octl certificate own "$F/real.crt" "$T/other.key"
refuse "certificate: not for every name" octl certificate own "$T/one-name.crt" "$T/one-name.key"
expect "certificate: says which name" has "$T/out" "not for hooks.example.com"
expect "certificate: the old one stays" cmp "$SITE/certs/site.crt" "$T/crt-before"
expect "certificate: a good one" octl certificate own "$F/real.crt" "$F/real.key"
expect "certificate: is in use" cmp "$SITE/certs/site.crt" "$F/real.crt"
expect "certificate: no copy of the key is left" sh -c '! ls "$1"/incoming.* 2>/dev/null' _ "$D"
: >"$F/certbot-fails"
refuse "certificate: Let's Encrypt says no" octl certificate letsencrypt owner@example.com
rm "$F/certbot-fails"
cp "$T/other.crt" "$F/real.crt" && cp "$T/other.key" "$F/real.key"
expect "certificate: Let's Encrypt" octl certificate letsencrypt owner@example.com
expect "certificate: HSTS now" has "$SITE/nginx.conf" "add_header Strict-Transport-Security"
make_cert 90 DNS:support.example.com,DNS:hooks.example.com "$F/real"
expect "certificate: is renewed" bash "$D/releases/$first/installer/product.sh" renew
expect "certificate: the new one is in use" cmp "$SITE/certs/site.crt" "$F/real.crt"
: >"$F/nginx-refuses"
cp "$SITE/nginx.conf" "$T/nginx-before"
refuse "nginx: refuses the new settings" octl certificate self-signed
expect "nginx: the old ones are back" cmp "$SITE/nginx.conf" "$T/nginx-before"
expect "nginx: and the old certificate" cmp "$SITE/certs/site.crt" "$F/real.crt"
expect "nginx: and its key" cmp "$SITE/certs/site.key" "$F/real.key"
expect "nginx: and its kind" grep -q '^CERTIFICATE=letsencrypt' "$D/deploy.conf"
rm "$F/nginx-refuses"

: >"$F/stdin"
expect "address: another one" octl address chat.example.org
expect "address: in the settings" has "$SITE/.env" "OMNI_OIDC_ISSUER=https://chat.example.org/auth/realms/fonex-omni"
expect "address: the sign-in page knows it, and keeps the rest" sh -c 'grep "\"omni-web\"" "$1" | jq -e "
  .redirectUris[0] == \"https://chat.example.org/app/auth/callback\" and .webOrigins == [\"https://chat.example.org\"] and
  .attributes[\"post.logout.redirect.uris\"] == \"https://chat.example.org/*\" and .attributes[\"pkce.code.challenge.method\"] == \"S256\""' _ "$F/stdin"
expect "address: in nginx" has "$SITE/nginx.conf" "server_name chat.example.org;"
expect "address: a certificate for it" sh -c 'openssl x509 -in "$1" -noout -checkhost chat.example.org | grep -q "does match"' _ "$SITE/certs/site.crt"
expect "address: a number" octl address 192.0.2.10
refuse "certificate: Let's Encrypt and a number" octl certificate letsencrypt owner@example.com
expect "address: back" octl address support.example.com

: >"$F/stdin"
: >"$F/calls"
product() { bash "$D/releases/$(cat "$D/state/current")/installer/product.sh" "$@"; }
cp "$SITE/.env" "$T/env-mail"
refuse "mail: a password that Compose cannot read" sh -c 'printf "%s\n" "abc\\" | bash "$1" mail mail.example.com 587 robot no-reply@example.com' _ "$D/releases/$first/installer/product.sh"
expect "mail: nothing was changed, also not in Keycloak" sh -c 'cmp "$1" "$2" && ! grep -q smtpServer "$3"' _ "$SITE/.env" "$T/env-mail" "$F/stdin"
mail_password='p$a"s\s w0rd'
printf '%s\n' "$mail_password" | product mail mail.example.com 587 'robot@example.com' no-reply@example.com >"$T/out" 2>&1
expect "mail: is set" [ $? = 0 ]
expect "mail: Keycloak has it" sh -c 'grep smtpServer "$1" | "$3" -e --arg p "$2" ".smtpServer.password == \$p and .smtpServer.starttls == \"true\" and .smtpServer.auth == \"true\""' _ "$F/stdin" "$mail_password" "$JQ"
expect "mail: Compose reads the password as it is" has "$SITE/.env" "SMTP_PASSWORD='$mail_password'"
expect "mail: the password is on no command line and no screen" sh -c '! grep -qF "w0rd" "$1" "$2"' _ "$F/calls" "$T/out"
expect "mail: port 465" sh -c 'echo | bash "$1" mail mail.example.com 465 "" no-reply@example.com' _ "$D/releases/$first/installer/product.sh"
expect "mail: TLS from the first byte" has "$SITE/.env" "SMTP_TLS=true"
expect "mail: no login is left" hasnt "$SITE/.env" "SMTP_PASSWORD"

mkdir "$T/second-disk"
expect "backup: a second place" octl backup-to "$T/second-disk"
refuse "backup: a folder that is not there" octl backup-to "$T/nothing-here"
expect "backup: the good one stays" grep -q "^BACKUP_COPY_TO=.*second-disk" "$D/deploy.conf"

# --- updates --------------------------------------------------------------------------------------------------
printf 'class Add < ActiveRecord::Migration[7.1]\n  def change\n    add_column :a, :b, :text\n  end\nend\n' >"$T/src/chatwoot/engines/omni_core/db/migrate/20990101000000_add.rb"
g add -A -f && g commit -qm two
pack 1.1.0 --sign "$T/sign.pem" >/dev/null
second=$(tar -xOf "$T/made/fonex-omni-1.1.0.tar" fonex-omni-1.1.0/RELEASE)
g commit -q --allow-empty -m three && pack 1.2.0 --sign "$T/other.pem" >/dev/null
echo "db:migrate" >"$F/broken"
ROOM_MB=8000 refuse "update: no room on the disk" octl update "$T/made/fonex-omni-1.1.0.tar"
expect "update: is told before it unpacks" sh -c 'grep -q "not enough room" "$1" && ! grep -q unpacking "$1"' _ "$T/out"
refuse "update: one whose migration fails" octl update "$T/made/fonex-omni-1.1.0.tar"
expect "update: the old version runs on" [ "$(octl version) $(cat "$D/state/current")" = "1.0.0 $first" ]
rm "$F/broken"
octl update "$T/made/fonex-omni-1.1.0.tar" >"$T/out" 2>&1
expect "update: from the archive" [ $? = 0 ]
expect "update: it asked the migrations: this one only adds" has "$T/out" "the database only gets additions"
expect "update: is running" [ "$(octl version) $(cat "$D/state/current")" = "1.1.0 $second" ]
expect "update: nothing unpacked is left" sh -c '! ls -d "$1"/fonex-package.* 2>/dev/null' _ "$T/tmp"
expect "update: the same again is fine" octl update "$T/made/fonex-omni-1.1.0.tar"
refuse "update: an older one" octl update "$T/made/fonex-omni-1.0.0.tar"
refuse "update: signed with another key" octl update "$T/made/fonex-omni-1.2.0.tar"
expect "update: says why" has "$T/out" "not signed with the key"
# The power goes off in the middle: the record of it is there, and the containers are half new.
echo "$second $first" >"$D/state/in-progress"
echo "$first" >"$D/state/current"
expect "update: cut off, then repaired" octl repair
expect "update: the version before it runs" sh -c '[ ! -e "$1/in-progress" ] && [ "$(cat "$1/current")" = "$2" ]' _ "$D/state" "$first"
expect "update: and again to the new one" octl update "$T/made/fonex-omni-1.1.0.tar"
# Cut off after the deployment, before the last steps.
echo 1.0.0 >"$D/state/version"
rm "$T/units/fonex-repair.service"
expect "update: cut off at its end, the same command finishes it" octl update "$T/made/fonex-omni-1.1.0.tar"
expect "update: the number is right again" [ "$(octl version)" = 1.1.0 ]
expect "update: and the units" test -e "$T/units/fonex-repair.service"
# The images of the version before are not here: nothing may be stopped for a way back that does not work.
mv "$F/loaded" "$F/not-loaded"
: >"$F/calls"
refuse "rollback: the old version is not complete" octl rollback
expect "rollback: nothing was stopped" sh -c '! grep -qE " (stop|rm|up) " "$1"' _ "$F/calls"
expect "rollback: nothing is left half done" test ! -e "$D/state/in-progress"
mv "$F/not-loaded" "$F/loaded"
# The power goes off during a rollback: current is still the new version, and must not come back.
echo "$second" >"$D/state/current"
echo "$first" >"$D/state/previous"
echo "$second $first" >"$D/state/in-progress"
expect "rollback: cut off, then repaired" octl repair
expect "rollback: the bad version does not come back" [ "$(octl version) $(cat "$D/state/current")" = "1.0.0 $first" ]
expect "rollback: the start of the server uses the same command" has "$T/units/fonex-repair.service" "fonex-deploy.sh repair"
expect "update: to the new one again" octl update "$T/made/fonex-omni-1.1.0.tar"
expect "update: rollback" octl rollback
expect "update: the version before runs" [ "$(octl version) $(cat "$D/state/current")" = "1.0.0 $first" ]
tar -C "$T/made" -xf "$T/made/fonex-omni-1.1.0.tar"
expect "update: install.sh of a newer package does the same" bash "$T/made/fonex-omni-1.1.0/install.sh" --help
P="$T/made/fonex-omni-1.1.0"
refuse "update: not with install.sh of the new package, which cannot vouch for itself" install_it
expect "update: says the right command" has "$T/out" "omnictl update"
expect "update: from an unpacked folder" octl update "$P"
expect "update: runs" [ "$(octl version)" = 1.1.0 ]

# --- the server is gone ------------------------------------------------------------------------------------------
cp "$SITE/.env" "$T/env-before"
S="$T/set"
seal() { # seal <file>: what is in $S, as backup.sh packs it
  (cd "$S" && find . -type f ! -name SHA256SUMS -print0 | xargs -0 sha256sum >"$T/sums" && cp "$T/sums" SHA256SUMS)
  tar -C "$S" -cf - . | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass "file:$T/key" -salt >"$1"
}
mkdir -p "$S/db"
echo dump >"$S/db/fonex_omni.dump"
: >"$S/globals.sql"
tar -cf "$S/storage.tar" -T /dev/null
tar -C "$SITE" -cf "$S/site.tar" .
tar -C "$D" -cf "$S/deploy-home.tar" deploy.conf keys state assets
cp "$T/home/.fonex-omni-backup.key" "$T/key"
seal "$T/fonex-20300101-020000.tar.enc"
for version in 1.0.0 9.0.0; do # the same, made by an older and by a newer version
  mkdir -p "$T/v/state" && echo $version >"$T/v/state/version" && tar -C "$T/v" -cf "$S/deploy-home.tar" state
  seal "$T/of-$version.tar.enc"
done
: >"$F/calls"
refuse "go back: a backup of a newer version" octl restore "$T/of-9.0.0.tar.enc" --yes
expect "go back: nothing was stopped" sh -c '! grep -qE "^(stop|compose .* (stop|rm) )|pg_restore -U" "$1"' _ "$F/calls"
expect "go back: a backup of an older version" octl restore "$T/of-1.0.0.tar.enc" --yes
expect "go back: then the tables of every service are brought up" order "pg_restore -U fonex -d fonex_omni" "rails db:prepare" "alembic upgrade head" "migrate:up" "up -d --no-build --no-deps omni-core"
expect "go back: nothing runs on the old tables" sh -c '! grep -q "^start " "$1"' _ "$F/calls"

refuse "uninstall: the wrong name" octl uninstall --yes wrong.example.com
expect "uninstall: nothing happened" test -e "$D/state/installed"
expect "uninstall: keeps the data" octl uninstall --yes support.example.com
expect "uninstall: no volume was deleted" test ! -e "$F/removed"
expect "uninstall: the settings are here" cmp "$SITE/.env" "$T/env-before"
expect "uninstall: the command and the timers are gone" sh -c '! ls "$1" "$2"/fonex-* 2>/dev/null' _ "$T/omnictl" "$T/units"
expect "uninstall: a backup that runs is stopped first" has "$F/systemctl" "stop fonex-backup.service"
expect "uninstall: no way back to images that are gone" test ! -e "$D/state/previous"
rm -f "$F/nginx-runs"
expect "uninstall: install.sh brings it back" install_it "${GO[@]}"
expect "uninstall: with the same keys" cmp "$SITE/.env" "$T/env-before"
expect "uninstall: with the data, but not the backups" octl uninstall --delete-data --yes support.example.com
expect "uninstall: the volume is deleted" has "$F/removed" fonex_postgres_data
expect "uninstall: only the backups are left" [ "$(ls -A "$D")" = backups ]
expect "uninstall: and their key" test -s "$T/home/.fonex-omni-backup.key"
rm -f "$T/home/.fonex-omni-backup.key" "$F/nginx-runs" "$F/keycloak-database"

: >"$F/volume"
refuse "install: a database without its keys" install_it "${GO[@]}"
expect "install: says what to do" has "$T/out" "--restore"
rm "$F/volume"
rm -rf "${D:?}"
sed 's/x/y/' "$T/key" | tac -rs . >"$T/wrong-key"
refuse "restore: the wrong key" install_it --restore "$T/fonex-20300101-020000.tar.enc" --backup-key "$T/wrong-key"
expect "restore: left nothing" test ! -e "$D/deploy.conf"
echo "db:prepare" >"$F/broken"
refuse "restore: stops half way" install_it --restore "$T/fonex-20300101-020000.tar.enc" --backup-key "$T/key"
rm "$F/broken"
expect "restore: the same command goes on, and asks for no owner" install_it --restore "$T/fonex-20300101-020000.tar.enc" --backup-key "$T/key"
expect "restore: the old keys" cmp "$SITE/.env" "$T/env-before"
expect "restore: the data went in" has "$F/calls" "pg_restore -U fonex -d fonex_omni"
expect "restore: once" test ! -e "$D/state/restore" -a ! -e "$D/state/restoring"
expect "restore: afterwards this server is not overwritten by it" sh -c '! bash "$1/installer/install.sh" --restore "$2" </dev/null' _ "$P" "$T/fonex-20300101-020000.tar.enc"
expect "restore: no second owner is asked for" [ "$(cat "$F/owner")" = owner@example.com ]
expect "uninstall: everything" octl uninstall --delete-data --delete-backups --yes support.example.com
expect "uninstall: nothing is left" test ! -e "$D"

# --- a wrong name at the first try ------------------------------------------------------------------------------------------
rm -f "$F/nginx-runs" "$F/keycloak-database" "$F/owner"
: >"$F/silent"
WAIT_MAX=0 refuse "wrong name: the installation stops" install_it --name 203.0.113.9 --owner-email owner@example.com --owner-name O
expect "wrong name: omnictl is there already" octl help
rm "$F/silent"
: >"$F/stdin"
expect "wrong name: the right one, with the same command" install_it "${GO[@]}"
expect "wrong name: the settings have the right one" sh -c '! grep -rq 203.0.113.9 "$1/deploy.conf" "$1/site/.env" "$1/site/nginx.conf"' _ "$D"
expect "wrong name: so has the certificate" sh -c 'openssl x509 -in "$1" -noout -checkhost support.example.com | grep -q "does match"' _ "$SITE/certs/site.crt"
expect "wrong name: and Keycloak" has "$F/stdin" "https://support.example.com/app/auth/callback"
expect "wrong name: clean up" octl uninstall --delete-data --delete-backups --yes support.example.com

# --- a VM image ----------------------------------------------------------------------------------------------------------
rm -f "$F/nginx-runs" "$F/keycloak-database" "$F/owner"
expect "image: programs and images only" install_it --prepare
expect "image: no key and no settings" sh -c '! find "$1" -name ".env" -o -name "*.key" -o -name deploy.conf | grep .' _ "$T/home"
expect "image: the first start" octl setup "${GO[@]}"
expect "image: now with keys" every_secret

if command -v systemd-analyze >/dev/null && [ -e /usr/lib/systemd/system/ssh.socket ]; then
  # The whole start of a server with this unit in it. One unit alone shows no circle.
  U="$T/start"
  mkdir -p "$U/multi-user.target.wants" "$U/sockets.target.wants"
  cp "$ROOT/packer/files/fonex-hostkeys.service" "$U/"
  ln -s ../fonex-hostkeys.service "$U/multi-user.target.wants/"
  ln -s /usr/lib/systemd/system/ssh.socket "$U/sockets.target.wants/"
  SYSTEMD_UNIT_PATH="$U:" systemd-analyze verify multi-user.target >"$T/out" 2>&1 || true
  expect "image: no circle at the start of the machine" sh -c '! grep -i "cycle" "$1"' _ "$T/out"
else
  echo "skip the start of the machine (no systemd-analyze or no ssh.socket here)"
fi
# Read only, never started here: it empties the machine that it runs on.
expect "image: the clean-up first asks whether this is the machine of packer" \
  [ "$(grep -vE '^(#|set )' "$ROOT/packer/files/clean.sh" | sed -n 1p | cut -c1-14)" = "id packer >/de" ]
printf '#!/bin/sh\ncase "$1" in convert) for a in "$@"; do last=$a; done; echo disk >"$last" ;; info) echo "{\\"virtual-size\\": 85899345920}" ;; esac\n' >"$B/qemu-img"
chmod +x "$B/qemu-img"
mkdir "$T/image" && echo x >"$T/image/fonex-omni-1.0.0.qcow2"
expect "image: OVA" bash "$ROOT/packer/make-ova.sh" "$T/image/fonex-omni-1.0.0.qcow2" 1.0.0
expect "image: the description comes first" [ "$(tar -tf "$T/image/fonex-omni-1.0.0.ova" | tr '\n' ' ')" = "fonex-omni-1.0.0.ovf fonex-omni-1.0.0.mf fonex-omni-1.0.0-disk1.vmdk " ]
tar -C "$T/image" -xf "$T/image/fonex-omni-1.0.0.ova"
expect "image: its checksums" sh -c 'cd "$1" && sed "s/^SHA256(\(.*\))= \(.*\)/\2  \1/" fonex-omni-1.0.0.mf | sha256sum -c --quiet' _ "$T/image"
expect "image: the description is XML, with the size of the disk" python3 -I -c '
import sys, xml.etree.ElementTree as x
t = x.parse(sys.argv[1]); s = open(sys.argv[1]).read()
assert "__" not in s and "85899345920" in s' "$T/image/fonex-omni-1.0.0.ovf"

echo
if [ $FAILS = 0 ]; then echo "ALL OK"; else echo "$FAILS FAILED"; fi
exit $((FAILS > 0))
