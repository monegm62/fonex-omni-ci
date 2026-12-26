#!/usr/bin/env bash
# Closes what a stranger could use on the sign-in of a running server. Never stops or recreates Keycloak.
#   keycloak-harden.sh          says what is open, changes nothing (production-check.sh runs this too)
#   keycloak-harden.sh apply    locks an account for some minutes after 15 wrong passwords, asks for a password of
#                               8 characters that is not the name, keeps sign-in events for 30 days, removes the
#                               test client and the @demo.local people, and gives the administrator the password
#                               of .env. On a version where "forgot password" gives accounts to strangers it switches
#                               that off. Safe to run again: it changes only what is open.
#   keycloak-harden.sh forgot-password on|off
# Look at the names it shows first: whoever still works with a @demo.local account can no longer sign in.
set -Eeuo pipefail
# shellcheck source=deploy/lib-db.sh
. "$(dirname "$0")/lib-db.sh"
load_config

KC="${KEYCLOAK_CONTAINER:-$PROJECT-keycloak-1}"
ISSUER=$(env_value OMNI_OIDC_ISSUER)
REALM=${ISSUER##*/}
[[ "$REALM" =~ ^[A-Za-z0-9_.-]+$ ]] || die "OMNI_OIDC_ISSUER in $SITE_DIR/.env does not end with the name of the realm"
PASSWORD=$(env_value KEYCLOAK_ADMIN_PASSWORD)

inside() { # inside <commands> [arguments]: in the Keycloak container, signed in as its administrator
  local commands=$1
  shift
  printf '%s\n' "$PASSWORD" | docker exec -i "$KC" bash -c "$KC_LOGIN
$commands" harden "$REALM" "$@"
}
# shellcheck disable=SC2016 # these run in the container
READ='printf "{\"login\":\"%s\",\"realm\":" "$login"
kc get "realms/$1"
printf ",\"test_client\":"; kc get clients -r "$1" -q clientId=omni-e2e-dev --fields id
printf ",\"demo\":"; kc get users -r "$1" -q email=@demo.local -q max=1000 --fields id,username,email
echo "}"'
state() { STATE=$(inside "$READ") && jq -e .realm.realm <<<"$STATE" >/dev/null || die "Keycloak did not answer"; }
is() { jq -e "$1" <<<"$STATE" >/dev/null; }
DEMO='.demo[] | select((.email // .username) | endswith("@demo.local"))'
LOCKS='.realm.bruteForceProtected == true and .realm.permanentLockout != true'
POLICY='(.realm.passwordPolicy // "") | test("length\\(")'
EVENTS='.realm.eventsEnabled == true'
ADMIN='.login == "env"'
RESET='.realm.resetPasswordAllowed == true'

report() {
  local bad=0 name
  problem() { echo "FAIL Keycloak: $*"; bad=1; }
  code() { ask_site -sk -m 20 -o /dev/null -w '%{http_code}' "$@" || true; } # 000: no answer
  [ "$(code "$ISSUER/.well-known/openid-configuration" </dev/null)" = 200 ] || problem "$ISSUER does not answer"
  [ "$(code "${ISSUER%/realms/*}/realms/master" </dev/null)" != 200 ] ||
    problem "the administrator's sign-in is public (/auth/realms/master): use the new nginx template"
  strong_admin_password "$PASSWORD" || problem "KEYCLOAK_ADMIN_PASSWORD in .env has fewer than 16 characters"
  is "$ADMIN" || problem "the administrator still has the password Keycloak was started with, not KEYCLOAK_ADMIN_PASSWORD of .env"
  is "$LOCKS" || problem "nobody stops wrong passwords (or an account is locked for good)"
  is "$POLICY" || problem "any password is accepted"
  if is "$RESET" && ! reset_is_safe "$VERSION"; then
    problem "'forgot password' of version ${VERSION:-(unknown)} gives any account to a stranger (CVE-2026-18963): run this with apply, then keycloak-update.sh"
  elif ! reset_is_safe "$VERSION"; then
    echo "WARN Keycloak: version ${VERSION:-(unknown)} has known holes, only 'forgot password' is switched off: keycloak-update.sh"
  fi
  is "$EVENTS" || problem "sign-in events are not kept"
  is '.test_client == []' || problem "the test client omni-e2e-dev exists; its secret is public"
  for name in $(jq -r "$DEMO | .username" <<<"$STATE" | tr -d '\r'); do problem "the demo account $name exists; its password is public"; done
  # The secret of the development realm, tried as a stranger would.
  case "$(printf 'grant_type=client_credentials&client_id=omni-backend&client_secret=dev-only-change-in-production' |
    code --data @- "$ISSUER/protocol/openid-connect/token")" in
    400 | 401) ;;
    200) problem "omni-backend has its development secret; run keycloak-invitations.sh" ;;
    *) problem "it could not be tried whether omni-backend has its development secret" ;;
  esac
  [ $bad = 0 ] && echo "ok   Keycloak: sign-in is closed to strangers"
  return $bad
}

# shellcheck disable=SC2016 # these run in the container
apply() {
  local id
  if ! is "$ADMIN"; then
    [[ "$PASSWORD" =~ ^[A-Za-z0-9_.~-]{16,}$ ]] ||
      die "KEYCLOAK_ADMIN_PASSWORD in .env must be at least 16 characters of letters, digits and _ . ~ - (openssl rand -hex 32)"
    # The new password arrives on stdin and is read by KC_LOGIN: it is on no command line of the server.
    inside 'printf "{\"type\":\"password\",\"temporary\":false,\"value\":\"%s\"}" "$admin_password" >"$conf.new"
      trap '\''rm -f "$conf" "$conf.new"'\'' EXIT
      id=$(kc get users -r master -q "username=$user" -q exact=true --fields id --format csv --noquotes | tr -d "\r")
      kc update "users/$id/reset-password" -r master -n -f "$conf.new"' >/dev/null
    log "the administrator has the password of .env now"
  fi
  is "$LOCKS" || inside 'kc update "realms/$1" -s bruteForceProtected=true -s permanentLockout=false -s failureFactor=15 \
    -s waitIncrementSeconds=60 -s minimumQuickLoginWaitSeconds=60 -s maxFailureWaitSeconds=900 -s maxDeltaTimeSeconds=43200'
  is "$POLICY" || inside 'kc update "realms/$1" -s "passwordPolicy=\"length(8) and notUsername(undefined) and notEmail(undefined)\""'
  ! is "$RESET" || reset_is_safe "$VERSION" || forgot_password off
  is "$EVENTS" || inside 'kc update events/config -r "$1" -s eventsEnabled=true -s eventsExpiration=2592000'
  for id in $(jq -r '.test_client[].id' <<<"$STATE" | tr -d '\r'); do inside 'kc delete "clients/$2" -r "$1"' "$id"; done
  for id in $(jq -r "$DEMO | .id" <<<"$STATE" | tr -d '\r'); do inside 'kc delete "users/$2" -r "$1"' "$id"; done
}

# shellcheck disable=SC2016 # runs in the container
forgot_password() { # forgot_password <on|off>
  case $1 in
    on)
      reset_is_safe "$VERSION" || die "not with version ${VERSION:-(unknown)}: it gives any account to a stranger. First keycloak-update.sh"
      is '(.realm.smtpServer.host // "") != ""' || log "note: this realm has no mail server, so nobody gets the e-mail"
      inside 'kc update "realms/$1" -s resetPasswordAllowed=true'
      ;;
    off) inside 'kc update "realms/$1" -s resetPasswordAllowed=false' ;;
    *) die "use: keycloak-harden.sh forgot-password on|off" ;;
  esac
  log "'forgot password' is $1"
}

VERSION=$(keycloak_version "$KC") || VERSION=""
state
case "${1:-check}" in
  forgot-password) forgot_password "${2:-}" ;;
  check) report ;;
  apply)
    apply
    state
    report
    ;;
  *) die "use: keycloak-harden.sh [check|apply|forgot-password on|off]" ;;
esac
