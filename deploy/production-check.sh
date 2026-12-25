#!/usr/bin/env bash
# Run before the server moves to Rails production mode (deploy/README.md). Changes nothing and never
# prints a value.
set -uo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

bad=0
fail() { echo "FAIL $*"; bad=1; }
ok() { echo "ok   $*"; }

for name in SECRET_KEY_BASE OMNI_SECRETS_KEY OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET \
  POSTGRES_PASSWORD OMNI_OIDC_ISSUER KEYCLOAK_ADMIN_PASSWORD; do
  value=$(env_value "$name")
  if [ -z "$value" ]; then
    fail "$name is not set in $SITE_DIR/.env"
  elif [[ "$value" == dev_only* || "$value" == fonex_dev_password || "$value" == admin_dev_only ]]; then
    fail "$name is the development default"
  else
    ok "$name is set"
  fi
done
strong_admin_password "$(env_value KEYCLOAK_ADMIN_PASSWORD)" || fail "KEYCLOAK_ADMIN_PASSWORD has fewer than 16 characters"
for name in OMNI_OIDC_ISSUER OMNI_OIDC_JWKS_URL; do
  [[ ! "$(env_value $name)" =~ ^https?://(localhost|127\.0\.0\.1)([:/]|$) ]] || fail "$name points to localhost"
done
[ "$(env_value OMNI_SERVICE_TOKEN_SECRET)" != "$(env_value OMNI_FLOWS_SERVICE_TOKEN_SECRET)" ] ||
  [ -z "$(env_value OMNI_SERVICE_TOKEN_SECRET)" ] || fail "the two service token secrets must differ"

# Stored data is readable only with the keys the running server has now.
core="${CORE_CONTAINER-$PROJECT-omni-core-1}"
running=$(mktemp) planned=$(mktemp)
trap 'rm -f "$running" "$planned"' EXIT
if container_env "$core" >"$running" && [ -s "$running" ]; then
  for name in $STORED_DATA_KEYS; do
    value=$(env_value "$name")
    # The optional ActiveRecord keys may come from the site file, which does not change here.
    [[ -n "$value" || "$name" != ACTIVE_RECORD_* ]] || value=$(sed -n "s/^$name=//p" "$running" | tail -1)
    echo "$name=$value"
  done >"$planned"
  if grep -qE '^(SECRET_KEY_BASE|OMNI_SECRETS_KEY)=dev_only' "$running"; then
    fail "the running server encrypts with a development key. STOP: read 'A server with a development key' in deploy/README.md"
  else
    changed=$(changed_keys "$running" "$planned")
    for name in $changed; do
      fail "$name in .env is not the value the running server uses. Put the running value in .env; do NOT make a new one"
    done
    [ -n "$changed" ] || ok "the keys are the ones the running server uses"
  fi
else
  echo "note no running $core: this looks like a new server, so make new secrets (README)"
fi

# What a stranger can reach. Asked of the running system: the server's own files can change every setting.
for service in postgres redis keycloak; do
  open=$(docker port "$PROJECT-$service-1" 2>/dev/null | grep -vE -- '-> (127\.0\.0\.1|\[::1\]):' | sort -u | tr '\n' ' ')
  [ -z "$open" ] || fail "$service is published to the network: $open"
done
keycloak="${KEYCLOAK_CONTAINER:-$PROJECT-keycloak-1}"
if docker inspect "$keycloak" >/dev/null 2>&1; then
  bash "$(dirname "$0")/keycloak-harden.sh" check || bad=1
  issuer=$(env_value OMNI_OIDC_ISSUER)
  for header in Host X-Forwarded-Host; do
    if curl -sk -m 10 -H "$header: stranger.invalid" "$issuer/.well-known/openid-configuration" </dev/null | grep -qF stranger.invalid; then
      fail "a caller can choose the address in Keycloak's mails with the header $header: use the new nginx template"
    fi
  done
  ! accounts_in_container "$keycloak" ||
    echo "WARN every sign-in account is inside the Keycloak container: read 'Keycloak keeps its accounts' in deploy/README.md"
  settings=$(container_env "$keycloak" | grep '^KC_DB')
  database=$(sed -n 's/^KC_DB_URL_DATABASE=//p; s#^KC_DB_URL=.*/\([^/?;]*\).*#\1#p' <<<"$settings" | tail -1)
  [[ "$settings" != *KC_DB=postgres* || -z "$database" || "$database" != "$(db_name)" ]] ||
    echo "WARN Keycloak shares the product's database: a rollback also takes back new accounts and passwords"
else
  [ -n "$(env_value KEYCLOAK_DB_PASSWORD)" ] || fail "KEYCLOAK_DB_PASSWORD is not set in $SITE_DIR/.env: a new Keycloak keeps its accounts in PostgreSQL"
  echo "note Keycloak does not run yet: run this check again when it does"
fi
[ $bad = 0 ] && echo "READY for production mode" || echo "NOT ready. Nothing was changed."
exit $bad
