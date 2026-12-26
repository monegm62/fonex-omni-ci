#!/usr/bin/env bash
# The code sandbox of the server's compose file with real containers: that it runs code, and what code that breaks
# out of its isolate would find there. `bash deploy/tests/code-sandbox.sh`; needs docker and openssl.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
T=$(mktemp -d)
FAILS=0
for name in SECRET_KEY_BASE OMNI_SECRETS_KEY OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET OMNI_AI_CONTEXT_KEY POSTGRES_PASSWORD \
  KEYCLOAK_ADMIN_PASSWORD KEYCLOAK_DB_PASSWORD; do echo "$name=$(openssl rand -hex 32)"; done >"$T/.env"
cat >>"$T/.env" <<'ENV'
OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni
OMNI_FLOWS_SANDBOX=container
COMPOSE_PROFILES=code
ENV
dc() {
  TAG=t IMAGE_PREFIX=fxcode PUBLIC_URL=https://support.example.com docker compose --progress quiet -p fxcode \
    -f "$ROOT/dev/docker-compose.yml" -f "$ROOT/deploy/docker-compose.server.yml" --env-file "$T/.env" "$@"
}
BOX=fxcode-omni-code-1
finish() {
  [ $FAILS = 0 ] || docker logs --tail 40 $BOX 2>&1
  docker rm -f fxcode-hold >/dev/null 2>&1
  dc down -v >/dev/null 2>&1
  docker image rm fxcode/omni-flows:t >/dev/null 2>&1
  rm -r "$T"
}
trap finish EXIT
check() { if [ "$2" = "$3" ]; then echo "ok   code: $1"; else echo "FAIL code: $1 (wanted $2, got $3)"; FAILS=1; fi; }
stop() { echo "FAIL code: $*"; FAILS=1; exit 1; }

docker build -q -t fxcode/omni-flows:t "$ROOT/omni-flows" >/dev/null || stop "the image is not built"
dc up -d --no-deps omni-code || stop "the container does not start"
for _ in $(seq 1 30); do docker logs $BOX 2>&1 | grep -q ready && break; sleep 1; done
docker logs $BOX 2>&1 | grep -q ready || stop "it is not ready"

flows() { dc run --rm --no-deps -T "$@"; }
flows omni-flows node dist/code/check.js >"$T/out" 2>&1
check "omni-flows runs code in it" 0 $?
[ $FAILS = 0 ] || cat "$T/out"
flows -e OMNI_FLOWS_SANDBOX=off omni-flows node dist/code/check.js >/dev/null 2>&1
check "off runs none" 1 $?

check "it has no network" lo "$(docker exec $BOX ls /sys/class/net | xargs)"
check "it has no secret" 0 "$(docker exec $BOX env | grep -ciE 'secret|password|_url=')"
# As the user of a worker, which is what code that breaks out would be.
as_worker() { docker exec -u 20001:20001 $BOX "$@" >"$T/out" 2>&1; echo $?; }
check "a worker writes nowhere" 1 "$(as_worker sh -c 'touch /app/x || touch /tmp/x || touch /run/omni-code/x || touch /dev/shm/x')"
check "a worker reads nothing of the server process" 1 "$(as_worker cat /proc/1/environ)"
check "a worker cannot stop it" 1 "$(as_worker sh -c 'kill -9 1 2>/dev/null; kill -9 $(pgrep -f sandbox-server | head -1)')"
as_worker node -e 'require("net").connect("/run/omni-code/code.sock").on("connect", () => process.exit(0)).on("error", (e) => { console.log(e.code); process.exit(1); })' >/dev/null
check "a worker cannot ask for others" EACCES "$(cat "$T/out")"

# Two companies, held for a while.
users() { docker exec $BOX sh -c 'cat /proc/[0-9]*/status 2>/dev/null' | awk '/^Uid:/ && $2 >= 20000 {print $2}' | sort -u | wc -l; }
dc run -d --no-deps --name fxcode-hold omni-flows node --input-type=module -e '
  const { createCodeRunner } = await import("/app/dist/code/index.js");
  const box = createCodeRunner({ sandbox: "container", socketPath: "/run/omni-code/code.sock" });
  for (const company of [1, 2]) await box.forAccount(company).runAction("return 1", {});
  console.log("held");
  setTimeout(() => {}, 60000);' >/dev/null
for _ in $(seq 1 30); do docker logs fxcode-hold 2>&1 | grep -q held && break; sleep 1; done
check "every worker is a user of its own (two companies and the first try)" 3 "$(users)"
docker rm -f fxcode-hold >/dev/null
for _ in $(seq 1 10); do [ "$(users)" = 0 ] && break; sleep 1; done
check "workers end with the service that asked for them" 0 "$(users)"
exit $FAILS
