#!/usr/bin/env bash
# One database login per service, each with rights on its own schema only. See deploy/README.md.
#   db-roles.sh apply    create or update the logins whose password is set in SITE_DIR/.env (safe to repeat)
#   db-roles.sh check    show each login and fail if it can reach another service's schema
#   db-roles.sh remove   the way back: give everything to the administrator again and drop the logins
# shellcheck disable=SC2034 # not every field of a role line is used everywhere
set -Eeuo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

ADMIN=$(db_admin)
APP_DB=$(db_name)
[ -n "$ADMIN" ] && [ -n "$APP_DB" ] || die "POSTGRES_USER and POSTGRES_DB must be set in $SITE_DIR/.env"
[[ "$ADMIN" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "POSTGRES_USER has characters this script does not accept"

# Keycloak keeps its own settings: another database or schema can be named for it.
kc_db=$(env_value KEYCLOAK_DB_NAME)
kc_db=${kc_db:-$APP_DB}
kc_schema=$(env_value KEYCLOAK_DB_SCHEMA)
kc_schema=${kc_schema:-keycloak}
[[ "$kc_schema" =~ ^[a-z_][a-z0-9_]*$ ]] || die "KEYCLOAK_DB_SCHEMA must be lower case letters, digits and _"
if [ "$kc_db" = "$APP_DB" ] && [[ " public omni analytics omni_ai omni_flows omni_voice " == *" $kc_schema "* ]]; then
  die "Keycloak cannot share the schema $kc_schema with a service"
fi

role_db() { if [ "$1" = omni_keycloak ]; then echo "$kc_db"; else echo "$APP_DB"; fi; }
role_schemas() { if [ "$1" = omni_keycloak ]; then echo "$kc_schema"; else echo "${2//,/ }"; fi; }

apply_role() { # apply_role <role> <password> <database> <schemas...>
  local role=$1 password=$2 db=$3 schema list="" path=public
  shift 3
  for schema in "$@"; do list="$list${list:+,}'$schema'"; done
  [ "$role" != omni_keycloak ] || path=$1
  {
    # The password goes through stdin, never on a command line.
    cat <<SQL
SET client_min_messages = warning;
SELECT 'CREATE ROLE $role' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$role') \gexec
ALTER ROLE $role LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '$password';
-- Unqualified names resolve as they did before: a schema named like the login must not come first.
ALTER ROLE $role SET search_path = $path;
GRANT USAGE ON SCHEMA public TO $role;
SQL
    for schema in "$@"; do
      cat <<SQL
CREATE SCHEMA IF NOT EXISTS $schema;
ALTER SCHEMA $schema OWNER TO $role;
-- Tables a later migration creates as the administrator stay usable until the next apply.
ALTER DEFAULT PRIVILEGES FOR ROLE "$ADMIN" IN SCHEMA $schema GRANT ALL ON TABLES TO $role;
ALTER DEFAULT PRIVILEGES FOR ROLE "$ADMIN" IN SCHEMA $schema GRANT ALL ON SEQUENCES TO $role;
SQL
    done
    cat <<SQL
DO \$do\$
DECLARE r record;
BEGIN
  -- Tables, partitions, views and sequences. Sequences of a column follow their table.
  FOR r IN SELECT c.oid::regclass AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ($list) AND c.relkind IN ('r','p','v','m','S','f') AND c.relowner <> '$role'::regrole
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                      AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.deptype IN ('a','i'))))
  LOOP EXECUTE format('ALTER TABLE %s OWNER TO $role', r.name); END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ($list) AND p.proowner <> '$role'::regrole
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP EXECUTE format('ALTER ROUTINE %s OWNER TO $role', r.name); END LOOP;
  FOR r IN SELECT t.oid::regtype AS name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    LEFT JOIN pg_class c ON c.oid = t.typrelid
    WHERE n.nspname IN ($list) AND t.typowner <> '$role'::regrole
      AND (t.typtype IN ('e','d','r') OR (t.typtype = 'c' AND c.relkind = 'c'))
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP EXECUTE format('ALTER TYPE %s OWNER TO $role', r.name); END LOOP;
END
\$do\$;
SQL
  } | sql "$db" --single-transaction >/dev/null
}

apply() {
  local role var schemas password done_any=0
  while IFS=: read -r role var schemas; do
    password=$(env_value "$var")
    [ -n "$password" ] || { log "$role: $var is not set, the service keeps the administrator login"; continue; }
    # These characters need no quoting in SQL or in a database URL.
    [[ "$password" =~ ^[A-Za-z0-9_.~-]{16,}$ ]] ||
      die "$var must be at least 16 characters of letters, digits and _ . ~ - (openssl rand -hex 32)"
    # shellcheck disable=SC2046
    apply_role "$role" "$password" "$(role_db "$role")" $(role_schemas "$role" "$schemas")
    log "$role: ready"
    done_any=1
  done <<<"$DB_ROLES"
  [ $done_any = 1 ] || log "no service password is set: nothing changed"
}

role_exists() { [ "$(sql postgres -c "SELECT 1 FROM pg_roles WHERE rolname = '$1'")" = 1 ]; }

check() {
  local role var schemas db own reach bad=0
  while IFS=: read -r role var schemas; do
    role_exists "$role" || { log "$role: not created"; continue; }
    db=$(role_db "$role")
    own="'$(role_schemas "$role" "$schemas" | sed "s/ /','/g")'"
    reach=$(sql "$db" -c "SELECT string_agg(nspname, ' ') FROM pg_namespace
      WHERE nspname IN ('omni','analytics','omni_ai','omni_flows','omni_voice','$kc_schema') AND nspname NOT IN ($own)
      AND has_schema_privilege('$role', nspname, 'USAGE')")
    if [ -n "$reach" ]; then
      log "$role: CAN ALSO REACH $reach"
      bad=1
    else
      log "$role: own schemas only"
    fi
  done <<<"$DB_ROLES"
  return $bad
}

remove() {
  local role var schemas db
  if [ "${1:-}" != --force ] && roles_enabled; then
    die "first delete the *_DB_PASSWORD lines from $SITE_DIR/.env and restart the services, or they lose their login"
  fi
  while IFS=: read -r role var schemas; do
    role_exists "$role" || continue
    for db in $(printf '%s\n' "$APP_DB" "$kc_db" | sort -u); do
      {
        echo "REASSIGN OWNED BY $role TO \"$ADMIN\";"
        echo "DROP OWNED BY $role;"
        [ "$role" != omni_core ] || echo "ALTER SCHEMA public OWNER TO pg_database_owner;"
      } | sql "$db" --single-transaction >/dev/null
    done
    sql postgres -c "DROP ROLE $role"
    log "$role: removed"
  done <<<"$DB_ROLES"
}

case "${1:-}" in
  apply) apply ;;
  check) check ;;
  remove) remove "${2:-}" ;;
  *) sed -n '2,5p' "$0"; exit 1 ;;
esac
