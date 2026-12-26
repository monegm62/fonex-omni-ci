#!/usr/bin/env bash
# Makes the package that install.sh and "omnictl update" use: every image, the scripts, and the programs for Ubuntu 24.04, so
# a server needs no internet. Needs Docker, git, zstd, about 40 GB of disk and the internet, on a computer of ours.
#   installer/build-package.sh <version> <output folder> [--sign <private key>]
# <version> is a number like 1.4.0. It is made from the last commit (HEAD), never from files that are not committed.
#
# With --sign the list of checksums is signed (Ed25519). A server that was installed with a signed package takes only packages
# with the same key. Make the key once, outside every repository, and keep it safe:
#   openssl genpkey -algorithm ed25519 -aes256 -out package.key
#   openssl pkey -in package.key -pubout -out package.pub      give this one to each customer by another way than the package
# For a test without Docker: FILES_ONLY=1 leaves the images and the programs out.
set -Eeuo pipefail
umask 022
ROOT=$(cd "$(dirname "$0")/.." && pwd)
VERSION=${1:-} OUT=${2:-} SIGN=""
case "$#:${3:-}" in
  2:) ;;
  4:--sign) SIGN=$4 ;;
  *) sed -n '2,10p' "$0"; exit 1 ;; # a typing error must not make a package without a signature
esac
[[ "$VERSION" =~ ^[0-9]+(\.[0-9]+)*$ && -n "$OUT" ]] || { sed -n '2,10p' "$0"; exit 1; }
[ -z "$SIGN" ] || [ -f "$SIGN" ] || { echo "no such file: $SIGN" >&2; exit 1; }
NAME="fonex-omni-$VERSION"
IMAGE_PREFIX=fonex-omni # product.sh writes the same into deploy.conf
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
[ ! -e "$OUT/$NAME" ] || { echo "$OUT/$NAME is there already" >&2; exit 1; }
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT
log() { echo "$(date '+%F %T') $*"; }

# --- the files that go to the server: scripts, compose files, and the migrations (an update asks them what it must stop) -----
# No history: only one commit, made here. Tests, documents and the development realm with its demo people stay out.
files() {
  git -C "$ROOT" ls-tree -r --name-only HEAD |
    grep -E '^(deploy|installer|dev/postgres|dev/keycloak/themes)/|^dev/docker-compose\.yml$|^omni-flows/package\.json$|^THIRD_PARTY_NOTICES\.md$|/(migrate|migrations|alembic/versions)/[^/]+$' |
    grep -vE '^(deploy|installer)/(tests|load)/|^installer/build-package\.sh$|/(spec|tests|node_modules)/'
}
release_files() { # release_files <folder>: sets RELEASE
  local tree=$1 list
  mkdir -p "$tree"
  mapfile -t list < <(files)
  git -C "$ROOT" --literal-pathspecs archive --format=tar HEAD -- "${list[@]}" | tar -x -C "$tree"
  echo "$VERSION" >"$tree/VERSION"
  git init -q --bare "$T/release.git"
  # The same files give the same commit, whoever makes it and when.
  (
    export GIT_DIR="$T/release.git" GIT_WORK_TREE="$tree" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
    export GIT_AUTHOR_NAME="Fonex Omni" GIT_AUTHOR_EMAIL=package@localhost GIT_AUTHOR_DATE="2000-01-01T00:00:00Z"
    export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL" GIT_COMMITTER_DATE="$GIT_AUTHOR_DATE"
    git add -A -f "$tree"
    git commit -qm "Fonex Omni $VERSION"
    git branch -f package
  )
  RELEASE=$(git --git-dir="$T/release.git" rev-parse package)
}

# --- images -----------------------------------------------------------------------------------------------------------------
# shellcheck disable=SC2034,SC2317 # used by the functions that eval brings in
build_images() {
  local REL="$T/src" CA_FILE="" base
  mkdir -p "$REL/$RELEASE"
  git -C "$ROOT" archive HEAD chatwoot omni-ai omni-flows omni-voice omni-web widget dev deploy | tar -x -C "$REL/$RELEASE"
  # The same commands as on a server that builds for itself (fonex-deploy.sh). The web app then has no address of its own:
  # without VITE_OIDC_AUTHORITY it uses the one in the browser.
  env_value() { :; }
  renew_bases() { :; } # below, always
  eval "$(sed -n '/^with_ca() {/,/^}/p; /^build_one() {/,/^}/p; /^build_all() {/,/^}/p' "$ROOT/deploy/fonex-deploy.sh")"
  for base in $(cat "$REL/$RELEASE"/dev/docker/{omni-core,widget}.Dockerfile "$REL/$RELEASE"/deploy/docker/*.Dockerfile \
    "$REL/$RELEASE"/omni-{ai,flows,voice}/Dockerfile | awk 'toupper($1) == "FROM" && $2 ~ /:/ {print $2}' | sort -u); do
    docker pull -q "$base" >/dev/null
  done
  build_all "$RELEASE"
}
image_names() { # image_names <folder>: every image that the compose files name, ours and those of others
  local name
  for name in $(grep -ohE '\$\{[A-Z_]+:\?' "$1/deploy/docker-compose.server.yml" "$1/dev/docker-compose.yml" | tr -dc 'A-Z_\n' | sort -u); do
    echo "$name=x"
  done >"$T/env"
  TAG=$RELEASE IMAGE_PREFIX=$IMAGE_PREFIX PUBLIC_URL=https://x.invalid docker compose --profile code --env-file "$T/env" \
    -f "$1/dev/docker-compose.yml" -f "$1/deploy/docker-compose.server.yml" config --images | sort -u
}

# --- programs for a server without internet: Ubuntu's own packages, with everything they need -------------------------------------
programs() { # programs <folder>
  mkdir -p "$1"
  # shellcheck disable=SC2016 # runs in the container
  docker run --rm -v "$1:/debs" ubuntu:24.04 bash -euc '
    export DEBIAN_FRONTEND=noninteractive
    apt-get -qq update
    apt-get -qq install -y --download-only --no-install-recommends -o Dir::Cache::archives=/debs \
      docker.io docker-compose-v2 git jq rsync zstd openssl curl python3 ca-certificates >/dev/null
    rm -rf /debs/partial /debs/lock
    apt-get -qq install -y --no-install-recommends dpkg-dev >/dev/null 2>&1
    cd /debs && dpkg-scanpackages -m . >Packages 2>/dev/null
    chown -R "$1" /debs' _ "$(id -u):$(id -g)"
}

P="$OUT/$NAME"
mkdir -p "$P/deploy"
log "the files"
release_files "$T/tree"
log "version $VERSION is $RELEASE"
if [ -z "${FILES_ONLY:-}" ]; then
  log "the images: this takes 20 minutes or more"
  build_images
  image_names "$T/tree" >"$P/IMAGES"
  [ "$(grep -c "^$IMAGE_PREFIX/" "$P/IMAGES")" -ge 6 ] || { echo "not every image has a name" >&2; exit 1; }
  while IFS= read -r image; do
    case "$image" in "$IMAGE_PREFIX"/*) ;; *) docker pull -q "$image" >/dev/null </dev/null ;; esac
  done <"$P/IMAGES"
  mapfile -t images <"$P/IMAGES"
  docker save "${images[@]}" | zstd -q -T0 -10 -o "$P/images.tar.zst"
  log "the programs"
  programs "$P/debs"
else
  echo "$IMAGE_PREFIX/omni-core:$RELEASE" >"$P/IMAGES"
  zstd -q -o "$P/images.tar.zst" </dev/null
fi
echo "$VERSION" >"$P/VERSION"
echo "$RELEASE" >"$P/RELEASE"
git --git-dir="$T/release.git" bundle create -q "$P/release.bundle" package
cp -r "$T/tree/installer" "$P/installer"
cp "$T/tree/deploy/lib-db.sh" "$P/deploy/" # product.sh checks the name of the server with it, before anything is installed
cp "$T/tree/installer/README.md" "$T/tree/THIRD_PARTY_NOTICES.md" "$P/"
# shellcheck disable=SC2016 # written into the file
printf '#!/bin/sh\n# See README.md, or: sudo sh install.sh --help\nexec bash "$(dirname "$0")/installer/install.sh" "$@"\n' >"$P/install.sh"

# Only what is in the commit goes in. This is a last look at the names of files that hold secrets or data.
odd=$(find "$P" "$T/tree" -type f \( -name '.env' -o -name '*.key' -o -name '*.pem' -o -name '*.lic' -o -name '*.dump' -o -name '*.enc' \))
[ -z "$odd" ] || { echo "these files must not be in a package: $odd" >&2; exit 1; }

[ -z "$SIGN" ] || openssl pkey -in "$SIGN" -pubout -out "$P/package.pub"
(cd "$P" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | tr '\n' '\0' | xargs -0 sha256sum >"$T/sums" && cp "$T/sums" SHA256SUMS)
[ -z "$SIGN" ] || openssl pkeyutl -sign -inkey "$SIGN" -rawin -in "$P/SHA256SUMS" -out "$P/SHA256SUMS.sig"
tar -C "$OUT" --owner=0 --group=0 -cf "$OUT/$NAME.tar" "$NAME"
(cd "$OUT" && sha256sum "$NAME.tar" >"$NAME.tar.sha256")
rm -rf -- "${P:?}"
log "DONE: $OUT/$NAME.tar ($(du -h "$OUT/$NAME.tar" | cut -f1))"
