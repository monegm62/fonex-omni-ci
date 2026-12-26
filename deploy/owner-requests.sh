#!/usr/bin/env bash
# Does what the installation owner asks for in the card "Backups and alerts" (a test of the place, a test e-mail) and tells the
# card how the backups are. fonex-owner.timer runs it every 20 seconds; alert.sh also does, for a server without that timer.
set -uo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config
umask 077
BACKUP_DIR="${BACKUP_DIR:-$HOME_DIR/backups/daily}"
ALERT_NAME="${ALERT_NAME:-Fonex Omni}"
# shellcheck source=deploy/lib-owner.sh
. "$(dirname "$0")/lib-owner.sh"

exec 8>"$STATE/.owner.lock"
flock -n 8 || exit 0
load_choices
[ "$CHOICES" != "{}" ] || [ -n "$CHOICES_STALE" ] || exit 0 # the owner never opened the card
find "$STATE" -maxdepth 1 -name 'owner-test.*' -type d -exec rm -r -- {} + 2>/dev/null # from a test that was killed

asked() { # asked <name of the test> <its result>: its number, when it is not done yet
  local number
  number=$(choice ".$1" '[1-9][0-9]{0,8}') || return 1
  [ "$number" != "$(jq -r '.id // empty' "$STATE/$2" 2>/dev/null)" ] && echo "$number"
}
result() { # result <file> <number> <ok> <code> <text>
  jq -cn --argjson id "$2" --argjson ok "$3" --arg code "$4" --arg text "$5" --argjson at "$(date +%s)" \
    '{id: $id, ok: $ok, code: $code, text: $text, at: $at}' | jq -c "${6:-.}" >"$STATE/$1.new" && mv "$STATE/$1.new" "$STATE/$1"
}

# The answer of a test that is killed, written before it: it is not begun again every 20 seconds.
begun() { result "$1" "$2" false "$3" "" '. + {unfinished: true}'; }

# The mail first: it takes 20 seconds at most, the place 60. alert.sh gives both together 100.
if id=$(asked alert_test alert-test.json); then
  begun alert-test.json "$id" timeout
  if [ -z "$(owner_emails)" ]; then
    result alert-test.json "$id" false no_address ""
  else
    owner_mail "$ALERT_NAME: this is a test of the alerts" 20
    mail=$(mail_result $?)
    jq -c --argjson id "$id" '{id: $id} + .' <<<"$mail" >"$STATE/alert-test.json.new" && mv "$STATE/alert-test.json.new" "$STATE/alert-test.json"
  fi
fi
if id=$(asked place_test place-test.json); then
  begun place-test.json "$id" unreachable
  if test_place; then result place-test.json "$id" true "$PLACE_CODE" ""; else result place-test.json "$id" false "$PLACE_CODE" "$PLACE_TEXT"; fi
fi
tell_card
