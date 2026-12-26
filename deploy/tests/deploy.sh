# shellcheck shell=bash
# shellcheck disable=SC2016 # the quoted text is written into files
# Part of run.sh: whole deployments of a small repository. Docker, curl, df and the clock are stand-ins that write down
# what they are asked; git and the script are the real ones.
D="$T/deploy"
F="$D/fake"
new_home deploy
HOME_="$FONEX_DEPLOY_HOME"
ST="$HOME_/state"
mkdir -p "$D/bin" "$F" "$HOME_/assets"
printf 'REPO_SSH="%s"\nCI_REPO=o/r\nBRANCH=main\n' "$D/repo" >>"$HOME_/deploy.conf"
printf 'POSTGRES_USER=admin\nPOSTGRES_DB=product\n' >"$SITE/.env"
cp "$DEPLOY"/*.{sh,pl} "$HOME_/assets/"

cat >"$D/bin/docker" <<'SH'
#!/usr/bin/env bash
F=$FAKE_DEPLOY
note() { echo "$*" >>"$F/calls"; }
tag=$(cut -c1-7 <<<"${TAG:-}")
case "$1" in
  compose)
    shift
    while [[ "$1" = -* ]]; do case "$1" in --progress | -p | -f | --env-file) shift 2 ;; *) shift ;; esac; done
    case "$*" in
      "config --services") printf '%s\n' postgres redis keycloak nginx omni-core omni-web omni-worker omni-ai omni-ai-worker ;;
      "config --format json") echo '{"services":{"omni-core":{"environment":{}}}}' ;;
      config*) ;;
      ps*) echo "${*: -1}" ;;
      *"alembic current"* | *"alembic heads"*) echo rev1 ;;
      logs*) ;;
      *try-out*) note "$tag try-out" ;;
      run*--check | run*check_start)
        note "$tag settings $*"
        [ ! -e "$F/settings-fail" ] || { echo "omni-flows does not start: OMNI_X is missing" >&2; exit 1; } ;;
      run*)
        note "$tag $*"
        [ ! -e "$F/migrate-fails" ] ;;
      exec*) ;;
      *)
        note "$tag $*"
        if [ "$1" = up ]; then for s in "$@"; do echo "$TAG" >"$F/tag-$s"; done; fi ;;
    esac ;;
  ps)
    [ ! -e "$F/docker-is-silent" ] || exit 1
    printf 'fx-%s-1\n' postgres redis keycloak nginx ;;
  inspect)
    case "$3" in
      *RestartCount*) echo 0 ;;
      *Config.Image*) echo "fx/x:$(cat "$F/tag-${*: -1}")" ;;
      *'eq .Type "bind"'*) [[ "$4" != *postgres* ]] || cat "$F/mounts" 2>/dev/null ;;
      *) echo ;;
    esac ;;
  image)
    case "$*" in
      *RepoTags*) cat "$F/names-left" 2>/dev/null || echo 0 ;;
      *node:24*) echo sha256:oldnode ;;
      *) echo ;;
    esac ;;
  rmi) note "rmi $2" ;;
  pull) note "pull ${*: -1}"; [ ! -e "$F/no-registry" ] ;;
  exec)
    case "$*" in
      *try-out*) [ ! -e "$F/try-out-fails" ] ;;
      *" pg_dump "*)
        note pg_dump
        if [ -e "$F/later-dumps-fail" ] && [ "$(grep -c '^pg_dump' "$F/calls")" -gt 1 ]; then echo half; exit 1; fi
        if [ -e "$F/slow-dump" ]; then : >"$F/dumping"; /bin/sleep 5; fi
        echo x ;;
      *RENAME*) note "rename: ${*: -1}"; [ ! -e "$F/rename-fails" ] ;;
      *" psql "*) note psql; cat "$F/db-gb" 2>/dev/null || echo 1 ;;
      *"pg_restore -l"*) cat >/dev/null ;;
      *" pg_restore "* | *dropdb*) note "${4}"; cat >/dev/null; [ "$4" != pg_restore ] || [ ! -e "$F/restore-fails" ] ;;
    esac ;;
esac
SH
cat >"$D/bin/curl" <<'SH'
#!/usr/bin/env bash
F=$FAKE_DEPLOY
case "$*" in
  *api.github.com*) cat "$F/runs" ;;
  *) [ "$(cat "$F/tag-omni-core" 2>/dev/null)" != "$(cat "$F/broken" 2>/dev/null)" ] ;;
esac
SH
printf '#!/bin/sh\necho Avail; cat "$FAKE_DEPLOY/free" 2>/dev/null || echo 100G\n' >"$D/bin/df"
printf '#!/bin/sh\n' >"$D/bin/sleep"
printf '#!/bin/sh\nif [ "$*" = +%%H:%%M ]; then cat "$FAKE_DEPLOY/clock"; else exec /bin/date "$@"; fi\n' >"$D/bin/date"
chmod +x "$D"/bin/*

g() { git -C "$D/repo" -c user.name=t -c user.email=t@example.com "$@"; }
commit() { g add -A && g commit -qm "$1" && g rev-parse HEAD; }
mkdir -p "$D/repo" && git init -q -b main "$D/repo"
(
  cd "$D/repo" || exit
  mkdir -p dev/docker dev/postgres dev/keycloak/themes/fonex-omni deploy/docker chatwoot/db/migrate omni-ai omni-flows omni-voice widget
  touch dev/docker/omni-core.Dockerfile deploy/docker/omni-web.Dockerfile omni-{ai,flows,voice}/Dockerfile chatwoot/Gemfile
  printf 'FROM node:24-alpine AS build\nFROM build\n' >dev/docker/widget.Dockerfile
  echo "CREATE SCHEMA omni;" >dev/postgres/init.sql
  echo '{"scripts":{"migrate:up":"x"}}' >omni-flows/package.json
  cp "$DEPLOY"/*.{sh,pl} deploy/
)
A=$(commit base)
echo 1 >"$D/repo/chatwoot/page" && B=$(commit "no migration")
printf 'class A < ActiveRecord::Migration[7.1]\n  def change\n    add_column :a, :b, :text\n  end\nend\n' >"$D/repo/chatwoot/db/migrate/1_add.rb" && C=$(commit "adds")
printf 'def change\n  remove_column :a, :b, :text\nend\n' >"$D/repo/chatwoot/db/migrate/2_remove.rb" && S=$(commit "removes")
mkdir -p "$D"/repo/omni-{flows/src,ai/app} && cp "$ROOT/omni-flows/src/server.ts" "$D/repo/omni-flows/src/" &&
  cp "$ROOT/omni-ai/app/check_start.py" "$D/repo/omni-ai/app/" && K=$(commit "checks its settings")

fresh() { # fresh <newest commit>: version A runs, this one is green
  local s
  rm -rf "$ST" "$HOME_/releases" "$HOME_/backups" "$F"
  mkdir -p "$ST" "$HOME_/releases/$A" "$F"
  g checkout -q -B main "$1"
  git -C "$D/repo" archive "$A" | tar -x -C "$HOME_/releases/$A"
  echo "$A" >"$ST/current"
  echo 12:00 >"$F/clock"
  : >"$F/calls"
  for s in omni-core omni-web omni-worker omni-ai omni-ai-worker; do echo "$A" >"$F/tag-$s"; done
  green "$1"
}
green() { # green <commit>: CI liked it
  jq -n --arg t "CI snapshot of main @ ${1:0:12}" '{workflow_runs: [{event: "push", conclusion: "success",
    head_repository: {full_name: "o/r"}, name: "Fonex Omni CI", display_title: $t}]}' >"$F/runs"
}
fd() { FAKE_DEPLOY="$F" PATH="$D/bin:$PATH" bash "$DEPLOY/fonex-deploy.sh" "$@"; }
dep() { fd "$@" >"$T/out" 2>&1; }
order() { # order <text>...: these calls happened, in this order
  local want last=0 at
  for want in "$@"; do
    at=$(awk -v w="$want" -v l="$last" 'NR > l && index($0, w) {print NR; exit}' "$F/calls")
    [ -n "$at" ] || { echo "missing after line $last: $want"; cat "$F/calls"; return 1; }
    last=$at
  done
}
runs() { [ "$(cat "$ST/current")" = "$1" ] && [ ! -e "$ST/in-progress" ] && [ "$(cat "$F/tag-omni-core" "$F/tag-omni-worker" | sort -u)" = "$1" ]; }
never() { hasnt "$F/calls" "$1"; }
a=${A:0:7} b=${B:0:7} c=${C:0:7} r=${S:0:7}

# --- which kind ----------------------------------------------------------------
kind() { bash "$DEPLOY/migration-kind.sh" "$D/repo/.git" "$@" | sed -n 1p; }
expect "update: no migration" [ "$(kind "$A" "$B")" = none ]
expect "update: one that adds" [ "$(kind "$A" "$C")" = add ]
expect "update: one that removes" [ "$(kind "$A" "$S")" = stop ]
judge() { # judge <kind> <name> <file> <text>
  local why
  why=$(perl "$DEPLOY/migration-adds.pl" "$3" <<<"$4") || why="error"
  if [ "$1" = "$(if [ -z "$why" ]; then echo add; else echo stop; fi)" ]; then ok "update: $1: $2"; else bad "update: $1: $2 (${why:-no reason})"; fi
}
ruby() { judge "$1" "$2" 3_x.rb $'class X < ActiveRecord::Migration[7.1]\n'"${4:-}"$'\n  def up\n    '"$3"$'\n  end\n\n  def down\n    drop_table :a\n  end\nend'; }
python() { judge "$1" "$2, Python" 3_x.py $'"""Text."""\nimport sqlalchemy as sa\n\nfrom alembic import op\n\nrevision = "3"\nS = "omni_ai"\n\n\ndef upgrade() -> None:\n    '"$3"$'\n\n\ndef downgrade() -> None:\n    op.drop_table("a", schema=S)'; }
table=$'create_table \'omni.a\' do |t|\n      t.bigint :account_id, null: false\n      t.timestamps\n    end\n    '
ptable=$'op.create_table("a", sa.Column("id", sa.BigInteger(), primary_key=True), schema=S)\n    '
later='  disable_ddl_transaction!'

ruby add "a new table and what belongs to it" "$table"$'add_index "omni.a", :account_id, unique: true, name: "x"\n    add_foreign_key "omni.a", "public.accounts", column: :account_id, on_delete: :cascade\n    add_check_constraint "omni.a", "account_id > 0", name: "c"\n    add_column "omni.a", :b, :text, null: false'
ruby add "an empty new column" 'add_column :a, :b, :string, limit: 80'
ruby add "a filled new column" 'add_column "omni.a", :b, :boolean, null: false, default: false'
ruby add "several of them" '%i[b c].each { |name| add_column :a, name, :integer }'
ruby add "an index beside running work" 'add_index :a, %i[b c], algorithm: :concurrently, name: "x"' "$later"
ruby add "the same as SQL" $'execute <<~SQL\n      CREATE INDEX CONCURRENTLY IF NOT EXISTS i ON omni.a (b) WHERE c IS NULL;\n    SQL' "$later"
ruby add "a comment about drop_table" $'# drop_table is not used, don\'t worry\n    add_column :a, :b, :text # execute "UPDATE a"'
judge add "a way down on one line" 3_x.rb $'class X < ActiveRecord::Migration[7.1]\n  def up\n    add_column :a, :b, :text\n  end\n\n  def down; end\nend'
for f in 20270107000011_index_public_api_lists 20270108000032_index_privacy_lookups 20270105110002_create_omni_invitations; do
  judge add "$f" $f.rb "$(cat "$ROOT/chatwoot/engines/omni_core/db/migrate/$f.rb")"
done
f=20270105110000_apply_keycloak_ceiling_to_memberships
judge stop "$f" $f.rb "$(cat "$ROOT/chatwoot/engines/omni_core/db/migrate/$f.rb")"

# Each stands beside a new table: that excuses nothing.
while IFS='|' read -r name text; do
  ruby stop "$name" "$table$(printf '%b' "$text")" "$later"
done <<'CASES'
a unique index on an existing table|add_index :old, :b, unique: true, algorithm: :concurrently
a unique constraint|add_unique_constraint :old, :b
an exclusion constraint|add_exclusion_constraint :old, "b WITH =", using: :gist
a foreign key|add_foreign_key :old, :accounts
a check|add_check_constraint :old, "b > 0"
a check goes|remove_check_constraint :old, name: "c"
a foreign key goes|remove_foreign_key :old, :accounts
timestamps|add_timestamps :old
a filled reference|add_belongs_to :old, :account, null: false
a reference|add_reference :old, :account
a column to fill, on the next line|add_column :old, :b,\n               :boolean, null: false
a column to fill, with a constant|add_column :old, :b, :boolean, OPTIONS
a column with a computed default|add_column :old, :b, :uuid, default: -> { "gen_random_uuid()" }
a column that counts|add_column :old, :b, :bigserial
a changed type|change_column :old, :b, :bigint
a changed default|change_column_default :old, :b, from: 1, to: 2
a changed table|change_table :old do |t|\n      t.text :b\n    end
a column goes|remove_column :old, :b
an index goes|remove_index :old, :b
a table goes|drop_table :old
a table is made by force|create_table :b, force: :cascade do |t|\n      t.text :b\n    end
an index that locks|add_index :old, :b
rows by a model|User.where(a: 1).update_all(b: 2)
update!|User.first.update!(a: 1)
update_columns|User.first.update_columns(a: 1)
save!|user.save!
destroy|User.last.destroy
upsert_all|User.upsert_all(rows)
find_each|User.find_each do |u|\n      u.touch\n    end
a job|Omni::FillJob.perform_later
a file|execute File.read("x.sql")
a view|execute "CREATE OR REPLACE VIEW analytics.a AS SELECT 1"
a function|execute "CREATE OR REPLACE FUNCTION f() RETURNS int LANGUAGE sql AS 'SELECT 1'"
a trigger goes|execute "DROP TRIGGER t ON old"
row security|execute "ALTER TABLE old ENABLE ROW LEVEL SECURITY"
rights|execute "REVOKE ALL ON old FROM x"
SQL without the word column|execute "ALTER TABLE old ADD b int NOT NULL"
SQL that rewrites|execute "UPDATE omni.old AS o SET b = 1"
a unique index as SQL|execute "CREATE UNIQUE INDEX CONCURRENTLY i ON old (b)"
an index as SQL that locks|execute "CREATE INDEX i ON old (b)"
two statements in one|execute "CREATE INDEX CONCURRENTLY i ON old (b); DELETE FROM old"
two statements on one line|add_column :old, :b, :text; User.delete_all
a condition that does something|add_column :old, :b, :text if purge
code inside a text|add_column :old, :b, :text, comment: "#{User.delete_all}"
an unknown call|refresh_everything
CASES
ruby stop "an index beside running work, inside a transaction" 'add_index :a, :b, algorithm: :concurrently'

python add "a new table and what belongs to it" "$ptable"$'op.create_index("x", "a", ["id"], unique=True, schema=S)\n    op.create_foreign_key("f", "a", "b", ["id"], ["id"], source_schema=S, schema=S)'
python add "an empty new column" 'op.add_column("old", sa.Column("b", sa.Text()), schema=S)'
python add "a filled new column" $'op.add_column(\n        "old",\n        sa.Column("b", sa.Integer(), nullable=False, server_default="0"),\n        schema=S,\n    )'
python add "an index beside running work" $'with op.get_context().autocommit_block():\n        op.create_index("i", "old", ["b"], postgresql_concurrently=True, schema=S)'
while IFS='|' read -r name text; do
  python stop "$name" "$ptable$(printf '%b' "$text")"
done <<'CASES'
a column to fill|op.add_column(\n        "old",\n        sa.Column("b", sa.Text(), nullable=False),\n    )
a column with a computed default|op.add_column("old", sa.Column("b", sa.DateTime(), server_default=sa.func.now()))
a column that points elsewhere|op.add_column("old", sa.Column("b", sa.Integer(), sa.ForeignKey("c.id")))
a unique column|op.add_column("old", sa.Column("b", sa.Integer(), unique=True))
the same name in another schema|op.create_index("i", "a", ["id"], schema="other")
a batch|with op.batch_alter_table("old") as batch:\n        batch.add_column(sa.Column("b", sa.Text()))
a unique index|op.create_index("i", "old", ["b"], unique=True, postgresql_concurrently=True)
an index that locks|op.create_index("i", "old", ["b"])
a unique constraint|op.create_unique_constraint("u", "old", ["b"])
a constraint goes|op.drop_constraint("u", "old")
a changed column|op.alter_column("old", "b", type_=sa.BigInteger())
rows|op.execute(sa.update(old).values(b=1))
SQL|op.execute("UPDATE old AS o SET b = 1")
SQL through the connection|op.get_bind().execute(sa.text("DELETE FROM old"))
a table goes|op.drop_table("old")
CASES
judge stop "TypeScript is not read" 3_x.ts 'export async function up(db) { await db.schema.createTable("a").execute(); }'
expect "update: a test is no migration" [ "$(g checkout -q -B judge "$A"; mkdir -p "$D/repo/chatwoot/spec/db/migrate"; echo "drop_table :a" >"$D/repo/chatwoot/spec/db/migrate/3_x.rb"; kind "$A" "$(commit judge)")" = none ]

# --- no change of the database ------------------------------------------------------
fresh "$B"
expect "deploy: a small update" dep run
expect "deploy: it runs" runs "$B"
expect "deploy: tried first, workers wait for the web" order "$b try-out" "$a stop omni-ai-worker omni-worker" \
  "$b up -d --no-build --no-deps omni-ai omni-core omni-web" "$b up -d --no-build --no-deps omni-ai-worker omni-worker"
expect "deploy: the database is not copied" never pg_dump
expect "deploy: the web is not stopped before" never "$a stop omni-ai "
expect "bases: looked for newer ones" has "$F/calls" "pull node:24-alpine"
expect "bases: the one without a name goes" has "$F/calls" "rmi sha256:oldnode"
expect "rollback: works" dep rollback
expect "rollback: the old version runs" runs "$A"
expect "rollback: the database stays" never dropdb
expect "rollback: the timer does not bring it back" dep run
expect "rollback: still the old one" runs "$A"

fresh "$B"
echo 1 >"$F/names-left"
expect "bases: first deployment" dep run
expect "bases: one that has another name stays" never "rmi sha256:oldnode"
: >"$F/calls"
g checkout -q -B main "$C"
green "$C"
expect "bases: second deployment" dep run
expect "bases: it runs" runs "$C"
expect "bases: not again for a week" never "pull "
touch -d '8 days ago' "$ST/bases-renewed"
g checkout -q -B main "$S"
green "$S"
expect "bases: third deployment, a week later" dep deploy "$S"
expect "bases: looked again" has "$F/calls" "pull node:24-alpine"
fresh "$B"
: >"$F/no-registry"
expect "bases: no registry, and the deployment goes on" dep run
expect "bases: it runs" runs "$B"
expect "bases: tried again next time" test ! -e "$ST/bases-renewed"

# --- a change that only adds ---------------------------------------------------------
fresh "$C"
expect "deploy: additions" dep run
expect "deploy: copied and changed while the old version runs" order pg_dump \
  "$c run --rm --no-deps -T -e POSTGRES_STATEMENT_TIMEOUT=0 -e PGOPTIONS=-c lock_timeout=20s omni-core" "$c try-out" "$a stop omni-ai-worker omni-worker"
expect "deploy: and it runs" runs "$C"
expect "deploy: a rollback would keep the database" test ! -e "$ST/previous-dump"
fresh "$C"
: >"$F/migrate-fails"
refuse "deploy: a migration that fails" dep run
expect "deploy: nothing was stopped" never " stop "
expect "deploy: nothing was started" never " up "
expect "deploy: it is not tried again" test -s "$ST/failed/$C"
fresh "$C"
: >"$F/try-out-fails"
refuse "deploy: a version that does not start" dep run
expect "deploy: is found before anything is stopped" never " stop "
fresh "$K"
: >"$F/settings-fail"
refuse "deploy: a service that does not start with these settings" dep deploy "$K"
expect "deploy: says which setting" has "$T/out" "omni-flows does not start: OMNI_X is missing"
expect "deploy: before the copy and before anything is stopped" never pg_dump
expect "deploy: the old version goes on" runs "$A"
rm "$F/settings-fail"
expect "deploy: with them it goes on" dep deploy "$K"
expect "deploy: the settings were asked first" order "settings run --rm --no-deps -T omni-flows node dist/server.js --check" pg_dump "$a stop"
for service in omni-ai omni-ai-worker omni-ai-voice-worker; do
  expect "deploy: $service too" order "settings run --rm --no-deps -T $service python -m app.check_start" pg_dump
done
fresh "$B"
expect "deploy: a version from before this check is not asked" dep deploy "$B"
expect "deploy: for it would simply start" never settings

# --- it runs, but the site does not answer ----------------------------------------------
fresh "$C"
echo "$C" >"$F/broken"
refuse "deploy: a version that does not answer" dep run
expect "deploy: the old one is back" runs "$A"
expect "deploy: its workers never ran" never "$c up -d --no-build --no-deps omni-ai-worker"
expect "deploy: no message is lost, the database stays" never dropdb

# --- a change the running version cannot live with ----------------------------------------
fresh "$S"
expect "deploy: a stop waits for the night" dep run
expect "deploy: nothing happened at noon" test ! -s "$F/calls"
expect "deploy: status says so" bash -c 'grep -q "waits for 01:00-06:00" "$1"' _ "$ST/waiting"
echo 02:00 >"$F/clock"
expect "deploy: at night" dep run
expect "deploy: stop, copy, change" order "$a stop omni-ai omni-ai-worker omni-core omni-web omni-worker" pg_dump "$r run" "$r try-out" "$r up"
expect "deploy: and the new one runs" runs "$S"
expect "rollback: with the old database" dep rollback
expect "rollback: stop, copy, then the old dump" order pg_dump "$r rm -sf" pg_dump dropdb pg_restore "$a up"
expect "rollback: status lists what was written since" bash -c 'grep -q "^kept: .*-written-since.dump" "$1"' _ <(fd status 2>&1)
refuse "rollback: not a second time" dep rollback
expect "rollback: and says why" has "$T/out" "no previous version"
echo "$A" >"$ST/previous"
refuse "rollback: not to the version that runs" dep rollback
fresh "$S"
echo "$S" >"$F/broken"
refuse "deploy: a broken one, by hand at noon" dep deploy "$S"
expect "deploy: what came in is kept, then the old database" order pg_dump "$r up" pg_dump dropdb pg_restore "$a up"
expect "deploy: the old version again" runs "$A"
expect "deploy: no worker of the broken one" never "$r up -d --no-build --no-deps omni-ai-worker"

# --- the way back does not work either --------------------------------------------------
broken() { fresh "$S"; echo "$S" >"$F/broken"; }
broken
: >"$F/later-dumps-fail"
refuse "no copy of the new data" dep deploy "$S"
expect "no copy of the new data: the database keeps it under another name" order "$r up" pg_dump 'rename: ALTER DATABASE "product" RENAME TO "product_until_' pg_restore "$a up"
expect "no copy of the new data: written down" has "$ST/kept-databases" product_until_
expect "no copy of the new data: no half file is left" test -z "$(ls "$HOME_/backups"/*.part 2>/dev/null)"
expect "no copy of the new data: the old version runs" runs "$A"
broken
: >"$F/later-dumps-fail"
: >"$F/rename-fails"
refuse "no copy and no other name" dep deploy "$S"
expect "no copy and no other name: nothing is dropped" never dropdb
expect "no copy and no other name: asks for help" has "$ST/needs-help" "the database was not touched"
broken
: >"$F/restore-fails"
refuse "a restore that fails" dep deploy "$S"
expect "a restore that fails: asks for help" has "$ST/needs-help" "the restore of the old database failed"
expect "a restore that fails: keeps the record" test -s "$ST/in-progress"
rm "$F/restore-fails"
expect "a restore that fails: the next run tries again" dep run
expect "a restore that fails: and it works" runs "$A"
expect "a restore that fails: help is not needed any more" test ! -e "$ST/needs-help"
broken
echo "$S $A $HOME_/backups/gone.dump" >"$ST/in-progress"
refuse "a dump that is gone" dep run
expect "a dump that is gone: nothing is dropped or removed" never "dropdb"
expect "a dump that is gone: asks for help" has "$ST/needs-help" "missing or damaged"

# --- a record that a power cut damaged ----------------------------------------------------
for text in "" "abc" "$S"; do
  fresh "$A"
  printf '%s' "$text" >"$ST/in-progress"
  expect "damaged record '${text:0:7}': the timer goes on" dep run
  expect "damaged record '${text:0:7}': the recorded version is started" order "$a up"
  expect "damaged record '${text:0:7}': and it is told" has "$ST/needs-help" "was damaged"
  expect "damaged record '${text:0:7}': once" test ! -e "$ST/in-progress"
done

# --- waiting for somebody else's deployment -------------------------------------------------
fresh "$B"
echo "$S $A" >"$ST/in-progress"
flock "$HOME_/.lock" /bin/sleep 4 &
other=$!
/bin/sleep 0.5
FAKE_DEPLOY="$F" PATH="$D/bin:$PATH" bash "$DEPLOY/fonex-deploy.sh" rollback >"$T/out" 2>&1 &
waits=$!
for _ in $(seq 1 50); do ! grep -q waiting "$T/out" || break; /bin/sleep 0.1; done
expect "waiting: says so" has "$T/out" "waiting"
kill -TERM $waits
wait $waits 2>/dev/null
expect "waiting: stopping it undoes nothing" test ! -s "$F/calls"
expect "waiting: the other's record stays" has "$ST/in-progress" "$S $A"
wait $other

# --- room ------------------------------------------------------------------------------------
fresh "$C"
echo 30 >"$F/db-gb"
echo 12G >"$F/free"
echo "OK $(date +%s) x" >"$ST/backup-status"
expect "room: none is asked for a copy that is not made" dep run
expect "room: no copy, the nightly one is good" never pg_dump
expect "room: it runs" runs "$C"
fresh "$C"
echo 30 >"$F/db-gb"
echo 12G >"$F/free"
refuse "room: a copy needs it" dep run
expect "room: the reason is written down" has "$ST/waiting" "$C has no room: 12 GB are free, it needs 38"

fresh "$B"
echo "DEPLOY_HOURS=22:00-04:00" >>"$HOME_/deploy.conf"
expect "hours: a small update waits too" dep run
expect "hours: nothing happened" test ! -s "$F/calls"
echo 03:59 >"$F/clock"
expect "hours: over midnight" dep run
expect "hours: done" runs "$B"
sed -i '/^DEPLOY_HOURS=/d' "$HOME_/deploy.conf"

# --- cut off during the copy ----------------------------------------------------------------
cut_off() { # cut_off <signal>
  fresh "$S"
  : >"$F/slow-dump"
  fd deploy "$S" >"$T/out" 2>&1 &
  local pid=$!
  for _ in $(seq 1 100); do [ ! -e "$F/dumping" ] || break; /bin/sleep 0.1; done
  # The function runs in a shell of its own: the script is its child.
  kill "-$1" "$(pgrep -P "$pid" | head -1)" 2>/dev/null || kill "-$1" "$pid"
  wait "$pid" 2>/dev/null
  rm -f "$F/slow-dump"
}
cut_off TERM
expect "cut off: the old version starts again at once" runs "$A"
expect "cut off: the database was not touched" never dropdb
expect "cut off: recorded" has "$ST/failed/$S" interrupted
cut_off KILL
flock "$HOME_/.lock" true # what it had started ends too
expect "killed: a record says what to do" has "$ST/in-progress" "$S $A"
expect "killed: the next run" dep run
expect "killed: starts the old version" runs "$A"
expect "killed: with its database" never dropdb
cut_off HUP
expect "a closed terminal: the deployment goes on" runs "$S"

if command -v script >/dev/null; then # with a terminal
  fresh "$B"
  FAKE_DEPLOY="$F" PATH="$D/bin:$PATH" script -qec "bash '$DEPLOY/fonex-deploy.sh' run" /dev/null >"$T/out" 2>&1 </dev/null
  expect "a terminal: the deployment works" runs "$B"
  expect "a terminal: what it said is also in a file" has "$HOME_/logs/deploy.log" "DONE: $B is live"
fi

# --- files that Postgres, Redis, Keycloak and nginx need to start -------------------------------
fresh "$B"
mkdir -p "$HOME_/releases/old1/dev/postgres" "$HOME_/releases/old2"
touch "$HOME_/releases/old1/dev/postgres/init.sql"
printf '%s\n' "$HOME_/releases/old1/dev/postgres/init.sql" "$HOME_/releases/gone/dev/postgres/init.sql" >"$F/mounts"
expect "releases: deploy" dep run
expect "releases: a mounted one stays" test -e "$HOME_/releases/old1/dev/postgres/init.sql"
expect "releases: another old one goes" test ! -e "$HOME_/releases/old2"
expect "releases: a file deleted earlier is back" test -s "$HOME_/releases/gone/dev/postgres/init.sql"
fresh "$B"
mkdir -p "$HOME_/releases/old2"
: >"$F/docker-is-silent"
expect "releases: deploy, and Docker does not say what is in use" dep run
expect "releases: then nothing is deleted" test -e "$HOME_/releases/old2"
unset -f g commit fresh green fd dep order runs never kind judge ruby python cut_off broken
