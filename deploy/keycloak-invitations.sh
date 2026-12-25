#!/usr/bin/env bash
# Lets this server invite people: gives the Keycloak client `omni-backend` its own secret and the two rights
# it needs (find and create accounts), and stores the secret in SITE_DIR/.env. Safe to run again.
# Prints no secret. Afterwards deploy or restart omni-core: ./fonex-deploy.sh compose up -d omni-core
set -Eeuo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

NAME=OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET
CLIENT=omni-backend
KC="${KEYCLOAK_CONTAINER:-$PROJECT-keycloak-1}"
ISSUER=$(env_value OMNI_OIDC_ISSUER)
REALM=${ISSUER##*/}
[ -n "$REALM" ] || die "OMNI_OIDC_ISSUER is not set in $SITE_DIR/.env"
[[ "$REALM" =~ ^[A-Za-z0-9_.-]+$ ]] || die "the realm name in OMNI_OIDC_ISSUER has unexpected characters"

SECRET=$(env_value "$NAME")
[[ "$SECRET" != dev-only* ]] || SECRET=""
NEW=""
[ -n "$SECRET" ] || { SECRET=$(openssl rand -hex 32); NEW=1; }

# Runs inside the Keycloak container with the administrator it was started with. The secret arrives on stdin.
SETUP=$(cat <<'IN'
set -eu
read -r secret
conf=$(mktemp); trap 'rm -f "$conf"' EXIT
kc() { cmd=$1; shift; /opt/keycloak/bin/kcadm.sh "$cmd" "$@" --config "$conf"; }
user=${KC_BOOTSTRAP_ADMIN_USERNAME:-${KEYCLOAK_ADMIN:-}}
KC_CLI_PASSWORD=${KC_BOOTSTRAP_ADMIN_PASSWORD:-${KEYCLOAK_ADMIN_PASSWORD:-}}; export KC_CLI_PASSWORD
/opt/keycloak/bin/kcadm.sh config credentials --config "$conf" --server http://localhost:8080/auth --realm master --user "$user" >/dev/null 2>&1 ||
  { echo "cannot sign in to Keycloak as its administrator" >&2; exit 1; }
find_id() { kc get clients -r "$1" -q "clientId=$2" --fields id --format csv --noquotes | tr -d '\r'; }
id=$(find_id "$1" "$2")
if [ -z "$id" ]; then
  kc create clients -r "$1" -s "clientId=$2" -s enabled=true >/dev/null 2>&1
  id=$(find_id "$1" "$2")
fi
printf '{"secret":"%s","enabled":true,"publicClient":false,"serviceAccountsEnabled":true,"standardFlowEnabled":false,"directAccessGrantsEnabled":false}' "$secret" |
  kc update "clients/$id" -r "$1" -m -f - >/dev/null
kc add-roles -r "$1" --uusername "service-account-$2" --cclientid realm-management --rolename manage-users --rolename view-users
IN
)
printf '%s\n' "$SECRET" | docker exec -i "$KC" bash -c "$SETUP" setup "$REALM" "$CLIENT" || die "Keycloak was not changed completely; run this again"
log "Keycloak: $CLIENT can find and create accounts in $REALM"

if [ -n "$NEW" ]; then
  umask 077
  tmp=$(mktemp "$SITE_DIR/.env.XXXXXX")
  grep -v "^$NAME=" "$SITE_DIR/.env" >"$tmp" || true
  echo "$NAME=$SECRET" >>"$tmp"
  mv "$tmp" "$SITE_DIR/.env"
  log "$NAME stored in $SITE_DIR/.env"
fi

# The server signs in with it once, through its own public address.
code=$(printf 'grant_type=client_credentials&client_id=%s&client_secret=%s' "$CLIENT" "$SECRET" |
  curl -sk -m 20 -o /dev/null -w '%{http_code}' --data @- "$ISSUER/protocol/openid-connect/token") || code=000
[ "$code" = 200 ] || die "the new secret does not sign in (answer $code)"
log "checked: the server can sign in. Now restart omni-core"
