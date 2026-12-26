#!/usr/bin/env bash
# Brings Keycloak to the version of this release (deploy/README.md, "Update Keycloak"). By hand, in a quiet hour; no
# deployment runs it. If the accounts are still inside the container, they move to PostgreSQL first, with the old version.
#   keycloak-update.sh rehearse   the whole update with a copy: a temporary PostgreSQL and a temporary Keycloak beside the
#                                 running system. Sign-in stands still for some seconds at most.
#   keycloak-update.sh update     the real one, only after a good rehearsal. Nobody can sign in for some minutes.
#   keycloak-update.sh back       the old version with the accounts it had at the update. Accounts and passwords made since
#                                 are only kept in a dump.
# The running container is replaced only when the new version has shown the same accounts, passwords, roles, clients and
# keys. If a step before that fails, the old one starts again by itself; after it, the script goes back.
set -Eeuo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

KC="$PROJECT-keycloak-1"
TRY_KC="$PROJECT-kc-rehearsal"
TRY_PG="$PROJECT-kc-rehearsal-db"
TRY_IMAGE=fonex-keycloak-rehearsal
INSIDE_IMAGE=fonex-keycloak-before-update # the old container with the accounts in it
OLD_IMAGE=fonex-keycloak-old              # the version that runs, whatever happens to its tag
KEPT="$HOME_DIR/keycloak-before-update"   # dumps of the accounts: they hold password hashes
ISSUER=$(env_value OMNI_OIDC_ISSUER)
REALM=${ISSUER##*/}
[[ "$REALM" =~ ^[A-Za-z0-9_.-]+$ ]] || die "OMNI_OIDC_ISSUER in $SITE_DIR/.env does not end with the name of the realm"
DB=$(env_value KEYCLOAK_DB_NAME)
DB=${DB:-keycloak}
[[ "$DB" =~ ^[a-z_][a-z0-9_]*$ ]] && [ "$DB" != "$(db_name)" ] || die "KEYCLOAK_DB_NAME must be a database of its own, in lower case"
SCHEMA=$(env_value KEYCLOAK_DB_SCHEMA)
SCHEMA=${SCHEMA:-keycloak}
WORK=""
STOPPED="" # what must happen when this script ends now: "start" the old container, "restore" its database first, or
           # "replacing": the old container may be gone
INSIDE=""  # the accounts are inside the container
AWAY=()    # settings that point Keycloak to the temporary database

compose() { "$HOME_DIR/fonex-deploy.sh" compose "$@"; }
# Keycloak of one version with the settings of the real one, and no address of its own.
once() { # once <image> <docker compose run arguments>
  local image=$1
  shift
  KEYCLOAK_IMAGE="$image" compose run --no-deps ${AWAY[@]+"${AWAY[@]}"} "$@" </dev/null
}
on_exit() {
  local rc=$? todo=$STOPPED
  # From here nothing may end this script: not a second Ctrl-C, not a dead terminal, not a command that fails.
  trap '' INT TERM HUP
  set +e
  STOPPED=""
  # Nor the programs it starts: a session of their own gets no Ctrl-C.
  docker() { setsid -w docker "$@"; }
  compose() { setsid -w "$HOME_DIR/fonex-deploy.sh" compose "$@"; }
  # It holds password hashes and keys, and going back may take long or fail.
  [ -z "$WORK" ] || rm -rf "$WORK"
  docker rm -f -v "$TRY_KC" "$TRY_PG" >/dev/null 2>&1 || true
  docker rmi "$TRY_IMAGE" >/dev/null 2>&1 || true
  case $todo in
    start) docker start "$KC" >/dev/null && log "the old Keycloak runs again, nothing was changed" ;;
    restore) old_database && docker start "$KC" >/dev/null && log "the old Keycloak runs again, with its old database" ;;
    replacing)
      log "it does not work: going back"
      old_again
      ;;
  esac
  [ $rc = 0 ] || log "FAILED"
  [ -z "$TEE" ] || { exec >/dev/null 2>&1; wait "$TEE"; } # its last lines
}
TEE=""
trap on_exit EXIT
trap 'exit 130' INT TERM HUP
outlive_the_terminal() { # a closed terminal or a dropped line ends nothing; the file has every line
  trap '' HUP PIPE
  mkdir -p "$HOME_DIR/logs"
  exec > >(trap '' INT TERM; exec tee -p -a "$HOME_DIR/logs/keycloak-update.log") 2>&1
  TEE=$!
}

folder() { # folder <name>: the user inside the container writes there; nobody else on this server can look in
  install -d -m 777 "$WORK/$1"
  echo "$WORK/$1"
}
ready() { # ready <container>
  log "waiting for Keycloak"
  for _ in $(seq 1 150); do
    # shellcheck disable=SC2016 # runs in the container
    if docker exec "$1" bash -c 'exec 3<>/dev/tcp/127.0.0.1/8080 &&
      printf "GET /auth/realms/%s/.well-known/openid-configuration HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n" "$1" >&3 &&
      grep -q issuer <&3' ready "$REALM" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  docker logs --tail 60 "$1" >&2 || true
  log "Keycloak does not answer after five minutes"
  return 1
}
admin_signs_in() { # admin_signs_in <container>: with the password of .env
  local login
  # shellcheck disable=SC2016 # runs in the container
  login=$(env_value KEYCLOAK_ADMIN_PASSWORD | { cat; echo; } | docker exec -i "$1" bash -c "$KC_LOGIN"'
    kc get "realms/$1" >/dev/null && echo "$login"' admin "$REALM") && [ -n "$login" ] || { log "the administrator cannot sign in"; return 1; }
}

version_of() { # version_of <image>
  docker run --rm --network none --entrypoint cat "$1" /opt/keycloak/version.txt | sed -n 's/^.*Version \([0-9][0-9.]*\).*$/\1/p'
}
# What omni-core does for an invitation: its own login, then a question to the admin API.
backend_works() { # backend_works <container>
  local secret
  secret=$(env_value OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET)
  [ -n "$secret" ] || { log "note: omni-backend has no secret in .env, so inviting is not set up"; return 0; }
  # shellcheck disable=SC2016 # runs in the container
  env_value KEYCLOAK_ADMIN_PASSWORD | { cat; echo; } | docker exec -i "$1" bash -c "$KC_LOGIN
$KC_ADMIN_SCOPE"'
    admin_scope "$1" omni-backend' scope "$REALM" || { log "omni-backend did not get the right to ask the admin API"; return 1; }
  [ "$(printf %s "$secret" | backend_answer "$1" "$REALM")" = 200 ] || { log "omni-backend cannot find people: invitations would fail"; return 1; }
}
sessions() { # sessions <psql command...>: how many people are signed in
  "$@" -qAtX -c "SELECT count(*) FROM $SCHEMA.offline_user_session" </dev/null 2>/dev/null || echo "?"
}
live_psql() { pg psql -U "$(db_admin)" -d "$DB" "$@"; }

# --- the accounts, from an export of the realm ------------------------------------
# With their passwords (hashes), roles and groups, and the keys that sign the tokens. In one order, to compare. A newer
# version may add clients, roles and settings of its own: only what the first file has is looked at.
accounts() { # accounts <realm file> <the first realm file>
  jq -S --slurpfile first "$2" '
    ($first[0] | {clients: [.clients[].id], roles: [.roles.realm[]?.name], keys: [.components["org.keycloak.keys.KeyProvider"][]?.id]}) as $of |
    {
      people: [.users[]? | {id, username, email, enabled, emailVerified, credentials, realmRoles, clientRoles, groups, attributes, requiredActions, serviceAccountClientId}],
      roles: [.roles.realm[]? | select(.name | IN($of.roles[])) | {id, name}],
      groups: [.groups[]? | {id, name, path, realmRoles, clientRoles}],
      clients: [.clients[] | select(.id | IN($of.clients[])) | {id, clientId, enabled, secret, redirectUris}],
      keys: [.components["org.keycloak.keys.KeyProvider"][]? | select(.id | IN($of.keys[])) | {id, name, config: (.config | {kid, privateKey, certificate, secret, priority})}]
    } | walk(if type == "array" then sort else . end)' "$1"
}
people() { jq '.users | length' "$1"; }
same_accounts() { # same_accounts <realm file> <realm file>
  local one two part
  one=$(accounts "$1" "$1") && two=$(accounts "$2" "$1") || return 1
  [ "$(people "$1")" -gt 0 ] || { log "the old Keycloak has no accounts?"; return 1; }
  if [ "$one" != "$two" ]; then
    log "the accounts are not the same: $(people "$1") before, $(people "$2") after"
    for part in people roles groups clients keys; do
      [ "$(jq ".$part" <<<"$one")" = "$(jq ".$part" <<<"$two")" ] || log "different: $part"
    done
    return 1
  fi
  log "$(people "$1") accounts before, $(people "$2") after: the same, with passwords, roles, clients and keys"
}
old_realm() { echo "$WORK/old/$REALM-realm.json"; }
export_inside() { # export_inside <image>: every realm of a copy of the old container into $WORK/old
  local others
  docker run --rm --network none -v "$(folder old):/export" "$1" export --dir /export --users realm_file >"$WORK/export.log" 2>&1 ||
    { tail -40 "$WORK/export.log"; log "the export failed"; return 1; }
  [ -s "$(old_realm)" ] || { ls "$WORK/old"; log "the export has no realm $REALM"; return 1; }
  others=$(cd "$WORK/old" && printf '%s\n' *-realm.json | grep -vxF -e "$REALM-realm.json" -e master-realm.json || true)
  [ -z "$others" ] || { log "there are more realms, which this script does not move: ${others//$'\n'/ }"; return 1; }
  [ "$(people "$WORK/old/master-realm.json")" -le 1 ] ||
    log "note: $(people "$WORK/old/master-realm.json") administrators; the new Keycloak has only the one of .env"
}
read_back() { # read_back <image> <folder>: the realm in PostgreSQL, as this version writes it
  once "$1" --rm -T -v "$(folder "$2"):/export" keycloak export --dir /export --realm "$REALM" --users realm_file >"$WORK/export.log" 2>&1 ||
    { tail -40 "$WORK/export.log"; log "the export from PostgreSQL failed"; return 1; }
}
move_into_postgres() { # with the old version, so that nothing but the place changes
  log "writing the accounts into PostgreSQL, and reading them back"
  cp "$(old_realm)" "$(folder realm)/" && chmod 644 "$WORK/realm/$REALM-realm.json" || return 1
  once "$OLD_IMAGE" --rm -T -v "$WORK/realm:/import:ro" keycloak import --dir /import >"$WORK/import.log" 2>&1 ||
    { tail -40 "$WORK/import.log"; log "the import failed"; return 1; }
  read_back "$OLD_IMAGE" moved && same_accounts "$(old_realm)" "$WORK/moved/$REALM-realm.json"
}
# Only a starting server changes the tables, so the new version starts once beside everything, without an address.
to_new_version() {
  log "Keycloak $NEW_VERSION starts and changes the database"
  once "$NEW_IMAGE" -d --name "$TRY_KC" keycloak >/dev/null || return 1
  ready "$TRY_KC" && admin_signs_in "$TRY_KC" && backend_works "$TRY_KC" || return 1
  docker stop "$TRY_KC" >/dev/null && docker rm -v "$TRY_KC" >/dev/null || return 1
  read_back "$NEW_IMAGE" new && same_accounts "$(old_realm)" "$WORK/new/$REALM-realm.json"
}

# Docker would make an empty folder in the place of a missing file, and Keycloak would not start.
mounted_files_are_there() {
  [ -s "$HOME_DIR/keycloak/realm-fonex-omni.json" ] && [ -d "$HOME_DIR/keycloak/themes/fonex-omni" ] ||
    die "files are missing in $HOME_DIR/keycloak: run './fonex-deploy.sh compose ps' once. Nothing was changed"
}

# --- before anything --------------------------------------------------------------
check() {
  docker inspect "$KC" >/dev/null 2>&1 || die "$KC does not exist"
  strong_admin_password "$(env_value KEYCLOAK_ADMIN_PASSWORD)" || die "KEYCLOAK_ADMIN_PASSWORD in .env has fewer than 16 characters"
  mounted_files_are_there
  # The new container says of itself what PUBLIC_URL says, and the product accepts tokens of OMNI_OIDC_ISSUER only.
  [ "$PUBLIC_URL/auth/realms/$REALM" = "$ISSUER" ] ||
    die "nobody could sign in afterwards: PUBLIC_URL in deploy.conf gives $PUBLIC_URL/auth/realms/$REALM, OMNI_OIDC_ISSUER in .env is $ISSUER"
  local wrong running
  if accounts_in_container "$KC"; then
    INSIDE=1
    [ "$(docker inspect -f '{{json .Config.Volumes}}' "$KC")" = null ] || die "$KC has a data volume of its own: stop here and ask"
  else
    running=$(container_env "$KC" | sed -n 's/^KC_DB_URL_DATABASE=//p')
    [ "$running" = "$DB" ] || die "the running Keycloak uses the database '$running', and .env says '$DB': stop here and ask"
  fi
  NEW_IMAGE=$(KEYCLOAK_IMAGE="" compose config --format json | jq -r .services.keycloak.image)
  wrong=$(KEYCLOAK_IMAGE=probe compose config --format json | jq -r '.services.keycloak | . as $k | [
    (if $k.image == "probe" then empty else "image" end),
    (if $k.command[0] == "start" then empty else "command" end),
    (if $k.environment.KC_DB == "postgres" and $k.environment.KC_DB_URL_HOST == "postgres" and $k.environment.KC_DB_USERNAME == "omni_keycloak"
      and ($k.environment | has("KC_DB_URL") | not) then empty else "KC_DB*" end),
    (if any($k.volumes[]?; .target == "/opt/keycloak/data" or .target == "/opt/keycloak/data/h2") then "volumes" else empty end)] | join(", ")') &&
    [ -n "$NEW_IMAGE" ] || die "the compose files cannot be read"
  [ -z "$wrong" ] || die "take these settings of keycloak out of $SITE_DIR/docker-compose.site.yml first: $wrong. Nothing restarts by that"
  # Everything that needs the internet comes before anything stops.
  docker image inspect "$NEW_IMAGE" >/dev/null 2>&1 || docker pull -q "$NEW_IMAGE" >/dev/null || die "$NEW_IMAGE cannot be loaded"
  docker tag "$(docker inspect -f '{{.Image}}' "$KC")" "$OLD_IMAGE"
  OLD_VERSION=$(version_of "$OLD_IMAGE") && NEW_VERSION=$(version_of "$NEW_IMAGE") && [ -n "$OLD_VERSION" ] && [ -n "$NEW_VERSION" ] ||
    die "the version of Keycloak cannot be read"
  [ "$(printf '%s\n' "$OLD_VERSION" "$NEW_VERSION" | sort -V | tail -1)" = "$NEW_VERSION" ] ||
    die "Keycloak $OLD_VERSION runs and this release has the older $NEW_VERSION (image in the site file?)"
  [ -n "$INSIDE" ] || [ "$OLD_VERSION" != "$NEW_VERSION" ] || { log "Keycloak $OLD_VERSION is up to date"; exit 0; }
  log "Keycloak $OLD_VERSION${INSIDE:+ with its accounts inside the container} -> $NEW_VERSION on PostgreSQL"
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
  local password net image start=$SECONDS try=(docker exec -i "$TRY_PG")
  password=$(openssl rand -hex 24)
  net=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$KC" | sed -n 1p)
  image=$(docker inspect -f '{{.Config.Image}}' "$PG_CONTAINER")
  docker rm -f -v "$TRY_KC" "$TRY_PG" >/dev/null 2>&1 || true
  log "a temporary PostgreSQL"
  docker run -d --name "$TRY_PG" --network "$net" --memory 1g -e POSTGRES_USER=omni_keycloak -e POSTGRES_DB="$DB" \
    -e POSTGRES_PASSWORD="$password" "$image" >/dev/null
  for _ in $(seq 1 60); do "${try[@]}" pg_isready -q -h 127.0.0.1 -U omni_keycloak -d "$DB" && break; sleep 1; done
  AWAY=(-e "KC_DB_URL_HOST=$TRY_PG" -e "KC_DB_URL_DATABASE=$DB" -e "KC_DB_PASSWORD=$password")
  if [ -n "$INSIDE" ]; then
    log "copying the running Keycloak: sign-in stands still for some seconds"
    docker commit "$KC" "$TRY_IMAGE" >/dev/null
    export_inside "$TRY_IMAGE" || exit 1
    "${try[@]}" psql -qX -v ON_ERROR_STOP=1 -U omni_keycloak -d "$DB" -c "CREATE SCHEMA IF NOT EXISTS $SCHEMA" </dev/null >/dev/null
    move_into_postgres || exit 1
  else
    log "copying its database"
    pg pg_dump -Fc -U "$(db_admin)" "$DB" </dev/null >"$WORK/live.dump"
    "${try[@]}" pg_restore --no-owner --no-privileges --exit-on-error -U omni_keycloak -d "$DB" <"$WORK/live.dump"
    read_back "$OLD_IMAGE" old || exit 1
  fi
  to_new_version || exit 1
  [ -n "$INSIDE" ] || log "sessions of signed-in people: $(sessions live_psql) now, $(sessions "${try[@]}" psql -U omni_keycloak -d "$DB") after the update"
  put keycloak-rehearsal "OK $(date +%s) $(docker inspect -f '{{.Id}}' "$KC") $NEW_VERSION"
  log "REHEARSED in $((SECONDS - start)) seconds; the update takes about as long. Nothing of the running system was changed"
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

update() {
  check
  local word="" at=0 id="" version="" start before=""
  read -r word at id version <"$STATE/keycloak-rehearsal" 2>/dev/null || true
  [ "$word" = OK ] && [ "$id" = "$(docker inspect -f '{{.Id}}' "$KC")" ] && [ "$version" = "$NEW_VERSION" ] && [ $(($(date +%s) - at)) -lt 604800 ] ||
    die "first: keycloak-update.sh rehearse (a good one of the last 7 days)"
  begin
  [ -z "$(tail -c 1 "$SITE_DIR/.env")" ] || echo >>"$SITE_DIR/.env" # a last line without its end
  install -d -m 700 "$KEPT"
  [ -z "$INSIDE" ] || own_database
  log "stopping Keycloak: from now nobody can sign in"
  start=$SECONDS
  STOPPED=start
  docker stop "$KC" >/dev/null
  if [ -n "$INSIDE" ]; then
    docker commit "$KC" "$INSIDE_IMAGE" >/dev/null # the way back, with everything in it
    export_inside "$INSIDE_IMAGE" && move_into_postgres || exit 1
    put keycloak-way-back "inside $OLD_VERSION"
  else
    before=$(sessions live_psql)
    dump_db "$DB" "$KEPT/keycloak.dump" || exit 1 # the way back
    docker tag "$OLD_IMAGE" "$OLD_IMAGE:$OLD_VERSION"
    put keycloak-way-back "database $OLD_VERSION"
    read_back "$OLD_IMAGE" old || exit 1
    STOPPED=restore
  fi
  to_new_version || exit 1
  [ -z "$before" ] || log "sessions of signed-in people: $before before, $(sessions live_psql) after"
  log "the new version has shown the same accounts: it takes over"
  STOPPED=replacing
  pin_image ""
  KEYCLOAK_RECREATE=1 compose up -d --no-build --no-deps keycloak </dev/null && ready "$KC" && admin_signs_in "$KC" && backend_works "$KC" || exit 1
  STOPPED=""
  rm -f "$STATE/keycloak-rehearsal"
  log "UPDATED to $NEW_VERSION. Nobody could sign in for $((SECONDS - start)) seconds${INSIDE:+; everybody signs in again once}"
  log "now sign in with two accounts, then run keycloak-harden.sh, production-check.sh, and backup.sh run and verify. Way back: keycloak-update.sh back"
}

# --- the way back ------------------------------------------------------------------
pin_image() { # pin_image <image>: the one that compose uses from now on; empty: the one of the release
  sed -i '/^KEYCLOAK_IMAGE=/d' "$SITE_DIR/.env"
  [ -z "$1" ] || echo "KEYCLOAK_IMAGE=$1" >>"$SITE_DIR/.env"
}
old_database() {
  pg pg_restore -l <"$KEPT/keycloak.dump" >/dev/null || die "$KEPT/keycloak.dump cannot be read: nothing was changed"
  replace_db "$DB" "$KEPT/keycloak.dump" && bash "$(dirname "$0")/db-roles.sh" apply >/dev/null || die "the old database did not come back; it is in $KEPT/keycloak.dump"
}
old_again() {
  local kind="" version="" net
  read -r kind version <"$STATE/keycloak-way-back" 2>/dev/null || die "no update is known that could be undone"
  mounted_files_are_there
  if [ "$kind" = inside ]; then
    docker image inspect "$INSIDE_IMAGE" >/dev/null 2>&1 || die "there is no image $INSIDE_IMAGE to go back to"
    net=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$PG_CONTAINER" | sed -n 1p)
    docker rm -f "$KC" >/dev/null 2>&1 || true
    # The image has the settings, the labels of compose and the accounts; only the mounted files are missing.
    docker run -d --name "$KC" --restart unless-stopped --network "$net" --network-alias keycloak \
      -v "$HOME_DIR/keycloak/realm-fonex-omni.json:/opt/keycloak/data/import/realm-fonex-omni.json:ro" \
      -v "$HOME_DIR/keycloak/themes/fonex-omni:/opt/keycloak/themes/fonex-omni:ro" "$INSIDE_IMAGE" >/dev/null
  else
    docker image inspect "$OLD_IMAGE:$version" >/dev/null 2>&1 || die "there is no image $OLD_IMAGE:$version to go back to"
    docker stop "$KC" >/dev/null 2>&1 || true
    old_database
    pin_image "$OLD_IMAGE:$version"
    KEYCLOAK_RECREATE=1 compose up -d --no-build --no-deps keycloak </dev/null
  fi
  ready "$KC" || die "the old Keycloak does not answer either; its accounts are in ${INSIDE_IMAGE} or $KEPT"
  docker exec "$PROJECT-nginx-1" nginx -s reload >/dev/null 2>&1 || log "nginx was not reloaded"
  log "Keycloak $version runs again, with the accounts it had at the update"
}
back() {
  local since
  [ -s "$STATE/keycloak-way-back" ] || die "no update is known that could be undone"
  if accounts_in_container "$KC" || [ -n "$(env_value KEYCLOAK_IMAGE)" ]; then die "the old Keycloak is the one that runs"; fi
  begin
  since="$KEPT/written-since-$(date +%Y%m%d-%H%M%S).dump"
  dump_db "$DB" "$since" || die "the accounts of now could not be kept: nothing was changed"
  log "accounts and passwords made since the update are only in $since"
  old_again
}

case "${1:-}" in
  rehearse) rehearse ;;
  update) outlive_the_terminal; update ;;
  back) outlive_the_terminal; back ;;
  *) sed -n '4,9p' "$0"; exit 1 ;;
esac
