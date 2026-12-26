#!/usr/bin/env bash
# The images as a server builds them (fonex-deploy.sh, build_all): they start, nothing works as root, a folder that an
# older version wrote as root is handed over, and nothing that only tests need is inside.
# `bash deploy/tests/server-images.sh`; needs docker.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
P=fximg
FAILS=0
check() { if [ "$2" = "$3" ]; then echo "ok   images: $1"; else echo "FAIL images: $1 (wanted $2, got $3)"; FAILS=1; fi; }
finish() {
  if [ $FAILS != 0 ]; then for c in core ai voice web; do echo "--- $c"; docker logs --tail 40 $P-$c 2>&1; done; fi
  docker rm -f -v $P-core $P-ai $P-voice $P-web $P-postgres $P-redis >/dev/null 2>&1
  docker volume rm $P-storage $P-data $P-models >/dev/null 2>&1
  docker network rm $P >/dev/null 2>&1
}
trap finish EXIT
build() { # build <name> <context> <dockerfile> [arguments]
  local name=$1 context=$2 file=$3
  shift 3
  docker build -q -t "$P/$name" -f "$ROOT/$file" "$@" "$ROOT/$context" >/dev/null || { echo "FAIL images: $name does not build"; exit 1; }
}
build core chatwoot dev/docker/omni-core.Dockerfile --build-arg BUNDLE_WITHOUT=development:test
build ai omni-ai omni-ai/Dockerfile --build-arg OMNI_AI_EXTRAS=voice
build voice omni-voice omni-voice/Dockerfile
build web . deploy/docker/omni-web.Dockerfile
in_time() { for _ in $(seq 1 90); do "$@" >/dev/null 2>&1 && { echo yes; return; }; sleep 2; done; echo no; }
says() { # says <text> <command>: its whole output is read first, so an early end of grep changes nothing
  local text=$1 out
  shift
  out=$("$@" 2>&1)
  ! grep -qi "$text" <<<"$out" || echo yes
}
# The user of every process of a container. Asked as user 1000, so that a 0 is never the question itself.
# shellcheck disable=SC2016 # runs in the container
users() { docker exec -u 1000 "$1" sh -c 'for p in /proc/[0-9]*; do [ "$p" = "/proc/$$" ] || awk "/^Uid:/ {print \$2}" "$p/status" 2>/dev/null; done | sort -u | tr "\n" " "'; }
as_root_before() { # as_root_before <volume>: what an older version left
  docker volume create "$1" >/dev/null
  docker run --rm -v "$1:/v" alpine:3 sh -c 'mkdir -p /v/ab/cd && echo old >/v/ab/cd/file && chown -R 0:0 /v'
}

docker network create $P >/dev/null
docker run -d --name $P-postgres --network $P --network-alias postgres -e POSTGRES_USER=fonex -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=product \
  -v "$ROOT/dev/postgres/init-schemas.sql:/docker-entrypoint-initdb.d/01.sql:ro" pgvector/pgvector:pg16 >/dev/null
docker run -d --name $P-redis --network $P --network-alias redis redis:7-alpine >/dev/null
check "PostgreSQL is there" yes "$(in_time docker exec $P-postgres pg_isready -h 127.0.0.1 -U fonex -d product)"

# --- omni-core, as in production --------------------------------------------------
as_root_before $P-storage
docker run -d --name $P-core --network $P -v $P-storage:/app/storage -e RAILS_ENV=production -e FORCE_SSL=false -e CW_EDITION=ce \
  -e POSTGRES_HOST=postgres -e POSTGRES_DATABASE=product -e POSTGRES_USERNAME=fonex -e POSTGRES_PASSWORD=pw -e REDIS_URL=redis://redis:6379/0 \
  -e RAILS_EAGER_LOAD=1 -e FRONTEND_URL=https://support.example.com -e OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni \
  -e OMNI_OIDC_CLIENT_ID=omni-web -e OMNI_OIDC_JWKS_URL=http://keycloak:8080/auth/realms/fonex-omni/protocol/openid-connect/certs \
  -e "SECRET_KEY_BASE=$(openssl rand -hex 32)" -e "OMNI_SECRETS_KEY=$(openssl rand -hex 32)" -e "OMNI_SERVICE_TOKEN_SECRET=$(openssl rand -hex 32)" \
  -e "OMNI_FLOWS_SERVICE_TOKEN_SECRET=$(openssl rand -hex 32)" $P/core >/dev/null
check "omni-core prepares its database and answers" yes "$(in_time docker exec $P-core curl -fsS http://127.0.0.1:3000/api/omni/v1/health)"
check "omni-core: nothing is root" "1000 " "$(users $P-core)"
check "omni-core: an older file is still read, a new folder can be made" old \
  "$(docker exec -u app $P-core sh -c 'mkdir /app/storage/ab/new /app/storage/xy && cat /app/storage/ab/cd/file')"
docker exec $P-core sh -c 'mkdir -p /app/tmp/cache/by-root /app/storage/by-root && echo x >/app/storage/ab/by-root-file' # as somebody does who forgets "-u app"
docker restart $P-core >/dev/null
check "omni-core answers after a restart" yes "$(in_time docker exec $P-core curl -fsS http://127.0.0.1:3000/api/omni/v1/health)"
check "omni-core: what root made in between is handed over" "app app app" "$(docker exec $P-core stat -c %U /app/tmp/cache/by-root /app/storage/by-root /app/storage/ab/by-root-file | tr '\n' ' ' | sed 's/ $//')"
gems=$(docker exec -u app $P-core bundle list 2>/dev/null)
check "omni-core: its gems can be listed" 1 "$(grep -c ' rails (' <<<"$gems")"
check "omni-core: no test gems" "" "$(grep -oE '\* (rspec[a-z-]*|brakeman|byebug|web-console|rubocop|webmock|simplecov|bullet) ' <<<"$gems")"
check "omni-core: tasks can be listed" yes "$(says omni:privacy docker exec -u app $P-core bundle exec rake -T)"
check "omni-core: a worker starts" yes "$(says 'Booted Rails' docker exec -u app $P-core timeout 60 bundle exec sidekiq -C engines/omni_core/config/sidekiq/messages.yml)"

# --- omni-ai with the voice packages ------------------------------------------------
as_root_before $P-data
as_root_before $P-models
AI=(--network $P -v $P-data:/app/data -v $P-models:/app/models -e HF_HOME=/app/models -e APP_ENV=production
  -e OMNI_AI_DEV_UNSAFE=false -e OMNI_AI_SANDBOX=off -e "OMNI_AI_CONTEXT_KEY=$(openssl rand -base64 32)"
  -e "OMNI_SERVICE_TOKEN_SECRET=$(openssl rand -hex 32)" -e "OMNI_FLOWS_SERVICE_TOKEN_SECRET=$(openssl rand -hex 32)"
  -e "OMNI_SECRETS_KEY=$(openssl rand -hex 32)" -e OMNI_CORE_URL=http://omni-core:3000 -e OMNI_FLOWS_URL=http://omni-flows:8002
  -e OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni -e OMNI_OIDC_CLIENT_ID=omni-web
  -e OMNI_OIDC_JWKS_URL=http://keycloak:8080/auth/realms/fonex-omni/protocol/openid-connect/certs
  -e DATABASE_URL=postgresql+psycopg://fonex:pw@postgres:5432/product -e REDIS_URL=redis://redis:6379/1)
docker run --rm "${AI[@]}" $P/ai python -m app.check_start
check "omni-ai accepts the settings of a server" 0 $?
docker run --rm "${AI[@]}" $P/ai alembic upgrade head >/dev/null 2>&1
check "omni-ai changes its database" 0 $?
docker run -d --name $P-ai "${AI[@]}" $P/ai >/dev/null
check "omni-ai answers" yes "$(in_time docker exec $P-ai python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8001/health')")"
check "omni-ai: nothing is root" "1000 " "$(users $P-ai)"
check "omni-ai: the folders of an older version" ok "$(docker exec -u app $P-ai sh -c 'mkdir /app/data/ab/new /app/models/new && echo ok')"
docker run --rm --entrypoint sh -v "$ROOT/omni-ai/tests:/tests:ro" $P/ai -c \
  'pip install -q --root-user-action=ignore pytest 2>/dev/null; python -m pytest -q -p no:cacheprovider /tests/test_audio_formats.py'
check "omni-ai reads every kind of sound" 0 $?
# x264 has 2 MB, x265 has 5 MB; ours are empty.
check "omni-ai: no GPL encoder" 0 "$(docker run --rm --entrypoint sh $P/ai -c 'find / -xdev \( -name "libx264*" -o -name "libx265*" \) -size +64k 2>/dev/null | wc -l')"
check "omni-ai: no compiler" "" "$(docker run --rm --entrypoint sh $P/ai -c 'for tool in gcc cc ld nm curl; do command -v $tool; done')"

# --- omni-voice, omni-web -------------------------------------------------------------
docker run -d --name $P-voice --network $P -e NODE_ENV=production -e OMNI_OIDC_CLIENT_ID=omni-web \
  -e OMNI_OIDC_JWKS_URL=http://keycloak:8080/auth/realms/fonex-omni/protocol/openid-connect/certs -e PORT=8003 -e DATABASE_URL=postgres://fonex:pw@postgres:5432/product -e REDIS_URL=redis://redis:6379/3 \
  -e OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni $P/voice >/dev/null
check "omni-voice answers" yes "$(in_time docker exec $P-voice wget -qO- http://127.0.0.1:8003/health)"
check "omni-voice: nothing is root" "1000 " "$(users $P-voice)"
docker run -d --name $P-web --network $P $P/web >/dev/null
check "omni-web answers" yes "$(in_time docker exec $P-web wget -qO- http://127.0.0.1:5173/app/)"
check "omni-web: the licences of others" yes "$(says '^react ' docker exec $P-web wget -qO- http://127.0.0.1:5173/app/third-party-licences.txt)"
check "omni-web: nothing is root" 0 "$(users $P-web | grep -cw 0)"
exit $FAILS
