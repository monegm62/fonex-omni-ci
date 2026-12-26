# shellcheck shell=bash
# Part of run.sh: from the owner's row in the database to a new, empty server. On the throwaway PostgreSQL of database.sh.
TOOLS="$DEPLOY/tests/owner-tools.py"
MIGRATION=$(cat "$ROOT"/chatwoot/engines/omni_core/db/migrate/*_create_omni_backup_settings.rb "$ROOT"/chatwoot/engines/omni_core/db/migrate/*_create_omni_mail_settings.rb)
DB=fonex_owner_test
export PG_CONTAINER="${OPS_TEST_PG_CONTAINER:-}" STORAGE_DIR="$T/old/storage" CORE_CONTAINER="" KEYCLOAK_CONTAINER="" OMNI_SECRETS_KEY="demo secrets key"
unset BACKUP_DIR BACKUP_COPY_TO
new_home old
export BACKUP_KEY_FILE="$T/old/backup.key"
printf 'POSTGRES_USER=%s\nPOSTGRES_DB=%s\nMARK=from-the-old-server\n' "$PGUSER" "$DB" >"$SITE/.env"
OST="$FONEX_DEPLOY_HOME/state"
backup() { bash "$DEPLOY/backup.sh" "$@"; }
admin() { psql -qAtX -v ON_ERROR_STOP=1 -d "$DB" -c "$1"; }
encrypted() { # as Omni::SecretBox does
  ruby -ropenssl -e 'c = OpenSSL::Cipher.new("aes-256-gcm").encrypt; c.key = OpenSSL::Digest::SHA256.digest(ENV["OMNI_SECRETS_KEY"]); iv = c.random_iv
    d = c.update($stdin.read.chomp) + c.final; print "v1:" + [iv + c.auth_tag(16) + d].pack("m0")'
}
password() { admin "UPDATE omni.backup_settings SET encrypted_recovery = '$(python3 "$TOOLS" recovery "$1" | encrypted)'"; }
newest() { find "$FONEX_DEPLOY_HOME/backups/daily" -name 'fonex-*.tar.enc' | sort | tail -1; }
hidden() { BACKUP_KEY_FILE="$T/no.key" "$@"; } # as on a server that never had the key file

for column in $(grep -oE '\b[sp]\.[a-z_]+' "$DEPLOY/lib-owner.sh" | grep -vE '\.(id|sh|py)$' | sed 's/^..//' | sort -u) server_state server_seen_at; do
  expect "owner: the app has the column $column" grep -qE ":$column\b" <<<"$MIGRATION"
done

dropdb --if-exists --force "$DB" && createdb "$DB"
psql -qX -v ON_ERROR_STOP=1 -d "$DB" >/dev/null <<'SQL'
CREATE SCHEMA omni;
CREATE TABLE public.accounts (id serial PRIMARY KEY, name text);
INSERT INTO public.accounts (name) VALUES ('one'), ('two');
CREATE TABLE omni.mail_settings (id serial PRIMARY KEY, account_id bigint, enabled boolean, host text, port int, security text, username text,
  encrypted_password text, sender_name text, sender_email text);
SQL
mkdir -p "$STORAGE_DIR/ab" && echo a-photo >"$STORAGE_DIR/ab/one"

# The version that runs here, from a repository that a new server can reach.
code="$T/code"
mkdir -p "$code"/{chatwoot,omni-ai,omni-flows,omni-voice,widget,dev/docker,dev/keycloak/themes,deploy/docker,deploy/keycloak}
for file in dev/docker/{omni-core,widget}.Dockerfile omni-{ai,flows,voice}/Dockerfile deploy/docker/omni-web.Dockerfile dev/keycloak/themes/x deploy/keycloak/x chatwoot/x widget/x; do
  echo "FROM scratch" >"$code/$file"
done
git init -q "$code" && git -C "$code" add -A && git -C "$code" -c user.name=t -c user.email=t@example.com commit -qm x
RAN=$(git -C "$code" rev-parse HEAD)
echo "$RAN" >"$OST/current"
sed -i "s#^REPO_SSH=.*#REPO_SSH=$code#" "$FONEX_DEPLOY_HOME/deploy.conf"

refuse "owner: a server without the table and without a key file is as before" backup run
expect "owner: says what to do" has "$T/out" "create it once"
openssl rand -base64 48 >"$BACKUP_KEY_FILE"
expect "owner: a backup without any choice" backup run
expect "owner: is the kind of before" test "$(head -c 8 "$(newest)")" = Salted__
cp "$(newest)" "$T/before.tar.enc"
expect "owner: nothing to do without the table" bash "$DEPLOY/owner-requests.sh"

psql -qX -v ON_ERROR_STOP=1 -d "$DB" >/dev/null <<'SQL'
CREATE TABLE omni.backup_settings (id serial PRIMARY KEY, place text, place_settings jsonb DEFAULT '{}', encrypted_place_secret text, confirmed_host_key text,
  place_test int DEFAULT 0, alert_emails jsonb DEFAULT '[]', alert_test int DEFAULT 0, encrypted_recovery text, server_state jsonb DEFAULT '{}', server_seen_at timestamp);
SQL
sleep 1
expect "owner: a card nobody opened changes nothing" backup run
expect "owner: the kind of before" test "$(head -c 8 "$(newest)")" = Salted__
admin "INSERT INTO omni.backup_settings DEFAULT VALUES"
rm -f "${BACKUP_KEY_FILE:?}"
expect "owner: no password, no first backup" backup first
expect "owner: none was made" test "$(head -c 8 "$(newest)")" = Salted__
password 'the first password'
sleep 1
(flock 9; backup first 9>&-; newest >"$T/while-locked") 9>"$FONEX_DEPLOY_HOME/.lock"
expect "owner: never beside a deployment or another backup" test "$(head -c 8 "$(cat "$T/while-locked")")" = Salted__
BACKUP_KEEP_FREE_GB=999999 refuse "owner: the first backup needs room too" backup first
expect "owner: is not tried every 20 seconds" backup first
expect "owner: and is not there" test "$(head -c 8 "$(newest)")" = Salted__
rm "$OST/first-backup"
expect "owner: a backup soon after the first password; nobody makes a key file" backup first
expect "owner: the card heard that it runs" test "$(admin "SELECT server_state #>> '{backup,code}' FROM omni.backup_settings")" = running
count=$(find "$FONEX_DEPLOY_HOME/backups/daily" -name 'fonex-*.tar.enc' | wc -l)
sleep 1
expect "owner: once" backup first
expect "owner: no second one" test "$(find "$FONEX_DEPLOY_HOME/backups/daily" -name 'fonex-*.tar.enc' | wc -l)" = "$count"
expect "owner: the server made it" test -s "$BACKUP_KEY_FILE"
expect "owner: for itself alone" test "$(stat -c %a "$BACKUP_KEY_FILE")" = 600
FIRST="$T/first.tar.enc" # a copy: the server keeps one backup of each day
cp "$(newest)" "$FIRST"
expect "owner: what was read is for the server alone" test "$(stat -c %a "$OST/owner-choices.json")" = 600
expect "owner: the test restore needs nobody" backup verify
expect "owner: when it was proved" grep -q ^OK "$OST/verified-status"
with() { printf '%s\n' "$1" | hidden backup unpack "$2" "$3"; }
expect "owner: the backup and the password are enough" with 'the first password' "$FIRST" "$T/u1"
refuse "owner: another password is not" with 'the second password' "$FIRST" "$T/u2"
refuse "owner: a backup from before the first password needs the key file" with 'the first password' "$T/before.tar.enc" "$T/u3"

# --- a new password, and a secret the script cannot open
password 'the second password'
sleep 1
expect "owner: a backup after the change" backup run
SECOND=$(newest)
expect "owner: opens with the new password" with 'the second password' "$SECOND" "$T/u4"
refuse "owner: not with the old one, which may have leaked" with 'the first password' "$SECOND" "$T/u5"
expect "owner: the older one still opens with the password of its time" with 'the first password' "$FIRST" "$T/u6"
expect "owner: and with the key file" backup unpack "$FIRST" "$T/u7"
expect "owner: the password is in no file of the server" bash -c '! grep -rlE "the (first|second) password" "$1" "$2"' _ "$FONEX_DEPLOY_HOME" "$SITE"

# --- the place, the card, and a database that does not answer
disk=$(mktemp -d /dev/shm/fonex-test.XXXXXX)
admin "UPDATE omni.backup_settings SET place = 'folder', place_settings = '{\"folder\":\"$disk\"}', place_test = 1"
expect "owner: the script looks" bash "$DEPLOY/owner-requests.sh"
state() { admin "SELECT server_state FROM omni.backup_settings" | jq -e "$1"; }
expect "owner: the card hears of the test" state '.place_test.ok and .place_test.id == 1'
expect "owner: and of the newest backup" state '.newest.bytes > 4096 and .newest.password and .backup.ok and .proved_at > 0'
sleep 1
expect "owner: a backup to the place" backup run
expect "owner: is there" cmp "$(newest)" "$disk/$(basename "$(newest)")"
sleep 1
PGPORT=1 expect "owner: without the database the last choices stay" bash -c '. "$1/lib-db.sh"; load_config; . "$1/lib-owner.sh"; PG_CONTAINER=""; load_choices; [ "$(owner_place)" = folder ] && [ -n "$(opened recovery)" ]' _ "$DEPLOY"
# One secret that cannot be read does not hold up the other choices.
admin "UPDATE omni.backup_settings SET encrypted_place_secret = 'v1:AAAA', alert_emails = '[\"new@example.com\"]'"
bash "$DEPLOY/owner-requests.sh"
expect "owner: the choices beside an unreadable secret count" jq -e '.choices.emails == ["new@example.com"] and (.opened.recovery | length > 10)' "$OST/owner-choices.json"
expect "owner: the card hears which secret it is" state '.unreadable == ["secret"] and (.stale | not)'
admin "UPDATE omni.backup_settings SET encrypted_place_secret = NULL, alert_emails = '[\"newer@example.com\"]', encrypted_recovery = encrypted_recovery"
bash "$DEPLOY/owner-requests.sh"
expect "owner: and that it is over" state '.unreadable == []'
admin "UPDATE omni.backup_settings SET encrypted_place_secret = 'v1:BBBB'"
OMNI_SECRETS_KEY="" bash "$DEPLOY/owner-requests.sh"
expect "owner: the card hears when nothing can be read and the earlier choices stay" state '.stale'
admin "UPDATE omni.backup_settings SET encrypted_place_secret = NULL"
# A full disk where the choices are kept: the backup goes on with what it read.
mkdir -p "$T/no-mv"
printf '#!/bin/bash\ncase "$*" in *owner-choices*) exit 1 ;; esac\nexec %s "$@"\n' "$(command -v mv)" >"$T/no-mv/mv" && chmod +x "$T/no-mv/mv"
admin "UPDATE omni.backup_settings SET alert_emails = '[]'"
sleep 1
PATH="$T/no-mv:$PATH" expect "owner: choices that cannot be kept do not stop a backup" backup run
expect "owner: and nothing is left of them" test -z "$(find "$OST" -name 'owner-choices.json.*')"
OMNI_SECRETS_KEY=other
password 'the third password'
OMNI_SECRETS_KEY="demo secrets key"
refuse "owner: a password the script cannot read is not passed over in silence" backup run
expect "owner: the alert hears of it" has "$OST/backup-status" "backup password"
bash "$DEPLOY/owner-requests.sh"
expect "owner: the card too" state '.backup.code == "password"'
admin "UPDATE omni.backup_settings SET place_settings = '{\"folder\":\"/no/such/disk\"}'"
password 'the second password'
sleep 1
refuse "owner: a place that is gone" backup run
expect "owner: is said" has "$OST/backup-status" "the copy failed: not_mounted"
bash "$DEPLOY/owner-requests.sh"
expect "owner: the card knows that only the copy failed" state '.backup.copy and .backup.code == "not_mounted"'
mkdir -p "$T/deploy-conf"
echo "BACKUP_COPY_TO=\"$T/deploy-conf\"" >>"$FONEX_DEPLOY_HOME/deploy.conf"
mkdir -p "$T/certs" && echo a-certificate >"$T/certs/one"
echo "BACKUP_EXTRA_PATHS=\"$T/certs\"" >>"$FONEX_DEPLOY_HOME/deploy.conf"
sleep 1
expect "owner: a place in deploy.conf wins" backup run
expect "owner: is used" test -f "$T/deploy-conf/$(basename "$(newest)")"
bash "$DEPLOY/owner-requests.sh"
expect "owner: the card says so" state '.place_on_server'

# --- a value with an end of a statement in it stays a value
echo "FAILED 1 x'; DROP TABLE public.accounts; -- \$(touch $PWNED) \\" >"$OST/backup-status"
bash "$DEPLOY/owner-requests.sh"
expect "owner: a strange text reaches the card as text" state '.backup.text | contains("DROP TABLE")'
expect "owner: and does nothing" test "$(admin "SELECT count(*) FROM public.accounts")" = 2
expect "owner: nothing was run" test ! -e "$PWNED"

# --- the server is gone: a new machine, one file and the password -------------------
LAST="$T/usb/$(basename "$(newest)")"
mkdir -p "$T/usb" && cp "$(newest)" "$T/usb/"
oldhome=$FONEX_DEPLOY_HOME oldsite=$SITE
mv "$T/old" "$T/burnt"
dropdb --force "$DB" && createdb "$DB"
rm -r -- "${disk:?}"
export FONEX_DEPLOY_HOME="$T/new/home" STORAGE_DIR="$T/new/storage" BACKUP_KEY_FILE="$T/new/backup.key"
mkdir -p "$T/new/storage"
# A stand-in for docker and the repository: what is built and started is written down. The database is the real one.
real_docker=$(command -v docker || true)
mkdir -p "$T/stand-in"
cat >"$T/stand-in/docker" <<SH
#!/usr/bin/env bash
if [ -n "${PG_CONTAINER:-none}" ] && [ "\$1 \$3" = "exec ${PG_CONTAINER:-none}" ]; then exec "$real_docker" "\$@"; fi
[ "\$1" != inspect ] || { echo KC_DB=dev-file; exit; }
[ "\$1" != ps ] || exit 0
[[ "\$*" != *"config --services" ]] || { printf '%s\\n' postgres redis keycloak nginx omni-core; exit; }
echo "\$*" >>"$T/docker-calls"
[ ! -e "$T/no-internet" ] || [ "\$1" != build ] || exit 1
[ ! -e "$T/no-start" ] || [ "\${*: -1}" != start ] || exit 1
SH
chmod +x "$T/stand-in/docker"
rescue() { printf '%s\n' "$1" | PATH="$T/stand-in:$PATH" bash "$DEPLOY/new-server.sh" "$LAST"; }
refuse "new server: a wrong password" rescue 'the first password'
expect "new server: changed nothing" test ! -e "$FONEX_DEPLOY_HOME/deploy.conf"
mv "$T/certs" "$T/burnt-certs"
# The power fails while the settings are unpacked.
cat >"$T/stand-in/tar" <<SH
#!/usr/bin/env bash
if [ -e "$T/tar-fails" ] && [[ "\$*" = *-xpf*/site.tar* ]]; then echo half >"$oldsite/half"; exit 1; fi
exec "$(command -v tar)" "\$@"
SH
chmod +x "$T/stand-in/tar"
touch "$T/tar-fails"
refuse "new server: stops while the settings are unpacked" rescue 'the second password'
rm "$T/tar-fails"
refuse "new server: certificates from outside the product come first" rescue 'the second password'
expect "new server: it shows the command" has "$T/out" "sudo tar -C / -xpf $FONEX_DEPLOY_HOME/extra.tar"
expect "new server: which puts them back" tar -C / -xpf "$FONEX_DEPLOY_HOME/extra.tar"
expect "new server: they are there" has "$T/certs/one" a-certificate
touch "$T/no-internet"
refuse "new server: stops half way" rescue 'the second password'
# As if the first start had used another file: its settings must not stay under the data of this one.
echo "unpacked of-another-file" >"$FONEX_DEPLOY_HOME/state/new-server"
echo MARK=from-another-file >"$oldsite/.env"
refuse "new server: another file, and it stops half way again" rescue 'the second password'
expect "new server: the settings are those of the file given now" has "$oldsite/.env" MARK=from-the-old-server
rm "$T/no-internet"
: >"$T/docker-calls"
refuse "new server: started again with a wrong password" rescue 'the first password'
expect "new server: is told before anything is built" hasnt "$T/docker-calls" build
# This time the restore says that accounts were left out (its exit code 44), and the start fails.
cp -r "$DEPLOY" "$T/deploy3"
sed -i "s/^  log \"restore done.*/  exit 44/" "$T/deploy3/backup.sh"
touch "$T/no-start"
refuse "new server: the product does not start" env DEPLOY="$T/deploy3" bash -c 'printf "%s\n" "the second password" | PATH="$1:$PATH" bash "$DEPLOY/new-server.sh" "$2"' _ "$T/stand-in" "$LAST"
expect "new server: the command to start it is shown" has "$T/out" "./fonex-deploy.sh compose start"
expect "new server: accounts that were left out are told, and stop nothing" has "$T/out" "WARNING"
rm "$T/no-start"
admin "INSERT INTO public.accounts (name) VALUES ('newer')"
refuse "new server: started again it does not put the old backup over new data" rescue 'the second password'
expect "new server: the new data is there" test "$(admin "SELECT count(*) FROM public.accounts WHERE name = 'newer'")" = 1
admin "DELETE FROM public.accounts WHERE name = 'newer'"
expect "new server: the command it showed" env PATH="$T/stand-in:$PATH" bash "$FONEX_DEPLOY_HOME/fonex-deploy.sh" compose start
expect "new server: the settings are whole" has "$oldsite/.env" MARK=from-the-old-server
expect "new server: the version of the old server is built" has "$T/docker-calls" "build -q -t fx/omni-core:$RAN"
expect "new server: first the database alone" has "$T/docker-calls" "up -d postgres redis"
expect "new server: at the end everything starts, and no container is made anew" bash -c 'tail -2 "$1" | grep -q " start$" && ! grep -q "recreate\|up -d$" "$1"' _ "$T/docker-calls"
expect "new server: the files of Keycloak" test -d "$FONEX_DEPLOY_HOME/keycloak/themes"
expect "new server: the rows" test "$(admin "SELECT string_agg(name, ',' ORDER BY id) FROM public.accounts")" = one,two
expect "new server: the files" test "$(cat "$STORAGE_DIR/ab/one")" = a-photo
expect "new server: the settings" has "$FONEX_DEPLOY_HOME/deploy.conf" "PROJECT=fx"
expect "new server: the secrets in their folder" has "$oldsite/.env" MARK=from-the-old-server
expect "new server: ended" test ! -e "$FONEX_DEPLOY_HOME/state/new-server"
refuse "new server: a server with the product is not touched" rescue 'the second password'
sed -i '/^BACKUP_COPY_TO=/d' "$FONEX_DEPLOY_HOME/deploy.conf"
admin "UPDATE omni.backup_settings SET place = NULL"
backup run >"$T/out" 2>&1
expect "new server: its next backup makes its own key file" test -s "$BACKUP_KEY_FILE"
expect "new server: and says so" has "$T/out" "a new key file was made"
expect "new server: and opens with the same password" with 'the second password' "$(newest)" "$T/u8"
: "$oldhome"
dropdb --force "$DB"
unset -f backup admin password newest hidden with state rescue
