#!/usr/bin/env bash
# Encrypted backup of the whole installation. See deploy/README.md.
#   backup.sh run                       make one backup, copy it, delete old ones (the timer runs this)
#   backup.sh first                     the same, once, when a password was chosen and no backup opens with one yet
#                                       (fonex-owner.timer runs this: nobody waits for the night)
#   backup.sh verify [file]             restore the newest backup into scratch databases and compare row counts
#   backup.sh list
#   backup.sh unpack <file> <folder>    decrypt and unpack only (for a new server)
#   backup.sh restore <file|latest> [--overwrite]
#                                       refuses a system that already has data unless --overwrite
# A backup opens with the key file of this server, or with the backup password that the owner chose in the product: it is
# asked for when the key file is not there or is another one (from the terminal, or the first line of stdin).
set -Eeuo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config
# shellcheck source=deploy/lib-owner.sh
. "$(dirname "$0")/lib-owner.sh"

BACKUP_DIR="${BACKUP_DIR:-$HOME_DIR/backups/daily}"
BACKUP_KEY_FILE="${BACKUP_KEY_FILE:-$HOME/.fonex-omni-backup.key}"
BACKUP_COPY_TO="${BACKUP_COPY_TO:-}"
BACKUP_EXTRA_PATHS="${BACKUP_EXTRA_PATHS:-}"
KEEP_DAILY="${KEEP_DAILY:-14}"
KEEP_WEEKLY="${KEEP_WEEKLY:-8}"
CORE_CONTAINER="${CORE_CONTAINER-$PROJECT-omni-core-1}"
KEYCLOAK_CONTAINER="${KEYCLOAK_CONTAINER-$PROJECT-keycloak-1}"
STORAGE_DIR="${STORAGE_DIR:-}" # set only where uploaded files are a plain folder named "storage"
WORK=""
UNFINISHED="" # the status file of a job that has not ended yet
FILE_KEY=""   # the key of one backup, while it is opened
on_exit() {
  local rc=$?
  [ $rc = 0 ] || [ -z "$UNFINISHED" ] || status "$UNFINISHED" FAILED "stopped with an error (journalctl -u fonex-backup)"
  rm -rf "${WORK:-}"
  [ -z "$FILE_KEY" ] || rm -f -- "${FILE_KEY:?}"
}
trap on_exit EXIT
umask 077

# One row per table with its exact number of rows, as one statement.
COUNTS_SQL="SELECT format('%I.%I', schemaname, tablename),
  (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text
  FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"

need_key() {
  [ -s "$BACKUP_KEY_FILE" ] || die "no key at $BACKUP_KEY_FILE (create it once: openssl rand -base64 48 > $BACKUP_KEY_FILE)"
  local dir
  for dir in "$BACKUP_DIR" "$BACKUP_COPY_TO"; do
    [ -z "$dir" ] || [[ "$(readlink -f "$BACKUP_KEY_FILE")" != "$(readlink -f "$dir" 2>/dev/null || echo "$dir")"/* ]] ||
      die "the key must not be stored beside the backups ($dir)"
  done
}
crypt() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass "file:$BACKUP_KEY_FILE" "$@"; }
box() { python3 -I "$(dirname "$0")/backup-box.py" "$@"; }
has_head() { [ "$(head -c 14 "$1" | tr -d '\0')" = "fonex-backup 2" ]; } # it also opens with a backup password
# With a backup password nobody has to make the key file.
make_key() {
  [ ! -e "$BACKUP_KEY_FILE" ] && [ -n "$(opened recovery)" ] || return 0
  openssl rand -base64 48 >"$BACKUP_KEY_FILE.new" && mv -n "$BACKUP_KEY_FILE.new" "$BACKUP_KEY_FILE" &&
    log "a new key file was made at $BACKUP_KEY_FILE. Backups made before it open with their backup password only"
}
encrypt() { # encrypt <file>: stdin into it
  local owner
  owner=$(opened recovery)
  if [ -z "$owner" ]; then crypt -salt >"$1"; return; fi
  if box start "$WORK" "$BACKUP_KEY_FILE" <<<"$owner"; then
    { head -c 4096 /dev/zero && BACKUP_KEY_FILE="$WORK/file.key" crypt -salt; } >"$1" && box finish "$1" "$WORK"
  else
    crypt -salt >"$1" && : >"$WORK/no-password" # a backup without it is better than none
  fi
}
databases() {
  sql postgres -c "SELECT datname FROM pg_database
    WHERE datallowconn AND NOT datistemplate AND datname <> 'postgres' AND datname NOT LIKE 'fonex\_verify\_%' ORDER BY 1"
}
backups() { find "$BACKUP_DIR" -maxdepth 1 -name 'fonex-*.tar.enc' 2>/dev/null | sort -r; }
newest() { backups | sed -n 1p; }

# The dump and the row counts see the same snapshot, so verify can compare them exactly.
dump_with_counts() { # dump_with_counts <database> <dump file> <counts file>
  local snap line rc=0 pid in out
  coproc SNAPSHOT { sql "$1"; }
  pid=$SNAPSHOT_PID
  exec {in}>&"${SNAPSHOT[1]}" {out}<&"${SNAPSHOT[0]}"
  printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ;' 'SELECT pg_export_snapshot();' >&"$in"
  IFS= read -r -u "$out" snap || return 1
  dump_db "$1" "$2" --snapshot="${snap%$'\r'}" || rc=1
  printf '%s\n' "$COUNTS_SQL;" "\\echo --end" 'COMMIT;' >&"$in"
  : >"$3"
  while IFS= read -r -u "$out" line; do
    line=${line%$'\r'}
    [ "$line" != --end ] || break
    printf '%s\n' "$line" >>"$3"
  done
  exec {in}>&-
  # shellcheck disable=SC1083 # bash closes the descriptor held in an array element this way
  { exec {SNAPSHOT[1]}>&-; } 2>/dev/null || true
  wait "$pid" || rc=1
  exec {out}<&-
  return $rc
}

has_container() { [ -n "$1" ] && command -v docker >/dev/null && docker inspect "$1" >/dev/null 2>&1; }

collect() { # collect <staging folder>
  local set=$1 db parts path
  mkdir -p "$set/db"
  pg pg_dumpall -U "$(db_admin)" --globals-only </dev/null >"$set/globals.sql"
  for db in $(databases); do dump_with_counts "$db" "$set/db/$db.dump" "$set/db/$db.counts"; done
  [ -f "$set/db/$(db_name).dump" ] || die "the application database was not dumped"

  # Uploaded files. They are written once and never changed, so a copy of a running system is whole.
  if [ -n "$STORAGE_DIR" ]; then
    tar -C "$(dirname "$STORAGE_DIR")" -cf "$set/storage.tar" "$(basename "$STORAGE_DIR")"
  else
    docker cp "$CORE_CONTAINER:/app/storage" - >"$set/storage.tar"
  fi
  if has_container "$KEYCLOAK_CONTAINER"; then
    docker cp "$KEYCLOAK_CONTAINER:/opt/keycloak/data" - >"$set/keycloak-data.tar"
  fi

  # Settings and keys.
  tar -C "$SITE_DIR" -cf "$set/site.tar" .
  parts=()
  for path in deploy.conf keys state assets; do [ ! -e "$HOME_DIR/$path" ] || parts+=("$path"); done
  tar -C "$HOME_DIR" -cf "$set/deploy-home.tar" "${parts[@]}"
  if [ -n "$BACKUP_EXTRA_PATHS" ]; then
    # shellcheck disable=SC2086
    tar -cf "$set/extra.tar" $BACKUP_EXTRA_PATHS
  fi
  (cd "$set" && find . -type f ! -name SHA256SUMS -print0 | xargs -0 sha256sum >SHA256SUMS)
}

prune() { # keep the newest of each of the last KEEP_DAILY days and KEEP_WEEKLY weeks
  local file day week days=" " weeks=" " nd=0 nw=0 keep
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    day=$(basename "$file" | sed -n 's/^fonex-\([0-9]\{8\}\)-.*/\1/p')
    [ -n "$day" ] || continue
    week=$(date -d "$day" +%G-%V)
    keep=0
    if [[ "$days" != *" $day "* ]] && [ $nd -lt "$KEEP_DAILY" ]; then
      days="$days$day "
      nd=$((nd + 1))
      keep=1
    fi
    if [[ "$weeks" != *" $week "* ]] && [ $nw -lt "$KEEP_WEEKLY" ]; then
      weeks="$weeks$week "
      nw=$((nw + 1))
      keep=1
    fi
    [ $keep = 1 ] || rm -f "$file" "$file.sha256"
  done <<<"$(backups)"
}

copy_away() { # copy_away <file>: to BACKUP_COPY_TO, else to the place the owner chose in the product
  local name
  if [ -z "$BACKUP_COPY_TO" ]; then
    owner_place >/dev/null || return 0
    name=$(basename "$1")
    place_put "$1" "$name" && place_put "$1.sha256" "$name.sha256" || return 1
    [ "$(owner_place)" != folder ] || BACKUP_DIR="$DIR" prune
    return 0
  fi
  if [[ "$BACKUP_COPY_TO" == *:* ]]; then
    rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=20" "$1" "$1.sha256" "$BACKUP_COPY_TO/"
  else
    # A folder that is not mounted is usually missing: it is not created here.
    [ -d "$BACKUP_COPY_TO" ] || { log "ERROR: $BACKUP_COPY_TO is not there (not mounted?)"; return 1; }
    cp "$1" "$1.sha256" "$BACKUP_COPY_TO/"
    BACKUP_DIR="$BACKUP_COPY_TO" prune
  fi
}

status() { echo "$2 $(date +%s) ${3:-}" >"$STATE/$1"; } # read by alert.sh

# --- room: a full disk stops PostgreSQL, and with it the product ------------------
number() { [[ "$2" =~ ^[0-9]+$ ]] || die "the size of $1 cannot be read"; } # number <of what> <text>
databases_mb() {
  local mb
  mb=$(sql postgres -c "SELECT ceil(sum(pg_database_size(oid)) / 1048576) FROM pg_database WHERE datallowconn") || mb=""
  number "the databases" "$mb"
  echo "$mb"
}
files_mb() {
  local mb
  if [ -n "$STORAGE_DIR" ]; then
    mb=$(du -sm "$STORAGE_DIR") || mb=""
  else # also when that container is stopped
    mb=$(docker run --rm --network none --volumes-from "$CORE_CONTAINER" --entrypoint du \
      "$(docker inspect -f '{{.Config.Image}}' "$CORE_CONTAINER")" -sm /app/storage) || mb=""
  fi
  number "the uploaded files" "${mb%%[!0-9]*}"
  echo "${mb%%[!0-9]*}"
}
set_mb() { # what one unpacked backup takes: a little more than the last one; for the first one, as much as the data
  local last data files
  last=$(newest)
  if [ -n "$last" ]; then
    echo $(($(du -m "$last" | cut -f1) * 11 / 10 + 1))
  else
    data=$(databases_mb) && files=$(files_mb) || return 1
    echo $((data + files))
  fi
}
room_for() { # room_for <status file> <folder> <MB in the folder> <MB in the database>
  local files=$3 data=$4 keep=$((${BACKUP_KEEP_FREE_GB:-5} * 1024)) here there place
  place=$(sql postgres -c "SHOW data_directory")
  here=$(df -Pm "$2" | awk 'NR==2 {print $2, $4}')
  there=$(pg df -Pm "$place" </dev/null | awk 'NR==2 {print $2, $4}')
  [[ "$here $there" =~ ^[0-9]+\ [0-9]+\ [0-9]+\ [0-9]+$ ]] ||
    { status "$1" FAILED "the free room on the disk cannot be read"; die "nothing was written"; }
  # A disk has another name inside a container. Of the same size: taken for the same disk, so it must hold both.
  if [ "${here% *}" = "${there% *}" ]; then files=$((files + data)) data=$files; fi
  if [ "${here#* }" -lt $((files + keep)) ] || [ "${there#* }" -lt $((data + keep)) ]; then
    status "$1" FAILED "not enough room: $files MB needed and $keep MB must stay free, ${here#* } MB are (database disk: ${there#* } MB)"
    die "not enough room on the disk. Nothing was written. Fewer copies here: KEEP_DAILY, KEEP_WEEKLY, or another disk: BACKUP_DIR"
  fi
}

run() {
  load_choices
  make_key
  need_key
  mkdir -p "$BACKUP_DIR"
  local out mb no_password=""
  mb=$(set_mb) || { status backup-status FAILED "the size of the data cannot be read"; die "no backup was made"; }
  room_for backup-status "$BACKUP_DIR" $((mb * 2)) 0 # the parts, and the encrypted file made of them
  out="$BACKUP_DIR/fonex-$(date +%Y%m%d-%H%M%S).tar.enc"
  WORK=$(mktemp -d "$BACKUP_DIR/.work.XXXXXX")
  status backup-status FAILED "started and not finished"
  UNFINISHED=backup-status
  [ "$CHOICES" = "{}" ] || tell_card || true # the card shows that it runs
  ! recovery_unreadable || : >"$WORK/no-password"
  collect "$WORK/set"
  tar -C "$WORK/set" -cf - . | encrypt "$out.part"
  mv "$out.part" "$out"
  (cd "$BACKUP_DIR" && sha256sum "$(basename "$out")" >"$out.sha256")
  [ ! -e "$WORK/no-password" ] || no_password=1
  rm -rf "$WORK"
  log "backup made: $out ($(du -h "$out" | cut -f1))"
  UNFINISHED=""
  if ! copy_away "$out"; then
    if [ -n "$BACKUP_COPY_TO" ]; then status backup-status FAILED "the copy to $BACKUP_COPY_TO failed"
    else status backup-status FAILED "the copy failed: $PLACE_CODE $PLACE_TEXT"; fi
    die "the backup is on this server, but the copy failed${PLACE_CODE:+: $PLACE_CODE $PLACE_TEXT}"
  fi
  if [ -n "$no_password" ]; then
    status backup-status FAILED "the backup was made, but it does not open with the backup password"
    die "the backup is there and opens with the key file, but not with the backup password (is python3 installed?)"
  fi
  status backup-status OK "$out"
  prune
}

first() {
  local file salt
  load_choices
  salt=$(opened recovery | jq -r '.salt // empty') || salt=""
  file=$(newest)
  [ -n "$salt" ] || return 0
  [ -z "$file" ] || ! has_head "$file" || return 0
  # Tried once for each password: when it fails, the alert tells it and the night tries again.
  [ "$salt" != "$(cat "$STATE/first-backup" 2>/dev/null)" ] || return 0
  lock -n || return 0 # a deployment or a backup runs: the timer looks again
  [ ! -e "$STATE/in-progress" ] || return 0 # a deployment was cut off: the site is repaired first
  file=$(newest)
  [ -z "$file" ] || ! has_head "$file" || return 0
  put first-backup "$salt"
  run
}

unpack() { # unpack <file> <empty folder>
  local from=1
  [ -f "$1" ] || die "no such backup: $1"
  has_head "$1" || need_key
  if [ -f "$1.sha256" ]; then
    (cd "$(dirname "$1")" && sha256sum -c --quiet "$(basename "$1").sha256") || die "the file is damaged: $1"
  fi
  if has_head "$1"; then
    FILE_KEY=$(mktemp)
    { [ -s "$BACKUP_KEY_FILE" ] && box key "$1" "$BACKUP_KEY_FILE" "$FILE_KEY" 2>/dev/null; } || box password "$1" "$FILE_KEY" ||
      die "cannot open $1"
    from=4097
  fi
  mkdir -p "$2"
  tail -c "+$from" "$1" | BACKUP_KEY_FILE="${FILE_KEY:-$BACKUP_KEY_FILE}" crypt -d | tar -C "$2" -xf - || die "cannot decrypt $1: wrong key, or a damaged file"
  (cd "$2" && sha256sum -c --quiet SHA256SUMS) || die "a part of the backup is damaged"
}

open_set() { # open_set <file|latest>: unpacked into $WORK/set
  local file=$1
  if [ "$file" = latest ]; then file=$(newest); fi
  [ -n "$file" ] || die "no backup found in $BACKUP_DIR"
  WORK=$(mktemp -d "${TMPDIR:-$HOME_DIR}/.restore.XXXXXX")
  unpack "$file" "$WORK/set"
  OPENED=$file
}

verify() {
  local mb data left
  mb=$(set_mb) && data=$(databases_mb) || { status verify-status FAILED "the size of the data cannot be read"; die "nothing was tested"; }
  # A test that was killed leaves its copy of a database.
  for left in $(sql postgres -c "SELECT datname FROM pg_database WHERE datname LIKE 'fonex\_verify\_%'"); do
    pg dropdb -U "$(db_admin)" --force --if-exists "$left" </dev/null
  done
  room_for verify-status "${TMPDIR:-$HOME_DIR}" "$mb" "$data"
  status verify-status FAILED "started and not finished"
  UNFINISHED=verify-status
  open_set "${1:-latest}"
  local dump db scratch bad=0
  for dump in "$WORK"/set/db/*.dump; do
    db=$(basename "$dump" .dump)
    scratch="fonex_verify_$db"
    pg dropdb -U "$(db_admin)" --force --if-exists "$scratch" </dev/null
    pg createdb -U "$(db_admin)" "$scratch" </dev/null
    if ! pg pg_restore -U "$(db_admin)" -d "$scratch" --no-owner --no-privileges --exit-on-error <"$dump"; then
      log "verify: $db does not restore"
      bad=1
    elif ! diff <(sql "$scratch" -c "$COUNTS_SQL" </dev/null | tr -d '\r') "$WORK/set/db/$db.counts" >"$WORK/diff"; then
      log "verify: row counts of $db differ (< restored, > at backup time)"
      cat "$WORK/diff"
      bad=1
    else
      log "verify: $db restores, $(wc -l <"$WORK/set/db/$db.counts") tables with the same row counts"
    fi
    pg dropdb -U "$(db_admin)" --force --if-exists "$scratch" </dev/null
  done
  tar -tf "$WORK/set/storage.tar" >/dev/null || { log "verify: the uploaded files cannot be read"; bad=1; }
  UNFINISHED=""
  if [ $bad != 0 ]; then
    status verify-status FAILED "$OPENED"
    die "verify FAILED for $OPENED"
  fi
  status verify-status OK "$OPENED"
  status verified-status OK "$OPENED" # stays when a later test fails: the card shows when it last worked
  log "verify OK: $OPENED"
}

non_empty() { # what a restore would overwrite
  local db
  for db in "$WORK"/set/db/*.dump; do
    db=$(basename "$db" .dump)
    [ "$(sql postgres -c "SELECT 1 FROM pg_database WHERE datname = '$db'" </dev/null)" = 1 ] || continue
    [ "$(sql "$db" -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')" </dev/null)" = 0 ] ||
      echo "database $db"
  done
  if [ -n "$STORAGE_DIR" ]; then
    [ -z "$(find "$STORAGE_DIR" -type f 2>/dev/null | head -1)" ] || echo "uploaded files"
  elif has_container "$CORE_CONTAINER"; then
    [ "$(docker cp "$CORE_CONTAINER:/app/storage" - 2>/dev/null | tar -tf - | grep -c '[^/]$')" = 0 ] || echo "uploaded files"
  fi
}

# A backup from before Keycloak moved to PostgreSQL has the accounts only in Keycloak's own file, which it reads no more.
accounts_left_out() {
  has_container "$KEYCLOAK_CONTAINER" && ! accounts_in_container "$KEYCLOAK_CONTAINER" || return 1
  local name
  name=$(env_value KEYCLOAK_DB_NAME)
  [ ! -f "$WORK/set/db/${name:-$(db_name)}.dump" ] || [ -z "$name" ] || return 1
  [ -f "$WORK/set/keycloak-data.tar" ] && [ "$(tar -tf "$WORK/set/keycloak-data.tar" | grep -c 'h2/keycloakdb')" != 0 ]
}

# The backup holds the switch, the times and the numbers of its own day: a shorter time that was taken back since would
# delete messages again. The owner turns it on after a new count. A backup from before this feature has no such tables.
stop_message_cleanup() {
  sql "$(db_name)" -c "DO \$\$ BEGIN
    IF to_regclass('omni.message_retentions') IS NOT NULL THEN
      UPDATE omni.installation SET message_cleanup_on_at = NULL;
      UPDATE omni.message_retentions SET found = NULL, found_at = NULL, walked_night = NULL, failed_night = NULL;
    END IF;
  END \$\$"
}

restore() { # restore <file|latest> [--overwrite]
  open_set "$1"
  local found stopped="" dump db theirs ours
  # Servers made with install.sh know their version: an older product cannot read newer tables.
  theirs=$(tar -xOf "$WORK/set/deploy-home.tar" state/version 2>/dev/null) || theirs=""
  ours=$(cat "$STATE/version" 2>/dev/null) || ours=""
  [ -z "$theirs" ] || [ -z "$ours" ] || [ "$(printf '%s\n%s\n' "$theirs" "$ours" | sort -V | tail -1)" = "$ours" ] ||
    die "the backup is of version $theirs, newer than this one ($ours). Nothing was changed: update first"
  found=$(non_empty)
  if [ -n "$found" ] && [ "${2:-}" != --overwrite ]; then
    die "this system already has data (${found//$'\n'/, }). Nothing was changed. To replace it, add --overwrite"
  fi
  if [ -z "$STORAGE_DIR" ]; then
    has_container "$CORE_CONTAINER" || die "create the containers first (see README): $CORE_CONTAINER does not exist"
    # Everything that writes is stopped; Postgres, Redis and nginx stay.
    stopped=$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Names}}' |
      grep -vE -- '-(postgres|redis|nginx)-[0-9]+$' || true)
    # shellcheck disable=SC2086
    [ -z "$stopped" ] || docker stop $stopped >/dev/null
  fi
  log "restoring $OPENED"
  # Logins first: the dumps give their tables to them. "already exists" for a login is expected.
  pg psql -qX -U "$(db_admin)" -d postgres <"$WORK/set/globals.sql" >/dev/null 2>&1 || true
  for dump in "$WORK"/set/db/*.dump; do
    db=$(basename "$dump" .dump)
    replace_db "$db" "$dump" || die "restore of $db failed; the services stay stopped"
    log "restored database $db"
  done
  stop_message_cleanup || die "the clean-up of old messages could not be turned off; the services stay stopped"
  if [ -n "$STORAGE_DIR" ]; then
    tar -C "$(dirname "$STORAGE_DIR")" -xf "$WORK/set/storage.tar"
  else
    docker cp - "$CORE_CONTAINER:/app" <"$WORK/set/storage.tar"
    if [ -f "$WORK/set/keycloak-data.tar" ] && has_container "$KEYCLOAK_CONTAINER"; then
      # The realm file in data/import is mounted from this server: Docker cannot write over it, and the restore stopped there.
      if [ "$(tar -tf "$WORK/set/keycloak-data.tar" | grep -c '^data/import')" != 0 ]; then
        tar --delete -f - data/import <"$WORK/set/keycloak-data.tar"
      else
        cat "$WORK/set/keycloak-data.tar"
      fi | docker cp - "$KEYCLOAK_CONTAINER:/opt/keycloak"
    fi
  fi
  # shellcheck disable=SC2086
  [ -z "$stopped" ] || [ -n "${KEEP_STOPPED:-}" ] || docker start $stopped >/dev/null
  if [ -z "$STORAGE_DIR" ] && accounts_left_out; then
    log "people erased since this backup are back: run 'rake omni:privacy:repeat_erases' now (deploy/README.md)"
    log "restored, but WITHOUT the sign-in accounts: this backup is older than Keycloak's move to PostgreSQL. Keycloak still has the accounts of today; those of the backup are in its keycloak-data.tar ('backup.sh unpack')"
    exit 44 # new-server.sh goes on with a warning: the databases and the files are back
  fi
  log "restore done. Settings were not replaced: compare them with 'backup.sh unpack'"
  log "people erased since this backup are back: run 'rake omni:privacy:repeat_erases' now (deploy/README.md)"
}

lock() { # never during a deployment. lock [-n]: -n does not wait, and fails
  command -v flock >/dev/null || return 0
  exec 9>"$HOME_DIR/.lock"
  if [ "${1:-}" = -n ]; then flock -n 9 || return 1; fi
  flock -w 3600 9 || die "a deployment or another backup is running"
  # After a power cut: the whole database and the keys, not encrypted. Nobody else works here while the lock is held.
  rm -rf "$BACKUP_DIR"/.work.?????? "${TMPDIR:-$HOME_DIR}"/.restore.??????
  rm -f "$BACKUP_DIR"/fonex-*.part
}

case "${1:-}" in
  run) lock; run ;;
  first) first ;;
  verify) lock; verify "${2:-}" ;;
  list) backups ;;
  prune) prune ;;
  unpack) unpack "${2:?file}" "${3:?folder}" ;;
  restore) lock; restore "${2:?file or latest}" "${3:-}" ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
