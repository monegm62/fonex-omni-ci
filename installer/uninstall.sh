#!/usr/bin/env bash
# Takes Fonex Omni off this server. All data stays, unless you say otherwise.
#   sudo omnictl uninstall                    the services, the images, the timers and the command go away. The databases, the
#                                             files, the settings, the keys and the backups stay: install.sh brings it all back
#   sudo omnictl uninstall --delete-data      also the databases, the files, the settings and their keys. The backups stay, and
#                                             the key that opens them
#   ... --delete-data --delete-backups        also the backups on this server and their key. Nothing can bring the data back
#   --yes <name of the server>                instead of typing the name when it asks
# Docker and the account "fonex" stay.
set -Eeuo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=installer/lib-install.sh
. "$HERE/lib-install.sh"

DATA="" BACKUPS="" YES=""
while [ $# -gt 0 ]; do
  case "$1" in
    --delete-data) DATA=1 ;;
    --delete-backups) BACKUPS=1 ;;
    --yes) YES=${2:?the name of the server}; shift ;;
    -h | --help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit ;;
    *) die "unknown: $1" ;;
  esac
  shift
done
[ -z "$BACKUPS" ] || [ -n "$DATA" ] || die "--delete-backups goes only together with --delete-data"
need_root
one_at_a_time
[ -f "$HOME_DIR/deploy.conf" ] || die "there is no Fonex Omni in $HOME_DIR"
PROJECT=$(setting PROJECT) PREFIX=$(setting IMAGE_PREFIX) NAME=$(setting SITE_NAMES)
NAME=${NAME%% *}
# Only a server that install.sh made: on another one these names may mean something else.
[ "$PROJECT" = fonex ] && [ "$PREFIX" = fonex-omni ] && [ -n "$NAME" ] || die "this server was not made with install.sh"

echo "This stops Fonex Omni on $NAME and takes it away."
if [ -n "$DATA" ]; then
  echo "ALL DATA IS DELETED: conversations, contacts, files, accounts, settings and keys."
  if [ -n "$BACKUPS" ]; then echo "The backups on this server and their key are deleted too. NOTHING CAN BRING THE DATA BACK."; else echo "The backups in $HOME_DIR/backups and their key stay."; fi
else
  echo "The data, the settings and the backups stay."
fi
if [ -z "$YES" ]; then
  [ -t 0 ] || die "without a terminal: --yes $NAME"
  read -rp "Type the name of the server to go on: " YES
fi
[ "$YES" = "$NAME" ] || die "this is not the name. Nothing was changed"

say "the timers"
for unit in "$UNITS"/fonex-*.timer "$UNITS/fonex-repair.service"; do
  [ ! -e "$unit" ] || systemctl disable --now --quiet "$(basename "$unit")" || true
done
# A backup may run now (the installer starts one at its end).
systemctl stop fonex-backup.service fonex-alert.service 2>/dev/null || true
for unit in fonex-backup fonex-alert fonex-certificate fonex-owner fonex-repair; do rm -f -- "$UNITS/$unit.service" "$UNITS/$unit.timer"; done
systemctl daemon-reload
if [ -e "$HOME_DIR/.lock" ]; then
  exec 9<"$HOME_DIR/.lock"
  flock -w 120 9 || die "a backup or an update is still running. Start this again when it has ended"
fi

# By the label that Docker Compose gives, so nothing of another program is touched.
mine() { docker "$@" --filter "label=com.docker.compose.project=$PROJECT"; }
say "the services"
mine ps -aq | xargs -r docker stop -t 60 >/dev/null
mine ps -aq | xargs -r docker rm >/dev/null
mine network ls -q | xargs -r docker network rm >/dev/null
say "the images"
docker images --format '{{.Repository}}:{{.Tag}}' | { grep "^$PREFIX/" || true; } | xargs -r docker rmi >/dev/null || true
# A later install.sh starts everything again, with this data. The way back needs images that are gone now.
rm -f -- "$HOME_DIR/state/installed" "$HOME_DIR/state/previous" "$HOME_DIR/state/previous-dump"

if [ -z "$DATA" ]; then
  rm -f -- "$COMMAND"
  say "DONE. The data is here: the Docker volumes ${PROJECT}_* and $HOME_DIR"
  say "to bring it back: install.sh of version $(cat "$HOME_DIR/state/version" 2>/dev/null) or newer"
  exit
fi
say "the data"
mine volume ls -q | xargs -r docker volume rm >/dev/null
rm -f -- "$COMMAND" # last: until here the same command can be started again
if [ -n "$BACKUPS" ]; then
  rm -rf -- "${HOME_DIR:?}"
  rm -f -- "$APP_HOME/.fonex-omni-backup.key"
  say "DONE. Everything is gone. Copies of backups in another place are still there"
else
  find "${HOME_DIR:?}" -mindepth 1 -maxdepth 1 ! -name backups -exec rm -rf -- {} +
  # What a deployment put aside is not encrypted and belongs to the deleted data.
  rm -f -- "$HOME_DIR"/backups/*.dump
  say "DONE. The data is gone. The backups are in $HOME_DIR/backups, their key is $APP_HOME/.fonex-omni-backup.key"
fi
