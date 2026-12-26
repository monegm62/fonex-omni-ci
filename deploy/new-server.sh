#!/usr/bin/env bash
# The server is gone: everything comes back on a new, empty one. See "The server is gone: what now" in deploy/README.md.
#   new-server.sh <backup file>    asks for the backup password (or reads it from the first line of stdin)
# It can be started again after it stopped half way. It never touches a server that already has the product.
set -Eeuo pipefail
umask 077
HERE=$(cd "$(dirname "$0")" && pwd)
HOME_DIR="${FONEX_DEPLOY_HOME:-$HOME/fonex-omni-deploy}"
MARK="$HOME_DIR/state/new-server" # this script began here and has not put the data back yet. "unpacked <sum>": the settings of that file are whole
say() { echo "$(date '+%F %T') $*"; }
stop() { say "ERROR: $*" >&2; exit 1; }

[ $# = 1 ] || { sed -n '2,4p' "$0"; exit 1; }
[ -f "$1" ] || stop "no such file: $1"
FILE=$(readlink -f "$1")
[ ! -e "$HOME_DIR/deploy.conf" ] || [ -e "$MARK" ] || stop "this server already has the product ($HOME_DIR). Nothing was changed"
missing=""
for tool in openssl python3 jq git curl tar flock; do command -v "$tool" >/dev/null || missing="$missing $tool"; done
docker compose version >/dev/null 2>&1 || missing="$missing docker"
[ -z "$missing" ] || stop "install first:$missing"

PASSWORD=""
if [ -t 0 ]; then read -rsp "Backup password: " PASSWORD; echo; else IFS= read -r PASSWORD || true; fi

T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT

sum=$(sha256sum <"$FILE" | cut -c1-64)
if [ "$(cat "$MARK" 2>/dev/null)" != "unpacked $sum" ]; then # also when another file is given now: its data needs its own settings
  say "opening the backup"
  mkdir -p "$T/home" "$T/site"
  : >"$T/site/.env"
  printf 'SITE_DIR="%s"\nPROJECT=none\nPG_CONTAINER=\n' "$T/site" >"$T/home/deploy.conf"
  # printf is part of the shell: the password is on no command line.
  printf '%s\n' "$PASSWORD" | FONEX_DEPLOY_HOME="$T/home" bash "$HERE/backup.sh" unpack "$FILE" "$T/set" || stop "the backup was not opened. Nothing was changed"
  tar -C "$T/home" -xf "$T/set/deploy-home.tar"
  site=$(bash -c '. "$1" && printf %s "$SITE_DIR"' _ "$T/home/deploy.conf")
  [[ "$site" == /* ]] || stop "the settings in the backup name no folder"
  [ -e "$MARK" ] || [ -z "$(ls -A "$site" 2>/dev/null)" ] || stop "$site is not empty. Nothing was changed"
  mkdir -p "$site" 2>/dev/null || stop "$site cannot be made. Work with an account of the same name as on the old server"
  say "settings and keys go to $HOME_DIR and $site"
  mkdir -p "$HOME_DIR/state"
  echo begun >"$MARK" # a power cut from here on: the next start unpacks everything again
  tar -C "$site" -xpf "$T/set/site.tar"
  tar -C "$HOME_DIR" -xpf "$T/set/deploy-home.tar"
  [ ! -f "$T/set/extra.tar" ] || cp "$T/set/extra.tar" "$HOME_DIR/extra.tar"
  mkdir -p "$HOME_DIR/assets"
  cp -r "$HERE/." "$HOME_DIR/assets/" # the scripts of one version together
  install -m 755 "$HERE/fonex-deploy.sh" "$HOME_DIR/fonex-deploy.sh"
  sync # the files before the mark, also when the power fails now
  echo "unpacked $sum" >"$MARK"
elif [ ! -s "${BACKUP_KEY_FILE:-$HOME/.fonex-omni-backup.key}" ]; then
  # Started again: a wrong password is told now, not after the images are built.
  printf '%s\n' "$PASSWORD" | python3 -I "$HERE/backup-box.py" password "$FILE" "$T/key" || stop "the backup was not opened"
fi

# Files from outside the product, for example certificates: nginx needs them, and only root may put them there.
extra="$HOME_DIR/extra.tar"
if [ -f "$extra" ] && [ ! -e "/$(tar -tf "$extra" | sed -n 1p)" ]; then
  stop "first put back the files from outside the product, then start this again: sudo tar -C / -xpf $extra"
fi

product() { # the version that ran on the old server: its code, images and containers; only the database and Redis start
  local sha
  umask 022 # Keycloak and nginx read some of these files as other people
  # The functions of the deployment script, without its last part, which reads a command.
  # shellcheck source=/dev/null
  . <(sed '/^case "\${1:-}" in run | deploy/,$d' "$HERE/fonex-deploy.sh")
  sha=$(current)
  [ -n "$sha" ] || die "the backup does not say which version ran"
  log "getting version $sha"
  fetch_repo
  mkdir -p "$REL/$sha"
  git --git-dir="$REPO" archive "$sha" | tar -x -C "$REL/$sha"
  log "building the images: this takes 20 minutes or more"
  build_all "$sha"
  keycloak_files "$sha"
  dc "$sha" up -d postgres redis
  for _ in $(seq 1 60); do ! pg pg_isready -q -h 127.0.0.1 </dev/null || break; sleep 2; done
  dc "$sha" create
}
(product)

rc=0
say "restoring the databases and the files"
printf '%s\n' "$PASSWORD" | bash "$HERE/backup.sh" restore "$FILE" --overwrite || rc=$?
# 44 (psql itself ends with 3): all is back except the sign-in accounts, which that backup does not hold in a form that can be used (backup.sh says why).
[ $rc = 0 ] || [ $rc = 44 ] || stop "the restore failed. Start this again"
# The data is back: from here nothing may put the old backup over it a second time.
rm -f -- "${MARK:?}"
# "start" makes no container anew: Keycloak may have its accounts, just put back, inside its own.
"$HOME_DIR/fonex-deploy.sh" compose start || {
  [ $rc != 44 ] || say "WARNING: restored, but WITHOUT the sign-in accounts. Read the lines above"
  stop "everything is back, but the product did not start. Do not start this script again. Look at the lines above, then: cd $HOME_DIR && ./fonex-deploy.sh compose start"
}
say "DONE. Now the steps after 'new-server.sh' in deploy/README.md: the address, the timers, the people erased since the backup"
[ $rc != 44 ] || say "WARNING: restored, but WITHOUT the sign-in accounts. Read the lines above: nobody can sign in with an account of the old server"
