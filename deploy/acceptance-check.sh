#!/usr/bin/env bash
# Does this server really work? Run it after an install or an update, in a quiet hour:
#   acceptance-check.sh               everything, also one backup and its test (they take the longest)
#   acceptance-check.sh --no-backup
# It works in a company of its own, "Fonex Omni check", which it makes and removes. It sends nothing to a customer:
# the company has only a web chat. The licence must have a free place for one company, one user and one channel.
# For an AI answer give the provider before the command, or in deploy.conf: ACCEPTANCE_AI_PROVIDER, and if needed
# ACCEPTANCE_AI_MODEL and ACCEPTANCE_AI_BASE_URL. The script then asks for the key and does not show it. Never write the key
# into the command: it would stay in the history of the shell. Where nobody can type, ACCEPTANCE_AI_KEY may stand in
# deploy.conf. The check asks one short question and forgets the key.
# Prints one line for each check: ok, FAIL, warn, or skip. Ends with 1 when one failed.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=deploy/lib-db.sh
. "$HERE/lib-db.sh"
load_config
case "${1:-}" in '' | --no-backup) ;; *) die "use: acceptance-check.sh [--no-backup]" ;; esac
command -v jq >/dev/null || die "install jq first"
[ ! -e "$STATE/in-progress" ] || die "an update is running; wait until it ends"
exec 9>"$STATE/acceptance.lock"
flock -n 9 || die "another check is running"

if [ -n "${ACCEPTANCE_AI_PROVIDER:-}" ] && [ -z "${ACCEPTANCE_AI_KEY:-}" ] && [ -t 0 ]; then
  read -rsp "Key of $ACCEPTANCE_AI_PROVIDER (it is not shown): " ACCEPTANCE_AI_KEY
  echo
fi

CORE="${CORE_CONTAINER:-$PROJECT-omni-core-1}"
WORK=$(mktemp -d) || die "no place for temporary files"
COMPANY=""
CHECK=$(openssl rand -hex 8)
finish() {
  # Again when it was cut off or refused; the second Ctrl-C must not stop the cleaning.
  trap '' INT TERM
  [ -z "$COMPANY" ] || close || echo "The check's company may still be there. Run this check again: it removes it first." >&2
  rm -rf "${WORK:?}"
}
trap finish EXIT
trap 'exit 130' INT TERM

say() { printf '%-4s %s\n' "$1" "$2" | tee -a "$WORK/lines"; }
core() { docker exec -e CHECK="$CHECK" "$CORE" bundle exec rails "$1" </dev/null 2>"$WORK/errors"; }
close() { core omni:acceptance:close >"$WORK/closed" && COMPANY=""; }

settings() {
  local said
  if said=$(bash "$HERE/production-check.sh" 2>&1); then say ok settings; else say FAIL "settings (production-check.sh)"; fi
  grep -E '^(FAIL|WARN)' <<<"$said" | sed 's/^/       /'
}

containers() {
  local list name state text oneoff bad=0
  list=$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
    --format '{{.Names}}|{{.State}}|{{.Status}}|{{.Label "com.docker.compose.oneoff"}}' </dev/null)
  while IFS='|' read -r name state text oneoff; do
    [ "$oneoff" != True ] || continue
    if [ "$state" != running ]; then
      say FAIL "${name:-no container of the product} is ${state:-there}"
      bad=1
    elif [[ "$text" = *"(unhealthy)"* ]]; then
      say FAIL "$name is unhealthy"
      bad=1
    fi
  done <<<"$list"
  [ $bad = 1 ] || say ok "every container runs"
}

addresses() {
  local silent
  silent=$(silent_paths | tr '\n' ' ')
  if [ -z "$silent" ]; then say ok "every service answers"; else say FAIL "no answer from $silent"; fi
}

# The company, a sign-in and what omni-core knows about the other services and the workers.
company() {
  local down
  COMPANY=made # also when it fails: a part of it may be there
  if core omni:acceptance:open >"$WORK/open" && sed -n 's/^ACCEPTANCE //p' "$WORK/open" | tail -1 >"$WORK/given" && [ -s "$WORK/given" ]; then
    down=$(jq -r '.services[] | select(.status != "ok" and .status != "not_installed") | "\(.name) is \(.status)"' "$WORK/given" | paste -sd, -)
    if [ -z "$down" ]; then say ok "every service and worker is well"; else say FAIL "$down"; fi
    return 0
  fi
  say FAIL "no company to check in: $(cat "$WORK/open" "$WORK/errors" | sed -n 's/^REFUSED //p' | grep . || tail -1 "$WORK/errors")"
  say skip "everything that needs a sign-in"
  return 1
}

# Through the environment and stdin: a command line can be read by everybody on the server.
journey() {
  URL="$PUBLIC_URL" ISSUER="$(env_value OMNI_OIDC_ISSUER)" AI_PROVIDER="${ACCEPTANCE_AI_PROVIDER:-}" AI_KEY="${ACCEPTANCE_AI_KEY:-}" \
    AI_MODEL="${ACCEPTANCE_AI_MODEL:-}" AI_BASE_URL="${ACCEPTANCE_AI_BASE_URL:-}" jq -c 'del(.services) + {url: env.URL, issuer: env.ISSUER,
      ai: (if env.AI_PROVIDER == "" then null
           else {provider: env.AI_PROVIDER, key: env.AI_KEY, model: env.AI_MODEL, base_url: env.AI_BASE_URL} end)}' "$WORK/given" |
    python3 "$HERE/acceptance-journey.py" 2>"$WORK/journey-errors" | tee -a "$WORK/lines"
  [ ! -s "$WORK/journey-errors" ] || say FAIL "the check itself broke: $(tail -1 "$WORK/journey-errors")"
}

backup() {
  if bash "$HERE/backup.sh" run >"$WORK/backup" 2>&1; then say ok "a backup"; else say FAIL "a backup: $(tail -1 "$WORK/backup")"; fi
  if bash "$HERE/backup.sh" verify >"$WORK/backup" 2>&1; then
    say ok "the backup can be restored"
  else
    say FAIL "the backup cannot be restored: $(tail -1 "$WORK/backup")"
  fi
}

settings
containers
addresses
if company; then
  journey
  if close; then say ok "the check's company is removed"; else say FAIL "the check's company is not removed: $(tail -1 "$WORK/errors")"; fi
fi
if [ "${1:-}" = --no-backup ]; then say skip "the backup"; else backup; fi

failed=$(grep -c '^FAIL' "$WORK/lines")
skipped=$(grep -c '^skip' "$WORK/lines")
echo
if [ "$failed" = 0 ]; then echo "PASSED. Not checked: $skipped."; else echo "NOT PASSED: $failed failed. Not checked: $skipped."; fi
exit $((failed > 0))
