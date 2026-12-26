# shellcheck shell=bash
# Part of run.sh: database logins, backup and restore on a throwaway PostgreSQL 16.
new_home db
DB=fonex_ops_test
# With a container the scripts use the tools of its own PostgreSQL version, as on a server.
export PG_CONTAINER="${OPS_TEST_PG_CONTAINER:-}" STORAGE_DIR="$T/db/storage" CORE_CONTAINER="" KEYCLOAK_CONTAINER=""
export BACKUP_DIR="$T/db/backups" BACKUP_KEY_FILE="$T/db/backup.key"
PW_CORE=core_0123456789abcdef PW_AI=ai_0123456789abcdefgh PW_FLOWS=flows_0123456789abcdef
printf 'POSTGRES_USER=%s\nPOSTGRES_DB=%s\n' "$PGUSER" "$DB" >"$SITE/.env"
with_passwords() {
  printf 'OMNI_CORE_DB_PASSWORD=%s\nOMNI_AI_DB_PASSWORD=%s\nOMNI_FLOWS_DB_PASSWORD=%s\n' \
    "$PW_CORE" "$PW_AI" "$PW_FLOWS" >>"$SITE/.env"
}
admin() { psql -qAtX -v ON_ERROR_STOP=1 -d "$DB" -c "$1"; }
as() { PGPASSWORD=$2 psql -qAtX -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$1" -d "$DB" -c "$3"; } # as <login> <password> <sql>
roles() { bash "$DEPLOY/db-roles.sh" "$@"; }
backup() { bash "$DEPLOY/backup.sh" "$@"; }
with_key() { local key=$1; shift; BACKUP_KEY_FILE="$key" backup "$@"; }

dropdb --if-exists --force "$DB" && createdb "$DB"
psql -qX -v ON_ERROR_STOP=1 -d "$DB" >/dev/null <<'SQL'
CREATE SCHEMA omni; CREATE SCHEMA analytics; CREATE SCHEMA omni_ai; CREATE SCHEMA omni_flows;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE TYPE public.mood AS ENUM ('ok');
CREATE TABLE public.accounts (id serial PRIMARY KEY, name text, mood public.mood);
CREATE TABLE omni.settings (id serial PRIMARY KEY, account_id int);
CREATE FUNCTION analytics.upper_name(t text) RETURNS text LANGUAGE sql AS 'SELECT upper(t)';
CREATE VIEW analytics.names AS SELECT analytics.upper_name(a.name) AS name FROM public.accounts a LEFT JOIN omni.settings s ON s.account_id = a.id;
CREATE TABLE omni_ai.agents (id serial PRIMARY KEY, name text);
CREATE TABLE omni_flows.steps (id int, at timestamptz) PARTITION BY RANGE (at);
CREATE TABLE omni_flows.steps_default PARTITION OF omni_flows.steps DEFAULT;
CREATE TABLE omni.installation (id serial PRIMARY KEY, message_cleanup_on_at timestamptz);
CREATE TABLE omni.message_retentions (id serial PRIMARY KEY, months int, found bigint, found_at timestamptz, walked_night date, failed_night date);
INSERT INTO omni.installation (message_cleanup_on_at) VALUES (now());
INSERT INTO omni.message_retentions (months, found, found_at, walked_night) VALUES (12, 7, now(), current_date);
INSERT INTO public.accounts (name) VALUES ('one'), ('two');
INSERT INTO omni_ai.agents (name) VALUES ('a');
SQL

expect "roles: nothing without passwords" roles apply
expect "roles: and no login made" test "$(admin "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'omni\_%'")" = 0
echo "OMNI_AI_DB_PASSWORD=short" >>"$SITE/.env"
refuse "roles: a weak password is refused" roles apply
sed -i '/_DB_PASSWORD=/d' "$SITE/.env"
with_passwords
expect "roles: apply" roles apply
expect "roles: apply again" roles apply
expect "roles: check" roles check
expect "roles: core reads its view across schemas" as omni_core "$PW_CORE" "SELECT * FROM analytics.names"
expect "roles: core writes and makes sequences" as omni_core "$PW_CORE" \
  "INSERT INTO public.accounts (name, mood) VALUES ('three', 'ok'); CREATE SEQUENCE public.conv_dpid_seq_1; DROP SEQUENCE public.conv_dpid_seq_1"
expect "roles: core changes its own tables" as omni_core "$PW_CORE" "ALTER TABLE omni.settings ADD COLUMN x int"
expect "roles: ai uses its schema" as omni_ai "$PW_AI" "INSERT INTO omni_ai.agents (name) VALUES ('b')"
refuse "roles: ai cannot read public" as omni_ai "$PW_AI" "SELECT * FROM public.accounts"
refuse "roles: ai cannot read omni" as omni_ai "$PW_AI" "SELECT * FROM omni.settings"
refuse "roles: core cannot read omni_ai" as omni_core "$PW_CORE" "SELECT * FROM omni_ai.agents"
refuse "roles: flows cannot read the views" as omni_flows "$PW_FLOWS" "SELECT * FROM analytics.names"
expect "roles: flows makes a partition" as omni_flows "$PW_FLOWS" \
  "CREATE TABLE omni_flows.steps_y2030m01 PARTITION OF omni_flows.steps FOR VALUES FROM ('2030-01-01') TO ('2030-02-01')"
admin "CREATE TABLE omni_ai.later (id serial)"
expect "roles: a later migration's table is usable" as omni_ai "$PW_AI" "INSERT INTO omni_ai.later DEFAULT VALUES"
expect "roles: apply takes it over" roles apply
expect "roles: it is owned now" test "$(admin "SELECT tableowner FROM pg_tables WHERE tablename = 'later'")" = omni_ai

# --- backup and restore -------------------------------------------------------
mkdir -p "$STORAGE_DIR/ab"
echo file-one >"$STORAGE_DIR/ab/one"
refuse "backup: no key, no backup" backup run
openssl rand -base64 48 >"$BACKUP_KEY_FILE"
mkdir -p "$BACKUP_DIR"
cp "$BACKUP_KEY_FILE" "$BACKUP_DIR/key"
refuse "backup: the key may not lie beside the backups" with_key "$BACKUP_DIR/key" run
BACKUP_KEEP_FREE_GB=999999 refuse "backup: no room, no backup" backup run
expect "backup: says so to the alert" has "$FONEX_DEPLOY_HOME/state/backup-status" "FAILED"
expect "backup: with the reason" has "$FONEX_DEPLOY_HOME/state/backup-status" "not enough room"
expect "backup: and wrote nothing" test -z "$(backup list)"
mkdir -p "$BACKUP_DIR/.work.abcdef/set" "$T/db/away"
export BACKUP_COPY_TO="$T/db/away"
expect "backup: run" backup run
expect "backup: what a power cut left in clear is gone" test ! -e "$BACKUP_DIR/.work.abcdef"
F=$(backup list | head -1)
expect "backup: encrypted" hasnt "$F" file-one
expect "backup: copied away" test -f "$BACKUP_COPY_TO/${F##*/}"
expect "backup: status for the alert" has "$FONEX_DEPLOY_HOME/state/backup-status" OK
createdb fonex_verify_left
BACKUP_KEEP_FREE_GB=999999 refuse "verify: needs room too" backup verify
expect "verify: restores and counts" backup verify
expect "verify: status" has "$FONEX_DEPLOY_HOME/state/verify-status" OK
expect "verify: leaves no scratch database" test "$(admin "SELECT count(*) FROM pg_database WHERE datname LIKE 'fonex\_verify%'")" = 0
sleep 1
export BACKUP_COPY_TO="$T/db/not-mounted"
refuse "backup: a missing copy folder fails" backup run
expect "backup: and is visible" has "$FONEX_DEPLOY_HOME/state/backup-status" FAILED
unset BACKUP_COPY_TO
STORAGE_DIR="$T/db/no-such-folder" refuse "backup: a failure half way" backup run
expect "backup: is reported, not left as started" hasnt "$FONEX_DEPLOY_HOME/state/backup-status" "started and not finished"
F=$(backup list | tail -1)
openssl rand -base64 48 >"$T/db/other.key"
refuse "restore: a wrong key fails" with_key "$T/db/other.key" unpack "$F" "$T/db/wrong"
cp "$F" "$T/db/good.copy"
printf 'x' >>"$F"
refuse "verify: a damaged file fails" backup verify "$F"
expect "verify: and is visible" has "$FONEX_DEPLOY_HOME/state/verify-status" FAILED
cp "$T/db/good.copy" "$F"

admin "INSERT INTO public.accounts (name) VALUES ('after')"
: >"$STORAGE_DIR/ab/one"
echo new >"$STORAGE_DIR/ab/two"
refuse "restore: refuses a system with data" backup restore "$F"
expect "restore: says what" has "$T/out" "database $DB"
expect "restore: changed nothing" test "$(admin "SELECT count(*) FROM public.accounts WHERE name = 'after'")" = 1
expect "restore: with --overwrite" backup restore "$F" --overwrite
expect "restore: the rows of the backup" test "$(admin "SELECT count(*) FROM public.accounts WHERE name = 'after'")" = 0
expect "restore: old messages are not deleted until the owner turns it on again" test "$(admin "SELECT count(*) FROM omni.installation, omni.message_retentions WHERE message_cleanup_on_at IS NULL AND found_at IS NULL AND walked_night IS NULL AND months = 12")" = 1
expect "restore: the files" test "$(cat "$STORAGE_DIR/ab/one")" = file-one
expect "restore: the services can still use it" as omni_ai "$PW_AI" "SELECT * FROM omni_ai.agents"

# A new server: an empty database, no logins, no files.
dropdb --force "$DB" && createdb "$DB"
for r in omni_core omni_ai omni_flows; do psql -qX -d postgres -c "DROP ROLE $r" >/dev/null 2>&1; done
mv "$STORAGE_DIR" "$STORAGE_DIR.old" && mkdir -p "$STORAGE_DIR"
expect "restore: onto an empty system" backup restore "$F"
expect "restore: logins and owners are back" as omni_core "$PW_CORE" "SELECT * FROM analytics.names"

# --- the way back --------------------------------------------------------------
refuse "roles: remove waits for the passwords to go" roles remove
sed -i '/_DB_PASSWORD=/d' "$SITE/.env"
expect "roles: remove" roles remove
expect "roles: logins are gone" test "$(admin "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'omni\_%'")" = 0
expect "roles: the administrator owns all again" test "$(admin "SELECT count(*) FROM pg_tables WHERE schemaname IN ('public','omni','omni_ai','omni_flows') AND tableowner <> current_user")" = 0
expect "roles: public as before" test "$(admin "SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'public'")" = pg_database_owner
expect "roles: remove again" roles remove
dropdb --force "$DB"
