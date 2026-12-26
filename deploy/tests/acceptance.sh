# shellcheck shell=bash
# The script of the acceptance check, with a fake docker and a fake journey.
# run.sh sources this: it uses its functions (expect, refuse, has, hasnt, new_home) and folders.
A="$T/acceptance"
mkdir -p "$A/bin" "$A/scripts"
cp "$DEPLOY"/{lib-db.sh,acceptance-check.sh} "$A/scripts/"
export ACALLS="$A/calls" AFAKE="$A"
cat >"$A/bin/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >>"$ACALLS"
case "$*" in
  "ps "*) cat "$AFAKE/ps" ;;
  *acceptance:open) cat "$AFAKE/open"; ! grep -q REFUSED "$AFAKE/open" ;;
  *acceptance:close) echo CLOSED ;;
esac
SH
cat >"$A/bin/python3" <<'SH'
#!/usr/bin/env bash
cat >"$AFAKE/given"
cat "$AFAKE/journey"
SH
printf '#!/usr/bin/env bash\nexit "$(cat "$AFAKE/curl-rc")"\n' >"$A/bin/curl"
for name in production-check backup; do # what it says goes wrong is in <name>-says
  printf '#!/usr/bin/env bash\necho "%s $*" >>"$ACALLS"\n[ ! -s "$AFAKE/%s-says" ] || { cat "$AFAKE/%s-says"; exit 1; }\n' $name $name $name >"$A/scripts/$name.sh"
done
chmod +x "$A"/bin/*
new_home acceptance https://support.example.com
printf 'OMNI_OIDC_ISSUER=https://support.example.com/auth/realms/fonex-omni\n' >"$SITE/.env"
acheck() { : >"$ACALLS"; PATH="$A/bin:$PATH" bash "$A/scripts/acceptance-check.sh" "$@"; }
agood() {
  : >"$A/production-check-says"
  : >"$A/backup-says"
  echo 0 >"$A/curl-rc"
  printf 'fx-omni-core-1|running|Up 2 hours (healthy)|\nfx-old-run|exited|Exited (0)|True\n' >"$A/ps"
  printf 'a line of Rails\nACCEPTANCE {"company":9,"email":"acceptance-check@fonex.invalid","password":"pass-word-1","services":[{"name":"omni-ai","status":"ok"},{"name":"omni-voice","status":"not_installed"}]}\n' >"$A/open"
  printf 'ok   sign-in\nskip an AI answer: no provider was given\n' >"$A/journey"
}
agood
expect "acceptance: a good server passes" acheck
acheck >"$T/out" 2>&1
expect "acceptance: says it in the last line" test "$(tail -1 "$T/out")" = "PASSED. Not checked: 1."
expect "acceptance: the password is not shown" hasnt "$T/out" pass-word-1
expect "acceptance: nor on a command line" hasnt "$ACALLS" pass-word-1
expect "acceptance: the journey gets what it needs" test "$(jq -r '[.url,.issuer,.company,.password,(.ai|tostring)]|join(" ")' "$A/given")" = \
  "https://support.example.com https://support.example.com/auth/realms/fonex-omni 9 pass-word-1 null"
expect "acceptance: makes a backup and tests it" test "$(grep -c '^backup \(run\|verify\)' "$ACALLS")" = 2
expect "acceptance: the company is removed at the end" test "$(grep -c acceptance:close "$ACALLS")" = 1
echo "FAIL a web chat" >>"$A/journey"
refuse "acceptance: one failed step fails the check" acheck
expect "acceptance: counts it" has "$T/out" "NOT PASSED: 1 failed."
agood
echo 'fx-omni-ai-worker-1|restarting|Restarting (1)|' >>"$A/ps"
refuse "acceptance: refuses a service that does not run" acheck
expect "acceptance: names it" has "$T/out" "fx-omni-ai-worker-1 is restarting"
agood
sed -i 's/"omni-ai","status":"ok"/"omni-ai-worker","status":"down"/' "$A/open"
refuse "acceptance: refuses a worker that is silent" acheck
expect "acceptance: names the worker" has "$T/out" "omni-ai-worker is down"
agood
echo 22 >"$A/curl-rc"
refuse "acceptance: refuses addresses that do not answer" acheck
agood
echo "REFUSED You’ve reached your maximum number of Workspaces" >"$A/open"
refuse "acceptance: says why there is no company to work in" acheck
expect "acceptance: with the reason" has "$T/out" "maximum number of Workspaces"
expect "acceptance: and still tests the backup" has "$ACALLS" "backup verify"
agood
echo "FAIL OMNI_SECRETS_KEY is not set" >"$A/production-check-says"
refuse "acceptance: the settings count" acheck
expect "acceptance: with their own words" has "$T/out" "OMNI_SECRETS_KEY is not set"
expect "acceptance: as one failure" has "$T/out" "NOT PASSED: 1 failed."
agood
echo "ERROR: no key" >"$A/backup-says"
refuse "acceptance: a backup that fails counts" acheck
acheck --no-backup >"$T/out" 2>&1
expect "acceptance: it can be left out, and is told" test "$(tail -1 "$T/out")" = "PASSED. Not checked: 2."
agood
ACCEPTANCE_AI_PROVIDER=openai ACCEPTANCE_AI_KEY=key-1 acheck >"$T/out" 2>&1
expect "acceptance: a provider for the AI answer" test "$(jq -r '.ai|[.provider,.key]|join(" ")' "$A/given")" = "openai key-1"
expect "acceptance: its key is not shown" hasnt "$T/out" key-1
# The end of a check names its beginning, so that one which was cut off cannot make a sign-in afterwards.
acheck --no-backup >"$T/out" 2>&1
expect "acceptance: open and close carry the same number" test \
  "$(grep -oE 'CHECK=[0-9a-f]{16}' "$ACALLS" | sort | uniq -c | awk '{print $1}')" = 2
touch "$FONEX_DEPLOY_HOME/state/in-progress"
refuse "acceptance: waits for an update to end" acheck
expect "acceptance: the rules of the journey" python3 -I "$DEPLOY/tests/acceptance_journey_test.py"
