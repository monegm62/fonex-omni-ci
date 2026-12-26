# shellcheck shell=bash
# shellcheck disable=SC2034 # codes and folders read by the scripts that source this file
# What the installation owner chose in the product: where the backups go, who gets the alerts, the backup password
# (docs/backup-screen-design.md). Source it after lib-db.sh and load_config.
# Every value comes from the database and is not trusted: it is read with jq, must fit a pattern, and is never evaluated,
# sourced, or put on a command line when it is secret.

OWNER_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHOICES="{}" OPENED="{}"
CHOICES_STALE=""  # something new was chosen, and the app could not open its secrets: the earlier choices are used
TEST_UNTIL=""     # only during a test: when it must be over
RECOVERY_CLOSED="" # a backup password was chosen and could not be read
PLACE_CODE="" PLACE_TEXT="" # why the last use of the place failed: a code the card translates, and what the other side said
PLACE_KEY="$HOME_DIR/keys/backup_place" PLACE_HOSTS="$HOME_DIR/keys/backup_place.hosts"

CHOICES_SQL="SET statement_timeout = 10000;
SELECT json_build_object('place', s.place, 'settings', s.place_settings, 'place_test', s.place_test, 'host_key', s.confirmed_host_key,
  'emails', s.alert_emails, 'alert_test', s.alert_test, 'mail', to_json(m),
  'sealed', json_build_object('secret', s.encrypted_place_secret, 'recovery', s.encrypted_recovery, 'mail', p.encrypted_password))
FROM omni.backup_settings s
LEFT JOIN omni.mail_settings p ON p.account_id IS NULL AND p.enabled
LEFT JOIN LATERAL (SELECT p.host, p.port, p.security, p.username, p.sender_name, p.sender_email WHERE p.id IS NOT NULL) m ON true
LIMIT 1;"

# The app encrypts with a key of its own container (Omni::SecretBox); its Ruby opens them there, so no key is on a command line.
OPEN_SECRETS=$(cat <<'RUBY'
require 'openssl'
require 'json'
file = ENV['OMNI_SECRETS_KEY_FILE'].to_s.strip
raw = !file.empty? && File.readable?(file) ? File.read(file).strip : ENV['OMNI_SECRETS_KEY'].to_s.strip
abort 'no key' if raw.empty?
opened = JSON.parse($stdin.read).transform_values do |text|
  next if text.nil?
  blob = text.delete_prefix('v1:').unpack1('m0')
  box = OpenSSL::Cipher.new('aes-256-gcm').decrypt
  box.key = OpenSSL::Digest::SHA256.digest(raw)
  box.iv = blob[0, 12]
  box.auth_tag = blob[12, 16]
  (box.update(blob[28..]) + box.final).force_encoding('UTF-8')
rescue StandardError
  nil # this one alone
end
puts JSON.generate(opened)
RUBY
)
open_secrets() { # stdin: names and what the app encrypted; stdout: the same names and the text
  local core="${CORE_CONTAINER-$PROJECT-omni-core-1}"
  if [ -n "$core" ]; then docker exec -i "$core" ruby -e "$OPEN_SECRETS" 2>/dev/null; else ruby -e "$OPEN_SECRETS" 2>/dev/null; fi
}

is_object() { jq -e 'type == "object"' >/dev/null 2>&1 <<<"${1:-null}"; }

# Fresh from the database, or the last ones read. An installation without the row has no choices.
load_choices() {
  local kept="$STATE/owner-choices.json" fresh opened rc=0
  CHOICES_STALE="" RECOVERY_CLOSED=""
  CHOICES=$(jq -c '.choices' "$kept" 2>/dev/null) || CHOICES=""
  OPENED=$(jq -c '.opened' "$kept" 2>/dev/null) || OPENED=""
  is_object "$CHOICES" || CHOICES="{}"
  is_object "$OPENED" || OPENED="{}"
  fresh=$(sql "$(db_name)" <<<"$CHOICES_SQL" 2>/dev/null) || rc=$?
  [ $rc = 0 ] || return 0
  fresh=$(jq -c . <<<"${fresh:-"{}"}" 2>/dev/null) || return 0
  is_object "$fresh" || return 0
  if [ "$(jq -cS '.sealed // {}' <<<"$fresh")" != "$(jq -cS '.sealed // {}' <<<"$CHOICES")" ] || [ "$(unreadable)" != "[]" ]; then
    opened="{}"
    if [ "$(jq '[.sealed // {} | .[] | strings] | length' <<<"$fresh")" != 0 ]; then
      # The app is down, or its key is another one. New settings never go with old secrets: the last whole set stays.
      opened=$(jq -c '.sealed' <<<"$fresh" | open_secrets) && is_object "$opened" || {
        CHOICES_STALE=1
        [ "$(jq -r '.sealed.recovery // empty' <<<"$fresh")" = "$(jq -r '.sealed.recovery // empty' <<<"$CHOICES")" ] || RECOVERY_CLOSED=1
        return 0
      }
    fi
    OPENED=$opened
  fi
  CHOICES=$fresh
  fresh=$(printf '%s\n%s\n' "$CHOICES" "$OPENED" | jq -cs '{choices: .[0], opened: .[1]}') || return 0
  [ "$fresh" != "$(cat "$kept" 2>/dev/null)" ] || return 0
  # Two scripts may do this at once. When it cannot be kept (a full disk), what was read still counts for this run.
  (umask 077; printf '%s\n' "$fresh" >"$kept.$$") 2>/dev/null && mv "$kept.$$" "$kept" 2>/dev/null || rm -f -- "${kept:?}.$$"
  return 0
}
# The names of the secrets that the app stored and this server cannot open.
unreadable() { printf '%s\n%s\n' "$CHOICES" "$OPENED" | jq -cs '.[1] as $o | [.[0].sealed // {} | to_entries[] | select(.value != null and $o[.key] == null) | .key]'; }

# choice <jq path> <pattern>: the text, only when all of it fits the pattern. Control characters never do.
choice() {
  local text LC_ALL=C # in other languages [A-Z] also means letters with accents
  text=$(jq -r "$1 // empty | if type == \"number\" then tostring else . end | strings | select(test(\"[[:cntrl:]]\") | not)" <<<"$CHOICES" 2>/dev/null) || return 1
  [[ "$text" =~ ^($2)$ ]] || return 1
  printf '%s' "$text"
}
# A backup password was chosen, but its settings cannot be read: the backup must not pass this over in silence.
recovery_unreadable() { [ -n "$RECOVERY_CLOSED" ] || { choice .sealed.recovery '.+' >/dev/null && [ -z "$(opened recovery)" ]; }; }
opened() { jq -r --arg name "$1" '.[$name] // empty | strings | select(test("[[:cntrl:]]") | not)' <<<"$OPENED" 2>/dev/null; }

NAME='[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?'
FOLDER='[A-Za-z0-9._][A-Za-z0-9._-]*(/[A-Za-z0-9._][A-Za-z0-9._-]*)*'
folder_ok() { [[ "/$1/" != */../* && "/$1/" != */./* ]]; }

owner_place() { choice .place 'folder|ssh|s3'; } # none: fails
place_fail() { PLACE_CODE=$1; PLACE_TEXT=$(tr -c '[:print:]' ' ' <<<"${2:-}" | sed 's/  */ /g; s/ $//' | cut -c1-300); return 1; }

# In a test every program that talks to another machine has only the time that is left, and writes no large file.
limited() {
  local left
  [ -n "$TEST_UNTIL" ] || { "$@"; return; }
  left=$((TEST_UNTIL - $(date +%s)))
  [ "$left" -gt 0 ] || return 124
  (ulimit -f 2048; exec timeout -k 2 "$left" "$@")
}

# --- a disk of this server
place_folder() {
  local dir
  dir=$(choice .settings.folder "/$FOLDER") && folder_ok "$dir" && printf '%s' "$dir"
}
# A network folder whose server hangs never answers. Every question to a disk ends by itself: else it would hold the lock of the
# backups and the deployments.
soon() { timeout -k 2 5 "$@"; }
disk_of() { soon stat -c %d -- "$1" 2>/dev/null; }
kind_of() { soon findmnt -nro FSTYPE,SOURCE -T "$1" 2>/dev/null | tail -1; }
# The whole disks below a folder, one per line: two partitions, or LVM on the same disk, fail together. Nothing for a network folder.
whole_disks() {
  local source
  source=$(kind_of "$1") source=${source#* }
  lsblk -nsro NAME,TYPE "${source%%\[*}" 2>/dev/null | awk '$2 == "disk" {print $1}' | sort -u
}
in_memory() { [[ "$(kind_of "$1")" =~ ^(tmpfs|ramfs|devtmpfs|overlay)\  ]]; }
same_disk() { [ -n "$(comm -12 <(whole_disks "$1") <({ whole_disks "$BACKUP_DIR"; whole_disks /; } | sort -u))" ]; }
folder_ready() { # sets DIR
  DIR=$(place_folder) || { place_fail bad_settings; return 1; }
  soon stat -- "$DIR" >/dev/null 2>&1 || { place_fail not_mounted; return 1; } # first: the shell's own -d cannot be ended
  # An unplugged disk leaves an empty folder on the disk of the server.
  [ -d "$DIR" ] && [ "$(disk_of "$DIR")" != "$(disk_of "$BACKUP_DIR")" ] && [ "$(disk_of "$DIR")" != "$(disk_of /)" ] && ! in_memory "$DIR" || { place_fail not_mounted; return 1; }
  ! same_disk "$DIR" || { place_fail same_disk; return 1; }
}
folder_put() {
  local from=${1:?} name=${2:?} need free
  folder_ready || return 1
  need=$(stat -c %s -- "$from") free=$(soon df -PB1 -- "$DIR" | awk 'NR==2 {print $4}')
  [[ "$free" =~ ^[0-9]+$ ]] && [ "$free" -gt "$need" ] || { place_fail no_room; return 1; }
  timeout -k 5 4h cp -- "$from" "$DIR/$name.part" 2>/dev/null && soon mv -- "$DIR/$name.part" "$DIR/$name" ||
    { timeout -k 5 60 rm -f -- "${DIR:?}/${name:?}.part" || true; place_fail no_write; }
}
folder_get() { folder_ready && { timeout -k 5 4h cp -- "$DIR/${1:?}" "$2" 2>/dev/null || place_fail different; }; }
folder_delete() { local name=${1:?}; folder_ready && { timeout -k 5 60 rm -- "${DIR:?}/${name:?}" 2>/dev/null || place_fail no_write; }; }

# --- another server, over SSH
ssh_target() { # sets HOST PORT PERSON DIR
  local address
  address=$(choice .settings.address "$NAME(:[0-9]{1,5})?") && PERSON=$(choice .settings.user '[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}') &&
    DIR=$(choice .settings.folder "/?$FOLDER") && folder_ok "$DIR" || { place_fail bad_settings; return 1; }
  HOST=${address%:*} PORT=22
  [[ "$address" != *:* ]] || PORT=${address##*:}
}
make_place_key() { # once; the public half goes to the card
  [ -s "$PLACE_KEY" ] && [ -s "$PLACE_KEY.pub" ] && return 0
  mkdir -p "$HOME_DIR/keys"
  # Half a pair from a power cut: ssh-keygen would ask before it writes over it.
  [ ! -e "$PLACE_KEY" ] || mv "$PLACE_KEY" "$PLACE_KEY.old"
  (umask 077; ssh-keygen -q -t ed25519 -N '' -C fonex-omni-backup -f "$PLACE_KEY" </dev/null >/dev/null 2>&1)
}
fingerprint_in() { ssh-keygen -lf "$1" 2>/dev/null | awk 'NR==1 {print $2}'; }
# Asks the other server who it is; only the one the owner confirmed is written down as known.
look_at_host() { # sets SEEN
  local line="" type all
  SEEN=""
  all=$(limited ssh-keyscan -T 10 -p "$PORT" -t ed25519,ecdsa,rsa "$HOST" 2>/dev/null </dev/null | grep -v '^#')
  for type in ssh-ed25519 ecdsa- ssh-rsa; do
    line=$(grep -m1 -F " $type" <<<"$all")
    [ -z "$line" ] || break
  done
  [ -n "$line" ] || { place_fail unreachable; return 1; }
  printf '%s\n' "$line" >"$PLACE_HOSTS.new"
  SEEN=$(fingerprint_in "$PLACE_HOSTS.new")
  [ -n "$SEEN" ] || { place_fail unreachable; return 1; }
  jq -cn --arg host "$HOST:$PORT" --arg print "$SEEN" '{host: $host, print: $print}' >"$STATE/place-fingerprint.json"
}
ssh_ready() {
  local confirmed
  ssh_target || return 1
  make_place_key || { place_fail other "no key pair could be made"; return 1; }
  confirmed=$(choice .host_key 'SHA256:[A-Za-z0-9+/=]{20,64}') || confirmed=""
  [ -z "$confirmed" ] || [ "$(cat "$PLACE_HOSTS.for" 2>/dev/null)" != "$HOST:$PORT $confirmed" ] || return 0
  look_at_host || return 1
  if [ "$SEEN" != "$confirmed" ]; then
    if [ -n "$confirmed" ]; then place_fail host_key_changed; else place_fail host_key; fi
    return 1
  fi
  mv "$PLACE_HOSTS.new" "$PLACE_HOSTS" && echo "$HOST:$PORT $confirmed" >"$PLACE_HOSTS.for"
}
other_server() { # stdin: sftp commands. No shell runs on the other side, and nobody's own ssh settings count.
  local said rc=0
  ssh_ready || return 1
  said=$(limited sftp -F none -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout="$([ -n "$TEST_UNTIL" ] && echo 10 || echo 20)" -o ServerAliveInterval="$([ -n "$TEST_UNTIL" ] && echo 5 || echo 30)" -o StrictHostKeyChecking=yes \
    -o "UserKnownHostsFile=\"$PLACE_HOSTS\"" -o GlobalKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o "IdentityFile=\"$PLACE_KEY\"" \
    -o PreferredAuthentications=publickey -P "$PORT" -b - "$PERSON@$HOST" 2>&1 >/dev/null) || rc=$?
  [ $rc != 0 ] || return 0
  [ $rc != 124 ] && [ $rc != 137 ] || { place_fail unreachable; return 1; }
  case "$said" in
    *"HOST IDENTIFICATION HAS CHANGED"* | *"Host key verification failed"*)
      : >"$PLACE_HOSTS.for"
      look_at_host || true
      place_fail host_key_changed ;;
    *"Permission denied ("* | *"Too many authentication"*) place_fail refused "$said" ;;
    *"Could not resolve"* | *"Connection refused"* | *"timed out"* | *"No route"* | *"unreachable"* | *"Connection reset"*)
      place_fail unreachable "$said" ;;
    *"No such file"* | *"not found"*) place_fail no_folder "$said" ;;
    *"ermission denied"* | *"Failure"* | *"failure"*) place_fail no_write "$said" ;;
    *) place_fail other "$said" ;;
  esac
}
# The names are ours and the folder fits FOLDER; the paths of this server are in quotes.
ssh_put() {
  ssh_target || return 1
  other_server < <(printf -- '-mkdir "%s"\nput "%s" "%s"\n-rm "%s"\nrename "%s" "%s"\n' "$DIR" "$1" "$DIR/$2.part" "$DIR/$2" "$DIR/$2.part" "$DIR/$2")
}
ssh_get() { ssh_target && other_server < <(printf 'get "%s" "%s"\n' "$DIR/$1" "$2"); }
ssh_delete() { ssh_target && other_server < <(printf 'rm "%s"\n' "$DIR/$1"); }

# --- storage that speaks S3
s3() { # s3 <put|get|delete> <arguments of s3.py>
  local endpoint bucket access secret said at rc=0
  endpoint=$(choice .settings.endpoint "https?://$NAME(:[0-9]{1,5})?") && bucket=$(choice .settings.bucket '[a-z0-9][a-z0-9.-]{1,62}') &&
    access=$(choice .settings.access_key '[A-Za-z0-9][A-Za-z0-9._/+=-]{2,199}') || { place_fail bad_settings; return 1; }
  DIR=""
  if [ -n "$(jq -r '.settings.folder // empty' <<<"$CHOICES")" ]; then
    DIR=$(choice .settings.folder "$FOLDER") && folder_ok "$DIR" || { place_fail bad_settings; return 1; }
  fi
  secret=$(opened secret)
  [ -n "$secret" ] || { place_fail secret; return 1; }
  at="${DIR:+$DIR/}"
  case $1 in put) set -- put "$2" "$at$3" ;; get) set -- get "$at$2" "$3" ;; delete) set -- delete "$at$2" ;; esac
  # printf is part of the shell: the secret is on no command line.
  said=$(printf '%s\n' "$endpoint" "$bucket" "$access" "$secret" |
    jq -Rn '[inputs] | {endpoint: .[0], bucket: .[1], access_key: .[2], secret: .[3]}' |
    CA_FILE="${CA_FILE:-}" S3_TEST="$TEST_UNTIL" limited python3 -I "$OWNER_HERE/s3.py" "$@" 2>&1) || rc=$?
  [ $rc != 0 ] || return 0
  [ $rc != 124 ] && [ $rc != 137 ] || { place_fail unreachable; return 1; }
  [[ "${said%% *}" =~ ^[a-z_]+$ ]] || said="other $said"
  place_fail "${said%% *}" "${said#* }"
}
s3_put() { s3 put "$1" "$2"; }
s3_get() { s3 get "$1" "$2"; }
s3_delete() { s3 delete "$1"; }

# --- what the scripts call
place_put() { # place_put <file> <name>
  local way
  PLACE_CODE="" PLACE_TEXT=""
  way=$(owner_place) || return 0
  "${way}_put" "$1" "$2"
}
test_place() { # writes a small file, reads it back, compares, removes it. PLACE_CODE=no_delete with success: it could not be removed
  local way folder name rc=0 TEST_UNTIL
  TEST_UNTIL=$(($(date +%s) + 60))
  PLACE_CODE="" PLACE_TEXT=""
  way=$(owner_place) || { place_fail bad_settings; return 1; }
  # In state/ under one name: owner-requests.sh clears what a killed test left.
  folder=$(mktemp -d "$STATE/owner-test.XXXXXX") || { place_fail other; return 1; }
  name="fonex-test-$(openssl rand -hex 6).txt"
  openssl rand -hex 512 >"$folder/out"
  if "${way}_put" "$folder/out" "$name"; then
    "${way}_get" "$name" "$folder/back" && { cmp -s "$folder/out" "$folder/back" || place_fail different; } || rc=1
    if [ $rc != 0 ]; then
      ("${way}_delete" "$name") || true
    elif ! "${way}_delete" "$name"; then
      # Storage that locks its objects is a good place for backups.
      if [ "$PLACE_CODE" = unreachable ]; then rc=1; else PLACE_CODE=no_delete; fi
    fi
  else
    rc=1
  fi
  rm -rf -- "${folder:?}"
  return $rc
}

# --- alerts with the mail server of the installation, as set in the product
MAILBOX='[A-Za-z0-9.!#%&*+=?^_{|}~][A-Za-z0-9.!#%&*+=?^_{|}~-]*@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+'
owner_emails() { # one per line, at most ten
  jq -r '.emails // [] | arrays | .[:10][] | strings | select(test("[[:cntrl:]]") | not)' <<<"$CHOICES" 2>/dev/null | LC_ALL=C grep -xE "$MAILBOX" || true
}
quoted() { local text=${1//\\/\\\\}; printf '"%s"' "${text//\"/\\\"}"; } # for a curl configuration
header_text() { # header_text <text>: as it is, or encoded when it is not plain English
  if [[ "$1" =~ ^[A-Za-z0-9\ .:,%()/_-]*$ ]]; then printf '%s' "$1"; else printf '=?UTF-8?B?%s?=' "$(printf '%s' "$1" | base64 -w0)"; fi
}
owner_mail() { # owner_mail <text> [seconds]: fails with MAIL_CODE. MAIL_REFUSED: the addresses that the mail server did not take
  local host port security sender name user password address folder rc=0
  MAIL_CODE="" MAIL_REFUSED=""
  host=$(choice .mail.host "$NAME") && port=$(choice .mail.port '25|465|587|2525|2526') &&
    security=$(choice .mail.security 'tls|starttls|none') && sender=$(choice .mail.sender_email "$MAILBOX") || { MAIL_CODE=no_mail_server; return 1; }
  name=$(jq -r '.mail.sender_name // empty | strings | gsub("[[:cntrl:]]"; "") | .[:60]' <<<"$CHOICES")
  user=$(choice .mail.username '.{1,255}') || user=""
  password=$(opened mail)
  [ -z "$user" ] || [ -n "$password" ] || { MAIL_CODE=secret; return 1; }
  folder=$(mktemp -d) || return 1
  {
    printf 'To: %s\n' "$(owner_emails | paste -sd, | sed 's/,/, /g')"
    printf 'From: %s <%s>\n' "$(header_text "${name:-$ALERT_NAME}")" "$sender"
    printf 'Subject: %s\n' "$(header_text "${1:0:200}")"
    printf 'Date: %s\nMessage-ID: <%s@%s>\n' "$(date -R)" "$(openssl rand -hex 12)" "${sender#*@}"
    printf 'MIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: base64\n\n'
    printf '%s\n' "$1" | base64
  } | sed 's/$/\r/' >"$folder/mail"
  {
    if [ "$security" = tls ]; then printf 'url = "smtps://%s:%s"\n' "$host" "$port"; else printf 'url = "smtp://%s:%s"\n' "$host" "$port"; fi
    [ "$security" = none ] || echo ssl-reqd
    [ -z "$user" ] || printf 'user = %s\n' "$(quoted "$user:$password")"
    printf 'mail-from = %s\n' "$(quoted "$sender")"
    while IFS= read -r address; do printf 'mail-rcpt = %s\n' "$(quoted "$address")"; done < <(owner_emails)
    printf 'upload-file = %s\nmail-rcpt-allowfails\nverbose\n' "$(quoted "$folder/mail")"
  } | curl -q -sS -m "${2:-60}" -o /dev/null --proto '=smtp,smtps' -K - 2>&1 |
    awk '/^> RCPT TO:</ {who = $0; sub(/^> RCPT TO:</, "", who); sub(/>.*/, "", who); next} # the rest of the talk holds the password
      /^< / && who != "" {if ($2 !~ /^2/) print who; who = ""}' >"$folder/refused"
  rc=${PIPESTATUS[1]}
  MAIL_REFUSED=$(cat "$folder/refused")
  rm -rf -- "${folder:?}"
  # The words are those of the card of the mail server.
  [ $rc = 0 ] || [ -z "$MAIL_REFUSED" ] || [ "$MAIL_REFUSED" != "$(owner_emails)" ] || { MAIL_CODE=recipient_refused; return 1; }
  case $rc in
    0) return 0 ;; 6) MAIL_CODE=host_not_found ;; 7) MAIL_CODE=connection_refused ;; 28) MAIL_CODE=timeout ;;
    35 | 64) MAIL_CODE=tls ;; 60) MAIL_CODE=certificate ;; 67) MAIL_CODE=auth ;; *) MAIL_CODE=connection_failed ;;
  esac
  return 1
}

mail_result() { # mail_result <0 or not>: the last call of owner_mail as JSON
  jq -cn --argjson rc "$1" --arg code "$MAIL_CODE" --arg refused "$MAIL_REFUSED" --argjson at "$(date +%s)" \
    '{ok: ($rc == 0), code: $code, refused: ($refused | split("\n") | map(select(. != ""))), at: $at}'
}

# --- what the card shows
problem_code() { # problem_code <text of a failed status>
  local code
  case "$1" in
    *"started and not finished"*) echo running ;;
    *"not enough room"*) echo no_room_here ;;
    *"backup password"*) echo password ;;
    "the copy failed: "*) code=${1#the copy failed: }; code=${code%% *}; if [[ "$code" =~ ^[a-z_]+$ ]]; then echo "$code"; else echo other; fi ;;
    *) echo other ;;
  esac
}
status_facts() { # status_facts <file in state/>
  local word="" at="" text=""
  read -r word at text 2>/dev/null <"$STATE/$1" || true
  [[ "$at" =~ ^[0-9]+$ ]] || { echo null; return; }
  if [ "$word" = OK ]; then jq -cn --argjson at "$at" '{ok: true, at: $at}'
  else jq -cn --argjson at "$at" --arg code "$(problem_code "$text")" --arg text "${text:0:300}" '{ok: false, at: $at, code: $code, text: $text, copy: ($text | startswith("the copy "))}'; fi
}
newest_facts() {
  local file head
  file=$(find "$BACKUP_DIR" -maxdepth 1 -name 'fonex-*.tar.enc' 2>/dev/null | sort -r | sed -n 1p)
  [ -n "$file" ] || { echo null; return; }
  head=$(python3 -I "$OWNER_HERE/backup-box.py" facts "$file" 2>/dev/null) || head="{}"
  jq -cn --argjson at "$(stat -c %Y "$file")" --argjson bytes "$(stat -c %s "$file")" --argjson head "$head" \
    --arg now "$(opened recovery | jq -r '.salt // empty' 2>/dev/null)" '{at: $at, bytes: $bytes, password: ($now != "" and $head.salt == $now)}'
}
other_disks() { # folders that are another disk than the backups, with their free room
  local mine at free
  mine=$(disk_of "$BACKUP_DIR") || mine=""
  { soon df -PB1 -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs 2>/dev/null || true; } |
    awk 'NR>1 && $6 !~ "^/(boot|snap|dev|sys|proc|run|var/lib/docker)(/|$)" && $6 != "/" {print $6, $4}' |
    while read -r at free; do
      [[ "$at" =~ ^/$FOLDER$ && "$free" =~ ^[0-9]+$ ]] && [ "$(disk_of "$at")" != "$mine" ] && ! same_disk "$at" || continue
      jq -cn --arg folder "$at" --argjson free "$free" '{folder: $folder, free: $free}'
    done | jq -cs '.[:20]'
}
kept_json() { # null while a test runs; a test that was killed counts after two minutes
  jq -c --argjson now "$(date +%s)" 'if .unfinished and $now - .at < 120 then null else del(.unfinished) end' "$STATE/$1" 2>/dev/null || echo null
}
tell_card() { # writes the state of this server into the row, when it changed or every four minutes
  local state on_server=false mails_on_server=false hook=false public="" file="$STATE/owner-told.json"
  [ -z "${BACKUP_COPY_TO:-}" ] || on_server=true
  [ -z "${ALERT_EMAIL:-}" ] || mails_on_server=true
  [ -z "${ALERT_WEBHOOK_URL:-}" ] || hook=true
  [ "$(owner_place)" != ssh ] || public=$(cat "$PLACE_KEY.pub" 2>/dev/null)
  state=$(jq -cn --argjson newest "$(newest_facts)" --argjson backup "$(status_facts backup-status)" --argjson verify "$(status_facts verify-status)" \
    --argjson proved "$(status_facts verified-status)" --argjson place "$(kept_json place-test.json)" --argjson alert "$(kept_json alert-test.json)" \
    --argjson print "$(kept_json place-fingerprint.json)" --argjson disks "$(other_disks)" --arg public "$public" \
    --argjson a "$on_server" --argjson b "$mails_on_server" --argjson c "$hook" \
    --argjson mail "$(kept_json alert-mail.json)" --argjson unreadable "$(unreadable)" --argjson stale "$([ -n "$CHOICES_STALE" ] && echo true || echo false)" \
    '{newest: $newest, backup: $backup, verify: $verify, proved_at: $proved.at, place_test: $place, alert_test: $alert, fingerprint: $print,
      disks: $disks, public_key: $public, place_on_server: $a, emails_on_server: $b, webhook_on_server: $c,
      alert_mail: $mail, unreadable: $unreadable, stale: $stale}') || return 1
  [ "$state" != "$(cat "$file" 2>/dev/null)" ] || [ -z "$(find "$file" -mmin -4 2>/dev/null)" ] || return 0
  # A value of psql, never a part of the statement.
  sql "$(db_name)" -v state="$state" >/dev/null 2>&1 <<<"SET statement_timeout = 10000;
    UPDATE omni.backup_settings SET server_state = :'state'::jsonb, server_seen_at = now() AT TIME ZONE 'UTC';" || return 1
  printf '%s' "$state" >"$file"
}
