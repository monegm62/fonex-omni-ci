# shellcheck shell=bash
# shellcheck disable=SC2034 # names used by the scripts that source this file
# Shared by install.sh, omnictl and uninstall.sh, which run as root. Source it, do not run it.
# The product itself belongs to the account "fonex": root only installs programs, loads images and writes systemd units.

APP_USER="${FONEX_USER:-fonex}"
APP_HOME="${FONEX_USER_HOME:-/home/$APP_USER}"
HOME_DIR="$APP_HOME/fonex-omni-deploy"
UNITS="${FONEX_UNITS:-/etc/systemd/system}"
COMMAND="${FONEX_COMMAND:-/usr/local/bin/omnictl}"
TIMERS="fonex-backup fonex-alert fonex-certificate"

say() { echo "$(date '+%F %T') $*"; }
die() { say "ERROR: $*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || [ -n "${FONEX_TEST:-}" ] || die "this needs root: put sudo before the command"; }

# The product's account, from a folder that it may read.
as_app() { (cd / && runuser -u "$APP_USER" -- env -u XDG_CONFIG_HOME -u XDG_RUNTIME_DIR HOME="$APP_HOME" USER="$APP_USER" FONEX_DEPLOY_HOME="$HOME_DIR" "$@"); }
product() { as_app bash "$HOME_DIR/releases/$(running)/installer/product.sh" "$@"; }

running() { cat "$HOME_DIR/state/current" 2>/dev/null || true; }
installed() { [ -e "$HOME_DIR/state/installed" ]; }
setting() { # setting <name>: one line of deploy.conf
  [ ! -f "$HOME_DIR/deploy.conf" ] || (
    set +eu
    # shellcheck source=/dev/null
    . "$HOME_DIR/deploy.conf"
    printf '%s' "${!1}"
  )
}
not_older() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]; } # not_older <new> <old>

# One at a time. The product's own lock (HOME_DIR/.lock) is taken by the scripts that need it.
one_at_a_time() {
  exec 8>"${FONEX_LOCK:-/run/fonex-install.lock}"
  flock -n 8 || die "another installation or update is running"
}

# --- the archive ------------------------------------------------------------------
# check_package <folder>: every file is there, none is changed, none was added. When this server knows a key, the list must
# be signed with it.
check_package() {
  local extra key="$HOME_DIR/keys/package.pub"
  [ -f "$1/SHA256SUMS" ] && [ -f "$1/RELEASE" ] || die "$1 is not a package of Fonex Omni"
  say "checking the package"
  (cd "$1" && sha256sum --check --quiet --strict SHA256SUMS) || die "the package is damaged or not complete. Copy it again"
  extra=$(cd "$1" && find . ! -type d ! -path ./SHA256SUMS ! -path ./SHA256SUMS.sig | sort | comm -23 - <(sed 's/^[0-9a-f]* [ *]//' SHA256SUMS | sort))
  [ -z "$extra" ] || die "files that are not in the list of the package: ${extra//$'\n'/ }"
  if [ ! -f "$key" ]; then # the first package: only the person can know whether this is our key (README, "Is the package ours?")
    key="$1/package.pub"
    if [ -f "$key" ]; then say "signed with the key $(openssl pkey -pubin -in "$key" -outform DER | sha256sum | cut -c1-32)"; else say "note: this package is not signed"; fi
  fi
  if [ -f "$key" ]; then
    openssl pkeyutl -verify -pubin -inkey "$key" -rawin -in "$1/SHA256SUMS" -sigfile "$1/SHA256SUMS.sig" >/dev/null 2>&1 ||
      die "the package is not signed with the key that this server knows"
  fi
  RELEASE=$(cat "$1/RELEASE")
  [[ "$RELEASE" =~ ^[0-9a-f]{40}$ ]] || die "the package does not say which version it is"
  VERSION=$(cat "$1/VERSION")
  [[ "$VERSION" =~ ^[0-9]+(\.[0-9]+)*$ ]] || die "the package does not say which version it is"
}

images_here() { # images_here <file with names>
  local image
  while IFS= read -r image; do docker image inspect "$image" >/dev/null 2>&1 </dev/null || return 1; done <"$1"
}
# take_package <checked folder>: its images go to Docker, its files into the product's own repository.
take_package() {
  if ! images_here "$1/IMAGES"; then
    say "loading the images: this takes some minutes"
    zstd -dc "$1/images.tar.zst" | docker load >/dev/null || die "Docker did not take the images"
    images_here "$1/IMAGES" || die "an image is missing in the package"
  fi
  install -d -o "$APP_USER" -g "$APP_USER" "$HOME_DIR" "$HOME_DIR/releases" "$HOME_DIR/state" "$HOME_DIR/keys"
  install -o "$APP_USER" -g "$APP_USER" -m 600 "$1/release.bundle" "$HOME_DIR/incoming.bundle"
  # A tag for each version: Git throws away what nothing points to.
  # shellcheck disable=SC2016 # runs in the other shell
  as_app bash -euc 'cd "$FONEX_DEPLOY_HOME"
    [ -d repo.git ] || git init -q --bare repo.git
    git --git-dir=repo.git fetch -q incoming.bundle "+refs/heads/package:refs/heads/package" "+refs/heads/package:refs/tags/package-$1"
    rm -f incoming.bundle
    [ "$(git --git-dir=repo.git rev-parse refs/heads/package)" = "$1" ]' take "$RELEASE" || die "the files of the package cannot be read"
  if [ ! -f "$HOME_DIR/keys/package.pub" ] && [ -f "$1/package.pub" ]; then
    install -o "$APP_USER" -g "$APP_USER" -m 644 "$1/package.pub" "$HOME_DIR/keys/package.pub"
  fi
}
unpack_release() { # the files of $RELEASE, beside those of the other versions
  # shellcheck disable=SC2016
  as_app bash -euc 'cd "$FONEX_DEPLOY_HOME" && rm -rf "releases/$1.new" && mkdir -p "releases/$1.new"
    git --git-dir=repo.git archive "$1" | tar -x -C "releases/$1.new"
    rm -rf "releases/$1" && mv "releases/$1.new" "releases/$1"' unpack "$RELEASE" || die "the files of the version were not written"
}

# A full disk stops the PostgreSQL of the running product, so this is asked before anything is written.
there() { local d=$1; while [ ! -d "$d" ]; do d=$(dirname "$d"); done; echo "$d"; }
free_mb() { df --output=avail -BM "$1" | tail -1 | tr -dc 0-9; }
check_room() { # check_room <archive or folder>
  local size unpack=0 load tmp root keep=8192
  [ -e "$1" ] || die "no such file: $1"
  size=$(du -sm "$1" | cut -f1)
  load=$((size * 3)) # Docker keeps the images unpacked
  if [ ! -d "$1" ]; then unpack=$size; elif [ -f "$1/IMAGES" ] && images_here "$1/IMAGES"; then load=0; fi
  tmp=$(there "${TMPDIR:-/var/tmp}")
  root=$(there "$(docker info -f '{{.DockerRootDir}}' 2>/dev/null | grep '^/' || echo /var/lib/docker)")
  if [ "$(stat -c %d "$tmp")" = "$(stat -c %d "$root")" ]; then load=$((load + unpack)) unpack=0; fi
  [ "$unpack" = 0 ] || [ "$(free_mb "$tmp")" -ge $((unpack + 1024)) ] || die "not enough room in $tmp: $((unpack + 1024)) MB are needed. Nothing was changed"
  [ "$(free_mb "$root")" -ge $((load + keep)) ] || die "not enough room in $root: $((load + keep)) MB are needed. Nothing was changed"
}

# open_archive <file or folder>: sets PACKAGE to a folder. What was unpacked goes away when the script ends.
UNPACKED=""
open_archive() {
  if [ -d "$1" ]; then PACKAGE=$(readlink -f "$1"); return; fi
  [ -f "$1" ] || die "no such file: $1"
  UNPACKED=$(mktemp -d "${TMPDIR:-/var/tmp}/fonex-package.XXXXXX")
  trap 'rm -rf -- "${UNPACKED:?}"' EXIT
  say "unpacking $1"
  tar -C "$UNPACKED" --no-same-owner -xf "$1" || die "the archive cannot be read"
  PACKAGE=$(find "$UNPACKED" -mindepth 1 -maxdepth 1 -type d | sed -n 1p)
  [ -n "$PACKAGE" ] || die "$1 is not a package of Fonex Omni"
}

# --- what root writes ---------------------------------------------------------------
write_units() { # the timers of the running version, and the command omnictl
  local file name base
  base="$HOME_DIR/releases/$(running)"
  for file in "$base"/deploy/systemd/fonex-* "$base"/installer/systemd/fonex-*; do
    name=${file##*/}
    case "$name" in fonex-deploy.*) continue ;; esac # updates come from an archive here, not from a Git server
    sed "s#/home/DEPLOY_USER#$APP_HOME#g; s/DEPLOY_USER/$APP_USER/g" "$file" >"$UNITS/$name"
    [[ "$name" != *.timer || " $TIMERS " = *" ${name%.timer} "* ]] || TIMERS="$TIMERS ${name%.timer}"
  done
  # shellcheck disable=SC2016 # written into the file
  printf '#!/bin/sh\n# Fonex Omni: the command of the version that runs.\nhome=%s\nexec bash "$home/releases/$(cat "$home/state/current")/installer/omnictl" "$@"\n' \
    "$HOME_DIR" >"$COMMAND"
  chmod 755 "$COMMAND"
  systemctl daemon-reload
}
start_timers() {
  local timer
  for timer in $TIMERS; do systemctl enable --now --quiet "$timer.timer"; done
  systemctl enable --quiet fonex-repair.service # looks at each start of the server
}
give() { # give <file>: a copy that the product's account may read. Prints its path; product.sh deletes it after use.
  local copy
  [ -f "$1" ] || die "no such file: $1"
  copy=$(as_app mktemp "$HOME_DIR/incoming.XXXXXX")
  cat "$1" >"$copy"
  echo "$copy"
}
