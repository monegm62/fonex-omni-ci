#!/usr/bin/env bash
# The whole way with real images: package, install, sign-in page, run again, update, rollback, backup, uninstall, restore.
# ONLY on a machine that is thrown away afterwards (CI): it installs the product there as root.
#   sudo OPS_TEST_DISPOSABLE_SERVER=1 bash installer/tests/whole.sh <folder with 30 GB free>
set -uo pipefail
[ "${OPS_TEST_DISPOSABLE_SERVER:-}" = 1 ] && [ "$(id -u)" = 0 ] || { echo "only as root on a machine that is thrown away: see the first lines"; exit 1; }
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
W=${1:?a folder with room}
FAILS=0
step() { # step <name> <command>
  local name=$1 start=$SECONDS
  shift
  if "$@"; then echo "ok   whole: $name ($((SECONDS - start)) s)"; else echo "FAIL whole: $name"; FAILS=$((FAILS + 1)); fi
}
need() { step "$@"; [ $FAILS = 0 ] || { look; exit 1; }; }
D=/home/fonex/fonex-omni-deploy
look() { docker ps -a; for c in $(docker ps -aq --filter label=com.docker.compose.project=fonex); do docker logs --tail 30 "$c" 2>&1 | cut -c1-300; done; }
NAME=omni.example.test
git config --global --add safe.directory "$ROOT"
git config --global user.name t && git config --global user.email t@example.com

need "the package is made" bash "$ROOT/installer/build-package.sh" 1.0.0 "$W"
# The programs for a server without internet: a clean Ubuntu without any network takes them.
mkdir -p "$W/a" && tar -C "$W/a" -xf "$W/fonex-omni-1.0.0.tar" && rm "$W/fonex-omni-1.0.0.tar"
P="$W/a/fonex-omni-1.0.0"
step "the programs install without a network" docker run --rm --network none -v "$P/debs:/debs:ro" ubuntu:24.04 bash -euc '
  mkdir -p /l/partial && echo "deb [trusted=yes] file:/debs ./" >/source.list # not in /l: apt clears that folder
  a="apt-get -qq -o Dir::Etc::SourceList=/source.list -o Dir::Etc::SourceParts=/dev/null -o Dir::State::Lists=/l"
  $a update && DEBIAN_FRONTEND=noninteractive $a install -y --no-install-recommends docker.io docker-compose-v2 git jq rsync zstd openssl curl python3 >/dev/null
  docker compose version'
# From here no image can come from anywhere but the package.
docker system prune -af >/dev/null
# From here the machine is like an empty server: Docker and jq come out of the package too.
systemctl stop docker.socket docker containerd
DEBIAN_FRONTEND=noninteractive apt-get -qq purge -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin docker-ce-rootless-extras jq >/dev/null 2>&1
rm -rf /var/lib/docker /var/lib/containerd /usr/libexec/docker /usr/local/lib/docker
hash -r
step "no Docker and no jq are left here" sh -c '! command -v docker && ! command -v jq'
echo "127.0.0.1 registry-1.docker.io auth.docker.io quay.io ghcr.io" >>/etc/hosts

need "install" bash "$P/install.sh" --small --name "$NAME" --owner-email owner@example.com --owner-name "Owner Demo" </dev/null
page() { curl -fsSk -m 20 --connect-to ::127.0.0.1: "https://$NAME/auth/realms/fonex-omni/protocol/openid-connect/auth?client_id=omni-web&response_type=code&scope=openid&redirect_uri=https://$NAME/app/auth/callback&code_challenge=0123456789012345678901234567890123456789012&code_challenge_method=S256" | grep -q 'type="password"'; }
step "the sign-in page takes the way back to the app" page
step "the web app has no address of the build in it" sh -c 'docker exec fonex-omni-web-1 test -s /srv/app/index.html && ! docker exec fonex-omni-web-1 grep -rlE "localhost:8088/auth|x\.invalid" /srv/app'
step "the check is good" omnictl check
# The backup of the first minutes may still run, and there is no second place yet.
step "health: nothing but the backups" sh -c 'omnictl health >/tmp/health; sed -n 1p /tmp/health | grep -qE "^20[0-9-]+ [0-9:]+$" && [ "$(wc -l </tmp/health)" -ge 2 ] && ! sed 1d /tmp/health | grep -vE "^(backup|verify)|^ok$" | grep .'
before=$(sha256sum "$D/site/.env")
step "again, without the package" omnictl setup
step "the same keys" [ "$before" = "$(sha256sum "$D/site/.env")" ]
no_secret_in_log() { ! sed -n 's/^[A-Z_]*\(SECRET\|PASSWORD\|KEY\)[A-Z_]*=\(.\{20,\}\)$/\2/p' "$D/site/.env" | grep -qFf - /var/log/fonex-omni/install.log; }
step "no secret in the log" no_secret_in_log
step "a new password for the owner" sh -c 'omnictl new-password | grep -q "One-time password for owner@example.com"'
step "mail settings" sh -c "echo | runuser -u fonex -- env HOME=/home/fonex bash $D/releases/\$(cat $D/state/current)/installer/product.sh mail mail.example.com 587 '' no-reply@example.com"
step "another address" omnictl address chat.example.test
NAME=chat.example.test
step "the sign-in page at the new address" page
step "a backup, and its test" omnictl backup

# --- update and back: the second package has the images of the first, under its own names --------------------------
second() {
  local Q="$W/b/fonex-omni-1.1.0" old new image
  mkdir -p "$Q" && ln "$P/images.tar.zst" "$Q/" && cp -rl "$P/debs" "$Q/debs" &&
    (cd "$P" && cp -r IMAGES installer deploy install.sh README.md THIRD_PARTY_NOTICES.md "$Q/") || return 1
  old=$(cat "$P/RELEASE")
  git clone -q "$P/release.bundle" -b package "$W/tree" || return 1
  echo 1.1.0 >"$W/tree/VERSION"
  git -C "$W/tree" commit -qam "1.1.0" && git -C "$W/tree" bundle create -q "$Q/release.bundle" package || return 1
  new=$(git -C "$W/tree" rev-parse HEAD)
  sed -i "s/$old/$new/" "$Q/IMAGES"
  for image in $(grep "$new" "$Q/IMAGES"); do docker tag "${image/$new/$old}" "$image"; done
  echo 1.1.0 >"$Q/VERSION" && echo "$new" >"$Q/RELEASE"
  (cd "$Q" && find . -type f ! -name SHA256SUMS | sort | tr '\n' '\0' | xargs -0 sha256sum >"$W/sums" && cp "$W/sums" SHA256SUMS)
}
step "a second package" second
step "update" omnictl update "$W/b/fonex-omni-1.1.0"
step "the new version runs" [ "$(omnictl version)" = 1.1.0 ]
step "rollback" omnictl rollback
step "the old version runs" [ "$(omnictl version)" = 1.0.0 ]

# --- the server is gone, and comes back -----------------------------------------------------------------------------
cp "$(ls "$D"/backups/daily/fonex-*.tar.enc | tail -1)" "$W/backup.tar.enc"
cp /home/fonex/.fonex-omni-backup.key "$W/backup.key"
key=$(grep ^OMNI_SECRETS_KEY= "$D/site/.env")
people() { docker exec fonex-postgres-1 psql -qAtX -U fonex -d fonex_omni -c 'SELECT u.email FROM omni.installation i JOIN users u ON u.id = i.owner_user_id'; }
step "uninstall with all data" omnictl uninstall --delete-data --delete-backups --yes "$NAME"
step "nothing of it is left" sh -c '[ -z "$(docker ps -aq --filter label=com.docker.compose.project=fonex)$(docker volume ls -q --filter label=com.docker.compose.project=fonex)" ] && [ ! -e /home/fonex/fonex-omni-deploy ]'
step "restore on the empty server" bash "$P/install.sh" --small --restore "$W/backup.tar.enc" --backup-key "$W/backup.key" </dev/null
step "the old keys" grep -qxF "$key" "$D/site/.env"
step "the owner is back" [ "$(people)" = owner@example.com ]
step "the sign-in page again" page
[ $FAILS = 0 ] || look
exit $((FAILS > 0))
