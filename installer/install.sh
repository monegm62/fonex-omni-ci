#!/usr/bin/env bash
# Installs Fonex Omni on an empty Ubuntu 24.04 server, from its package. No internet is needed.
#   sudo bash install.sh                 asks what it must know
#   sudo bash install.sh --name support.example.com --owner-email owner@example.com --owner-name "Owner Name"
# It may be started again at any time: it goes on where it stopped and keeps every key and all data.
#
#   --name <name or address>      what people type in the browser
#   --other-names "<name> ..."    more names of this server, for example the one that Meta calls
#   --owner-email, --owner-name   the first person; owns the installation
#   --certificate <kind>          self-signed (default), letsencrypt, or own with --cert-file and --key-file (PEM)
#   --time-zone <zone>            for example Africa/Cairo (default: that of the server)
#   --backup-to <folder or user@host:/folder>   a second place for the backups; it can also be chosen later
#   --restore <backup file> [--backup-key <key file>]   the old server is gone: bring everything back here
#   --small                       go on although the server is smaller than it should be (for a try)
#   --prepare                     programs and images only, no settings and no keys (for a VM image); then: omnictl setup
set -Eeuo pipefail
umask 022
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=installer/lib-install.sh
. "$HERE/lib-install.sh"

NAME="" OTHER="" EMAIL="" OWNER="" KIND="" CERT="" KEY="" ZONE="" COPY="" RESTORE="" RESTORE_KEY="" SMALL="" PREPARE=""
usage() { sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --small) SMALL=1; shift; continue ;;
    --prepare) PREPARE=1; shift; continue ;;
    -h | --help) usage; exit ;;
  esac
  [ $# -ge 2 ] || { usage; die "what comes after $1 is missing"; }
  case "$1" in
    --name) NAME=$2 ;;
    --other-names) OTHER=$2 ;;
    --owner-email) EMAIL=$2 ;;
    --owner-name) OWNER=$2 ;;
    --certificate) KIND=$2 ;;
    --cert-file) CERT=$2 ;;
    --key-file) KEY=$2 ;;
    --time-zone) ZONE=$2 ;;
    --backup-to) COPY=$2 ;;
    --restore) RESTORE=$2 ;;
    --backup-key) RESTORE_KEY=$2 ;;
    *) usage; die "unknown: $1" ;;
  esac
  shift 2
done
need_root
one_at_a_time

# --- is this server good enough? Nothing is changed before the answer ---------------------------
SMALLER=""
small() { if [ -n "$SMALL" ]; then say "small: $*"; else say "NOT ENOUGH: $*" >&2; SMALLER=1; fi; }
check_server() {
  local bad="" cores memory free port flag
  wrong() { say "NOT GOOD: $*" >&2; bad=1; }
  # shellcheck source=/dev/null
  [ "$(. "${OS_RELEASE:-/etc/os-release}" && echo "$ID $VERSION_ID")" = "ubuntu 24.04" ] || wrong "the system must be Ubuntu 24.04"
  [ "$(uname -m)" = x86_64 ] || wrong "the processor must be of the kind x86_64 (Intel or AMD)"
  # A virtual machine may hide what the processor can do, and then the containers do not start.
  for flag in popcnt sse4_2 ssse3; do
    grep -qw "$flag" "${CPUINFO:-/proc/cpuinfo}" || { wrong "the processor does not show '$flag'. In the settings of the virtual machine choose the processor type 'host'"; break; }
  done
  [ -d "${SYSTEMD_RUN:-/run/systemd/system}" ] || wrong "this is not a whole server (systemd does not run)"
  for port in 80 443; do
    [ -z "$(ss -Hltn "sport = :$port")" ] || [ -n "$(docker ps -q --filter label=com.docker.compose.project=fonex --filter label=com.docker.compose.service=nginx 2>/dev/null)" ] ||
      wrong "port $port is used by another program: ss -ltnp 'sport = :$port'"
  done
  cores=$(nproc)
  memory=$(awk '/^MemTotal:/ {print int($2 / 1024)}' "${MEMINFO:-/proc/meminfo}")
  free=$(df --output=avail -BG /var/lib "$(dirname "$APP_HOME")" | tr -dc '0-9\n' | sort -n | sed -n '/./{p;q}')
  [ "$cores" -ge 4 ] || small "$cores processor cores, 4 are needed (8 are better)"
  [ "$memory" -ge 7500 ] || small "$memory MB of memory, 8 GB are needed (16 GB are better)"
  installed || [ -n "$(running)" ] || [ "$free" -ge 40 ] || small "$free GB of free disk, 40 GB are needed (200 GB are better)"
  [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] || say "note: the clock is not set by a time server. With a wrong clock nobody can sign in"
  [ -z "$bad$SMALLER" ] || die "nothing was changed${SMALLER:+. To try it on a small server all the same: --small}"
}

# --- the questions, all at the beginning ----------------------------------------------------------
ask() { # ask <variable> <question> [default]
  local answer=""
  [ -z "${!1}" ] || return 0
  if [ -t 0 ]; then
    while [ -z "$answer" ]; do
      read -rp "$2${3:+ [$3]}: " answer
      answer=${answer:-${3:-}}
    done
  else
    answer=${3:-}
    [ -n "$answer" ] || die "without a terminal it must be given: $2 (see --help)"
  fi
  printf -v "$1" '%s' "$answer"
}
ask_all() {
  if [ -n "$RESTORE" ]; then
    [ -f "$RESTORE" ] || die "no such file: $RESTORE"
    [ -z "$RESTORE_KEY" ] || [ -f "$RESTORE_KEY" ] || die "no such file: $RESTORE_KEY"
    [ -z "$NAME$EMAIL$KIND" ] || die "with --restore the name, the owner and the certificate come from the backup"
    [ ! -f "$HOME_DIR/deploy.conf" ] || [ -e "$HOME_DIR/state/restoring" ] || die "this server has the product already"
    return
  fi
  if [ -f "$HOME_DIR/deploy.conf" ]; then
    local before
    before=$(setting SITE_NAMES)
    # An installation that ended has its owner. So has one that comes out of a backup.
    if installed || [ -e "$HOME_DIR/state/restoring" ]; then
      [ -z "$NAME" ] || [ "$NAME${OTHER:+ $OTHER}" = "$before" ] || die "this server is $before. To give it another name: omnictl address"
      NAME=$before OTHER=""
      return
    fi
    if [ -z "$NAME" ]; then
      OTHER=""
      ask NAME "The name that people will type in the browser" "$before"
    fi
  else
    ask NAME "The name that people will type in the browser, for example support.example.com. This server's address also works" \
      "$(hostname -I 2>/dev/null | awk '{print $1}')"
  fi
  # shellcheck disable=SC2086 # several names
  bash "$HERE/product.sh" names $NAME $OTHER || exit 1
  ask EMAIL "E-mail address of the owner of this installation"
  [[ "$EMAIL" =~ ^[^[:space:]@\<\>\'\"]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$ ]] || die "'$EMAIL' is not an e-mail address"
  ask OWNER "Name of the owner"
  ask KIND "Certificate: self-signed, letsencrypt or own" self-signed
  case "$KIND" in
    self-signed) ;;
    letsencrypt) say "with letsencrypt you accept the terms of Let's Encrypt" ;;
    own) ask CERT "Certificate file with its chain (PEM)"; ask KEY "Key file (PEM)"
      [ -f "$CERT" ] && [ -f "$KEY" ] || die "the certificate or the key file is not there" ;;
    *) die "the kinds of certificate are: self-signed, letsencrypt, own" ;;
  esac
  [ -n "$ZONE" ] || ZONE=$(timedatectl show -p Timezone --value 2>/dev/null || true)
  [ -z "$ZONE" ] || [ -e "/usr/share/zoneinfo/$ZONE" ] || die "'$ZONE' is not a time zone"
}

# --- programs, from the package ---------------------------------------------------------------------
compose_is_new() { # the compose files need 2.24.4
  local version
  version=$(docker compose version --short 2>/dev/null) && not_older "${version#v}" 2.24.4
}
install_programs() {
  local tool missing=() repo apt
  # Only what is missing: another edition of Docker may be here, and Ubuntu's does not go beside it.
  command -v docker >/dev/null || missing=(docker.io docker-compose-v2)
  for tool in git jq rsync zstd openssl curl python3; do command -v "$tool" >/dev/null || missing+=("$tool"); done
  if command -v docker >/dev/null && ! compose_is_new; then
    die "Docker is here, but not Docker Compose 2.24.4 or newer. Install it, or take Docker away, and start again"
  fi
  if [ ${#missing[@]} -gt 0 ]; then
    [ -d "$PACKAGE/debs" ] || die "the package has no programs in it, and some are missing here"
    say "installing ${missing[*]}"
    repo=$(mktemp -d /var/tmp/fonex-programs.XXXXXX)
    chmod 755 "$repo" # apt reads as another account
    cp "$PACKAGE"/debs/* "$repo/"
    mkdir -p "$repo/lists/partial"
    # Checked already: the list of the package has a checksum for each file. Only this folder is asked, never the internet.
    echo "deb [trusted=yes] file:$repo ./" >"$repo/fonex.list"
    apt=(apt-get -qq -o "Dir::Etc::SourceList=$repo/fonex.list" -o Dir::Etc::SourceParts=/dev/null -o "Dir::State::Lists=$repo/lists"
      -o DPkg::Lock::Timeout=600)
    "${apt[@]}" update && DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 "${apt[@]}" install -y --no-install-recommends \
      "${missing[@]}" >/dev/null || die "the programs were not installed"
    rm -rf -- "${repo:?}"
  fi
  systemctl enable --now --quiet docker
  compose_is_new || die "Docker Compose does not work"
}
make_account() {
  id "$APP_USER" >/dev/null 2>&1 || { say "making the account $APP_USER"; useradd --create-home --shell /bin/bash "$APP_USER"; }
  usermod -aG docker "$APP_USER" # whoever has this account can do everything on this server
}

if [ -z "$PREPARE" ]; then check_server; ask_all; else SMALL=1; check_server; fi

LOG="${FONEX_LOG:-/var/log/fonex-omni/install.log}"
mkdir -p "$(dirname "$LOG")"
touch "$LOG" && chmod 600 "$LOG"
exec 3>&1 4>&2
exec > >(tee -a "$LOG") 2>&1
WRITER=$!
to_end() { # the last lines are on the screen before the prompt comes back
  local rc=$?
  [ -z "$UNPACKED" ] || rm -rf -- "${UNPACKED:?}"
  [ $rc = 0 ] || say "NOT FINISHED. Everything is written in $LOG. After you repaired it, start the same command again"
  exec 1>&3 2>&4
  wait "$WRITER" 2>/dev/null || true
}
trap to_end EXIT

# From the package, or from the files that --prepare or an earlier run left on this server.
PACKAGE=$(dirname "$HERE")
if [ -f "$PACKAGE/SHA256SUMS" ]; then
  check_package "$PACKAGE"
  if installed && [ "$RELEASE" != "$(running)" ]; then
    # The command that is here already knows our key. This file came with the package and cannot vouch for itself.
    die "the product is installed. An update is: sudo omnictl update $PACKAGE"
  fi
  before=$(cat "$HOME_DIR/state/version" 2>/dev/null || true)
  [ -z "$before" ] || not_older "$VERSION" "$before" || die "the data here is of version $before, this package is $VERSION. Use the package of $before or a newer one"
  install_programs
  make_account
  take_package "$PACKAGE"
  unpack_release
else
  RELEASE=$(basename "$PACKAGE")
  [ "$PACKAGE" = "$HOME_DIR/releases/$RELEASE" ] || die "start install.sh from the unpacked package"
fi
FILES="$HOME_DIR/releases/$RELEASE/installer"
if [ -n "$PREPARE" ]; then
  as_app bash -c 'echo "$2" >"$1/state/current"' prepare "$HOME_DIR" "$RELEASE"
  write_units
  say "READY. The programs and the images are here. Next: sudo omnictl setup"
  exit
fi

if [ -n "$RESTORE" ] && [ ! -f "$HOME_DIR/deploy.conf" ]; then
  if [ -n "$RESTORE_KEY" ]; then install -o "$APP_USER" -g "$APP_USER" -m 600 "$RESTORE_KEY" "$APP_HOME/.fonex-omni-backup.key"; fi
  say "copying the backup"
  copy=$(give "$RESTORE")
  as_app bash "$FILES/product.sh" unpack-settings "$copy" || { rm -f "$copy"; exit 1; }
fi
if [ -e "$HOME_DIR/state/restoring" ]; then RESTORE=1 NAME=$(setting SITE_NAMES) OTHER=""; fi

# So that omnictl and its help are there when a later step stops.
as_app bash -c 'echo "$2" >"$1/state/current"' current "$HOME_DIR" "$RELEASE"
write_units
# shellcheck disable=SC2086 # several names
as_app bash "$FILES/product.sh" setup "$ZONE" $NAME $OTHER

# Before the real certificate: what comes after this may fail without harm.
PASSWORD=""
if [ -n "$EMAIL" ]; then
  say "the owner"
  PASSWORD=$(product owner "$EMAIL" "$OWNER") # not in the log
fi
NOTE=""
case "$KIND" in
  letsencrypt) product certificate letsencrypt "$EMAIL" || NOTE="The certificate is still self-signed. When the name and port 80 can be reached from the internet: sudo omnictl certificate letsencrypt $EMAIL" ;;
  own) product certificate own "$(give "$CERT")" "$(give "$KEY")" || NOTE="The certificate is still self-signed. Then: sudo omnictl certificate own <certificate> <key>" ;;
esac
[ -z "$COPY" ] || product backup-to "$COPY" || NOTE="$NOTE The second place for the backups does not work yet."
READY=1
product finish || READY=""
start_timers
systemctl start --no-block fonex-backup.service # the first backup

ADDRESS=$(setting PUBLIC_URL)
say "DONE: $ADDRESS"
{
  echo
  echo "Fonex Omni runs: $ADDRESS"
  if [ -n "$PASSWORD" ]; then
    echo "  Sign in as:              $EMAIL"
    echo "  First password (once):   $PASSWORD"
    echo "  It is shown only now. You choose your own at the first sign-in. Lost it? sudo omnictl new-password"
  elif [ -n "$EMAIL" ]; then
    echo "  Sign in as $(product owner-email) with the password that this account has. Lost it? sudo omnictl new-password"
  fi
  [ "$(setting CERTIFICATE)" != self-signed ] || echo "  The certificate is self-signed: the browser warns, and the web chat works on no other website until there is a real one."
  [ -z "$NOTE" ] || echo "  $NOTE"
  echo
  echo "Next:"
  echo "  1. Copy this file off the server, to a safe place. Without it no backup can be opened:"
  echo "       $APP_HOME/.fonex-omni-backup.key"
  echo "  2. In the product, Workspaces Hub: the license, the mail server, and the first workspace."
  echo "  3. 'Forgot password?' and invitations need a mail server: sudo omnictl mail"
  [ -n "$(setting BACKUP_COPY_TO)" ] || echo "  4. The backups are only on this server. Choose a second place: sudo omnictl backup-to <folder or user@host:/folder>"
  [ -z "$RESTORE" ] || echo "  5. People whose data was erased after the backup are back: sudo omnictl repeat-erases"
  [ -n "$READY" ] || echo "  FIRST: the check found something. Read the lines with FAIL above, then: sudo omnictl check"
  echo "  The state of the product, at any time: sudo omnictl status"
} >&3
[ -n "$READY" ]
