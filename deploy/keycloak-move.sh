#!/usr/bin/env bash
# Moves the sign-in accounts of a Keycloak that keeps them inside its container to PostgreSQL (deploy/README.md,
# "Keycloak keeps its accounts"). By hand, in a quiet hour; no deployment runs it.
#   keycloak-move.sh rehearse   the whole move with a copy: a temporary PostgreSQL and a temporary Keycloak beside the
#                               running system. Sign-in stands still for some seconds while the copy is made.
#   keycloak-move.sh move       the real one, only after a good rehearsal. Nobody can sign in for some minutes; people who
#                               are signed in go on for up to 15 minutes, then sign in again.
#   keycloak-move.sh back       the old Keycloak again, as it was at the move. Accounts and passwords made since then stay
#                               in PostgreSQL and are not in the old one.
# If a step of the move fails, the old Keycloak starts again by itself.
set -Eeuo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

KC="$PROJECT-keycloak-1"
TRY_KC="$PROJECT-kc-rehearsal"
TRY_PG="$PROJECT-kc-rehearsal-db"
TRY_IMAGE=fonex-keycloak-rehearsal
OLD_IMAGE=fonex-keycloak-before-move
ISSUER=$(env_value OMNI_OIDC_ISSUER)
REALM=${ISSUER##*/}
[[ "$REALM" =~ ^[A-Za-z0-9_.-]+$ ]] || die "OMNI_OIDC_ISSUER in $SITE_DIR/.env does not end with the name of the realm"
DB=$(env_value KEYCLOAK_DB_NAME)
DB=${DB:-keycloak}
[[ "$DB" =~ ^[a-z_][a-z0-9_]*$ ]] && [ "$DB" != "$(db_name)" ] || die "KEYCLOAK_DB_NAME must be a database of its own, in lower case"
WORK=""
STOPPED="" # "yes": the old Keycloak only has to start again; "replacing": it may be gone, its image is there
AWAY=()    # settings that point the new Keycloak to the temporary database

compose() { "$HOME_DIR/fonex-deploy.sh" compose "$@"; }
on_exit() {
  local rc=$?
  # It holds password hashes and keys, and going back may take long or fail.
  [ -z "$WORK" ] || rm -rf "$WORK"
  case $STOPPED in
    yes) docker start "$KC" >/dev/null && log "the old Keycloak runs again, nothing was changed" ;;
    replacing)
      STOPPED=""
      log "it does not work: going back"
      old_again
      ;;
  esac
  docker rm -f -v "$TRY_KC" "$TRY_PG" >/dev/null 2>&1 || true
  docker rmi "$TRY_IMAGE" >/dev/null 2>&1 || true
  [ $rc = 0 ] || log "FAILED"
}
trap on_exit EXIT
trap 'exit 130' INT TERM HUP

folder() { # folder <name>: the user inside the container writes there; nobody else on this server can look in
  install -d -m 777 "$WORK/$1"
  echo "$WORK/$1"
}
ready() { # ready <container>
  log "waiting for Keycloak"
  for _ in $(seq 1 90); do
    # shellcheck disable=SC2016 # runs in the container
    if docker exec "$1" bash -c 'exec 3<>/dev/tcp/127.0.0.1/8080 &&
      printf "GET /auth/realms/%s/.well-known/openid-configuration HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n" "$1" >&3 &&
      grep -q issuer <&3' ready "$REALM" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  docker logs --tail 60 "$1" >&2 || true
  log "Keycloak does not answer after three minutes"
  return 1
}
admin_signs_in() { # admin_signs_in <container>: with the password of .env
  local login
  # shellcheck disable=SC2016 # runs in the container
  login=$(env_value KEYCLOAK_ADMIN_PASSWORD | { cat; echo; } | docker exec -i "$1" bash -c "$KC_LOGIN"'
    kc get "realms/$1" >/dev/null && echo "$login"' admin "$REALM") && [ -n "$login" ] || { log "the administrator cannot sign in"; return 1; }
}

# --- the accounts, from an export of the realm ------------------------------------
# With their passwords (hashes), roles and groups, and the keys that sign the tokens. In one order, to compare.
accounts() { # accounts <realm file>
  jq -S '{
    people: [.users[]? | {id, username, email, enabled, emailVerified, credentials, realmRoles, clientRoles, groups, attributes, requiredActions, serviceAccountClientId}],
    clients: [.clients[] | {id, clientId, secret, redirectUris}],
    keys: [.components["org.keycloak.keys.KeyProvider"][]? | {id, name, config}]
  } | walk(if type == "array" then sort else . end)' "$1"
}
people() { jq '.users | length' "$1"; }
same_accounts() { # same_accounts <realm file> <realm file>
  local one two
  one=$(accounts "$1") && two=$(accounts "$2") || return 1
  [ "$(people "$1")" -gt 0 ] || { log "the old Keycloak has no accounts?"; return 1; }
  if [ "$one" != "$two" ]; then
    log "the accounts are not the same: $(people "$1") before, $(people "$2") after"
    for part in people clients keys; do
      [ "$(jq ".$part" <<<"$one")" = "$(jq ".$part" <<<"$two")" ] || log "different: $part"
    done
    return 1
  fi
  log "$(people "$1") accounts before, $(people "$2") after: the same, with passwords, roles, clients and keys"
}
export_old() { # export_old <image>: every realm of a copy of the old container into $WORK/old
  local others
  docker run --rm --network none -v "$(folder old):/export" "$1" export --dir /export --users realm_file >"$WORK/export.log" 2>&1 ||
    { tail -40 "$WORK/export.log"; log "the export failed"; return 1; }
  [ -s "$WORK/old/$REALM-realm.json" ] || { ls "$WORK/old"; log "the export has no realm $REALM"; return 1; }
  others=$(cd "$WORK/old" && printf '%s\n' *-realm.json | grep -vxF -e "$REALM-realm.json" -e master-realm.json || true)
  [ -z "$others" ] || { log "there are more realms, which this script does not move: ${others//$'\n'/ }"; return 1; }
  [ "$(people "$WORK/old/master-realm.json")" -le 1 ] ||
    log "note: $(people "$WORK/old/master-realm.json") administrators; the new Keycloak has only the one of .env"
  cp "$WORK/old/$REALM-realm.json" "$(folder realm)/" && chmod 644 "$WORK/realm/$REALM-realm.json"
}
import_and_compare() { # into the database that the settings and AWAY name
  local one=(run --rm --no-deps -T ${AWAY[@]+"${AWAY[@]}"})
  compose "${one[@]}" -v "$WORK/realm:/import:ro" keycloak import --dir /import >"$WORK/import.log" 2>&1 </dev/null ||
    { tail -40 "$WORK/import.log"; log "the import failed"; return 1; }
  compose "${one[@]}" -v "$(folder new):/export" keycloak export --dir /export --realm "$REALM" --users realm_file >"$WORK/export.log" 2>&1 </dev/null ||
    { tail -40 "$WORK/export.log"; log "the export from PostgreSQL failed"; return 1; }
  same_accounts "$WORK/old/$REALM-realm.json" "$WORK/new/$REALM-realm.json"
}

# Docker would make an empty folder in the place of a missing file, and Keycloak would not start.
mounted_files_are_there() {
  [ -s "$HOME_DIR/keycloak/realm-fonex-omni.json" ] && [ -d "$HOME_DIR/keycloak/themes/fonex-omni" ] ||
    die "files are missing in $HOME_DIR/keycloak: run './fonex-deploy.sh compose ps' once. Nothing was changed"
}

# --- before anything --------------------------------------------------------------
check() {
  docker inspect "$KC" >/dev/null 2>&1 || die "$KC does not exist"
  accounts_in_container "$KC" || die "the accounts of $KC are not inside its container: there is nothing to move"
  [ "$(docker inspect -f '{{json .Config.Volumes}}' "$KC")" = null ] || die "$KC has a data volume of its own: stop here and ask"
  strong_admin_password "$(env_value KEYCLOAK_ADMIN_PASSWORD)" || die "KEYCLOAK_ADMIN_PASSWORD in .env has fewer than 16 characters"
  mounted_files_are_there
  local wrong
  wrong=$(compose config --format json | jq -r '.services.keycloak | . as $k | [
    (if $k.command[0] == "start" then empty else "command" end),
    (if $k.environment.KC_DB == "postgres" and $k.environment.KC_DB_URL_HOST == "postgres" and $k.environment.KC_DB_USERNAME == "omni_keycloak"
      and ($k.environment | has("KC_DB_URL") | not) then empty else "KC_DB*" end),
    (if any($k.volumes[]?; .target == "/opt/keycloak/data" or .target == "/opt/keycloak/data/h2") then "volumes" else empty end)] | join(", ")') ||
    die "the compose files cannot be read"
  [ -z "$wrong" ] || die "take these settings of keycloak out of $SITE_DIR/docker-compose.site.yml first: $wrong. Nothing restarts by that"
}
begin() {
  exec 9>"$HOME_DIR/.lock"
  flock -w 60 9 || die "a deployment or a backup is running"
  rm -rf "$HOME_DIR"/.kc-move.?????? # left by a power cut; nobody else works here while the lock is held
  WORK=$(mktemp -d "$HOME_DIR/.kc-move.XXXXXX") # mode 700
}

rehearse() {
  check
  begin
  local password net image start=$SECONDS schema
  password=$(openssl rand -hex 24)
  net=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$KC" | sed -n 1p)
  image=$(docker inspect -f '{{.Config.Image}}' "$PG_CONTAINER")
  schema=$(env_value KEYCLOAK_DB_SCHEMA)
  schema=${schema:-keycloak}
  docker rm -f -v "$TRY_KC" "$TRY_PG" >/dev/null 2>&1 || true
  log "copying the running Keycloak: sign-in stands still for some seconds"
  docker commit "$KC" "$TRY_IMAGE" >/dev/null
  log "reading the accounts of the copy"
  export_old "$TRY_IMAGE" || exit 1
  log "a temporary PostgreSQL"
  docker run -d --name "$TRY_PG" --network "$net" --memory 1g -e POSTGRES_USER=omni_keycloak -e POSTGRES_DB="$DB" \
    -e POSTGRES_PASSWORD="$password" "$image" >/dev/null
  for _ in $(seq 1 60); do docker exec "$TRY_PG" pg_isready -q -h 127.0.0.1 -U omni_keycloak -d "$DB" && break; sleep 1; done
  docker exec "$TRY_PG" psql -qX -v ON_ERROR_STOP=1 -U omni_keycloak -d "$DB" -c "CREATE SCHEMA IF NOT EXISTS $schema" >/dev/null
  AWAY=(-e "KC_DB_URL_HOST=$TRY_PG" -e "KC_DB_URL_DATABASE=$DB" -e "KC_DB_PASSWORD=$password")
  log "writing them into it, and reading them back"
  import_and_compare || exit 1
  log "a temporary Keycloak with the settings of the real one"
  compose run -d --no-deps "${AWAY[@]}" --name "$TRY_KC" keycloak </dev/null >/dev/null
  ready "$TRY_KC" && admin_signs_in "$TRY_KC" || exit 1
  echo "OK $(date +%s) $(docker inspect -f '{{.Id}}' "$KC")" >"$STATE/keycloak-rehearsal"
  log "REHEARSED in $((SECONDS - start)) seconds; the move takes about as long. Nothing of the running system was changed"
}

own_database() { # an empty one for Keycloak, with its login
  local name password
  password=$(env_value KEYCLOAK_DB_PASSWORD)
  # The database first: a deployment gives rights in it as soon as .env has the password.
  if [ "$(sql postgres -c "SELECT 1 FROM pg_database WHERE datname = '$DB'")" = 1 ]; then
    if [ "$(sql "$DB" -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")" != 0 ]; then
      name="${DB}_until_$(date +%Y%m%d_%H%M%S)"
      sql postgres -c "ALTER DATABASE $DB RENAME TO $name"
      log "an older database of Keycloak is kept as $name"
      sql postgres -c "CREATE DATABASE $DB"
    fi
  else
    sql postgres -c "CREATE DATABASE $DB"
  fi
  [ -n "$(env_value KEYCLOAK_DB_NAME)" ] || echo "KEYCLOAK_DB_NAME=$DB" >>"$SITE_DIR/.env"
  [ -n "$password" ] || echo "KEYCLOAK_DB_PASSWORD=$(openssl rand -hex 32)" >>"$SITE_DIR/.env"
  bash "$(dirname "$0")/db-roles.sh" apply
}

move() {
  check
  local word="" at=0 id="" start
  read -r word at id <"$STATE/keycloak-rehearsal" 2>/dev/null || true
  [ "$word" = OK ] && [ "$id" = "$(docker inspect -f '{{.Id}}' "$KC")" ] && [ $(($(date +%s) - at)) -lt 604800 ] ||
    die "first: keycloak-move.sh rehearse (a good one of the last 7 days)"
  begin
  [ -z "$(tail -c 1 "$SITE_DIR/.env")" ] || echo >>"$SITE_DIR/.env" # a last line without its end
  own_database
  log "stopping Keycloak: from now nobody can sign in"
  start=$SECONDS
  STOPPED=yes
  docker stop "$KC" >/dev/null
  docker commit "$KC" "$OLD_IMAGE" >/dev/null # the way back, with everything in it
  export_old "$OLD_IMAGE" || exit 1
  import_and_compare || exit 1
  log "the new Keycloak takes over"
  STOPPED=replacing
  KEYCLOAK_RECREATE=1 compose up -d --no-build --no-deps keycloak </dev/null && ready "$KC" && admin_signs_in "$KC" || exit 1
  STOPPED=""
  rm -f "$STATE/keycloak-rehearsal"
  log "MOVED. Nobody could sign in for $((SECONDS - start)) seconds"
  log "now sign in with two accounts, then run keycloak-harden.sh and production-check.sh. Way back: keycloak-move.sh back"
}

old_again() {
  docker image inspect "$OLD_IMAGE" >/dev/null 2>&1 || die "there is no image $OLD_IMAGE to go back to"
  mounted_files_are_there
  local net
  net=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$PG_CONTAINER" | sed -n 1p)
  docker rm -f "$KC" >/dev/null 2>&1 || true
  # The image has the settings, the labels of compose and the accounts; only the mounted files are missing.
  docker run -d --name "$KC" --restart unless-stopped --network "$net" --network-alias keycloak \
    -v "$HOME_DIR/keycloak/realm-fonex-omni.json:/opt/keycloak/data/import/realm-fonex-omni.json:ro" \
    -v "$HOME_DIR/keycloak/themes/fonex-omni:/opt/keycloak/themes/fonex-omni:ro" "$OLD_IMAGE" >/dev/null
  ready "$KC" || die "the old Keycloak does not answer either; its accounts are in the image $OLD_IMAGE"
  docker exec "$PROJECT-nginx-1" nginx -s reload >/dev/null 2>&1 || log "nginx was not reloaded"
  log "the old Keycloak runs again, with the accounts it had at the move"
}
back() {
  ! accounts_in_container "$KC" || die "the old Keycloak is the one that runs"
  begin
  old_again
}

case "${1:-}" in
  rehearse) rehearse ;;
  move) move ;;
  back) back ;;
  *) sed -n '4,10p' "$0"; exit 1 ;;
esac
