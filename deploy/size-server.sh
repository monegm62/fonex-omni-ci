#!/usr/bin/env bash
# Fits the running product to the cores and the memory of this server. Run it again after you add some.
#   size-server.sh          shows the numbers, changes nothing
#   size-server.sh apply    writes them and restarts the database and the apps (one to two minutes without the site)
#   size-server.sh undo     the settings of before the last apply
set -euo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

cores=${CORES:-$(nproc)}
ram=${RAM_MB:-$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)}
atleast() { echo $(($2 > $1 ? $2 : $1)); }
atmost() { echo $(($2 < $1 ? $2 : $1)); }

compose() { "$HOME_DIR/fonex-deploy.sh" compose "$@"; }
apps() { compose config --services | grep -vxE 'postgres|redis|keycloak|nginx' | tr '\n' ' '; }
CONF=/var/lib/postgresql/data/postgresql.auto.conf # where ALTER SYSTEM writes

database_ready() {
  for _ in $(seq 1 60); do
    pg pg_isready -q -U "$(db_admin)" </dev/null && return 0
    sleep 1
  done
  return 1
}
start_database() {
  compose up -d --no-deps postgres # also takes a changed compose file; the data is in its volume
  compose restart postgres
  database_ready
}
start_apps() {
  # install.sh does this before Keycloak and the apps exist, and starts them itself.
  [ -z "${ONLY_DATABASE:-}" ] || return 0
  compose restart keycloak # its connections to PostgreSQL are dead now
  # shellcheck disable=SC2046 # a list of service names
  compose up -d --no-build --no-deps $(apps)
  log "started again"
}
stop_apps() {
  log "stopping the apps"
  # shellcheck disable=SC2046
  compose stop $(apps)
}
old_settings() { # works also when the database does not start
  cp -p "$SITE_DIR/.env.before-size" "$SITE_DIR/.env"
  compose stop postgres
  compose run --rm --no-deps -T --entrypoint cp postgres -p "$CONF.before-size" "$CONF" </dev/null
  start_database || die "the database does not start, see: docker logs $PG_CONTAINER"
}

if [ "${1:-}" = apply ]; then
  # First with the compose file as it is now: one of the numbers depends on the container's shared memory.
  stop_apps
  compose up -d --no-deps postgres
  database_ready || die "the database does not start, see: docker logs $PG_CONTAINER"
fi

# --- the numbers, measured on 2026-12-25 ------------------------------------------
# A Ruby process works on one core and grows to about 650 MB. Three of them keep one core of the database busy.
# The other services need about 5 GB together, and a tenth of the memory stays free.
cache=$(atmost 65536 $((ram / 4))) # MB, the database's own cache
ruby=$(atleast 5 "$(atmost $((cores * 65 / 100)) $(((ram * 9 / 10 - cache - 5000) / 650)))")
# Measured on 2026-12-26: one web process answers about 6 calls a second and then its core is full. With a fifth of the
# processes the pages of 100 agents waited, so the web gets two fifths, up to 16: a large server needs the rest for messages.
web=$(atleast 2 "$(atleast $((ruby / 5)) "$(atmost 16 $((ruby * 2 / 5)))")")
ai=$(atleast 1 $((ruby / 8)))         # 15 conversations at a time each; they mostly wait
background=$(atleast 1 $((ruby / 7))) # two from 22 cores on: one long job must not hold up the sweeps
messages=$((ruby - web - ai - background))
flows=$(atleast 2 "$(atmost 4 $((cores / 8)))") # two hold bursts of 200 messages a second, a third halves the wait

# 60 for the Python and Node services and the sign-in, 30 for the administrator, backups and migrations.
connections=$(((messages * 10 + web * 5 + ai * 15 + background * 17 + (flows - 1) * 10 + 60 + 30 + 49) / 50 * 50))
sort=$(atleast 4 "$(atmost 64 $((ram / 4 / connections)))")
parallel=2
free=99 shm=1024
if [ "${1:-}" != undo ] && [ -z "${RAM_MB:-}" ]; then
  free=$(pg df -Pk /var/lib/postgresql/data </dev/null | awk 'NR==2 {print int($4 / 1048576)}')
  shm=$(pg df -Pm /dev/shm </dev/null | awk 'NR==2 {print $2}')
fi
# Queries that share work between processes need this shared memory; Docker gives 64 MB unless told otherwise.
[ "$shm" -ge 256 ] || parallel=0
log_room=$([ "$free" -ge 40 ] && echo 8GB || echo 2GB)

workers="OMNI_WEB_WORKERS=$web
OMNI_MESSAGE_WORKERS=$messages
OMNI_AI_JOB_WORKERS=$ai
OMNI_BACKGROUND_WORKERS=$background
OMNI_FLOWS_PROCESSES=$flows
OMNI_FLOWS_MEM_LIMIT=$((flows * 512 + 512))m
OMNI_CODE_MEM_LIMIT=$((flows * 512 + 256))m"
database="shared_buffers=${cache}MB
effective_cache_size=$((ram * 6 / 10))MB
work_mem=${sort}MB
maintenance_work_mem=$(atmost 2048 $((ram / 16)))MB
max_connections=$connections
max_wal_size=$log_room
wal_compression=on
random_page_cost=1.1
jit=off
max_worker_processes=$(atleast 8 "$cores")
max_parallel_workers=$(atleast 2 $((cores / 2)))
max_parallel_workers_per_gather=$parallel
autovacuum_max_workers=$(atmost 6 $((3 + cores / 16)))
autovacuum_vacuum_cost_limit=2000
idle_in_transaction_session_timeout=10min
log_min_duration_statement=2s
log_parameter_max_length=0"

case "${1:-show}" in
  show)
    echo "This server: $cores cores, $((ram / 1024)) GB of memory, $free GB free for the database"
    echo "$workers"
    echo "$database"
    echo "Nothing was changed. To use these numbers: size-server.sh apply"
    ;;
  apply)
    cp -p "$SITE_DIR/.env" "$SITE_DIR/.env.before-size"
    pg cp -p "$CONF" "$CONF.before-size" </dev/null
    while IFS='=' read -r name value; do
      sed -i "/^$name=/d" "$SITE_DIR/.env"
      echo "$name=$value" >>"$SITE_DIR/.env"
    done <<<"$workers"
    # One statement at a time: ALTER SYSTEM refuses to run inside a transaction.
    while IFS='=' read -r name value; do echo "ALTER SYSTEM SET $name = '$value';"; done <<<"$database" | sql postgres
    start_database || { log "the database did not start with these numbers, going back"; old_settings; }
    start_apps
    ;;
  undo)
    [ -f "$SITE_DIR/.env.before-size" ] || die "nothing to undo"
    stop_apps
    old_settings
    start_apps
    ;;
  *) die "use: size-server.sh [show|apply|undo]" ;;
esac
