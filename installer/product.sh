#!/usr/bin/env bash
# What install.sh and omnictl do as the product's own account. Do not run it yourself: use omnictl.
# It only puts the scripts of deploy/ in the right order; how each one works is in deploy/README.md.
# A secret comes on stdin or is made here. It is never an argument and never printed, but for a one-time first password.
set -Eeuo pipefail
umask 022
RELEASE_DIR=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=deploy/lib-db.sh
. "$RELEASE_DIR/deploy/lib-db.sh"
HOME_DIR="${FONEX_DEPLOY_HOME:-$HOME/fonex-omni-deploy}"
STATE="$HOME_DIR/state"
SITE="$HOME_DIR/site"
VERSION=$(cat "$RELEASE_DIR/VERSION" 2>/dev/null || echo 0)
CERTBOT="${CERTBOT_IMAGE:-certbot/certbot:v5.12.1@sha256:413b8d8eecba42541b89c2e0fa9bcc858ac110447371a7f4fd79b789283344dc}"
STATEFUL='postgres|redis|keycloak|nginx'

fx() { bash "$HOME_DIR/fonex-deploy.sh" compose "$@" </dev/null; }
apps() { fx config --services | grep -vxE "$STATEFUL" | tr '\n' ' '; }
settings() {
  load_config
  KC="$PROJECT-keycloak-1" NGINX="$PROJECT-nginx-1"
  ISSUER=$(env_value OMNI_OIDC_ISSUER)
  REALM=${ISSUER##*/}
}

# --- small helpers --------------------------------------------------------------------
put_line() { # put_line <file> <name> <text>: the file is whole or the old one
  local tmp
  tmp=$(mktemp "$1.XXXXXX")
  grep -v "^$2=" "$1" >"$tmp" || true
  printf '%s=%s\n' "$2" "$3" >>"$tmp"
  mv "$tmp" "$1"
}
set_env() { put_line "$SITE/.env" "$1" "$2"; }
set_conf() { put_line "$HOME_DIR/deploy.conf" "$1" "$(printf %q "$2")"; }
drop_env() { sed -i "/^$1=/d" "$SITE/.env"; }
# A secret is made once. A later run keeps it: stored data opens only with the key that wrote it.
secret() { # secret <name> [base64]
  [ -z "$(env_value "$1")" ] || return 0
  if [ "${2:-hex}" = base64 ]; then set_env "$1" "$(openssl rand -base64 32)"; else set_env "$1" "$(openssl rand -hex 32)"; fi
}
good_names() { # good_names <name>...: names or IPv4 addresses that a browser can open
  local name
  [ $# -gt 0 ] || die "a name is missing"
  for name in "$@"; do
    [[ "$name" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] ||
      die "'$name' is not a name like support.example.com (small letters) or an address like 192.0.2.10"
    [[ ! "$name" =~ ^[0-9.]+$ ]] || [[ "$name" =~ ^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.|$)){4}$ && "$name" != *. ]] ||
      die "'$name' is not an address: four numbers from 0 to 255, like 192.0.2.10"
    [[ "$name" != 127.* && "$name" != *.localhost ]] || die "'$name' is only this server itself: other computers cannot open it"
  done
}
is_address() { [[ "$1" =~ ^[0-9.]+$ ]]; }
wait_for() { # wait_for <seconds> <what> <command>
  local end=$((SECONDS + ${WAIT_MAX:-$1})) what=$2
  shift 2
  until "$@" >/dev/null 2>&1; do
    [ $SECONDS -lt $end ] || die "$what does not answer. Look: omnictl logs"
    sleep "${WAIT_STEP:-3}"
  done
}
inside() { # inside <commands> [arguments]: in the Keycloak container, signed in as its administrator. stdin goes on to the commands
  local commands=$1
  shift
  { env_value KEYCLOAK_ADMIN_PASSWORD; echo; cat; } | docker exec -i "$KC" bash -c "$KC_LOGIN
$commands" omni "$REALM" "$@"
}

# --- first steps ----------------------------------------------------------------------
write_settings() { # write_settings <time zone> <names...>
  local zone=$1 name
  shift
  mkdir -p "$SITE/certs" "$SITE/acme" "$STATE/failed" "$HOME_DIR/logs" "$HOME_DIR/keys" "$HOME_DIR/assets"
  chmod 700 "$SITE/certs" "$HOME_DIR/keys"
  if [ ! -f "$HOME_DIR/deploy.conf" ]; then
    good_names "$@"
    # Without .env there are no keys, and a database from before could never be read again.
    ! docker volume inspect fonex_postgres_data >/dev/null 2>&1 || [ -f "$SITE/.env" ] ||
      die "there is a database of Fonex Omni here, but its settings and keys are gone. Use --restore with a backup"
    (umask 077; cat >"$HOME_DIR/deploy.conf.new" <<CONF
SITE_DIR="$SITE"
PROJECT=fonex
IMAGE_PREFIX=fonex-omni
PUBLIC_URL="https://$1"
SITE_NAMES="$*"
CERTIFICATE=self-signed
# Updates come from an archive (omnictl update), not from a Git server.
REPO_SSH=""
CI_REPO=""
BRANCH=package
CONF
    )
    mv "$HOME_DIR/deploy.conf.new" "$HOME_DIR/deploy.conf"
  elif [ $# -gt 0 ] && [ ! -e "$STATE/installed" ] && [ "$*" != "$(. "$HOME_DIR/deploy.conf" && printf %s "$SITE_NAMES")" ]; then
    good_names "$@" # the first try had another name, and never ended
    : >"$STATE/new-name"
    set_conf PUBLIC_URL "https://$1"
    set_conf SITE_NAMES "$*"
    set_conf CERTIFICATE self-signed
    [ ! -f "$SITE/.env" ] || set_env OMNI_OIDC_ISSUER "https://$1/auth/realms/fonex-omni"
    rm -f "$SITE/certs/site.crt"
  fi
  grep -q '^CHECK_ADDRESS=' "$HOME_DIR/deploy.conf" || echo 'CHECK_ADDRESS=127.0.0.1' >>"$HOME_DIR/deploy.conf"
  [ -f "$SITE/.env" ] || (umask 077; : >"$SITE/.env")
  settings
  [ -n "$(env_value POSTGRES_DB)" ] || set_env POSTGRES_DB fonex_omni
  [ -n "$(env_value POSTGRES_USER)" ] || set_env POSTGRES_USER fonex
  for name in POSTGRES_PASSWORD SECRET_KEY_BASE OMNI_SECRETS_KEY OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET \
    KEYCLOAK_ADMIN_PASSWORD KEYCLOAK_DB_PASSWORD OMNI_CORE_DB_PASSWORD OMNI_AI_DB_PASSWORD OMNI_FLOWS_DB_PASSWORD \
    OMNI_VOICE_DB_PASSWORD OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET; do secret "$name"; done
  secret OMNI_AI_CONTEXT_KEY base64
  [ -n "$(env_value KEYCLOAK_DB_NAME)" ] || set_env KEYCLOAK_DB_NAME keycloak
  [ -n "$(env_value OMNI_OIDC_ISSUER)" ] || set_env OMNI_OIDC_ISSUER "$PUBLIC_URL/auth/realms/fonex-omni"
  # People join by invitation only.
  [ -n "$(env_value OMNI_OIDC_JIT_PROVISION)" ] || set_env OMNI_OIDC_JIT_PROVISION false
  [ -z "$zone" ] || [ -n "$(env_value OMNI_DEFAULT_TIMEZONE)" ] || set_env OMNI_DEFAULT_TIMEZONE "$zone"
  [ -s "$HOME/.fonex-omni-backup.key" ] || (umask 077; openssl rand -base64 48 >"$HOME/.fonex-omni-backup.key")
  settings
}
use_release() { # the scripts and the compose files of this version
  cp -r "$RELEASE_DIR/deploy/." "$HOME_DIR/assets/"
  install -m 755 "$RELEASE_DIR/deploy/fonex-deploy.sh" "$HOME_DIR/fonex-deploy.sh"
  put current "$(basename "$RELEASE_DIR")"
  site_file
}
site_file() {
  sed "s#__SITE_DIR__#$SITE#g" "$RELEASE_DIR/installer/docker-compose.site.yml" >"$SITE/docker-compose.site.yml.new"
  mv "$SITE/docker-compose.site.yml.new" "$SITE/docker-compose.site.yml"
}

# --- restore ----------------------------------------------------------------------------
# unpack_settings <backup>: the settings and keys of the old server, on a server that has none. The data comes in setup.
unpack_settings() {
  local file=$1 T old
  [ ! -e "$HOME_DIR/deploy.conf" ] || die "this server has the product already. To go back to an old backup of the same server: omnictl restore"
  T=$(mktemp -d "$HOME_DIR/.unpack.XXXXXX")
  # shellcheck disable=SC2064 # the folder of now
  trap "rm -rf -- '$T'" EXIT
  mkdir -p "$T/home" "$T/site"
  : >"$T/site/.env"
  printf 'SITE_DIR="%s"\nPROJECT=none\nPG_CONTAINER=\n' "$T/site" >"$T/home/deploy.conf"
  FONEX_DEPLOY_HOME="$T/home" bash "$RELEASE_DIR/deploy/backup.sh" unpack "$file" "$T/set" || die "the backup was not opened. Nothing was changed"
  mkdir "$T/old"
  tar -C "$T/old" -xf "$T/set/deploy-home.tar"
  # shellcheck disable=SC2016
  old=$(bash -c '. "$1" && printf "%s %s" "$PROJECT" "$SITE_DIR"' _ "$T/old/deploy.conf") || die "the settings in the backup cannot be read"
  [ "$old" = "fonex $SITE" ] || die "this backup is of a server that was not made with install.sh: read deploy/README.md, 'Backup and restore'"
  old=$(cat "$T/old/state/version" 2>/dev/null || echo 0)
  [ "$(printf '%s\n%s\n' "$old" "$VERSION" | sort -V | tail -1)" = "$VERSION" ] || die "the backup is of version $old, which is newer than this one ($VERSION). Use the package of $old"
  # What the old server was doing is no news here.
  (cd "$T/old/state" && rm -rf current previous previous-dump in-progress needs-help waiting kept-databases installed failed alerts queues *-status)
  mkdir -p "$SITE"
  tar -C "$SITE" -xpf "$T/set/site.tar"
  cp -rp "$T/old/state" "$T/old/keys" "$HOME_DIR/"
  printf '%s\n' "$file" >"$STATE/restore"
  : >"$STATE/restoring" # until finish: install.sh --restore goes on where it stopped
  mv "$T/old/deploy.conf" "$HOME_DIR/deploy.conf" # last: from here setup goes on with these settings
  log "the settings of $(sed -n 's/^PUBLIC_URL=//p' "$HOME_DIR/deploy.conf") are back"
}
# 44: the databases and the files are back, but the backup is too old for its sign-in accounts. That is no failure.
put_back() { # put_back <file|latest>
  local rc=0
  bash "$HOME_DIR/assets/backup.sh" restore "$1" --overwrite || rc=$?
  [ $rc != 44 ] || { log "WARNING: restored, but WITHOUT the sign-in accounts. Read the lines above"; return 0; }
  return $rc
}
restore_data() {
  local file
  [ -f "$STATE/restore" ] || return 0
  file=$(cat "$STATE/restore")
  # Made, not started: the uploaded files go into the volume of omni-core.
  fx create --no-build omni-core keycloak
  put_back "$file" || return 1
  rm -f "$STATE/restore"
  [[ "$file" != "$HOME_DIR"/incoming.* ]] || rm -f "$file"
}

go_back() { # go_back <file|latest>: on the same server
  KEEP_STOPPED=1 put_back "$1" || die "not restored: read above. When the services are stopped now, start the same command again"
  migrate # the backup may be of a version before this one
  start_sign_in
  start_apps
  wait_for 600 "$PUBLIC_URL" site_answers
  log "the product runs with the backup"
}

# --- setup: every step may run again -----------------------------------------------------
start_data() {
  log "PostgreSQL and Redis"
  fx up -d --no-deps postgres redis
  # By address: while PostgreSQL makes its first files it listens inside only.
  wait_for 300 PostgreSQL docker exec "$PG_CONTAINER" pg_isready -h 127.0.0.1 -U "$(db_admin)" -d "$(db_name)"
  restore_data
  local db
  db=$(env_value KEYCLOAK_DB_NAME)
  [ "$(sql postgres -c "SELECT 1 FROM pg_database WHERE datname = '$db'")" = 1 ] || sql postgres -c "CREATE DATABASE \"$db\""
  bash "$HOME_DIR/assets/db-roles.sh" apply
  # Fits PostgreSQL to this server. It restarts it, so this comes before Keycloak, whose connections would die.
  [ -n "$(env_value OMNI_WEB_WORKERS)" ] || ONLY_DATABASE=1 bash "$HOME_DIR/assets/size-server.sh" apply
}
healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' "$1")" = healthy ]; }
start_sign_in() {
  log "Keycloak"
  fx up -d --no-deps keycloak
  wait_for 600 Keycloak healthy "$KC"
  [ ! -e "$STATE/new-name" ] || { web_client "$PUBLIC_URL"; rm -f "$STATE/new-name"; }
}
migrate() {
  local before
  before=$(cat "$STATE/version" 2>/dev/null || true)
  if [ -n "$before" ] && [ "$before" != "$VERSION" ]; then
    log "a copy of the database before version $VERSION"
    mkdir -p "$HOME_DIR/backups"
    dump_db "$(db_name)" "$HOME_DIR/backups/$(date +%Y%m%d-%H%M%S)-before-$VERSION.dump" || die "the database could not be copied"
  fi
  log "the tables of the product"
  once() { DB_ADMIN_LOGIN=1 fx run --rm --no-deps -T -e POSTGRES_STATEMENT_TIMEOUT=0 "$@"; }
  once omni-core bundle exec rails db:prepare >/dev/null || die "the tables of omni-core were not made"
  once omni-ai alembic upgrade head || die "the tables of omni-ai were not made"
  once omni-flows npm run migrate:up || die "the tables of omni-flows were not made"
  bash "$HOME_DIR/assets/db-roles.sh" apply >/dev/null
}
start_apps() {
  log "the services"
  # shellcheck disable=SC2046 # a list of names
  fx up -d --no-build --no-deps $(apps)
}
site_answers() { [ -z "$(silent_paths)" ]; }
start_door() {
  log "nginx"
  [ -s "$SITE/certs/site.crt" ] || self_signed
  write_nginx
  fx up -d --no-build --no-deps nginx
  log "waiting for every address of the product"
  wait_for 600 "$PUBLIC_URL" site_answers
}
setup() { # setup <time zone> <names...>
  write_settings "$@"
  use_release
  start_data
  start_sign_in
  migrate
  start_apps
  start_door
  bash "$HOME_DIR/assets/keycloak-invitations.sh"
  put version "$VERSION"
}
finish() {
  put installed "$(date '+%F %T')"
  rm -f "$STATE/restoring"
  bash "$HOME_DIR/assets/production-check.sh"
}

# --- the owner --------------------------------------------------------------------------
owner_email() { sql "$(db_name)" -c "SELECT u.email FROM omni.installation i JOIN users u ON u.id = i.owner_user_id"; }
owner() { # owner <e-mail> <name>: prints the one-time password of a new account, and nothing else
  local answer
  if [ -n "$(owner_email)" ]; then log "there is an owner already" >&2; return 0; fi
  answer=$(fx run --rm --no-deps -T omni-core bundle exec rake omni:set_owner "EMAIL=$1" "NAME=$2" 2>"$HOME_DIR/logs/owner.log") ||
    { tail -5 "$HOME_DIR/logs/owner.log" >&2; die "the owner was not made"; }
  sed -n 's/^Temporary password[^:]*: //p' <<<"$answer" | tr -d '\r'
}
new_password() { # new_password: for the owner, one-time again. Prints it, and nothing else
  local email password
  email=$(owner_email)
  [ -n "$email" ] || die "there is no owner yet"
  password="Omni-$(openssl rand -hex 10)"
  # shellcheck disable=SC2016 # runs in the container
  printf '%s\n' "$password" | inside 'read -r new
    id=$(kc get users -r "$1" -q "email=$2" -q exact=true --fields id --format csv --noquotes | tr -d "\r")
    [ -n "$id" ] || { echo "no such account" >&2; exit 1; }
    trap '\''rm -f "$conf" "$conf.new"'\'' EXIT
    printf "{\"type\":\"password\",\"temporary\":true,\"value\":\"%s\"}" "$new" >"$conf.new"
    kc update "users/$id/reset-password" -r "$1" -n -f "$conf.new"' "$email" >/dev/null || die "Keycloak did not change the password"
  echo "$password"
}

# --- certificate and nginx ----------------------------------------------------------------
# The file is made from the template at each change and each update: do not edit it by hand.
# Added to it: on port 80 Let's Encrypt reads that the name is ours; everything else there goes to https as before.
nginx_text() {
  sed -e 's#^    \(return 301 https://[^;]*;\).*#    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; default_type text/plain; }\n    location / { \1 }#' \
    -e "s/__DOMAIN__/$SITE_NAMES/g; s#__TLS_CERT__#/etc/nginx/certs/site.crt#g; s#__TLS_KEY__#/etc/nginx/certs/site.key#g" \
    "$RELEASE_DIR/deploy/nginx.server.conf.template" |
    # A browser that once saw HSTS opens the site only with a good certificate, for a year.
    if [ "$CERTIFICATE" = letsencrypt ]; then cat; else sed '/add_header Strict-Transport-Security/d'; fi
}
write_nginx() { # nginx mounts this one file, so it is written over, not replaced
  local file="$SITE/nginx.conf" text
  text=$(nginx_text) && [ -n "$text" ] || die "the settings of nginx could not be made"
  [ ! -f "$file" ] || cp -p "$file" "$file.before"
  printf '%s\n' "$text" >"$file"
  [ "$(docker inspect -f '{{.State.Running}}' "$NGINX" 2>/dev/null)" = true ] || return 0
  if ! docker exec "$NGINX" nginx -t >"$HOME_DIR/logs/nginx-test.log" 2>&1 </dev/null; then
    [ ! -f "$file.before" ] || cat "$file.before" >"$file"
    tail -3 "$HOME_DIR/logs/nginx-test.log" >&2
    die "nginx does not accept its new settings; the old ones stay"
  fi
  docker exec "$NGINX" nginx -s reload >/dev/null 2>&1 </dev/null
}
keep_certificate() { # keep_certificate <certificate> <key>
  (umask 077; cat "$1" >"$SITE/certs/site.crt.new" && cat "$2" >"$SITE/certs/site.key.new")
  if [ -s "$SITE/certs/site.crt" ]; then # until nginx has taken the new ones
    cp -p "$SITE/certs/site.crt" "$SITE/certs/old.crt"
    cp -p "$SITE/certs/site.key" "$SITE/certs/old.key"
  fi
  mv "$SITE/certs/site.key.new" "$SITE/certs/site.key"
  mv "$SITE/certs/site.crt.new" "$SITE/certs/site.crt"
}
use_certificate() { # use_certificate <kind>: nginx takes the files that were kept
  CERTIFICATE=$1
  if ! (write_nginx); then
    if [ -s "$SITE/certs/old.crt" ]; then
      mv "$SITE/certs/old.key" "$SITE/certs/site.key"
      mv "$SITE/certs/old.crt" "$SITE/certs/site.crt"
    fi
    die "the certificate from before stays"
  fi
  set_conf CERTIFICATE "$1"
  rm -f "$SITE/certs/old.crt" "$SITE/certs/old.key"
}
self_signed() {
  local name list=""
  for name in $SITE_NAMES; do if is_address "$name"; then list="$list,IP:$name"; else list="$list,DNS:$name"; fi; done
  (umask 077; openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj /CN=self-signed -addext "subjectAltName=${list#,}" \
    -keyout "$SITE/certs/new.key" -out "$SITE/certs/new.crt" 2>/dev/null) || die "openssl made no certificate"
  keep_certificate "$SITE/certs/new.crt" "$SITE/certs/new.key"
  rm -f "$SITE/certs/new.crt" "$SITE/certs/new.key"
}
own_certificate() { # own_certificate <certificate with its chain> <key>
  local name how
  openssl x509 -in "$1" -noout 2>/dev/null || die "the certificate file is not a certificate (PEM)"
  openssl pkey -in "$2" -passin pass: -noout 2>/dev/null || die "the key file is not a key without a password (PEM)"
  [ "$(openssl x509 -in "$1" -noout -pubkey)" = "$(openssl pkey -in "$2" -passin pass: -pubout)" ] || die "the key does not belong to this certificate"
  openssl x509 -in "$1" -noout -checkend 86400 >/dev/null || die "the certificate has ended, or ends today"
  for name in $SITE_NAMES; do
    if is_address "$name"; then how=-checkip; else how=-checkhost; fi
    openssl x509 -in "$1" -noout "$how" "$name" | grep -q 'does match' || die "the certificate is not for $name"
  done
  keep_certificate "$1" "$2"
}
certbot() {
  mkdir -p "$SITE/letsencrypt"
  docker run --rm --user "$(id -u):$(id -g)" -v "$SITE/letsencrypt:/le" -v "$SITE/acme:/acme" "$CERTBOT" "$@" \
    --config-dir /le/config --work-dir /le/work --logs-dir /le/logs </dev/null
}
lets_encrypt() { # lets_encrypt <e-mail>
  local name names=()
  for name in $SITE_NAMES; do
    ! is_address "$name" || die "Let's Encrypt gives no certificate for an address like $name. First give the server a name: omnictl address"
    names+=(-d "$name")
  done
  certbot certonly --webroot -w /acme --cert-name site --non-interactive --agree-tos --email "$1" --keep-until-expiring "${names[@]}" ||
    die "Let's Encrypt gave no certificate; the old one stays. It must reach http://${SITE_NAMES%% *} from the internet (DNS, port 80)"
  keep_certificate "$SITE/letsencrypt/config/live/site/fullchain.pem" "$SITE/letsencrypt/config/live/site/privkey.pem"
}
certificate() { # certificate self-signed | own <certificate> <key> | letsencrypt <e-mail>
  case "$1" in
    self-signed) self_signed ;;
    own)
      # Copies that omnictl made for this account: they go away also when they are refused.
      # shellcheck disable=SC2064 # the names of now
      trap "rm -f -- '$2' '$3'" EXIT
      own_certificate "$2" "$3"
      ;;
    letsencrypt) lets_encrypt "$2" ;;
    *) die "the kinds are: self-signed, own, letsencrypt" ;;
  esac
  use_certificate "$1"
  log "the certificate is in use until $(openssl x509 -in "$SITE/certs/site.crt" -noout -enddate | cut -d= -f2)"
}
renew() { # every day, from fonex-certificate.timer
  [ "$CERTIFICATE" = letsencrypt ] || return 0
  local new="$SITE/letsencrypt/config/live/site"
  certbot renew --quiet
  ! cmp -s "$new/fullchain.pem" "$SITE/certs/site.crt" || return 0
  keep_certificate "$new/fullchain.pem" "$new/privkey.pem"
  use_certificate letsencrypt
  log "a new certificate is in use"
}

# --- another address -----------------------------------------------------------------------
web_client() { # web_client <address>: the sign-in page leads back only to addresses that it knows
  local url=$1 client
  # shellcheck disable=SC2016 # runs in the container
  client=$(inside 'id=$(kc get clients -r "$1" -q clientId=omni-web --fields id --format csv --noquotes | tr -d "\r"); kc get "clients/$id" -r "$1"' </dev/null |
    jq -c --arg url "$url" '.rootUrl = $url | .redirectUris = [$url + "/app/auth/callback", $url + "/auth/callback"] | .webOrigins = [$url]
      | .attributes["post.logout.redirect.uris"] = $url + "/*"') || die "Keycloak did not answer. Nothing was changed"
  # shellcheck disable=SC2016
  inside 'read -r client
    id=$(kc get clients -r "$1" -q clientId=omni-web --fields id --format csv --noquotes | tr -d "\r")
    printf "%s" "$client" | kc update "clients/$id" -r "$1" -f -' <<<"$client" >/dev/null || die "Keycloak did not take the new address. Run this again"
}
address() { # address <main name> [other names]
  good_names "$@"
  local url="https://$1"
  web_client "$url" # before anything else changes
  set_conf PUBLIC_URL "$url"
  set_conf SITE_NAMES "$*"
  set_env OMNI_OIDC_ISSUER "$url/auth/realms/$REALM"
  settings
  self_signed
  use_certificate self-signed
  log "starting the services with the new address"
  fx up -d --no-deps keycloak
  wait_for 600 Keycloak healthy "$KC"
  # shellcheck disable=SC2046 # a list of names
  fx up -d --no-build --no-deps $(apps)
  docker exec "$NGINX" nginx -s reload >/dev/null 2>&1 </dev/null
  wait_for 600 "$PUBLIC_URL" site_answers
  log "the address is $PUBLIC_URL. Everybody signs in again"
}

# --- outgoing mail ---------------------------------------------------------------------------
mail() { # mail <server> <port> <user or empty> <sender address>; the password is the first line of stdin
  local host=$1 port=$2 user=$3 from=$4 password="" tls=""
  IFS= read -r password || true
  good_names "$host"
  [[ "$port" =~ ^[0-9]{2,5}$ ]] || die "'$port' is not a port"
  [[ "$from" =~ ^[^[:space:]@\<\>\'\"]+@[A-Za-z0-9.-]+$ ]] || die "'$from' is not an e-mail address"
  # Compose reads what stands between single quotes as it is.
  [[ "$user$password" != *\'* ]] || die "a user or password with the character ' cannot be used here"
  # Before the closing quote it would hide it, and then Compose reads none of the settings.
  [[ "$user" != *\\ && "$password" != *\\ ]] || die "a user or password that ends with \\ cannot be used here"
  [ "$port" != 465 ] || tls=true
  # First Keycloak, which refuses what it does not understand ("Forgot password?" goes through it).
  # shellcheck disable=SC2016 # runs in the container
  printf '%s\0%s\0' "$user" "$password" |
    jq -Rsc --arg host "$host" --arg port "$port" --arg from "$from" --arg tls "$tls" 'split("\u0000") as [$user, $password] |
      {smtpServer: ({host: $host, port: $port, from: $from, ssl: (if $tls == "" then "false" else "true" end),
        starttls: (if $tls == "" then "true" else "false" end), auth: (if $user == "" then "false" else "true" end)}
        + (if $user == "" then {} else {user: $user, password: $password} end))}' |
    inside 'read -r mail; printf "%s" "$mail" | kc update "realms/$1" -m -f -' >/dev/null || die "Keycloak did not take the mail server. Nothing else was changed"
  set_env SMTP_ADDRESS "$host"
  set_env SMTP_PORT "$port"
  set_env SMTP_DOMAIN "${from#*@}"
  set_env MAILER_SENDER_EMAIL "$from"
  if [ -n "$tls" ]; then set_env SMTP_TLS true; else drop_env SMTP_TLS; fi
  if [ -n "$user" ]; then
    set_env SMTP_USERNAME "'$user'"
    set_env SMTP_PASSWORD "'$password'"
    set_env SMTP_AUTHENTICATION login
  else
    drop_env SMTP_USERNAME
    drop_env SMTP_PASSWORD
    drop_env SMTP_AUTHENTICATION
  fi
  fx up -d --no-build --no-deps omni-core omni-worker omni-worker-ai omni-worker-background
  log "mail goes through $host. Try it: invite somebody, or use 'Forgot password?'"
}

backup_to() { # backup_to <mounted folder, or user@host:/folder>
  local place=$1
  if [[ "$place" == /* ]]; then
    [ -d "$place" ] && touch "$place/.fonex-test" 2>/dev/null && rm -f "$place/.fonex-test" ||
      die "$place is not there, or the account $(id -un) may not write in it"
  else
    [[ "$place" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:/[^[:space:]\'\"\$\`]*$ ]] || die "a folder like /mnt/backup, or user@host:/folder"
    install -d -m 700 "$HOME/.ssh"
    [ -f "$HOME/.ssh/id_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -C fonex-omni-backup -f "$HOME/.ssh/id_ed25519" <<<"" >/dev/null
    ssh -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new "${place%%:*}" true </dev/null ||
      die "${place%%:*} does not let this server in. Add this line to its ~/.ssh/authorized_keys, then try again: $(cat "$HOME/.ssh/id_ed25519.pub")"
  fi
  set_conf BACKUP_COPY_TO "$place"
  log "each backup is also copied to $place"
}

after_update() { # the parts that a deployment does not touch: this server has no hand-made settings of nginx
  put version "$VERSION"
  site_file
  write_nginx
}

command=${1:-}
[ $# = 0 ] || shift
case "$command" in
  names) good_names "$@"; exit ;;
  unpack-settings) unpack_settings "$@"; exit ;;
  setup) setup "$@"; exit ;;
esac
settings
case "$command" in
  finish) finish ;;
  owner) owner "$@" ;;
  owner-email) owner_email ;;
  new-password) new_password ;;
  certificate) certificate "$@" ;;
  renew) renew ;;
  address) address "$@" ;;
  mail) mail "$@" ;;
  backup-to) backup_to "$@" ;;
  after-update) after_update ;;
  restore) go_back "$@" ;;
  health) # what the alerts look at
    bash "$HOME_DIR/assets/alert.sh"
    cat "$STATE/alert-status.txt"
    [ "$(sed -n 2p "$STATE/alert-status.txt")" = ok ] ;;
  repeat-erases) fx run --rm --no-deps -T omni-core bundle exec rake omni:privacy:repeat_erases ${1:+RUN=1} ;;
  *) sed -n '2,4p' "$0"; exit 1 ;;
esac
