#!/usr/bin/env bash
# Pull-based deployment for one Docker server. See deploy/README.md.
#   fonex-deploy.sh run             deploy the newest commit whose CI is green (the timer runs this)
#   fonex-deploy.sh deploy <sha>    deploy one commit, still only if its CI is green
#   fonex-deploy.sh package <sha>   deploy a version that omnictl took from an archive: no git server, no CI, no build
#   fonex-deploy.sh repair          only finishes what a power cut left: back to the version before
#   fonex-deploy.sh status          what is running, and which commits failed to deploy
#   fonex-deploy.sh rollback        back to the previous version; its old database only if the new one does not fit it
#   fonex-deploy.sh compose ...     docker compose with the running version's files
#   fonex-deploy.sh test <branch> [spec path] [--load]
#                                   the omni-core CI job of a branch, away from the running system
# shellcheck disable=SC2034 # settings and role fields used through the sourced library
set -Eeuo pipefail

HOME_DIR="${FONEX_DEPLOY_HOME:-$HOME/fonex-omni-deploy}"
# shellcheck source=/dev/null
. "$HOME_DIR/deploy.conf" # REPO_SSH CI_REPO BRANCH SITE_DIR PROJECT IMAGE_PREFIX PUBLIC_URL [CA_FILE DEPLOY_HOURS DEPLOY_COPY_MAX_GB]
STATE="$HOME_DIR/state"
REL="$HOME_DIR/releases"
BACKUPS="$HOME_DIR/backups"
REPO="$HOME_DIR/repo.git"
STATEFUL="postgres redis keycloak nginx"
MIN_FREE_GB=8
mkdir -p "$STATE/failed" "$REL" "$BACKUPS" "$HOME_DIR/logs"
# The installed copy comes from assets/ (updated by each deployment); the first run may sit beside it.
LIB="$HOME_DIR/assets/lib-db.sh"
[ -f "$LIB" ] || LIB="$(dirname "$0")/lib-db.sh"
# shellcheck source=deploy/lib-db.sh
. "$LIB"
PG_CONTAINER="$PROJECT-postgres-1"
export GIT_SSH_COMMAND="ssh -i $HOME_DIR/keys/github_deploy -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$HOME_DIR/keys/known_hosts"

current() { cat "$STATE/current" 2>/dev/null || true; }
previous() { cat "$STATE/previous" 2>/dev/null || true; }

# docker compose for one release: its own compose files and its own image tag
dc() {
  local sha=$1
  shift
  (
    db_logins
    TAG="$sha" IMAGE_PREFIX="$IMAGE_PREFIX" PUBLIC_URL="$PUBLIC_URL" \
    KEYCLOAK_FILES="$HOME_DIR/keycloak" KEYCLOAK_THEMES="$HOME_DIR/keycloak/themes" docker compose --progress quiet -p "$PROJECT" \
    -f "$REL/$sha/dev/docker-compose.yml" -f "$REL/$sha/deploy/docker-compose.server.yml" \
    -f "$SITE_DIR/docker-compose.site.yml" --env-file "$SITE_DIR/.env" "$@"
  )
}
# A service uses its own login only when its password is set; DB_ADMIN_LOGIN=1 (migrations) turns that off.
db_logins() {
  local role var rest
  while IFS=: read -r role var rest; do
    if [ "${DB_ADMIN_LOGIN:-0}" = 1 ]; then
      export "${var%_PASSWORD}_USER=" "$var="
    elif [ -n "$(env_value "$var")" ]; then
      export "${var%_PASSWORD}_USER=$role"
    fi
  done <<<"$DB_ROLES"
}
# Every service of the release except the stateful ones. It fails when there is none: `up` and `rm` without a name
# mean every service, also Keycloak.
app_services() {
  local names
  names=$(dc "$1" config --services | grep -vxF "$(tr ' ' '\n' <<<"$STATEFUL")" | sort) && [ -n "$names" ] ||
    { log "compose names no application service for $1" >&2; return 1; }
  echo "$names"
}
# The workers do the jobs that wait in Redis: they send messages and campaigns.
workers() { app_services "$1" | grep worker; }
web_services() { app_services "$1" | grep -v worker; }

# --- CI gate ---------------------------------------------------------------------
# The CI repository is public: only runs started by a push to that repository itself count,
# otherwise a pull request from a fork could present a made-up title.
green_shas() {
  curl -fsS -m 30 "https://api.github.com/repos/$CI_REPO/actions/runs?event=push&status=completed&per_page=100" |
    jq -r --arg repo "$CI_REPO" '.workflow_runs[]
      | select(.event=="push" and .conclusion=="success" and .head_repository.full_name==$repo and .name=="Fonex Omni CI")
      | .display_title | capture("^CI snapshot of \\S+ @ (?<s>[0-9a-f]{7,40})$").s'
}
is_green() { # is_green <full sha> <list of short shas>
  local g
  while read -r g; do [[ -n "$g" && "$1" == "$g"* ]] && return 0; done <<<"$2"
  return 1
}
fetch_repo() {
  [ -d "$REPO" ] || git init -q --bare "$REPO"
  timeout 300 git --git-dir="$REPO" fetch -q --prune "$REPO_SSH" "+refs/heads/*:refs/heads/*"
}

# --- build -----------------------------------------------------------------------
# The repository Dockerfiles are used as they are. A server behind a TLS-inspecting
# firewall also needs that firewall's CA in every build stage, so it is added on the fly.
with_ca() {
  awk '{print} toupper($1)=="FROM"{
    print "COPY --from=ca site-ca.crt /usr/local/share/ca-certificates/site-ca.crt"
    print "RUN mkdir -p /etc/ssl/certs && cat /usr/local/share/ca-certificates/site-ca.crt >> /etc/ssl/certs/ca-certificates.crt"
    print "ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/site-ca.crt PIP_CERT=/etc/ssl/certs/ca-certificates.crt REQUESTS_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt BUNDLE_SSL_CA_CERT=/etc/ssl/certs/ca-certificates.crt PIP_DEFAULT_TIMEOUT=300"
  }' "$1"
}
build_one() { # build_one <sha> <image> <context> <dockerfile> [docker build args]
  local sha=$1 name=$2 ctx=$3 file=$4 tmp rc=0
  shift 4
  tmp=$(mktemp -d)
  if [ -n "${CA_FILE:-}" ]; then
    with_ca "$file" >"$tmp/Dockerfile"
    mkdir "$tmp/ca"
    cp "$CA_FILE" "$tmp/ca/site-ca.crt"
    set -- "$@" --build-context "ca=$tmp/ca"
  else
    cp "$file" "$tmp/Dockerfile"
  fi
  log "build $name"
  docker build -q -t "$IMAGE_PREFIX/$name:$sha" -f "$tmp/Dockerfile" "$@" "$ctx" >/dev/null || rc=1
  rm -rf "$tmp"
  return $rc
}
# Security fixes of Debian, Alpine, Python, Node ... come under the same name. Once a week, and never a reason to stop:
# when the registry does not answer, the images that are here are used.
renew_bases() { # renew_bases <release folder>
  local image old failed=""
  [ -z "$(find "$STATE/bases-renewed" -mtime -7 2>/dev/null)" ] || return 0
  log "looking for newer base images"
  for image in $(cat "$1"/dev/docker/{omni-core,widget}.Dockerfile "$1"/deploy/docker/*.Dockerfile "$1"/omni-{ai,flows,voice}/Dockerfile |
    awk 'toupper($1) == "FROM" && $2 ~ /:/ {print $2}' | sort -u); do
    old=$(docker image inspect -f '{{.Id}}' "$image" 2>/dev/null) || old=""
    timeout 600 docker pull -q "$image" >/dev/null || failed="$failed $image"
    # The one it replaces has no name now. One that somebody gave another name stays.
    [ -z "$old" ] || [ "$(docker image inspect -f '{{len .RepoTags}}' "$old" 2>/dev/null)" != 0 ] || docker rmi "$old" >/dev/null 2>&1 || true
  done
  if [ -n "$failed" ]; then log "not renewed, the images that are here are used:$failed"; else touch "$STATE/bases-renewed"; fi
}
build_all() {
  local sha=$1 r="$REL/$1"
  renew_bases "$r"
  build_one "$sha" omni-core "$r/chatwoot" "$r/dev/docker/omni-core.Dockerfile" --build-arg BUNDLE_WITHOUT=development:test &&
    build_one "$sha" omni-ai "$r/omni-ai" "$r/omni-ai/Dockerfile" --build-arg OMNI_AI_EXTRAS=voice &&
    build_one "$sha" omni-flows "$r/omni-flows" "$r/omni-flows/Dockerfile" &&
    build_one "$sha" omni-voice "$r/omni-voice" "$r/omni-voice/Dockerfile" &&
    build_one "$sha" widget "$r/widget" "$r/dev/docker/widget.Dockerfile" &&
    build_one "$sha" omni-web "$r" "$r/deploy/docker/omni-web.Dockerfile" --build-arg "VITE_OIDC_AUTHORITY=$(env_value VITE_OIDC_AUTHORITY)" \
      --build-arg "VITE_OIDC_CLIENT_ID=$(env_value VITE_OIDC_CLIENT_ID)" --build-arg VITE_API_BASE_URL=/api/omni/v1
}

# --- database --------------------------------------------------------------------
backup_db() { dump_db "$(db_name)" "$BACKUPS/$1.dump"; }
db_gb() { sql postgres -c "SELECT ceil(pg_database_size('$(db_name)') / 1073741824.0)"; }
# Before a migration that only adds, a copy is made while the product runs. Nothing uses it by itself. A large database
# takes hours, so there the nightly backup is enough, if it is a good one of the last 26 hours.
backup_is_enough() { # backup_is_enough <GB of the database>
  local word="" at=0
  [ "$1" -gt "${DEPLOY_COPY_MAX_GB:-20}" ] || return 1
  read -r word at _ <"$STATE/backup-status" 2>/dev/null || true
  [ "$word" = OK ] && [ $(($(date +%s) - at)) -lt 93600 ]
}
restore_db() { replace_db "$(db_name)" "$1" && apply_db_roles; }
set_aside() { # set_aside <new name>: the whole database keeps its data under another name
  local db
  db=$(db_name)
  sql postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$db'" >/dev/null &&
    sql postgres -c "ALTER DATABASE \"$db\" RENAME TO \"$1\""
}
# A dump from before the service logins existed gives tables back to the administrator: apply again.
apply_db_roles() {
  [ -f "$HOME_DIR/assets/db-roles.sh" ] && roles_enabled || return 0
  bash "$HOME_DIR/assets/db-roles.sh" apply >/dev/null
}
migrate() { # as the administrator, then the new tables are given to the service logins
  local sha=$1
  log "migrations"
  DB_ADMIN_LOGIN=1 run_migrations "$sha" && apply_db_roles
}
run_migrations() {
  # No time limit for one statement (the web has 14 seconds). A change that waits for a lock holds up everybody who comes
  # after it, so it gives up after 20 seconds; the running version then simply stays.
  local sha=$1 once=(run --rm --no-deps -T -e POSTGRES_STATEMENT_TIMEOUT=0 -e "PGOPTIONS=-c lock_timeout=20s")
  dc "$sha" "${once[@]}" omni-core bundle exec rails db:migrate </dev/null >/dev/null &&
    dc "$sha" "${once[@]}" omni-ai alembic upgrade head </dev/null || return 1
  if grep -q '"migrate:up"' "$REL/$sha/omni-flows/package.json"; then
    dc "$sha" "${once[@]}" omni-flows npm run migrate:up </dev/null
  fi
}

# --- health ----------------------------------------------------------------------
restarts() { # restarts <sha> <services>
  local s id sha=$1
  shift
  for s in "$@"; do # a service may run several containers
    for id in $(dc "$sha" ps -q "$s"); do echo -n "$s=$(docker inspect -f '{{.RestartCount}}' "$id") "; done
  done
}
answers() { # every public address, within four minutes
  local wrong=""
  for _ in $(seq 1 48); do
    wrong=$(silent_paths)
    [ -n "$wrong" ] || return 0
    sleep 5
  done
  log "URLs did not answer within 4 minutes: ${wrong//$'\n'/ }"
  return 1
}
steady() { # steady <sha> <services>: each runs this version's image, and none starts again and again
  local sha=$1 s id ids image before after
  shift
  before=$(restarts "$sha" "$@")
  sleep 20
  after=$(restarts "$sha" "$@")
  [ "$before" = "$after" ] || { log "a container is restarting: $before -> $after"; return 1; }
  for s in "$@"; do
    ids=$(dc "$sha" ps -q "$s")
    [ -n "$ids" ] || { log "$s is not running"; return 1; }
    for id in $ids; do
      image=$(docker inspect -f '{{.Config.Image}}' "$id")
      [[ "$image" == *":$sha" && "$(docker image inspect -f '{{.Id}}' "$image")" = "$(docker inspect -f '{{.Image}}' "$id")" ]] ||
        { log "$s runs another image: $image"; return 1; }
    done
  done
}
migrated() {
  local sha=$1 before after
  dc "$sha" exec -T -u app omni-core bundle exec rails db:abort_if_pending_migrations </dev/null >/dev/null ||
    { log "pending Rails migrations"; return 1; }
  before=$(dc "$sha" exec -T omni-ai alembic current </dev/null 2>/dev/null | awk 'NF{print $1}' | sort)
  after=$(dc "$sha" exec -T omni-ai alembic heads </dev/null 2>/dev/null | awk 'NF{print $1}' | sort)
  [ -n "$after" ] && [ "$before" = "$after" ] || { log "omni-ai is not on the newest migration"; return 1; }
}
# The new web process beside the running one, on the same database but with no address of its own: a version that does
# not start is found before anything is stopped, and before a customer reaches it.
try_out() {
  local name="$PROJECT-try-out" rc=1
  log "trying the new version beside the running one"
  docker rm -f "$name" >/dev/null 2>&1 || true
  dc "$1" run -d --no-deps -e WEB_CONCURRENCY=0 --name "$name" omni-core </dev/null >/dev/null || return 1
  for _ in $(seq 1 48); do
    if docker exec "$name" curl -fsS -m 10 -o /dev/null http://127.0.0.1:3000/api/omni/v1/health 2>/dev/null; then rc=0; break; fi
    sleep 5
  done
  [ $rc = 0 ] || { log "it does not answer: logs/try-out.log"; docker logs --tail 200 "$name" >"$HOME_DIR/logs/try-out.log" 2>&1 || true; }
  docker rm -f "$name" >/dev/null 2>&1 || true
  return $rc
}

start_apps() {
  local apps
  apps=$(app_services "$1") || return 1
  # shellcheck disable=SC2086 # a list of names
  dc "$1" up -d --no-build --no-deps $apps >/dev/null && reload_nginx
}
# The web first. The workers only when it answers: jobs wait in Redis, which no rollback touches, so a bad version
# loses no message and sends no campaign.
switch_to() { # switch_to <running sha> <new sha>
  local sha=$2 web work old_work gone
  web=$(web_services "$sha") && work=$(workers "$sha") && old_work=$(workers "$1") || return 1
  gone=$(comm -23 <(app_services "$1") <(app_services "$sha"))
  # shellcheck disable=SC2086 # lists of names
  {
    dc "$1" stop $old_work >/dev/null 2>&1 || return 1
    [ -z "$gone" ] || dc "$1" rm -sf $gone >/dev/null || return 1
    dc "$sha" up -d --no-build --no-deps $web >/dev/null && reload_nginx && answers && steady "$sha" $web && migrated "$sha" || return 1
    [ "${FORCE_UNHEALTHY:-0}" != 1 ] || { log "FORCE_UNHEALTHY: judged bad"; return 1; }
    dc "$sha" up -d --no-build --no-deps $work >/dev/null && steady "$sha" $work
  }
}
# nginx looks a service's address up only when it reads its settings, and new containers have new addresses.
reload_nginx() { # while a server is being installed there is no nginx yet
  docker exec "$PROJECT-nginx-1" nginx -s reload >/dev/null 2>&1 || ! docker inspect "$PROJECT-nginx-1" >/dev/null 2>&1 || log "nginx was not reloaded"
}
remove_apps() {
  local apps
  apps=$(app_services "$1") || return 1
  # shellcheck disable=SC2086 # a list of names
  dc "$1" rm -sf $apps >/dev/null
}

# What Keycloak mounts when it is created: in a folder that stays when a release is deleted.
keycloak_files() {
  [ -d "$REL/$1/deploy/keycloak" ] || return 0
  mkdir -p "$HOME_DIR/keycloak"
  cp -r "$REL/$1/deploy/keycloak/." "$REL/$1/dev/keycloak/themes" "$HOME_DIR/keycloak/" || log "the Keycloak files were not copied"
}
# Keycloak is never recreated here, but its sign-in page belongs to the release.
update_theme() {
  local dir new="$REL/$1/dev/keycloak/themes/fonex-omni"
  keycloak_files "$1"
  dir=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/opt/keycloak/themes/fonex-omni"}}{{.Source}}{{end}}{{end}}' "$PROJECT-keycloak-1" 2>/dev/null || true)
  [ -n "$dir" ] && [ -d "$new" ] || return 0
  cp -r "$new/." "$dir/" || log "the sign-in page was not updated"
}

# state/in-progress says what an interrupted deployment left: "<new sha> <running sha>" while the database fits both,
# and then only the containers change back; with "<dump>" behind it, the database must go back too. "open" as the fourth
# word: customers may already have written into the changed database.
record() { put in-progress "$*"; }
# The way back did not work: a person must look. alert.sh tells it at once, whatever else goes on.
needs_help() { log "NEEDS HELP: $*" >&2; put needs-help "$*"; }
go_back() { # go_back <from sha> <to sha> [dump] [open]
  local now kept
  log "rolling back $1 -> $2"
  if [ -n "${3:-}" ]; then
    for _ in $(seq 1 60); do ! pg pg_isready -q -U "$(db_admin)" </dev/null || break; sleep 1; done # after a power cut
    pg pg_restore -l <"$3" >/dev/null 2>&1 ||
      { needs_help "the old database cannot come back: PostgreSQL does not answer, or $3 is missing or damaged. Nothing was removed"; die "nothing was changed"; }
  fi
  remove_apps "$1" || true
  if [ -n "${3:-}" ]; then
    if [ -n "${4:-}" ]; then
      now=$(date +%Y%m%d-%H%M%S)
      kept="$(db_name)_until_${now//-/_}"
      if backup_db "$now-written-since"; then
        log "what was written since the update is only in $BACKUPS/$now-written-since.dump"
      elif set_aside "$kept"; then
        log "what was written since the update could not be copied: it is in the database $kept"
        echo "$kept" >>"$STATE/kept-databases"
      else
        needs_help "what was written since the update could neither be copied nor kept: the database was not touched, the apps are stopped"
        die "the way back stopped before the database"
      fi
      record "$1" "$2" "$3" # once is enough, also when this is cut off
    fi
    restore_db "$3" || { needs_help "the restore of the old database failed, the apps are stopped; its dump is $3"; die "database restore failed"; }
    log "people erased since that dump are back: run 'rake omni:privacy:repeat_erases' now (deploy/README.md)"
  fi
  start_apps "$2" || { needs_help "version $2 did not start after going back"; die "old version did not start"; }
  update_theme "$2"
}
report_old() {
  # shellcheck disable=SC2046 # a list of names
  if answers && steady "$1" $(app_services "$1"); then
    log "version $1 is healthy again"
    rm -f "$STATE/needs-help"
  else
    needs_help "version $1 is back but not healthy"
  fi
}
fail() { # recorded, so the timer never retries the same commit
  log "FAILED $1: $2"
  echo "$(date '+%F %T') $2" >"$STATE/failed/$1"
}

# Five at most, and none older than 56 days (erased people are in them), but always the newest and the one that `rollback`
# needs. What was written during a failed update is not counted: only its age ends it.
old_dumps() {
  local needed others
  needed=$(cat "$STATE/previous-dump" 2>/dev/null || true)
  # shellcheck disable=SC2010,SC2012 # newest first; this script made the names
  others=$(ls -1t "$BACKUPS"/*-before-*.dump 2>/dev/null | grep -vxF -e "${needed:--}" || true)
  tail -n +6 <<<"$others" | xargs -r rm -f
  tail -n +2 <<<"$others" | xargs -r -I{} find {} -mtime +55 -delete 2>/dev/null || true
  find "$BACKUPS" -maxdepth 1 -name '*-written-since.dump' -mtime +55 -delete
  rm -f "$BACKUPS"/*.dump.part # a copy that was cut off; the lock is held, so nobody writes one now
}

# Postgres, Redis, Keycloak and nginx are never made again, so the files they mount from the release they were made with
# must stay: without them they do not start after a restart of the server.
mounted_files() { # fails when Docker does not say it for a container that exists
  local s all files=""
  all=$(docker ps -a --format '{{.Names}}') || return 1
  for s in $STATEFUL; do
    grep -qxF -- "$PROJECT-$s-1" <<<"$all" || continue
    files="$files$(docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}{{println .Source}}{{end}}{{end}}' "$PROJECT-$s-1")"$'\n' || return 1
  done
  grep "^$REL/" <<<"$files" || true
}
cleanup() { # keep the running and the previous version, five dumps, and a capped build cache
  local a b d i mounted
  a=$(current)
  b=$(previous)
  mounted=$(mounted_files) || { log "Docker does not say which releases are in use: nothing is cleaned up"; return 0; }
  while IFS= read -r i; do # earlier versions of this script deleted them: put them back
    [ -z "$i" ] || [ -e "$i" ] || { mkdir -p "$(dirname "$i")" && cp -r "$REL/$a/${i#"$REL"/*/}" "$i"; } || log "MISSING $i: a container needs it to start"
  done <<<"$mounted"
  for d in "$REL"/*/; do
    d=$(basename "$d")
    [[ "$d" = "$a" || "$d" = "$b" || "$mounted" = *"$REL/$d/"* ]] || rm -rf "${REL:?}/$d"
  done
  for i in $(docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$IMAGE_PREFIX/" || true); do
    [[ "$i" = *":$a" || "$i" = *":$b" ]] || docker rmi "$i" >/dev/null 2>&1 || true
  done
  old_dumps
  docker builder prune -f --max-used-space 5GB >/dev/null 2>&1 || true
}

check_keys() { # check_keys <running sha> <new sha>
  local tmp changed
  [ "${KEY_CHANGE_INTENDED:-0}" != 1 ] || return 0
  tmp=$(mktemp -d)
  container_env "$(dc "$1" ps -a -q omni-core)" >"$tmp/running"
  dc "$2" config --format json | jq -r '.services["omni-core"].environment | to_entries[] | "\(.key)=\(.value | tostring | gsub("\\$\\$"; "$"))"' >"$tmp/planned"
  changed=$(changed_keys "$tmp/running" "$tmp/planned")
  rm -rf "$tmp"
  [ -z "$changed" ] || { log "these keys would change (run assets/production-check.sh): ${changed//$'\n'/ }"; return 1; }
}

# Each service reads its settings and says in one line what is missing, while the old version still serves.
settings_fit() { # settings_fit <new sha>
  local sha=$1 bad=0 service start check
  while read -r service start check; do
    # A version from before this check does not know it, and omni-flows would simply start.
    grep -qe --check -e check_start "$REL/$sha/$start" 2>/dev/null || continue
    # shellcheck disable=SC2086 # a command and its words
    dc "$sha" run --rm --no-deps -T "$service" $check </dev/null >&2 || { log "$service does not start"; bad=1; }
  done <<'LIST'
omni-ai omni-ai/app/check_start.py python -m app.check_start
omni-ai-worker omni-ai/app/check_start.py python -m app.check_start
omni-ai-voice-worker omni-ai/app/check_start.py python -m app.check_start
omni-flows omni-flows/src/server.ts node dist/server.js --check
omni-voice omni-voice/src/server.ts node dist/server.js --check
LIST
  return $bad
}

deploy() {
  local sha=$1 old name dump="" free need kind apps gb=0 copy=""
  old=$(current)
  [ -n "$old" ] || die "no running version recorded in $STATE/current"
  [ "$sha" != "$old" ] || { log "$sha is already running"; return 0; }
  kind=$(migration_kind "$old" "$sha")
  if ! need=$(ids_fit "$old" "$sha"); then fail "$sha" "$need"; return 1; fi # nothing was stopped
  if [ "$kind" != none ]; then
    gb=$(db_gb)
    [ "$kind" = add ] && backup_is_enough "$gb" || copy=1
  fi
  need=$((MIN_FREE_GB + ${copy:+$gb}+0))
  free=$(df --output=avail -BG "$HOME_DIR" | tail -1 | tr -dc 0-9)
  if [ "$free" -lt "$need" ]; then
    put waiting "$sha has no room: ${free} GB are free, it needs $need"
    die "only ${free}GB free, need $need"
  fi

  log "deploying $sha (running: $old)"
  DEPLOYING=$sha
  rm -f "$STATE/waiting"
  rm -rf "${REL:?}/$sha"
  mkdir -p "$REL/$sha"
  git --git-dir="$REPO" archive "$sha" | tar -x -C "$REL/$sha"
  # A commit from before deploy/ existed gets its own copy: assets/ changes with later versions.
  [ -d "$REL/$sha/deploy" ] || cp -r "$HOME_DIR/assets" "$REL/$sha/deploy"
  build_all "$sha" || { fail "$sha" "build failed"; return 1; } # the old version is still serving
  dc "$sha" config -q || { fail "$sha" "compose files are not valid"; return 1; }

  # Stored data is readable only with the keys in use now: never deploy with others.
  check_keys "$old" "$sha" || { fail "$sha" "a key in .env differs from the running one"; return 1; }

  settings_fit "$sha" || { fail "$sha" "a service does not start with these settings"; return 1; }

  name="$(date +%Y%m%d-%H%M%S)-before-${sha:0:8}"
  case $kind in
    none) log "no change of the database" ;;
    add)
      log "the database only gets additions: the running version stays on while they are made"
      if [ -n "$copy" ]; then
        log "copying the database, the product keeps running"
        backup_db "$name" || { fail "$sha" "backup failed"; return 1; }
      else
        log "no copy of the database: the nightly backup is good"
      fi
      ;;
    *)
      log "the database changes in a way the running version does not know: the product stops while it is copied and changed"
      apps=$(app_services "$old") || die "nothing was stopped"
      record "$sha" "$old" # before the stop: whatever ends this script now, the next run starts the old version
      # shellcheck disable=SC2086 # a list of names
      if ! { dc "$old" stop $apps >/dev/null 2>&1 && backup_db "$name"; }; then
        fail "$sha" "backup failed"
        undo
        return 1
      fi
      dump="$BACKUPS/$name.dump"
      record "$sha" "$old" "$dump" # from here the database is not the old version's any more
      ;;
  esac

  # FORCE_UNHEALTHY=1 is the rollback drill: everything runs, then the version is judged bad.
  if { [ "$kind" = none ] || migrate "$sha"; } && try_out "$sha" && record "$sha" "$old" ${dump:+"$dump" open} && switch_to "$old" "$sha"; then
    put previous "$old"
    if [ -n "$dump" ]; then put previous-dump "$dump"; else rm -f "$STATE/previous-dump"; fi
    put current "$sha"
    rm -f "$STATE/in-progress" "$STATE/needs-help"
    if [ -f "$REL/$sha/deploy/fonex-deploy.sh" ] && bash -n "$REL/$sha/deploy/fonex-deploy.sh"; then
      cp -r "$REL/$sha/deploy/." "$HOME_DIR/assets/"
      install -m 755 "$REL/$sha/deploy/fonex-deploy.sh" "$HOME_DIR/.new" && mv "$HOME_DIR/.new" "$HOME_DIR/fonex-deploy.sh"
    fi
    update_theme "$sha"
    cleanup
    log "DONE: $sha is live"
  else
    dc "$sha" logs --no-color --tail=100 >"$HOME_DIR/logs/failed-${sha:0:8}.log" 2>&1 || true
    fail "$sha" "migration or health check failed"
    [ -f "$STATE/in-progress" ] || { log "nothing was stopped: $old is still running"; return 1; }
    undo
    report_old "$old"
    return 1
  fi
}

undo() { # what state/in-progress says
  local sha old dump open
  read -r sha old dump open <"$STATE/in-progress"
  go_back "$sha" "$old" "$dump" "$open"
  put current "$old"
  [ "$(previous)" != "$old" ] || rm -f "$STATE/previous" "$STATE/previous-dump" # nothing older is known now
  rm -f "$STATE/in-progress"
}
recover() { # power loss or kill in the middle of a deployment
  [ -f "$STATE/in-progress" ] || return 0
  local sha
  if ! grep -qxE '[0-9a-f]{7,40} [0-9a-f]{7,40}( /.+)?' "$STATE/in-progress"; then
    needs_help "the record of an interrupted deployment was damaged ('$(tr -d '\0' <"$STATE/in-progress" | head -c 200)'). Version $(current) was started on the database as it is: look whether it works"
    start_apps "$(current)" || die "version $(current) did not start"
    rm -f "$STATE/in-progress"
    return 0
  fi
  read -r sha _ <"$STATE/in-progress"
  log "an interrupted deployment of $sha was found"
  fail "$sha" "interrupted"
  undo
  report_old "$(current)"
}
DEPLOYING=""
interrupted() { # systemd's time limit, or Ctrl-C
  trap '' INT TERM
  docker rm -f "$PROJECT-try-out" >/dev/null 2>&1 || true
  if [ -f "$STATE/in-progress" ]; then recover; elif [ -n "$DEPLOYING" ]; then fail "$DEPLOYING" "interrupted, nothing was stopped"; fi
  exit 1
}

# --- when -------------------------------------------------------------------------
in_hours() { # in_hours <HH:MM-HH:MM>: also over midnight, in the server's own time
  local now from=${1%-*} to=${1#*-}
  [[ "$1" =~ ^[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9]$ ]] || die "DEPLOY_HOURS must look like 01:00-05:00, not '$1'"
  now=$(date +%H:%M)
  if [[ "$from" < "$to" ]]; then [[ ! "$now" < "$from" && "$now" < "$to" ]]; else [[ ! "$now" < "$from" || "$now" < "$to" ]]; fi
}
# The same question as in widen_message_ids.rb, which would refuse only after the product was stopped and copied.
ids_fit() { # ids_fit <old> <new>: fails and says why when the messages are too many for a stop nobody planned
  local file=chatwoot/engines/omni_core/db/migrate/20270110000001_widen_message_ids.rb minutes
  ! git --git-dir="$REPO" cat-file -e "$1:$file" 2>/dev/null && git --git-dir="$REPO" cat-file -e "$2:$file" 2>/dev/null || return 0
  minutes=$(sql "$(db_name)" -c "SELECT ceil(greatest(reltuples, pg_relation_size(oid) / 330) / 420000)::int FROM pg_class
    WHERE oid = to_regclass('public.messages') AND current_setting('omni.long_migration', true) IS DISTINCT FROM 'yes'") ||
    { echo "the size of the messages cannot be read"; return 1; }
  [ "${minutes:-0}" -gt 5 ] || return 0
  echo "the change of the message ids stops the product for about $minutes minutes: plan it (deploy/README.md, Message ids of 64 bits)"
  return 1
}
migration_kind() { # what cannot be judged stops the product
  local kind
  kind=$(bash "$(dirname "$LIB")/migration-kind.sh" "$REPO" "$1" "$2") || kind=stop
  echo "${kind%%$'\n'*}"
}
# The timer's updates: DEPLOY_HOURS, or at any hour when it is not set. One that stops the product for a copy of the
# database waits for the night in any case. `deploy <sha>` waits for nothing.
now_is_fine() { # now_is_fine <sha>
  local hours=${DEPLOY_HOURS:-}
  [ -n "$hours" ] || [ "$(migration_kind "$(current)" "$1")" != stop ] || hours=01:00-06:00
  [ -z "$hours" ] || in_hours "$hours" || { put waiting "$1 waits for $hours"; return 1; }
}

run() {
  recover
  old_dumps
  local head old green sha
  old=$(current)
  fetch_repo
  head=$(git --git-dir="$REPO" rev-parse "refs/heads/$BRANCH")
  if [ "$head" = "$old" ] || [ -e "$STATE/failed/$head" ]; then rm -f "$STATE/waiting"; return 0; fi
  git --git-dir="$REPO" merge-base --is-ancestor "$old" "$head" || die "$BRANCH was rewritten: $old is not part of it"
  green=$(green_shas)
  for sha in $(git --git-dir="$REPO" rev-list --topo-order "$old..$head"); do
    is_green "$sha" "$green" || continue
    [ ! -e "$STATE/failed/$sha" ] || return 0
    now_is_fine "$sha" || return 0
    deploy "$sha"
    return
  done
}

have_images() { # have_images <sha>
  local images image
  images=$(dc "$1" config --images) || return 1
  for image in $(grep "^$IMAGE_PREFIX/" <<<"$images" | sort -u); do
    docker image inspect "$image" >/dev/null 2>&1 || { log "the image $image is not here"; return 1; }
  done
}
manual_rollback() {
  local from to dump
  to=$(previous)
  from=$(current)
  [ -n "$to" ] || die "no previous version"
  [ "$from" != "$to" ] || die "the previous version is the one that runs"
  have_images "$to" || die "version $to is not complete on this server. Nothing was changed"
  dump=$(cat "$STATE/previous-dump" 2>/dev/null || true)
  if [ -n "$dump" ]; then
    [ -f "$dump" ] || die "dump is missing: $dump"
    log "data written since the last deployment leaves the database (it is kept first, with the apps stopped)"
  else
    log "the database fits the previous version too: it stays, nothing is lost"
  fi
  fail "$from" "rolled back by hand"
  record "$from" "$to" ${dump:+"$dump" open}
  undo
  report_old "$to"
}

# --- tests -----------------------------------------------------------------------
# Own network, own throwaway Postgres (in memory) and Redis, no published port, no site .env:
# a test run cannot reach the running system's data. The running version gives Ruby and the gems.
run_tests() {
  local ref=$1 job=omni-core only="" a sha net=fonex-omni-test rc=0
  shift
  for a in "$@"; do if [ "$a" = --load ]; then job=omni-core-load; else only=$a; fi; done
  fetch_repo
  sha=$(git --git-dir="$REPO" rev-parse "$ref^{commit}")
  log "tests of $ref @ ${sha:0:8} ($job)"
  stop_tests
  docker network create "$net" >/dev/null
  trap stop_tests EXIT
  docker run -d --rm --name fonex-test-postgres --network "$net" --tmpfs /var/lib/postgresql/data:size=1500m --memory 2g \
    -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres_test_password -e POSTGRES_DB=chatwoot_test \
    pgvector/pgvector:pg16 -c fsync=off -c full_page_writes=off >/dev/null
  docker run -d --rm --name fonex-test-redis --network "$net" --memory 256m redis:7-alpine >/dev/null
  for _ in $(seq 1 30); do docker exec fonex-test-postgres pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
  # The image of the server has no test gems.
  build_one "test-$(current)" omni-core "$REL/$(current)/chatwoot" "$REL/$(current)/dev/docker/omni-core.Dockerfile" || return 1
  # shellcheck disable=SC2016
  git --git-dir="$REPO" archive "$sha" | docker run -i --rm --name fonex-test-core --network "$net" --cpus 4 --memory 3g \
    -v "$HOME_DIR/assets/run-ci-job.rb:/run-ci-job.rb:ro" -w / --entrypoint bash "$IMAGE_PREFIX/omni-core:test-$(current)" \
    -c 'mkdir /repo && tar -x -C /repo && mkdir -p /repo/chatwoot/log /repo/chatwoot/tmp && exec ruby /run-ci-job.rb /repo "$@"' _ "$job" ${only:+"$only"} || rc=1
  return $rc
}
stop_tests() {
  docker rm -f fonex-test-core fonex-test-postgres fonex-test-redis >/dev/null 2>&1 || true
  docker network rm fonex-omni-test >/dev/null 2>&1 || true
}

# Does the running Keycloak have another image than compose would give it now? A newer one changes its database for good.
other_version() {
  local running wanted
  running=$(docker inspect -f '{{.Config.Image}}' "$1" 2>/dev/null) || return 1
  wanted=$(dc "$(current)" config --format json 2>/dev/null | jq -r '.services.keycloak.image // empty' 2>/dev/null) || return 1
  [ -n "$running" ] && [ -n "$wanted" ] && [ "$running" != "$wanted" ]
}
# Without its own database or data folder Keycloak keeps every account inside its container, and compose makes
# that container anew when it may touch it: all accounts would be gone.
keep_accounts() { # keep_accounts <compose arguments>
  local kc="$PROJECT-keycloak-1" words=" $* " names word
  # An option in the first place (--profile x up) would hide the command.
  case "${1:-}" in up | create | run | down | rm | scale | watch | -*) ;; *) return 0 ;; esac
  [ "${KEYCLOAK_RECREATE:-0}" != 1 ] && { accounts_in_container "$kc" || other_version "$kc"; } || return 0
  names=$(dc "$(current)" config --services) || names=""
  if [ "$1" = run ]; then
    for word in "$@"; do # after the service's name the words belong to the command inside
      [ "$word" != --no-deps ] || return 0
      ! grep -qxF -- "$word" <<<"$names" || break
    done
  fi
  # Services by name: without one, compose takes them all, and "--timeout 60" ends in no name.
  if [[ "$1" = rm || ("$1" = up && "$words" = *" --no-deps "*) ]] && [[ "$words" != *" keycloak "* ]] &&
    grep -qxF -- "${*: -1}" <<<"$names"; then return 0; fi
  die "this could delete every sign-in account, or bring Keycloak to another version without a way back (keycloak-update.sh does that). Begin with the command, add --no-deps and end with the names of the services (deploy/README.md, 'Keycloak keeps its accounts')"
}

lock() { # one heavy job at a time: deployments and test runs share it
  exec 9>"$HOME_DIR/.lock"
  if ! flock -n 9; then
    [ "$1" != -n ] || { log "another deployment or test run is active"; exit 0; }
    log "another deployment, backup or test run is active: waiting (Ctrl-C ends only the waiting)"
    flock "$@" 9 || die "it is still active"
  fi
}
own_lock() { # for what changes the running system: only now is an interruption ours to repair
  lock "$@"
  trap interrupted INT TERM
}

case "${1:-}" in run | deploy | package | repair | rollback)
  trap '' HUP # a closed terminal or a dropped line does not end a deployment half way
  # tee goes on writing the file when the terminal is gone.
  [ ! -t 1 ] || exec > >(trap '' INT TERM; exec tee -a "$HOME_DIR/logs/deploy.log") 2>&1
  ;;
esac
case "${1:-}" in
  run) own_lock -n; run ;;
  deploy)
    own_lock -w 1800
    recover
    fetch_repo
    sha=$(git --git-dir="$REPO" rev-parse "${2:?commit}^{commit}")
    is_green "$sha" "$(green_shas)" || die "CI is not green for $sha"
    rm -f "$STATE/failed/$sha"
    deploy "$sha"
    ;;
  package) # installer/omnictl has checked the archive, loaded its images and put its files into the repository
    own_lock -w 1800
    recover
    sha=$(git --git-dir="$REPO" rev-parse "${2:?commit}^{commit}")
    # shellcheck disable=SC2317 # called by deploy
    build_all() { have_images "$1"; }
    rm -f "$STATE/failed/$sha"
    deploy "$sha"
    ;;
  repair) own_lock -w 1800; recover ;;
  rollback) own_lock -w 1800; recover; manual_rollback ;;
  status)
    echo "running:  $(current)"
    echo "previous: $(previous)"
    [ ! -s "$STATE/needs-help" ] || echo "NEEDS HELP: $(cat "$STATE/needs-help")"
    [ ! -s "$STATE/in-progress" ] || echo "changing: $(cat "$STATE/in-progress")"
    for f in "$BACKUPS"/*-written-since.dump; do [ ! -e "$f" ] || echo "kept:     $f (written during a failed update or before a rollback)"; done
    [ ! -s "$STATE/kept-databases" ] || sed 's/^/kept:     database /' "$STATE/kept-databases"
    [ ! -s "$STATE/waiting" ] || echo "waiting:  $(cat "$STATE/waiting")"
    for f in "$STATE"/failed/*; do [ ! -e "$f" ] || echo "failed:   $(basename "$f")  $(cat "$f")"; done
    dc "$(current)" ps --format 'table {{.Service}}\t{{.Status}}\t{{.Image}}'
    ;;
  test) shift; lock -w 3600; run_tests "${1:?branch}" "${@:2}" ;;
  compose)
    shift
    keep_accounts "$@"
    [ -e "$HOME_DIR/keycloak/realm-fonex-omni.json" ] || keycloak_files "$(current)"
    dc "$(current)" "$@"
    case "${1:-}" in up | start | restart) [[ " $* " = *" nginx "* ]] || reload_nginx ;; esac
    ;;
  *) sed -n '2,11p' "$0"; exit 1 ;;
esac
