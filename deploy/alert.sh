#!/usr/bin/env bash
# Checks the server every few minutes (fonex-alert.timer). One message when a problem starts and one
# when it ends. Settings in deploy.conf: ALERT_WEBHOOK_URL, ALERT_EMAIL, ALERT_SMTP_URL, ALERT_SMTP_FROM,
# ALERT_SMTP_NETRC, ALERT_NAME. Without ALERT_EMAIL the addresses of the owner's card in the product count, with the mail
# server of the installation. With no webhook and no address nothing is sent.
set -uo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config
# shellcheck source=deploy/lib-owner.sh
. "$(dirname "$0")/lib-owner.sh"

ALERT_NAME="${ALERT_NAME:-Fonex Omni}"
DISK_LIMIT="${ALERT_DISK_PERCENT:-85}"
MEMORY_MIN="${ALERT_MEMORY_MIN_PERCENT:-10}"
BACKUP_HOURS="${ALERT_BACKUP_HOURS:-26}"
CERT_DAYS="${ALERT_CERT_DAYS:-14}"
STUCK_MIN="${ALERT_QUEUE_STUCK_MIN:-15}"
MESSAGES_MAX="${ALERT_MESSAGES_MILLION:-500}"
MESSAGES_GB="${ALERT_MESSAGES_GB:-500}"
WAIT_MIN="${ALERT_QUEUE_WAIT_MIN:-60}"
MEMINFO="${MEMINFO:-/proc/meminfo}"
BACKUP_DIR="${BACKUP_DIR:-$HOME_DIR/backups/daily}"
ALERTS="$STATE/alerts"
QUEUES="$STATE/queues"
mkdir -p "$ALERTS" "$QUEUES"
PROBLEMS=""
SKIPPED=""
problem() { PROBLEMS="$PROBLEMS$1"$'\t'"$2"$'\n'; } # problem <check> <what is wrong>

# A deployment stops the apps on purpose: then keep what was known before it. Not for ever, and not when it asks for help.
deploying() {
  [ ! -e "$STATE/needs-help" ] && [ -n "$(find "$STATE/in-progress" -mmin "-${ALERT_DEPLOY_MIN:-60}" 2>/dev/null)" ]
}

check_updates() {
  local head file
  [ ! -s "$STATE/needs-help" ] || problem update-help "an update needs a person: $(head -1 "$STATE/needs-help")"
  [ ! -e "$STATE/in-progress" ] || deploying || problem update-long "an update has not ended for ${ALERT_DEPLOY_MIN:-60} minutes"
  head=$(git --git-dir="$HOME_DIR/repo.git" rev-parse "refs/heads/${BRANCH:-}" 2>/dev/null)
  file="$STATE/failed/${head:-none}"
  if [ -e "$file" ] && ! grep -q 'rolled back by hand' "$file"; then
    problem update-failed "the newest version ${head:0:8} could not be installed: $(head -1 "$file")"
  fi
  ! grep -q 'has no room' "$STATE/waiting" 2>/dev/null || problem update-room "an update waits: $(cut -c1-8,41- "$STATE/waiting")"
  file=$(cd "$HOME_DIR/backups" 2>/dev/null && ls -- *-written-since.dump 2>/dev/null; cat "$STATE/kept-databases" 2>/dev/null)
  [ -z "$file" ] || problem update-kept "what was written during a failed update or before a rollback is only in: ${file//$'\n'/ }"
}

check_containers() {
  if deploying; then SKIPPED="$SKIPPED container:"; return; fi
  local list name state text oneoff
  list=$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
    --format '{{.Names}}|{{.State}}|{{.Status}}|{{.Label "com.docker.compose.oneoff"}}' 2>/dev/null)
  if [ -z "$list" ]; then problem container:all "no container of the system is found (is Docker running?)"; return; fi
  while IFS='|' read -r name state text oneoff; do
    [ "$oneoff" != True ] || continue
    if [ "$state" != running ]; then
      problem "container:$name" "$name is $state"
    elif [[ "$text" == *"(unhealthy)"* ]]; then
      problem "container:$name" "$name is unhealthy"
    fi
  done <<<"$list"
}

# As a visitor would, through nginx. One silent moment is no news: two looks in a row.
check_site() {
  if deploying; then SKIPPED="$SKIPPED site"; return; fi
  local now before
  now=$(silent_paths)
  before=$(cat "$STATE/site-silent" 2>/dev/null)
  echo "$now" >"$STATE/site-silent"
  [ -n "$now" ] || return
  if [ -n "$before" ]; then problem site "the site does not answer: ${now//$'\n'/ }"; else SKIPPED="$SKIPPED site"; fi
}

disk() { # disk <check> <name>: reads df
  local used
  used=$(awk 'NR==2 {print $5}' | tr -dc 0-9)
  if [ -z "$used" ]; then problem "$1" "it cannot be read how full $2 is"; return; fi
  [ "$used" -lt "$DISK_LIMIT" ] || problem "$1" "$2 is ${used}% full"
}
check_disk() {
  disk disk "the disk" < <(df -P "${ALERT_DISK_PATH:-$HOME_DIR}")
  # Docker's data may be on another disk: asked where PostgreSQL writes.
  disk disk:database "the disk of the database" < <(pg df -P /var/lib/postgresql/data </dev/null 2>/dev/null)
}

check_memory() {
  local free
  free=$(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {if (t) printf "%d", a * 100 / t}' "$MEMINFO")
  [ "${free:-100}" -ge "$MEMORY_MIN" ] || problem memory "only ${free}% of the memory is free"
}

check_backup() {
  local file age word rest at
  file=$(find "$BACKUP_DIR" -maxdepth 1 -name 'fonex-*.tar.enc' 2>/dev/null | sort -r | sed -n 1p)
  if [ -z "$file" ]; then
    problem backup "there is no backup"
  else
    age=$((($(date +%s) - $(stat -c %Y "$file")) / 3600))
    [ "$age" -lt "$BACKUP_HOURS" ] || problem backup "the newest backup is $age hours old"
  fi
  [ -n "${BACKUP_COPY_TO:-}" ] || owner_place >/dev/null ||
    problem backup-place "every backup is on this server alone (no other place was chosen)"
  for rest in backup-status verify-status; do
    word=$(cut -d' ' -f1 "$STATE/$rest" 2>/dev/null)
    [ "$word" = FAILED ] || continue
    # "started and not finished" is normal while it runs, for as long as systemd lets it.
    at=$(cut -d' ' -f2 "$STATE/$rest")
    ! grep -q 'started and not finished' "$STATE/$rest" || [ $(($(date +%s) - at)) -ge 46800 ] || continue
    problem "$rest" "the last ${rest%-status} FAILED: $(cut -d' ' -f3- "$STATE/$rest")"
  done
}

check_certificate() {
  local host port cert
  case "${PUBLIC_URL:-}" in https://*) ;; *) return ;; esac
  if [ -n "${ALERT_CERT_FILE:-}" ]; then
    cert=$(cat "$ALERT_CERT_FILE" 2>/dev/null)
  else
    host=${PUBLIC_URL#https://}
    host=${host%%/*}
    port=443
    [[ "$host" != *:* ]] || { port=${host##*:}; host=${host%:*}; }
    cert=$(timeout 20 openssl s_client -connect "${CHECK_ADDRESS:-$host}:$port" -servername "$host" </dev/null 2>/dev/null |
      openssl x509 2>/dev/null)
  fi
  if [ -z "$cert" ]; then
    problem certificate "the certificate cannot be read"
  elif ! openssl x509 -checkend $((CERT_DAYS * 86400)) -noout <<<"$cert" >/dev/null; then
    problem certificate "the certificate ends in less than $CERT_DAYS days"
  fi
}

redis() { # redis <database> <command...>
  local db=$1
  shift
  local password
  password=$(env_value REDIS_PASSWORD)
  [ -z "$password" ] || export REDISCLI_AUTH="$password"
  docker exec ${password:+-e REDISCLI_AUTH} "${REDIS_CONTAINER:-$PROJECT-redis-1}" redis-cli -n "$db" "$@" 2>/dev/null
}

# A queue is stuck when the job that is next to run has not changed for a long time.
check_queue() { # check_queue <redis database> <list key> <name> [mark, for a second list of the same queue]
  local oldest mark since now waits file="$QUEUES/$3${4:-}"
  oldest=$(redis "$1" lindex "$2" -1)
  if [ -z "$oldest" ]; then rm -f "$file"; return; fi
  # A long queue may move and still be hours behind. Sidekiq writes the time as seconds, or milliseconds from version 8; omni-ai in the headers.
  waits=$(jq -r '(.enqueued_at // .headers.enqueued_at // empty) | (if . > 1e11 then . / 1000 else . end) | (now - .) / 60 | floor' <<<"$oldest" 2>/dev/null)
  [ "${waits:-0}" -lt "$WAIT_MIN" ] || problem "queue-late:$3${4:-}" "a job in the queue $3 has waited $waits minutes"
  mark=$(sha256sum <<<"$oldest" | cut -c1-32)
  now=$(date +%s)
  read -r since < <(awk -v m="$mark" '$1 == m {print $2}' "$file" 2>/dev/null)
  if [ -z "${since:-}" ]; then
    echo "$mark $now" >"$file"
  elif [ $((now - since)) -ge $((STUCK_MIN * 60)) ]; then
    problem "queue:$3${4:-}" "the queue $3 has not moved for $(((now - since) / 60)) minutes"
  fi
}

check_queues() {
  local q step
  if [ "$(redis 0 ping)" != PONG ]; then
    problem redis "Redis does not answer"
    SKIPPED="$SKIPPED queue"
    return
  fi
  deploying || [ "$(redis 0 scard processes)" != 0 ] || problem queue:worker "no Sidekiq worker is running"
  for q in $(redis 0 smembers queues); do check_queue 0 "queue:$q" "$q"; done
  for q in celery omni_ai_voice; do
    check_queue 1 "$q" "$q"
    # omni-ai keeps the notes that go further back in lists of their own (omni-ai/app/voice/tasks.py).
    for step in 3 6 9; do check_queue 1 "$q"$'\x06\x16'"$step" "$q" "-$step"; done
  done
}

# Vacuum reads every index of the messages: from here on one table is too much (docs/message-retention-design.md).
check_messages() {
  local rows bytes
  read -r rows bytes < <(sql "$(db_name)" -c "SELECT reltuples::bigint, pg_total_relation_size(oid) FROM pg_class
    WHERE oid = to_regclass('public.messages')" 2>/dev/null | tr '|' ' ')
  [[ "${rows:-}" =~ ^-?[0-9]+$ && "${bytes:-}" =~ ^[0-9]+$ ]] || return 0 # check_disk tells that the database is silent
  if [ "$rows" -ge $((MESSAGES_MAX * 1000000)) ] || [ $((bytes / 1073741824)) -ge "$MESSAGES_GB" ]; then
    problem messages "the table of messages has $((rows / 1000000)) million rows and $((bytes / 1073741824)) GB: plan to split it by id"
  fi
}

send() { # send <text>: fails when a configured way could not be used
  local rc=0 mail_rc=0 payload
  if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
    payload=$(jq -cn --arg t "$1" '{text: $t}')
    # The address often holds a token: it goes through stdin, not the command line.
    printf 'url = "%s"\n' "$ALERT_WEBHOOK_URL" |
      curl -fsS -m 30 -o /dev/null -K - -H 'Content-Type: application/json' --data-raw "$payload" || rc=1
  fi
  # A mail server that takes the connection and stays silent costs a minute each time, and this run has four: after the first
  # mail that failed no other is tried, so the webhook still gets every problem.
  if [ -n "${MAIL_FAILED:-}" ]; then return 1; fi
  if [ -n "${ALERT_EMAIL:-}" ]; then
    local mail="To: $ALERT_EMAIL"$'\n'"From: ${ALERT_SMTP_FROM:-$ALERT_EMAIL}"$'\n'"Subject: $1"$'\n\n'"$1"
    if [ -n "${ALERT_SMTP_URL:-}" ]; then
      curl -fsS -m 60 --url "$ALERT_SMTP_URL" --ssl-reqd ${ALERT_SMTP_NETRC:+--netrc-file "$ALERT_SMTP_NETRC"} \
        --mail-from "${ALERT_SMTP_FROM:-$ALERT_EMAIL}" --mail-rcpt "$ALERT_EMAIL" --upload-file - <<<"$mail" || MAIL_FAILED=1 rc=1
    else
      sendmail "$ALERT_EMAIL" <<<"$mail" || MAIL_FAILED=1 rc=1
    fi
  elif [ -n "$(owner_emails)" ]; then
    owner_mail "$1" || MAIL_FAILED=1 mail_rc=1 rc=1
    mail_result $mail_rc >"$STATE/alert-mail.json.new" && mv "$STATE/alert-mail.json.new" "$STATE/alert-mail.json" # for the card
  fi
  return $rc
}

report() {
  local name text mark prefix skip
  { date '+%F %T'; printf '%s' "${PROBLEMS:-ok$'\n'}"; } >"$STATE/alert-status.txt"
  # Nothing is marked as told while there is nowhere to tell it.
  [ -n "${ALERT_WEBHOOK_URL:-}${ALERT_EMAIL:-}$(owner_emails)" ] || return 0
  while IFS=$'\t' read -r name text; do
    [ -n "$name" ] || continue
    mark="$ALERTS/${name//\//_}"
    [ -e "$mark" ] || { send "$ALERT_NAME PROBLEM: $text" && echo "$text" >"$mark"; }
  done <<<"$PROBLEMS"
  for mark in "$ALERTS"/*; do
    [ -e "$mark" ] || continue
    name=$(basename "$mark")
    ! grep -q "^$name"$'\t' <<<"$PROBLEMS" || continue
    skip=0
    for prefix in $SKIPPED; do [[ "$name" != "$prefix"* ]] || skip=1; done
    [ $skip = 0 ] || continue
    send "$ALERT_NAME OK again: $(cat "$mark")" && rm -f "$mark"
  done
}

load_choices
check_updates
check_containers
check_site
check_disk
check_memory
check_messages
check_backup
check_certificate
check_queues
report
# For a server without fonex-owner.timer. After the alerts: a slow test of the place must not hold them.
timeout 100 bash "$(dirname "$0")/owner-requests.sh" || true
