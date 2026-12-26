# shellcheck shell=bash
# shellcheck disable=SC2034 # settings and fields read by the scripts that source this file
# Shared by fonex-deploy.sh, backup.sh, db-roles.sh, alert.sh and production-check.sh. Source it, do not run it.
# PG_CONTAINER names the Postgres container; empty means the client tools of this machine.

log() { echo "$(date '+%F %T') $*"; }
die() { log "ERROR: $*" >&2; exit 1; }

env_value() { # env_value <name>: from SITE_DIR/.env, without surrounding quotes
  local v
  v=$(sed -n "s/^$1=//p" "$SITE_DIR/.env" | tail -1)
  v=${v%$'\r'}
  if [[ "$v" == \"*\" || "$v" == \'*\' ]]; then v=${v:1:-1}; fi
  printf '%s' "$v"
}

load_config() { # deploy.conf of this server
  HOME_DIR="${FONEX_DEPLOY_HOME:-$HOME/fonex-omni-deploy}"
  [ -f "$HOME_DIR/deploy.conf" ] || die "$HOME_DIR/deploy.conf is missing"
  # shellcheck source=/dev/null
  . "$HOME_DIR/deploy.conf"
  STATE="$HOME_DIR/state"
  mkdir -p "$STATE"
  PG_CONTAINER="${PG_CONTAINER-$PROJECT-postgres-1}"
}

db_admin() { env_value POSTGRES_USER; }
db_name() { env_value POSTGRES_DB; }

pg() { if [ -n "${PG_CONTAINER:-}" ]; then docker exec -i "$PG_CONTAINER" "$@"; else "$@"; fi; }
# sql <database> [psql arguments]: as the database administrator, statements from -c or stdin
sql() {
  local db=$1
  shift
  if [ "${1:-}" = -c ]; then
    # `docker exec -i` reads all of stdin, also with -c: it would eat the lines of a caller's loop.
    pg psql -qAtX -v ON_ERROR_STOP=1 -U "$(db_admin)" -d "$db" "$@" </dev/null
  else
    pg psql -qAtX -v ON_ERROR_STOP=1 -U "$(db_admin)" -d "$db" "$@"
  fi
}

# zstd: a third of the time of gzip, and smaller (3 GB of messages: 17 seconds, not 48).
dump_db() { # dump_db <database> <file> [pg_dump arguments]: custom format, checked by listing it
  local db=$1 out=$2
  shift 2
  (
    umask 077
    pg pg_dump -Fc --compress=zstd:3 -U "$(db_admin)" "$@" "$db" </dev/null >"$out.part"
  ) && pg pg_restore -l <"$out.part" >/dev/null && mv "$out.part" "$out" || { rm -f "$out.part"; return 1; }
}

replace_db() { # replace_db <database> <file>: drop and recreate, so nothing newer than the dump stays
  local u
  u=$(db_admin)
  pg dropdb -U "$u" --force --if-exists "$1" </dev/null && pg createdb -U "$u" "$1" </dev/null &&
    pg pg_restore -U "$u" -d "$1" --exit-on-error <"$2"
}

# A file in state/ is whole or the old one, also after a power cut.
put() { # put <name> <text>
  printf '%s\n' "$2" >"$STATE/$1.new" && sync "$STATE/$1.new" && mv "$STATE/$1.new" "$STATE/$1"
}

# --- the public addresses that must answer --------------------------------------
SITE_PATHS="/app/ /api/omni/v1/health /ai/health /flows/health /voice/health /widget/fonex-omni-widget.iife.js /auth/realms/fonex-omni/.well-known/openid-configuration"
# With CHECK_ADDRESS in deploy.conf (install.sh writes 127.0.0.1) the server's own checks go straight there: its public
# address may lie on a router that does not lead back, and the DNS may not know the name yet.
ask_site() { curl ${CHECK_ADDRESS:+--connect-to "::$CHECK_ADDRESS:"} "$@"; }
silent_paths() { # the ones that do not, one per line
  local path
  for path in $SITE_PATHS; do
    ask_site -fsSk -m 10 -o /dev/null "$PUBLIC_URL$path" </dev/null 2>/dev/null || echo "$path"
  done
}

# --- keys of a running server ------------------------------------------------
# Data already stored is readable only with the key that wrote it.
STORED_DATA_KEYS="SECRET_KEY_BASE OMNI_SECRETS_KEY ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT"

# changed_keys <file of NAME=value lines now running> <file of NAME=value lines about to run>
# Prints the names (never the values) that would change. An empty running value is not a key in use.
changed_keys() {
  local name old new
  for name in $STORED_DATA_KEYS; do
    old=$(sed -n "s/^$name=//p" "$1" | tail -1)
    new=$(sed -n "s/^$name=//p" "$2" | tail -1)
    [ -z "$old" ] || [ "$old" = "$new" ] || echo "$name"
  done
}

container_env() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null; }

# --- own database login per service -------------------------------------------
# role : password setting : schemas it owns
DB_ROLES="omni_core:OMNI_CORE_DB_PASSWORD:public,omni,analytics
omni_ai:OMNI_AI_DB_PASSWORD:omni_ai
omni_flows:OMNI_FLOWS_DB_PASSWORD:omni_flows
omni_voice:OMNI_VOICE_DB_PASSWORD:omni_voice
omni_keycloak:KEYCLOAK_DB_PASSWORD:keycloak"

roles_enabled() { # is any service password set?
  local role var rest
  while IFS=: read -r role var rest; do [ -z "$(env_value "$var")" ] || return 0; done <<<"$DB_ROLES"
  return 1
}

# --- Keycloak ------------------------------------------------------------------
# accounts_in_container <container>: true when Keycloak's accounts are lost with its container, because it has
# neither its own database nor a data folder outside.
accounts_in_container() {
  local settings
  settings=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}{{range .Config.Cmd}}{{println .}}{{end}}{{range .Mounts}}{{println "mount" .Destination}}{{end}}' "$1" 2>/dev/null) || return 1
  ! grep -qE '^(KC_DB=|--db[= ])(postgres|maria|mysql|mssql|oracle)|^mount /opt/keycloak/data(/h2)?$' <<<"$settings"
}

# A longer one is not guessed; it must also be so when Keycloak already uses it.
strong_admin_password() { [ "${#1}" -ge 16 ]; }

# The start of every script that runs inside the Keycloak container. The first line of stdin is
# KEYCLOAK_ADMIN_PASSWORD of .env; a server that still has the password it was started with is told by login=old.
KC_LOGIN=$(cat <<'IN'
set -eu
read -r admin_password
conf=$(mktemp); trap 'rm -f "$conf"' EXIT
kc() { cmd=$1; shift; /opt/keycloak/bin/kcadm.sh "$cmd" "$@" --config "$conf"; }
user=${KC_BOOTSTRAP_ADMIN_USERNAME:-${KEYCLOAK_ADMIN:-}}
sign_in() {
  [ -n "$1" ] || return 1
  KC_CLI_PASSWORD=$1 /opt/keycloak/bin/kcadm.sh config credentials --config "$conf" --server http://localhost:8080/auth --realm master --user "$user" >/dev/null 2>&1
}
first_password=${KC_BOOTSTRAP_ADMIN_PASSWORD:-${KEYCLOAK_ADMIN_PASSWORD:-}}
# After a restart of PostgreSQL Keycloak still holds dead connections, and each of them fails one call.
for _ in 1 2 3 4 5 6; do
  login=env; ! sign_in "$admin_password" || break
  login=old; [ "$first_password" = "$admin_password" ] || ! sign_in "$first_password" || break
  login=; sleep 3
done
[ -n "$login" ] ||
  { echo "cannot sign in to Keycloak as its administrator" >&2; exit 1; }
IN
)
# Since 26.8.2 the admin API answers 401 to a client without the scope kc-admin-api. An older version does not know it.
# shellcheck disable=SC2016 # runs in the container
KC_ADMIN_SCOPE='admin_scope() { # admin_scope <realm> <client>
  client=$(kc get clients -r "$1" -q "clientId=$2" --fields id --format csv --noquotes | tr -d "\r")
  scope=$(kc get client-scopes -r "$1" --fields id,name --format csv --noquotes | tr -d "\r" | sed -n "s/,kc-admin-api\$//p")
  [ -z "$client" ] || [ -z "$scope" ] || kc update "clients/$client/default-client-scopes/$scope" -r "$1" -n -b "{}" >/dev/null
}'
# The answer (200) to the question that omni-core asks for an invitation. Asked beside nginx, which closes the admin API.
backend_answer() { # backend_answer <container> <realm>: the secret comes on stdin
  local address token
  address=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}' "$1" | sed -n 1p)
  token=$({ printf 'grant_type=client_credentials&client_id=omni-backend&client_secret='; cat; } |
    curl -s -m 20 --data @- "http://$address:8080/auth/realms/$2/protocol/openid-connect/token" | jq -r '.access_token // empty')
  [ -n "$token" ] || { echo "no token"; return; }
  printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl -s -m 20 -K - -o /dev/null -w '%{http_code}' "http://$address:8080/auth/admin/realms/$2/users?max=1" || true
}

# CVE-2026-18963: "forgot password" gives any account to a stranger. Fixed in 26.4.15, 26.6.6 and 26.7.2.
keycloak_version() { docker exec "$1" cat /opt/keycloak/version.txt 2>/dev/null </dev/null | sed -n 's/^.*Version \([0-9][0-9.]*\).*$/\1/p'; }
reset_is_safe() { # reset_is_safe <version>
  local first
  case $1 in
    26.4.*) first=26.4.15 ;;
    26.6.*) first=26.6.6 ;;
    *) first=26.7.2 ;;
  esac
  [ -n "$1" ] && [ "$(printf '%s\n' "$first" "$1" | sort -V | sed -n 1p)" = "$first" ]
}
