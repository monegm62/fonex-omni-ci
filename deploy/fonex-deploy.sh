#!/usr/bin/env bash
# Pull-based deployment for one Docker server. See deploy/README.md.
#   fonex-deploy.sh run             deploy the newest commit whose CI is green (the timer runs this)
#   fonex-deploy.sh deploy <sha>    deploy one commit, still only if its CI is green
#   fonex-deploy.sh status          what is running, and which commits failed to deploy
#   fonex-deploy.sh rollback        back to the previous version's images and pre-deploy database
#   fonex-deploy.sh compose ...     docker compose with the running version's files
#   fonex-deploy.sh test <branch> [spec path] [--load]
#                                   the omni-core CI job of a branch, away from the running system
# shellcheck disable=SC2034 # settings and role fields used through the sourced library
set -Eeuo pipefail

HOME_DIR="${FONEX_DEPLOY_HOME:-$HOME/fonex-omni-deploy}"
# shellcheck source=/dev/null
. "$HOME_DIR/deploy.conf" # REPO_SSH CI_REPO BRANCH SITE_DIR PROJECT IMAGE_PREFIX PUBLIC_URL [CA_FILE]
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
build_all() {
  local sha=$1 r="$REL/$1"
  build_one "$sha" omni-core "$r/chatwoot" "$r/dev/docker/omni-core.Dockerfile" &&
    build_one "$sha" omni-ai "$r/omni-ai" "$r/omni-ai/Dockerfile" --build-arg OMNI_AI_EXTRAS=voice &&
    build_one "$sha" omni-flows "$r/omni-flows" "$r/omni-flows/Dockerfile" &&
    build_one "$sha" omni-voice "$r/omni-voice" "$r/omni-voice/Dockerfile" &&
    build_one "$sha" widget "$r/widget" "$r/dev/docker/widget.Dockerfile" &&
    build_one "$sha" omni-web "$r" "$r/deploy/docker/omni-web.Dockerfile" --build-arg "VITE_OIDC_AUTHORITY=$(env_value VITE_OIDC_AUTHORITY)" \
      --build-arg "VITE_OIDC_CLIENT_ID=$(env_value VITE_OIDC_CLIENT_ID)" --build-arg VITE_API_BASE_URL=/api/omni/v1
}

# --- database --------------------------------------------------------------------
backup_db() { dump_db "$(db_name)" "$BACKUPS/$1.dump"; }
restore_db() { replace_db "$(db_name)" "$1" && apply_db_roles; }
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
  local sha=$1
  dc "$sha" run --rm --no-deps -T omni-core bundle exec rails db:migrate </dev/null >/dev/null &&
    dc "$sha" run --rm --no-deps -T omni-ai alembic upgrade head </dev/null || return 1
  if grep -q '"migrate:up"' "$REL/$sha/omni-flows/package.json"; then
    dc "$sha" run --rm --no-deps -T omni-flows npm run migrate:up </dev/null
  fi
}

# --- health ----------------------------------------------------------------------
url_ok() { curl -fsSk -m 10 -o /dev/null "$PUBLIC_URL$1" 2>/dev/null; }
restarts() {
  local s id
  for s in $(app_services "$1"); do # a service may run several containers
    for id in $(dc "$1" ps -q "$s"); do echo -n "$s=$(docker inspect -f '{{.RestartCount}}' "$id") "; done
  done
}
healthy() {
  local sha=$1 s id ids image before after ok=0
  for _ in $(seq 1 48); do
    if url_ok /app/ && url_ok /api/omni/v1/health && url_ok /ai/health && url_ok /flows/health && url_ok /voice/health &&
      url_ok /widget/fonex-omni-widget.iife.js &&
      url_ok /auth/realms/fonex-omni/.well-known/openid-configuration; then
      ok=1
      break
    fi
    sleep 5
  done
  [ $ok = 1 ] || { log "URLs did not answer within 4 minutes"; return 1; }
  before=$(restarts "$sha")
  sleep 20
  after=$(restarts "$sha")
  [ "$before" = "$after" ] || { log "a container is restarting: $before -> $after"; return 1; }
  for s in $(app_services "$sha"); do
    ids=$(dc "$sha" ps -q "$s")
    [ -n "$ids" ] || { log "$s is not running"; return 1; }
    for id in $ids; do
      image=$(docker inspect -f '{{.Config.Image}}' "$id")
      [[ "$image" == *":$sha" && "$(docker image inspect -f '{{.Id}}' "$image")" = "$(docker inspect -f '{{.Image}}' "$id")" ]] ||
        { log "$s runs another image: $image"; return 1; }
    done
  done
  dc "$sha" exec -T omni-core bundle exec rails db:abort_if_pending_migrations </dev/null >/dev/null ||
    { log "pending Rails migrations"; return 1; }
  before=$(dc "$sha" exec -T omni-ai alembic current </dev/null 2>/dev/null | awk 'NF{print $1}' | sort)
  after=$(dc "$sha" exec -T omni-ai alembic heads </dev/null 2>/dev/null | awk 'NF{print $1}' | sort)
  [ -n "$after" ] && [ "$before" = "$after" ] || { log "omni-ai is not on the newest migration"; return 1; }
}

start_apps() {
  local apps
  apps=$(app_services "$1") || return 1
  # shellcheck disable=SC2086 # a list of names
  dc "$1" up -d --no-build --no-deps $apps >/dev/null && reload_nginx
}
# nginx looks a service's address up only when it reads its settings, and new containers have new addresses.
reload_nginx() { docker exec "$PROJECT-nginx-1" nginx -s reload >/dev/null 2>&1 || log "nginx was not reloaded"; }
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

go_back() { # go_back <from sha> <to sha> <dump>
  log "rolling back $1 -> $2"
  remove_apps "$1" || true
  restore_db "$3" || die "database restore failed; dump kept at $3, apps are stopped"
  start_apps "$2" || die "old version did not start"
  update_theme "$2"
  log "people erased since that dump are back: run 'rake omni:privacy:repeat_erases' now (deploy/README.md)"
}
report_old() { if healthy "$1"; then log "version $1 is healthy again"; else log "ERROR: version $1 is not healthy, check now"; fi; }
fail() { # recorded, so the timer never retries the same commit
  log "FAILED $1: $2"
  echo "$(date '+%F %T') $2" >"$STATE/failed/$1"
}

old_dumps() { # five at most, and none older than 56 days (erased people are in them), but always the newest
  # shellcheck disable=SC2012
  ls -1t "$BACKUPS"/*-before-*.dump 2>/dev/null | tail -n +6 | xargs -r rm -f || true
  # shellcheck disable=SC2012
  ls -1t "$BACKUPS"/*-before-*.dump 2>/dev/null | tail -n +2 | xargs -r -I{} find {} -mtime +55 -delete || true
}

cleanup() { # keep the running and the previous version, five dumps, and a capped build cache
  local a b d i
  a=$(current)
  b=$(previous)
  for d in "$REL"/*/; do
    d=$(basename "$d")
    [[ "$d" = "$a" || "$d" = "$b" ]] || rm -rf "${REL:?}/$d"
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

deploy() {
  local sha=$1 old dump free apps
  old=$(current)
  [ -n "$old" ] || die "no running version recorded in $STATE/current"
  [ "$sha" != "$old" ] || { log "$sha is already running"; return 0; }
  free=$(df --output=avail -BG "$HOME_DIR" | tail -1 | tr -dc 0-9)
  [ "$free" -ge $MIN_FREE_GB ] || die "only ${free}GB free, need $MIN_FREE_GB"

  log "deploying $sha (running: $old)"
  rm -rf "${REL:?}/$sha"
  mkdir -p "$REL/$sha"
  git --git-dir="$REPO" archive "$sha" | tar -x -C "$REL/$sha"
  # A commit from before deploy/ existed gets its own copy: assets/ changes with later versions.
  [ -d "$REL/$sha/deploy" ] || cp -r "$HOME_DIR/assets" "$REL/$sha/deploy"
  build_all "$sha" || { fail "$sha" "build failed"; return 1; } # the old version is still serving
  dc "$sha" config -q || { fail "$sha" "compose files are not valid"; return 1; }

  # Stored data is readable only with the keys in use now: never deploy with others.
  check_keys "$old" "$sha" || { fail "$sha" "a key in .env differs from the running one"; return 1; }

  # From here the apps are down: nothing may write between the dump and the new version.
  dump="$BACKUPS/$(date +%Y%m%d-%H%M%S)-before-${sha:0:8}.dump"
  apps=$(app_services "$old") || die "nothing was stopped"
  # shellcheck disable=SC2086 # a list of names
  dc "$old" stop $apps >/dev/null 2>&1 || { start_apps "$old"; die "could not stop the running version"; }
  if ! backup_db "$(basename "$dump" .dump)"; then
    start_apps "$old"
    fail "$sha" "backup failed"
    return 1
  fi
  echo "$sha $old $dump" >"$STATE/in-progress"

  # FORCE_UNHEALTHY=1 is the rollback drill: everything runs, then the version is judged bad.
  if migrate "$sha" && remove_apps "$old" && start_apps "$sha" && healthy "$sha" && [ "${FORCE_UNHEALTHY:-0}" != 1 ]; then
    echo "$old" >"$STATE/previous"
    echo "$dump" >"$STATE/previous-dump"
    echo "$sha" >"$STATE/current"
    rm -f "$STATE/in-progress"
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
    go_back "$sha" "$old" "$dump"
    rm -f "$STATE/in-progress"
    report_old "$old"
    return 1
  fi
}

recover() { # power loss or kill in the middle of a deployment
  [ -f "$STATE/in-progress" ] || return 0
  local sha old dump
  read -r sha old dump <"$STATE/in-progress"
  log "an interrupted deployment of $sha was found"
  fail "$sha" "interrupted"
  go_back "$sha" "$old" "$dump"
  rm -f "$STATE/in-progress"
}

run() {
  recover
  old_dumps
  local head old green sha
  old=$(current)
  fetch_repo
  head=$(git --git-dir="$REPO" rev-parse "refs/heads/$BRANCH")
  if [ "$head" = "$old" ] || [ -e "$STATE/failed/$head" ]; then return 0; fi
  git --git-dir="$REPO" merge-base --is-ancestor "$old" "$head" || die "$BRANCH was rewritten: $old is not part of it"
  green=$(green_shas)
  for sha in $(git --git-dir="$REPO" rev-list --topo-order "$old..$head"); do
    is_green "$sha" "$green" || continue
    [ ! -e "$STATE/failed/$sha" ] || return 0
    deploy "$sha"
    return
  done
}

manual_rollback() {
  local from to dump
  to=$(previous)
  from=$(current)
  [ -n "$to" ] || die "no previous version"
  dump=$(cat "$STATE/previous-dump")
  [ -f "$dump" ] || die "dump is missing: $dump"
  log "data written since the last deployment leaves the database (a dump is kept first)"
  backup_db "$(date +%Y%m%d-%H%M%S)-before-rollback" || die "backup failed"
  go_back "$from" "$to" "$dump"
  fail "$from" "rolled back by hand"
  echo "$to" >"$STATE/current"
  rm -f "$STATE/previous"
  report_old "$to"
}

# --- tests -----------------------------------------------------------------------
# Own network, own throwaway Postgres (in memory) and Redis, no published port, no site .env:
# a test run cannot reach the running system's data. Uses the running omni-core image for Ruby and gems.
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
  # shellcheck disable=SC2016
  git --git-dir="$REPO" archive "$sha" | docker run -i --rm --name fonex-test-core --network "$net" --cpus 4 --memory 3g \
    -v "$HOME_DIR/assets/run-ci-job.rb:/run-ci-job.rb:ro" -w / "$IMAGE_PREFIX/omni-core:$(current)" \
    bash -c 'mkdir /repo && tar -x -C /repo && mkdir -p /repo/chatwoot/log /repo/chatwoot/tmp && exec ruby /run-ci-job.rb /repo "$@"' _ "$job" ${only:+"$only"} || rc=1
  return $rc
}
stop_tests() {
  docker rm -f fonex-test-core fonex-test-postgres fonex-test-redis >/dev/null 2>&1 || true
  docker network rm fonex-omni-test >/dev/null 2>&1 || true
}

# Without its own database or data folder Keycloak keeps every account inside its container, and compose makes
# that container anew when it may touch it: all accounts would be gone.
keep_accounts() { # keep_accounts <compose arguments>
  local kc="$PROJECT-keycloak-1" words=" $* " names word
  # An option in the first place (--profile x up) would hide the command.
  case "${1:-}" in up | create | run | down | rm | scale | watch | -*) ;; *) return 0 ;; esac
  [ "${KEYCLOAK_RECREATE:-0}" != 1 ] && accounts_in_container "$kc" || return 0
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
  die "this could delete every sign-in account. Begin with the command, add --no-deps and end with the names of the services (deploy/README.md, 'Keycloak keeps its accounts')"
}

lock() { # one heavy job at a time: deployments and test runs share it
  exec 9>"$HOME_DIR/.lock"
  flock "$@" 9 || { log "another deployment or test run is active"; exit 0; }
}

case "${1:-}" in
  run) lock -n; run ;;
  deploy)
    lock -w 1800
    recover
    fetch_repo
    sha=$(git --git-dir="$REPO" rev-parse "${2:?commit}^{commit}")
    is_green "$sha" "$(green_shas)" || die "CI is not green for $sha"
    rm -f "$STATE/failed/$sha"
    deploy "$sha"
    ;;
  rollback) lock -w 1800; recover; manual_rollback ;;
  status)
    echo "running:  $(current)"
    echo "previous: $(previous)"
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
  *) sed -n '2,9p' "$0"; exit 1 ;;
esac
