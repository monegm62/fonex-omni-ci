#!/usr/bin/env bash
# Checks the server every few minutes (fonex-alert.timer). One message when a problem starts and one
# when it ends. Settings in deploy.conf: ALERT_WEBHOOK_URL, ALERT_EMAIL, ALERT_SMTP_URL, ALERT_SMTP_FROM,
# ALERT_SMTP_NETRC, ALERT_NAME. With neither a webhook nor an e-mail nothing is sent.
set -uo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

ALERT_NAME="${ALERT_NAME:-Fonex Omni}"
DISK_LIMIT="${ALERT_DISK_PERCENT:-85}"
MEMORY_MIN="${ALERT_MEMORY_MIN_PERCENT:-10}"
BACKUP_HOURS="${ALERT_BACKUP_HOURS:-26}"
CERT_DAYS="${ALERT_CERT_DAYS:-14}"
STUCK_MIN="${ALERT_QUEUE_STUCK_MIN:-15}"
MEMINFO="${MEMINFO:-/proc/meminfo}"
BACKUP_DIR="${BACKUP_DIR:-$HOME_DIR/backups/daily}"
ALERTS="$STATE/alerts"
QUEUES="$STATE/queues"
mkdir -p "$ALERTS" "$QUEUES"
PROBLEMS=""
SKIPPED=""
problem() { PROBLEMS="$PROBLEMS$1"$'\t'"$2"$'\n'; } # problem <check> <what is wrong>

check_containers() {
  # A deployment stops the apps on purpose: keep what was known before it.
  if [ -f "$STATE/in-progress" ]; then SKIPPED="$SKIPPED container:"; return; fi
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

check_disk() {
  local used
  used=$(df -P "${ALERT_DISK_PATH:-$HOME_DIR}" | awk 'NR==2 {print $5}' | tr -dc 0-9)
  [ "${used:-0}" -lt "$DISK_LIMIT" ] || problem disk "the disk is ${used}% full"
}

check_memory() {
  local free
  free=$(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {if (t) printf "%d", a * 100 / t}' "$MEMINFO")
  [ "${free:-100}" -ge "$MEMORY_MIN" ] || problem memory "only ${free}% of the memory is free"
}

check_backup() {
  local file age word rest
  file=$(find "$BACKUP_DIR" -maxdepth 1 -name 'fonex-*.tar.enc' 2>/dev/null | sort -r | sed -n 1p)
  if [ -z "$file" ]; then
    problem backup "there is no backup"
  else
    age=$((($(date +%s) - $(stat -c %Y "$file")) / 3600))
    [ "$age" -lt "$BACKUP_HOURS" ] || problem backup "the newest backup is $age hours old"
  fi
  for rest in backup-status verify-status; do
    word=$(cut -d' ' -f1 "$STATE/$rest" 2>/dev/null)
    # "started and not finished" is normal while it runs; an old one is caught by the age above.
    [ "$word" != FAILED ] || grep -q 'started and not finished' "$STATE/$rest" ||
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
    cert=$(timeout 20 openssl s_client -connect "$host:$port" -servername "$host" </dev/null 2>/dev/null |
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
check_queue() { # check_queue <redis database> <list key> <name>
  local oldest mark since now file="$QUEUES/$3"
  oldest=$(redis "$1" lindex "$2" -1)
  if [ -z "$oldest" ]; then rm -f "$file"; return; fi
  mark=$(sha256sum <<<"$oldest" | cut -c1-32)
  now=$(date +%s)
  read -r since < <(awk -v m="$mark" '$1 == m {print $2}' "$file" 2>/dev/null)
  if [ -z "${since:-}" ]; then
    echo "$mark $now" >"$file"
  elif [ $((now - since)) -ge $((STUCK_MIN * 60)) ]; then
    problem "queue:$3" "the queue $3 has not moved for $(((now - since) / 60)) minutes"
  fi
}

check_queues() {
  local q
  if [ "$(redis 0 ping)" != PONG ]; then
    problem redis "Redis does not answer"
    SKIPPED="$SKIPPED queue:"
    return
  fi
  [ -f "$STATE/in-progress" ] || [ "$(redis 0 scard processes)" != 0 ] || problem queue:worker "no Sidekiq worker is running"
  for q in $(redis 0 smembers queues); do check_queue 0 "queue:$q" "$q"; done
  for q in celery omni_ai_voice; do check_queue 1 "$q" "$q"; done
}

send() { # send <text>: fails when a configured way could not be used
  local rc=0 payload
  if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
    payload=$(jq -cn --arg t "$1" '{text: $t}')
    # The address often holds a token: it goes through stdin, not the command line.
    printf 'url = "%s"\n' "$ALERT_WEBHOOK_URL" |
      curl -fsS -m 30 -o /dev/null -K - -H 'Content-Type: application/json' --data-raw "$payload" || rc=1
  fi
  if [ -n "${ALERT_EMAIL:-}" ]; then
    local mail="To: $ALERT_EMAIL"$'\n'"From: ${ALERT_SMTP_FROM:-$ALERT_EMAIL}"$'\n'"Subject: $1"$'\n\n'"$1"
    if [ -n "${ALERT_SMTP_URL:-}" ]; then
      curl -fsS -m 60 --url "$ALERT_SMTP_URL" --ssl-reqd ${ALERT_SMTP_NETRC:+--netrc-file "$ALERT_SMTP_NETRC"} \
        --mail-from "${ALERT_SMTP_FROM:-$ALERT_EMAIL}" --mail-rcpt "$ALERT_EMAIL" --upload-file - <<<"$mail" || rc=1
    else
      sendmail "$ALERT_EMAIL" <<<"$mail" || rc=1
    fi
  fi
  return $rc
}

report() {
  local name text mark prefix skip
  { date '+%F %T'; printf '%s' "${PROBLEMS:-ok$'\n'}"; } >"$STATE/alert-status.txt"
  # Nothing is marked as told while there is nowhere to tell it.
  [ -n "${ALERT_WEBHOOK_URL:-}${ALERT_EMAIL:-}" ] || return 0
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

check_containers
check_disk
check_memory
check_backup
check_certificate
check_queues
report
