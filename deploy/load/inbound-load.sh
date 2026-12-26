#!/usr/bin/env bash
# How many inbound WhatsApp messages a second can this machine work through? Everything is thrown away at the end.
# Usage: inbound-load.sh "<processes>:<customers>:<messages of each> ..."
set -uo pipefail
cd "$(dirname "$0")"
P=fonex-load NET=fonex-load-net
IMG="fonex-omni-demo/omni-core:$(cat ~/fonex-omni-deploy/state/current)"
exec 9>~/fonex-omni-deploy/.lock; flock -w 2400 9 || { echo "a deployment is running"; exit 1; }
clean() { docker ps -aq --filter "name=^$P-" | xargs -r docker rm -f >/dev/null 2>&1; docker network rm $NET >/dev/null 2>&1; rm -f load.env; }
clean; trap clean EXIT
docker network create --internal $NET >/dev/null
r() { openssl rand -hex 32; }
PG=$(r)
cat > load.env <<V
RAILS_ENV=production
CW_EDITION=ce
RAILS_EAGER_LOAD=1
RAILS_LOG_TO_STDOUT=true
LOG_LEVEL=warn
FORCE_SSL=false
SECRET_KEY_BASE=$(r)
OMNI_SECRETS_KEY=$(r)
OMNI_SERVICE_TOKEN_SECRET=$(r)
OMNI_FLOWS_SERVICE_TOKEN_SECRET=$(r)
POSTGRES_HOST=$P-pg
POSTGRES_DATABASE=load
POSTGRES_USERNAME=load
POSTGRES_PASSWORD=$PG
REDIS_URL=redis://$P-redis:6379/0
FRONTEND_URL=https://load.test
OMNI_OIDC_ISSUER=https://load.test/auth/realms/x
OMNI_OIDC_JWKS_URL=http://load.test/x
OMNI_OIDC_CLIENT_ID=omni-web
OMNI_INSTALLED_SERVICES=
DISABLE_TELEMETRY=true
RUBY_YJIT_ENABLE=1
V
chmod 600 load.env
docker run -d --name $P-pg --network $NET --memory 6g --shm-size 1g -e POSTGRES_USER=load -e POSTGRES_PASSWORD="$PG" -e POSTGRES_DB=load pgvector/pgvector:pg16 \
  -c shared_buffers=2GB -c max_connections=400 -c max_wal_size=4GB -c effective_io_concurrency=100 >/dev/null
docker run -d --name $P-redis --network $NET --memory 1g redis:7-alpine >/dev/null
for _ in $(seq 1 40); do docker exec $P-pg pg_isready -h 127.0.0.1 -U load >/dev/null 2>&1 && break; sleep 1; done
core() { docker run --rm --name $P-run --network $NET --env-file load.env -v "$PWD:/load:ro" "$IMG" "$@"; }
core bundle exec rails db:prepare >prepare.log 2>&1 || { tail -5 prepare.log; exit 1; }
core bundle exec rails runner /load/seed.rb 2>&1 | grep -E "SEEDED|Error" || exit 1
sql() { docker exec $P-pg psql -U load -d load -Atc "$1"; }
q() { docker exec $P-redis sh -c 'n=0; for k in $(redis-cli smembers queues); do n=$((n + $(redis-cli llen queue:$k))); done; echo $n'; }

first=1
for step in $1; do
  IFS=: read -r procs customers turns threads <<<"$step"
  core bundle exec rails runner /load/fill.rb "$customers" "$turns" "$first" 2>&1 | grep -E "FILLED|Error"
  first=$((first + customers)); want=$((customers * turns)); before=$(sql "select count(*) from messages where message_type=0")
  for i in $(seq 1 "$procs"); do docker run -d --name $P-w$i --network $NET --env-file load.env -e SIDEKIQ_CONCURRENCY=$threads "$IMG" bundle exec sidekiq -C config/sidekiq.yml >/dev/null; done
  # The clock starts at the first message, so the start of Ruby does not count.
  for _ in $(seq 1 600); do [ "$(sql "select count(*) from messages where message_type=0")" -gt "$before" ] && break; sleep 0.2; done
  t0=$(date +%s.%N); n0=$(sql "select count(*) from messages where message_type=0"); half=""
  for _ in $(seq 1 150); do
    sleep 1; n=$(sql "select count(*) from messages where message_type=0")
    if [ -z "$half" ] && [ $((n - before)) -gt $((want / 2)) ]; then half=$(docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' | grep "$P-" | awk -v p=$P '{c=$2+0; if ($1 ~ "-pg$") pg=c; else if ($1 ~ "redis") rd=c; else {w+=c; k++; m=$3}} END {printf "cpu%%: workers %d (%d procs) postgres %d redis %d, memory of one worker %s", w, k, pg, rd, m}'); fi
    [ $((n - before)) -ge "$want" ] && [ "$(q)" = 0 ] && break
  done
  t1=$(date +%s.%N)
  echo "RESULT procs=$procs threads=$threads messages=$((n - n0)) of $want seconds=$(echo "$t1 - $t0" | bc | cut -c1-5) per_second=$(echo "scale=1; ($n - $n0) / ($t1 - $t0)" | bc) left_in_queues=$(q) retries=$(docker exec $P-redis redis-cli zcard retry) | $half"
  docker ps -aq --filter "name=^$P-w" | xargs -r docker rm -f >/dev/null
done
sql "select 'messages '||count(*)||', size of table with indexes '||pg_size_pretty(pg_total_relation_size('messages'))||', bytes per message '||pg_total_relation_size('messages')/greatest(count(*),1) from messages"
sql "select 'whole database '||pg_size_pretty(pg_database_size('load'))"
