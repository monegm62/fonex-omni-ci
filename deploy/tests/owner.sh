# shellcheck shell=bash
# Part of run.sh: what the owner chose in the product, without a database: the scripts use the last choices they read.
if ! command -v python3 >/dev/null || ! command -v ruby >/dev/null; then
  bad "owner: needs python3 and ruby"
  return
fi
TOOLS="$DEPLOY/tests/owner-tools.py"
new_home owner
: >"$SITE/.env"
OST="$FONEX_DEPLOY_HOME/state"
export PWNED="$T/pwned"
PIDS=()
# The test box has one disk: folders in /dev/shm stand for others.
mkdir -p "$T/disks"
cat >"$T/disks/findmnt" <<'SH'
#!/bin/sh
for dir; do :; done
case "$dir" in
  /dev/shm/fonex-same*) echo "ext4 /dev/main2" ;;
  /dev/shm/fonex-test*) echo "ext4 /dev/demo1" ;;
  /dev/shm*) echo "tmpfs tmpfs" ;;
  *) echo "ext4 /dev/main1" ;;
esac
SH
cat >"$T/disks/lsblk" <<'SH'
#!/bin/sh
for dev; do :; done
case "$dev" in /dev/demo1) printf 'demo1 part\ndemo disk\n' ;; /dev/main*) printf 'root lvm\nmain disk\n' ;; *) exit 1 ;; esac
SH
chmod +x "$T/disks/findmnt" "$T/disks/lsblk"
export PATH="$T/disks:$PATH"
free_port() { python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }
wait_for() { for _ in $(seq 1 50); do ! (: <>"/dev/tcp/127.0.0.1/$1") 2>/dev/null || return 0; sleep 0.1; done; return 1; }
chosen() { # chosen <choices> [opened secrets]: as if they had been read before the database went away
  jq -cn --argjson c "$1" --argjson o "${2:-"{}"}" '{choices: $c, opened: $o}' >"$OST/owner-choices.json"
}
owner() { # owner <function> [arguments]: one function of the library, with no database
  bash -c '. "$1/lib-db.sh"; load_config; BACKUP_DIR="$HOME_DIR"; ALERT_NAME=Fonex; . "$1/lib-owner.sh"
    sql() { return 1; }; load_choices; shift; "$@"; rc=$?; echo "code=$PLACE_CODE$MAIL_CODE"; exit $rc' _ "$DEPLOY" "$@"
}
code() { grep -qx "code=$1" "$T/out" || { cat "$T/out"; return 1; }; }

# --- the head of a backup
expect "password: the app and the script make the same of it" diff \
  <(python3 "$TOOLS" recovery "$(jq -r .password "$DEPLOY/tests/recovery-vector.json")" 131072 "$(jq -r .salt "$DEPLOY/tests/recovery-vector.json")" | jq -S '{public, seal}') \
  <(jq -S '{public, seal}' "$DEPLOY/tests/recovery-vector.json")
box() { python3 -I "$DEPLOY/backup-box.py" "$@"; }
sealed() { # sealed <file> <password> <text>
  mkdir -p "$T/box"
  python3 "$TOOLS" recovery "$2" >"$T/box/owner.json"
  box start "$T/box" "$T/box.key" <"$T/box/owner.json" && { head -c 4096 /dev/zero; printf '%s' "$3"; } >"$1" && box finish "$1" "$T/box"
}
openssl rand -base64 48 >"$T/box.key"
expect "password: a head" sealed "$T/one" 'my demo password' body
with_password() { printf '%s\n' "$1" | box password "$2" "$T/box/opened"; }
expect "password: opens it" with_password 'my demo password' "$T/one"
with_password 'my demo password' "$T/one" >"$T/out" 2>&1
expect "password: says when the backup was made" has "$T/out" "It was made on $(date -u +%Y-)"
expect "password: with the key of the file" cmp "$T/box/opened" "$T/box/file.key"
refuse "password: another one does not" with_password 'my demo passwort' "$T/one"
expect "password: says so" has "$T/out" "wrong password"
expect "password: not what was typed" hasnt "$T/out" passwort
expect "password: the server opens it with its key file" box key "$T/one" "$T/box.key" "$T/box/opened"
openssl rand -base64 48 >"$T/box2.key"
refuse "password: another key file does not" box key "$T/one" "$T/box2.key" "$T/box/opened"
printf X | dd of="$T/one" bs=1 seek=4097 conv=notrunc 2>/dev/null
refuse "password: a changed file is refused" with_password 'my demo password' "$T/one"
expect "password: says it was not made here" has "$T/out" "not made by your installation"
expect "password: and repeats no date that a stranger may have written" hasnt "$T/out" "It was made on"
# Somebody who has a backup knows the public half. He can lock a file of his own for it, but not seal it.
sealed "$T/two" 'my demo password' body
jq -c '.seal = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="' "$T/box/owner.json" >"$T/box/forged.json"
box start "$T/box" "$T/box2.key" <"$T/box/forged.json" && { head -c 4096 /dev/zero; echo "his data"; } >"$T/forged" && box finish "$T/forged" "$T/box"
refuse "password: a file made by a stranger is refused" with_password 'my demo password' "$T/forged"
sed '2s/"n": 4096/"n": 1073741824/' "$T/two" >"$T/huge"
refuse "password: a head that asks for all the memory is refused" with_password 'my demo password' "$T/huge"

# --- hostile values: nothing of them runs, and none becomes an option
hostile=('$(touch $PWNED)' '`touch $PWNED`' '; touch $PWNED ;' '|touch $PWNED' '-oProxyCommand=touch $PWNED' '--upload-file=/etc/passwd' $'a\ntouch $PWNED'
  "' ; touch \$PWNED ; '" '" ; touch $PWNED ; "' '../../etc' '/mnt/../etc' '/mnt/$HOME' 'a b' '*' '~' $'a\x01b' 'é')
for value in "${hostile[@]}"; do
  for shape in folder:folder ssh:address ssh:user ssh:folder s3:endpoint s3:bucket s3:folder s3:access_key; do
    jq -cn --arg v "$value" --arg place "${shape%:*}" --arg field "${shape#*:}" '{choices: {place: $place, place_test: 1,
      settings: ({folder: "/backups", address: "127.0.0.1:1", user: "demo", endpoint: "http://127.0.0.1:1", bucket: "demo-bucket", access_key: "DEMOKEY"} + {($field): $v})},
      opened: {secret: "x"}} | if $place != "folder" and $field != "folder" then .choices.settings.folder = "backups" else . end'
  done
  jq -cn --arg v "$value" '{choices: {place: $v, place_test: $v, alert_test: $v, host_key: $v, emails: [$v, "a@example.com" + $v],
    mail: {host: $v, port: $v, security: $v, sender_email: $v, username: $v, sender_name: $v}}, opened: {mail: $v}}'
done >"$T/hostile"
hostile_all() { # each line as if it had been read from the database
  local line place shown
  while IFS= read -r line; do
    printf '%s\n' "$line" >"$STATE/owner-choices.json"
    load_choices
    MAIL_CODE="" place=$(jq -r .choices.place <<<"$line")
    test_place
    shown="$PLACE_CODE"
    if owner_mail "${line:0:200}"; then shown="$shown mail"; fi
    [ "$shown $MAIL_CODE $(owner_emails)" = "bad_settings no_mail_server " ] || echo "TOOK $line"
    [ "$place" = "$(owner_place)" ] || [ -z "$(owner_place)" ] || echo "TOOK $line"
  done
  return 0
}
export -f hostile_all
owner hostile_all <"$T/hostile" >"$T/out" 2>&1
expect "hostile: every value was tried" test "$(wc -l <"$T/hostile")" = $((${#hostile[@]} * 9))
refused() { ! grep TOOK "$T/out"; }
expect "hostile: every value is refused" refused
expect "hostile: nothing was run" test ! -e "$PWNED"
for broken in 'not json' '[]' '{"choices":[],"opened":7}' '{"choices":{"place":["ssh"],"settings":"x","emails":{"a":1}},"opened":{}}'; do
  echo "$broken" >"$OST/owner-choices.json"
  refuse "hostile: a broken file of choices is no place (${broken:0:12})" owner owner_place
done

# --- another disk
disk=$(mktemp -d /dev/shm/fonex-test.XXXXXX)
chosen "{\"place\":\"folder\",\"settings\":{\"folder\":\"$disk\"}}"
expect "disk: a file goes there, comes back and leaves" owner test_place
expect "disk: nothing stays" test -z "$(ls -A "$disk")"
chmod 500 "$disk"
if [ "$(id -u)" != 0 ]; then
  refuse "disk: no right to write" owner test_place
  expect "disk: is said" code no_write
fi
chmod 700 "$disk"
mkdir -p "$T/unplugged"
chosen "{\"place\":\"folder\",\"settings\":{\"folder\":\"$T/unplugged\"}}"
refuse "disk: a folder of the same disk is no second place" owner test_place
expect "disk: is said" code not_mounted

same=$(mktemp -d /dev/shm/fonex-same.XXXXXX) ram=$(mktemp -d /dev/shm/fonex-ram.XXXXXX)
chosen "{\"place\":\"folder\",\"settings\":{\"folder\":\"$same\"}}"
refuse "disk: another part of the same disk is no second place" owner test_place
expect "disk: is said" code same_disk
chosen "{\"place\":\"folder\",\"settings\":{\"folder\":\"$ram\"}}"
refuse "disk: the memory of the server is no disk" owner test_place
expect "disk: is said" code not_mounted
rmdir "$same" "$ram"

# A network folder whose server hangs: nothing that looks at it may wait for ever.
mkdir -p "$T/hung"
printf '#!/bin/sh\nexec sleep 300\n' >"$T/hung/df"
printf '#!/bin/sh\ncase "$*" in *fonex-hung*) exec sleep 300 ;; esac\nexec %s "$@"\n' "$(command -v stat)" >"$T/hung/stat"
chmod +x "$T/hung/df" "$T/hung/stat"
hung=$(mktemp -d /dev/shm/fonex-hung.XXXXXX)
within() { local from=$SECONDS most=$1; shift; PATH="$T/hung:$PATH" "$@"; local rc=$?; [ $((SECONDS - from)) -le "$most" ] || { echo "took $((SECONDS - from)) seconds"; return 9; }; return $rc; }
within 20 owner other_disks >"$T/out" 2>&1
expect "hung: the list of disks ends, with none" test "$(sed -n 1p "$T/out")" = "[]"
chosen "{\"place\":\"folder\",\"settings\":{\"folder\":\"$hung\"}}"
refuse "hung: a folder that never answers is no place" within 20 owner test_place
expect "hung: is said" code not_mounted
rmdir "$hung"

# --- a side that takes the connection and stays silent
silent=$(free_port)
python3 "$TOOLS" silent "$silent" &
PIDS+=($!)
wait_for "$silent"
requests() { PG_CONTAINER="" PGHOST=127.0.0.1 PGPORT=1 bash "$DEPLOY/owner-requests.sh"; }
took() { local from=$SECONDS; requests; echo "took $((SECONDS - from)) seconds"; [ $((SECONDS - from)) -le "$1" ]; }
quiet_s3() { chosen "{\"place\":\"s3\",\"place_test\":$1,\"alert_test\":$1,\"settings\":{\"endpoint\":\"http://127.0.0.1:$silent\",\"bucket\":\"demo-bucket\",\"access_key\":\"DEMOKEY\"}}" '{"secret":"x"}'; }
quiet_s3 31
expect "silent: a test of storage ends soon" took 40
expect "silent: with an answer" jq -e '.id == 31 and .code == "unreachable"' "$OST/place-test.json"
expect "silent: the test e-mail had its turn" jq -e '.id == 31' "$OST/alert-test.json"
quiet_s3 32
PG_CONTAINER="" PGHOST=127.0.0.1 PGPORT=1 timeout -s KILL 5 bash "$DEPLOY/owner-requests.sh" >/dev/null 2>&1
expect "silent: a test that was killed has its answer already" jq -e '.id == 32 and (.ok | not) and .code == "unreachable"' "$OST/place-test.json"
sleep 12 # what the killed one left running
expect "silent: and is not begun again" took 4
expect "silent: its folder is gone" test -z "$(find "$OST" -name 'owner-test.*')"
chosen "{\"place\":\"ssh\",\"place_test\":33,\"host_key\":\"SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\",\"settings\":{\"address\":\"127.0.0.1:$silent\",\"user\":\"demo\",\"folder\":\"x\"}}"
expect "silent: a server too" took 40
expect "silent: with an answer" jq -e '.id == 33 and .code == "unreachable"' "$OST/place-test.json"
echo "127.0.0.1:$silent SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" >"$FONEX_DEPLOY_HOME/keys/backup_place.hosts.for"
jq '.choices.place_test = 34' "$OST/owner-choices.json" >"$T/34" && cp "$T/34" "$OST/owner-choices.json"
expect "silent: a server that was confirmed before too" took 40

# --- storage that speaks S3
port=$(free_port)
mkdir -p "$T/s3"
python3 "$TOOLS" s3 "$port" "$T/s3" &
PIDS+=($!)
wait_for "$port"
s3_place() { echo "{\"place\":\"s3\",\"settings\":{\"endpoint\":\"http://127.0.0.1:$port\",\"bucket\":\"${1:-demo-bucket}\",\"folder\":\"${2-a/b}\",\"access_key\":\"DEMOKEY\"}}"; }
chosen "$(s3_place)" '{"secret":"demo-secret"}'
expect "s3: a file goes there, comes back and leaves; the region is found" owner test_place
expect "s3: nothing stays" test -z "$(ls -A "$T/s3")"
chosen "$(s3_place demo-bucket '')" '{"secret":"demo-secret"}'
echo hello >"$T/hello"
expect "s3: without a folder" owner place_put "$T/hello" fonex-1.txt
expect "s3: the file is there" cmp "$T/hello" "$T/s3/fonex-1.txt"
chosen "$(s3_place locked-bucket)" '{"secret":"demo-secret"}'
expect "s3: storage that lets nobody delete is fine" owner test_place
owner test_place >"$T/out" 2>&1
expect "s3: and it is said" code no_delete
chosen "$(s3_place endless-bucket)" '{"secret":"demo-secret"}'
refuse "s3: more comes back than was sent" owner test_place
expect "s3: is said" code different
chosen "$(s3_place)"
refuse "s3: a secret that cannot be read" owner test_place
expect "s3: is said" code secret
seq 1 100 >"$T/long"
printf '{"endpoint":"http://127.0.0.1:%s","bucket":"demo-bucket","access_key":"DEMOKEY","secret":"demo-secret"}' "$port" >"$T/s3.json"
parts() { python3 "$TOOLS" parts "$1" "$2" <"$T/s3.json"; }
expect "s3: a large file goes in parts" parts "$T/long" long
expect "s3: and is whole" cmp "$T/long" "$T/s3/long"
chosen "$(s3_place)" '{"secret":"wrong-secret"}'
refuse "s3: a wrong secret" owner test_place
expect "s3: is said" code refused
expect "s3: without showing it" hasnt "$T/out" wrong-secret
chosen "$(s3_place other-bucket)" '{"secret":"demo-secret"}'
refuse "s3: a bucket that is not there" owner test_place
expect "s3: is said" code no_folder

# --- another server
if [ -x /usr/sbin/sshd ]; then
  port=$(free_port)
  mkdir -p "$T/sshd" "$T/remote" && chmod 700 "$T/sshd"
  ssh-keygen -q -t ed25519 -N '' -f "$T/sshd/host"
  printf 'Port %s\nListenAddress 127.0.0.1\nHostKey %s\nPidFile none\nAuthorizedKeysFile %s\nStrictModes no\nUsePAM no\nPasswordAuthentication no\nSubsystem sftp internal-sftp\nForceCommand internal-sftp\n' \
    "$port" "$T/sshd/host" "$T/sshd/people" >"$T/sshd/conf"
  : >"$T/sshd/people"
  /usr/sbin/sshd -D -f "$T/sshd/conf" 2>/dev/null &
  PIDS+=($!)
  wait_for "$port"
  ssh_place() { jq -cn --arg a "127.0.0.1:$port" --arg u "$(id -un)" --arg f "${2-$T/remote/backups}" --arg k "$1" '{place: "ssh", place_test: 1, settings: {address: $a, user: $u, folder: $f}, host_key: $k}'; }
  print=$(ssh-keygen -lf "$T/sshd/host.pub" | awk '{print $2}')
  chosen "$(ssh_place '')"
  refuse "ssh: nothing goes to a server nobody confirmed" owner test_place
  expect "ssh: is said" code host_key
  expect "ssh: its fingerprint is shown" has "$OST/place-fingerprint.json" "$print"
  expect "ssh: the server has a key pair of its own" test -s "$FONEX_DEPLOY_HOME/keys/backup_place.pub"
  expect "ssh: that nobody else reads" test "$(stat -c %a "$FONEX_DEPLOY_HOME/keys/backup_place")" = 600
  chosen "$(ssh_place "$print")"
  refuse "ssh: the other side does not know the key yet" owner test_place
  expect "ssh: is said" code refused
  cp "$FONEX_DEPLOY_HOME/keys/backup_place.pub" "$T/sshd/people"
  expect "ssh: a file goes there, comes back and leaves" owner test_place
  expect "ssh: nothing stays" test -z "$(ls -A "$T/remote/backups")"
  expect "ssh: a backup goes there" owner place_put "$T/hello" fonex-1.txt
  expect "ssh: again, over the old one" owner place_put "$T/long" fonex-1.txt
  expect "ssh: whole" cmp "$T/long" "$T/remote/backups/fonex-1.txt"
  chosen "$(ssh_place "$print" "$T/remote/not/there")"
  refuse "ssh: a folder that cannot be made" owner test_place
  expect "ssh: is said" code no_folder
  chosen "$(ssh_place "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")"
  refuse "ssh: another server under the same address" owner test_place
  expect "ssh: is said" code host_key_changed
else
  echo "skip another server (sshd is not here)"
fi

# --- alerts by e-mail
port=$(free_port)
: >"$T/mails"
python3 "$TOOLS" mail "$port" "$T/mails" &
PIDS+=($!)
wait_for "$port"
# The product allows the usual mail ports only; the pattern is widened for the stand-in.
mkdir -p "$T/widened"
cp "$DEPLOY"/*.sh "$DEPLOY"/*.py "$T/widened/"
sed -i "s/25|465|587|2525|2526/$port/" "$T/widened/lib-owner.sh"
mails() { jq -cn --argjson to "$1" --argjson port "$port" '{emails: $to, alert_test: 3, mail: {host: "127.0.0.1", port: $port, security: "none", username: "demo@example.com", sender_name: "دعم \"x\"", sender_email: "alerts@example.com"}}'; }
wide() { DEPLOY="$T/widened" owner "$@"; }
chosen "$(mails '["one@example.com","two@example.com"]')" '{"mail":"pa\"ss\\word"}'
expect "mail: is sent" wide owner_mail "Fonex PROBLEM: the disk is 99% full"
expect "mail: to the first" has "$T/mails" "ENVELOPE RCPT TO:<one@example.com>"
expect "mail: and the second" has "$T/mails" "ENVELOPE RCPT TO:<two@example.com>"
expect "mail: from the sender of the product" has "$T/mails" "<alerts@example.com>"
expect "mail: with a subject" has "$T/mails" "Subject: Fonex PROBLEM: the disk is 99% full"
: >"$T/mails"
chosen "$(mails '["one@example.com","refused@example.com","two@example.com"]')" '{"mail":"pa\"ss\\word"}'
expect "mail: one refused address does not stop the others" wide owner_mail "Fonex PROBLEM: one of three"
expect "mail: the last one gets it" has "$T/mails" "ENVELOPE RCPT TO:<two@example.com>"
expect "mail: with the text" has "$T/mails" "one of three"
chosen "$(mails '["refused@example.com"]')" '{"mail":"pa\"ss\\word"}'
refuse "mail: nobody took it" wide owner_mail x
expect "mail: is said" code recipient_refused
chosen "$(mails '["one@example.com"]')" '{"mail":"wrong"}'
refuse "mail: a wrong password" wide owner_mail x
expect "mail: is said" code auth
chosen '{"emails":["one@example.com"]}'
refuse "mail: no mail server in the product" owner owner_mail x
expect "mail: is said" code no_mail_server

# alert.sh with these choices, and nothing about mail in deploy.conf
chosen "$(mails '["one@example.com"]')" '{"mail":"pa\"ss\\word"}'
: >"$T/mails"
mkdir -p "$T/real"
printf '#!/bin/sh\nexit 1\n' >"$T/real/docker" && chmod +x "$T/real/docker"
owner_alert() { PATH="$T/real:$PATH" PG_CONTAINER="" PGHOST=127.0.0.1 PGPORT=1 MEMINFO="$T/meminfo" bash "$T/widened/alert.sh"; }
owner_alert >/dev/null 2>&1
expect "mail: alert.sh tells the addresses of the card" has "$T/mails" "Subject: Fonex Omni PROBLEM: there is no backup"
expect "mail: and does the test the owner asked for" jq -e '.id == 3 and .ok' "$OST/alert-test.json"
count=$(grep -c "this is a test" "$T/mails")
owner_alert >/dev/null 2>&1
expect "mail: once" test "$(grep -c "this is a test" "$T/mails")" = "$count"
chosen "$(mails '["one@example.com","refused@example.com"]')" '{"mail":"wrong"}'
echo "please look" >"$OST/needs-help"
owner_alert >/dev/null 2>&1
expect "mail: an alert that could not be sent is kept for the card" jq -e '(.ok | not) and .code == "auth"' "$OST/alert-mail.json"
chosen "$(mails '["one@example.com","refused@example.com"]')" '{"mail":"pa\"ss\\word"}'
owner_alert >/dev/null 2>&1
expect "mail: a sent one too, with who refused it" jq -e '.ok and .refused == ["refused@example.com"]' "$OST/alert-mail.json"
echo 'ALERT_EMAIL="server@example.com"' >>"$FONEX_DEPLOY_HOME/deploy.conf"
printf '#!/bin/sh\necho "$1" >>"%s"\ncat >/dev/null\n' "$T/sendmail-to" >"$T/real/sendmail" && chmod +x "$T/real/sendmail"
: >"$T/mails"
echo "please look again" >"$OST/needs-help"
find "$OST/alerts" -type f -delete
owner_alert >/dev/null 2>&1
expect "mail: an address in deploy.conf wins" has "$T/sendmail-to" server@example.com
expect "mail: the card's gets none then" test ! -s "$T/mails"

kill "${PIDS[@]}" 2>/dev/null
wait "${PIDS[@]}" 2>/dev/null
rmdir "$disk"
unset -f box owner chosen parts
