# Automatic deployment to one Docker server

The server pulls. Nothing connects to it from outside, so it also works for work done in a cloud session.

## How a change reaches the server
1. Push the commit to the deploy branch (`BRANCH` in `deploy.conf`) of the private repository.
2. Run `bash scripts/ci-mirror.sh <branch>` for that commit. **Without this step nothing is deployed**:
   a push to the private repository does not start CI. It needs push access to the public CI repository.
3. When every CI job is green, the server's timer (every 5 minutes) deploys the commit.

The green run may come from another branch name, as long as it is the same commit (its short sha is in the run title).

## What one deployment does
The images are built and the new web process is tried on the real database while the old version keeps running. What comes
then depends on the migrations between the two versions. `migration-kind.sh` reads them and knows a short list of harmless
changes; whatever is not on it stops the product:

| Migrations | What happens | People notice |
|---|---|---|
| none | no copy of the database; the containers change | about a minute without the site, while the new one starts (Rails loads twice, 16 seconds each on the test machine) |
| they only add: new tables with what belongs to them, new columns that may be empty or have a constant default, new indexes built concurrently and not unique | a copy and the migrations **while the old version works**; the containers change | the same |
| anything else: a changed or removed thing, raw SQL, rows that are written, any TypeScript migration | the apps stop, the database is copied and changed, the new version starts | the time of the copy and the change |

The containers change in this order: old workers stop, the new web starts, the health check passes, the new workers start.
Jobs (incoming WhatsApp and Meta messages, campaigns) wait in Redis meanwhile. A version that fails its health check has
therefore sent nothing, and in the first two cases the database is not touched on the way back: no message is lost.
In the third case the old database comes back; what customers wrote in the web chat meanwhile is only in
`backups/*-written-since.dump`, or, when no copy could be made, in a database `<name>_until_<time>` (`state/kept-databases`).
`status` lists both and the alert tells them. Look into them, then delete them: the dumps go by themselves after 56 days; for a
database, `dropdb` it and take its line out of the file.

**When it asks for help.** If the way back fails too, `state/needs-help` says why, the alert tells it at once, and `status` shows
it. The timer tries the way back again at each run. The file goes when a version is healthy again; you may delete it yourself.

A failed commit is written to `state/failed/` and never retried by the timer. A newer green commit is tried as usual.
A deployment that is cut off (power, a time limit, Ctrl-C) goes back by itself, at once or at the next run of the timer;
`state/in-progress` says how far it was. A closed terminal does not stop it (`logs/deploy.log`).

**When.** `DEPLOY_HOURS="01:00-05:00"` in `deploy.conf` (the server's own time) lets the timer deploy only then. Without it the
first two kinds go at any hour and the third waits for 01:00-06:00. `status` shows what waits; `deploy <sha>` waits for nothing.

**What a copy costs**, measured on 2026-12-26 with 8 million messages (3 GB, on a busy machine): 17 seconds (48 before, with gzip),
restoring 100 to 110 seconds. So about 6 seconds a GB, half an hour for 300 GB. Adding a column took 0.03 seconds, an index
built beside running work 12. Above `DEPLOY_COPY_MAX_GB` (default 20) the copy before additions is left out
when the nightly backup is good and younger than 26 hours.

**For the author of a migration.** `bash deploy/migration-kind.sh .git <old> <new>` says how it will go, and why. Only add, and remove in a later version, when no running code uses it. Build an index with
`algorithm: :concurrently`. A change waits at most 20 seconds for a lock, then the deployment fails and the old version stays.
**Message ids of 64 bits (`widen_message_ids`): plan it when there are many messages.** PostgreSQL writes the messages and the
attachments again with all their indexes, and nobody can use the product meanwhile. Measured on a busy test server:

| Messages | The product stands still | Free disk it needs |
|---|---|---|
| 100,000 | 15 seconds | about 0.1 GB |
| 1,000,000 | 2 minutes | about 1.1 GB |
| 2,600,000 | 6 minutes | 2.7 GB |

Count as much free disk as `SELECT pg_size_pretty(pg_total_relation_size('messages') + pg_total_relation_size('attachments'));`
says, on the disk of the database, and some GB more for PostgreSQL's log and for the copy that the update makes first.
- With more than about two million messages the update is refused before anything is stopped, and the alert says how many
  minutes it needs. Plan the time. Then, as the database administrator:
  `ALTER DATABASE <name> SET omni.long_migration = 'yes';`, and by hand, because the timer does not try a refused version again:
  `fonex-deploy.sh deploy <sha>`. Afterwards: `ALTER DATABASE <name> RESET omni.long_migration;`.
- Cut off half way (tried after 30 seconds with 2.6 million messages): everything is as before, with the old ids, and it can
  simply be started again. After a power cut PostgreSQL can leave files of the half-written copy: if the disk stays fuller than
  before, a restore of a backup on a new database frees it.
- Way back: only the older version of the product. It works with the new ids; the table is not written back.

Never delete a migration that was deployed: omni-ai would not know the state of its database.

The health check wants: the web, core, AI, flows, voice, web chat and Keycloak URLs answering through nginx, every app
container running the new image without restarts, and no pending Rails or Alembic migration.

Postgres, Redis, Keycloak and nginx are never recreated. Changes to those services, to nginx settings or to the
Keycloak realm are applied by hand. nginx only reads the services' new addresses again (`nginx -s reload`);
`./fonex-deploy.sh compose up|start|restart` does the same.

### After the update that checks the sign-in of live messages

Everybody who had the app open reloads the page once. A page from before this update gets no live messages and
no notifications, and does not say so: only its list of conversations is read again, once a minute.

### After the update that encrypts the key of a web chat

The key (HMAC Secret on the channel page) proves who a visitor is. New keys are encrypted at once. For the old ones run this once more, also when you
ran it before; people can work meanwhile: `./fonex-deploy.sh compose exec omni-core bundle exec rails omni:secrets:encrypt_existing`
Run it only when you are sure that you will not go back. `rollback` keeps the database, and a version from before this update cannot read what was
encrypted since: a web chat that asks for signed visitors then refuses them (403). Deploy the newer version again, or renew the HMAC Secret on the
channel page and put it into your site.

## Commands (on the server, in `~/fonex-omni-deploy`)
| Command | Does |
|---|---|
| `./fonex-deploy.sh status` | running version, failed commits, containers |
| `./fonex-deploy.sh deploy <sha>` | deploy one commit now (CI must be green); also retries a failed one |
| `./fonex-deploy.sh rollback` | back to the previous version. The database stays, unless the last deployment stopped the product to change it: then the old one comes back and **data written since leaves the database** (a dump is taken first) |
| `./fonex-deploy.sh compose logs -f omni-core` | any docker compose command |
| `./fonex-deploy.sh test <branch> [spec path] [--load]` | the omni-core CI job on a throwaway database |
| `journalctl -u fonex-deploy -n 50` | what the timer did |
| `sudo systemctl disable --now fonex-deploy.timer` | stop automatic deployments |

`test` reads its steps from the branch's own `ci.yml`. Its timings do not count for the performance limits: only CI does.
After a rollback to a version from before the queue `omni_reports` (batch 8), nobody reads the campaign reports that wait there:
"delivered" and "read" stay too low. Move them once, on the server:

    ./fonex-deploy.sh compose exec -T omni-core bundle exec rails runner 'nil while Sidekiq.redis { |r| r.call("LMOVE", "queue:omni_reports", "queue:medium", "RIGHT", "LEFT") }'

Rollback drill: `FORCE_UNHEALTHY=1 ./fonex-deploy.sh deploy <sha>`.

## Files on the server
- `~/fonex-omni-deploy/deploy.conf`: `REPO_SSH`, `CI_REPO`, `BRANCH`, `SITE_DIR`, `PROJECT`, `IMAGE_PREFIX`,
  `PUBLIC_URL`, `CA_FILE` when a firewall re-signs TLS, and if you want `DEPLOY_HOURS` and `DEPLOY_COPY_MAX_GB`.
- `~/fonex-omni-deploy/keys/`: a read-only deploy key made on the server, and GitHub's verified host key.
- `SITE_DIR/.env` (secrets) and `SITE_DIR/docker-compose.site.yml` (stateful services, published addresses, local limits).
- omni-ai keeps its outbound-address checks and its custom-tool sandbox on for every server (`OMNI_AI_DEV_UNSAFE` is `"false"` in the server file; never set it to true on a server). Stores, AI providers, MCP servers and websites must then be public https addresses. The image has no bubblewrap yet, so custom tools are refused on the server.
- `OMNI_AI_ALLOWED_INTERNAL_HOSTS` (optional, in `SITE_DIR/.env`): host names inside the network that omni-ai may call, comma separated, for example a store adapter that runs beside it. A listed host is allowed on every port and without https, so list only services you run yourself.
- `OMNI_MAIL_ALLOWED_INTERNAL_HOSTS` (optional, in `SITE_DIR/.env`): the company mail server, when it is inside the network. Exact host names or addresses, comma separated. E-mail channels may otherwise use public addresses only.
- Channel tokens and mail passwords are encrypted with keys derived from `OMNI_SECRETS_KEY` (or set all three `ACTIVE_RECORD_ENCRYPTION_*` to use your own). Keep the key: without it the channels stop working. Once, after the first deployment with encryption, run `./fonex-deploy.sh compose exec -u app omni-core bundle exec rails omni:secrets:encrypt_existing`; it is safe to run again.
- `OMNI_FILE_LINK_TTL_DAYS` (optional, default 7): how long a link to a conversation file works. Links in e-mails to customers work at least 30 days; avatars and logos do not expire.
- `META_WEBHOOK_BASE_URL` (optional, in `SITE_DIR/.env`; its name must also stand in the nginx file, step 5 below): the public https address Meta calls, when
  `PUBLIC_URL` is private and only the webhook paths are published: `/webhooks/whatsapp` and below; if used,
  `/bot` (Messenger), `/webhooks/instagram` (Instagram DM) and `/api/omni/v1/webhooks/meta/comments` (comments).
  Blank means `PUBLIC_URL`. A number already subscribed keeps its old address until it is subscribed again.
- `WHATSAPP_APP_SECRET` and `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (optional, in `SITE_DIR/.env`): only when the installation has one Meta app for all
  companies. A company then connects its number without typing the secret, so no company holds it. Read once and kept in the database: a later
  change is made there. Which set-up to choose: `docs/meta-app-review.md`.
- `KEYCLOAK_ADMIN_PASSWORD` (required): the administrator of Keycloak. Without it nothing is deployed.
- Inviting users. Run `bash assets/keycloak-invitations.sh` once: it makes the secret, gives the Keycloak client its rights and writes `.env`. The settings (in `SITE_DIR/.env`):
  - `OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET`: the secret of the Keycloak client `omni-backend`. Its service account needs the roles `manage-users` and `view-users` of the client `realm-management`, and nothing else. Whoever has this secret can reset any password in the realm: guard it like the owner's password. Blank: inviting is refused with a message, all the rest works.
  - `OMNI_KEYCLOAK_ADMIN_URL`: Keycloak as omni-core reaches it, default `http://keycloak:8080/auth`. `OMNI_KEYCLOAK_ADMIN_CLIENT_ID`: default `omni-backend`.
  - `SMTP_ADDRESS`, `SMTP_PORT`, `SMTP_DOMAIN`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_AUTHENTICATION`, `SMTP_TLS` (`true` for port 465), `MAILER_SENDER_EMAIL`: the invitation e-mail. Without `SMTP_ADDRESS` the Admin gets the link to copy. Set it before a second company joins: with a copied link the Admin can learn whether an address has an account.
  - `OMNI_OIDC_JIT_PROVISION=false`: people join only by invitation. Today's default is `true`.
  - `OMNI_KEYCLOAK_ROLE_CEILING=true` brings the old rule back: nobody is more in a workspace than their Keycloak role.
- `releases/` and images: the running and the previous version, and a release whose files Postgres, Redis, Keycloak or nginx still mount (they would not start without them). `backups/`: the last five dumps taken by deployments.

A successful deployment also updates `fonex-deploy.sh` and `assets/` from the deployed commit. It does **not** touch the systemd
files in `/etc/systemd/system` (that needs root): when `deploy/systemd/` changed, copy them again as in step 7 below, also
`fonex-deploy.service`, then `sudo systemctl daemon-reload`.
Once a week a deployment also looks for newer base images (fixes of Debian, Alpine, Python, Node, Ruby); when the registry does
not answer it builds with those that are here. PostgreSQL, Redis, Keycloak and nginx are not renewed by that.
The containers of the product work as a normal user. `compose exec` is root: add `-u app` for a command in omni-core or omni-ai.
A new service in `dev/docker-compose.yml` needs an entry in `docker-compose.server.yml` (image and restart).
Dumps stay on the same server: they undo a bad deployment, they are not an off-site backup.

## Production mode, database logins, backup and alerts

`omni-core` and the three `omni-worker*` services run with `RAILS_ENV=production`. They do not start without their own secrets
(`SECRET_KEY_BASE`, `OMNI_SECRETS_KEY`, `OMNI_SERVICE_TOKEN_SECRET`, `OMNI_FLOWS_SERVICE_TOKEN_SECRET`,
`POSTGRES_PASSWORD`) or with a `localhost` sign-in address (`OMNI_OIDC_ISSUER`).
`FORCE_SSL` stays off: services call `omni-core:3000` over http inside the network, and nginx sends HSTS.

`OMNI_AI_CONTEXT_KEY` signs who the customer is when an AI Agent calls a tool, so the tool's own server can check it
(public half: `https://<server>/ai/.well-known/jwks.json`). Make it once, `echo "OMNI_AI_CONTEXT_KEY=$(openssl rand -base64 32)" >> "$SITE_DIR/.env"`,
then `./fonex-deploy.sh compose up -d --no-build --no-deps omni-ai omni-ai-worker`. Without it every process makes its own key at each
start and no signature can be checked; `production-check.sh` fails. A new key is safe: signatures live for a minute or two.

**Never make a new `SECRET_KEY_BASE` or `OMNI_SECRETS_KEY` for a server that already has data.**
Stored passwords and channel tokens can only be read with the key that wrote them.

New in production mode: rate limits are on (for example 120 new visitors a minute for one web chat from one
address), so nginx must see the visitor's real address. Calls between services are never limited.
nginx passes on the address it sees and nothing the caller wrote. With another proxy or a tunnel in front of it that is the
proxy's address, and all visitors share one limit: name the proxy in the `http` block, with its own address and header:

    set_real_ip_from <address of the proxy>;
    real_ip_header X-Forwarded-For;

General limits a minute, to change in `SITE_DIR/.env`: `RACK_ATTACK_LIMIT` (one address, calls without a sign-in, 3000),
`OMNI_RATE_LIMIT_TOKEN` (one signed-in person or chat visitor, 600), `OMNI_RATE_LIMIT_ADDRESS` (one address in all, 30000: about
500 busy people of one office) and `OMNI_RATE_LIMIT_WEBHOOK_IP` (Meta and the stores, one address, 30000).
The product never calls the outside "hub" of the base code. Only the chat widget paths answer other websites.

### Move a running server to production mode

Do the steps in this order. All commands run on the server, in `~/fonex-omni-deploy`.
`<sha>` is the commit that brings these files.

**Step 0. Stop automatic deployments.** Do this *before* `<sha>` reaches the deploy branch.
Otherwise the timer switches the server by itself. Nothing stops.

    sudo systemctl disable --now fonex-deploy.timer

Go back: `sudo systemctl enable --now fonex-deploy.timer`.

**Step 1. Get the new tools, without deploying.** Nothing stops.

    . ./deploy.conf
    export GIT_SSH_COMMAND="ssh -i $PWD/keys/github_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=$PWD/keys/known_hosts"
    git --git-dir=repo.git fetch "$REPO_SSH" "+refs/heads/*:refs/heads/*"
    mkdir -p new && git --git-dir=repo.git archive <sha> deploy | tar -x -C new

**Step 2. Make a backup first.** Nothing stops.

    [ -e ~/.fonex-omni-backup.key ] || (umask 077; openssl rand -base64 48 > ~/.fonex-omni-backup.key)   # never replaces a key
    bash new/deploy/backup.sh run
    bash new/deploy/backup.sh verify

Now copy `~/.fonex-omni-backup.key` **off the server** (a password manager). Without it no backup can be opened.
Go back: nothing to undo.

**Step 3. Check the settings.** Nothing stops.

    cp "$SITE_DIR/.env" "$SITE_DIR/.env.before-production"
    bash new/deploy/production-check.sh

For each `FAIL`, add the line to `SITE_DIR/.env`. For a key that already exists, copy the value the
running server uses:

    docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$PROJECT-omni-core-1" | grep -E '^(SECRET_KEY_BASE|OMNI_SECRETS_KEY)='

`OMNI_OIDC_ISSUER` is the address people sign in with (`https://<your name>/auth/realms/fonex-omni`).
Do not go on until the last line says `READY`. Go back: copy `.env.before-production` over `.env`.

**Step 4. Deploy.** The apps are down from "stop" until the health check passes, normally a few minutes.
Postgres, Redis, Keycloak and nginx keep running.

    ./fonex-deploy.sh deploy <sha>

If anything fails, the old version and database come back by themselves.

Then check: sign in, open a conversation, send and receive a message on one channel, open the chat widget on a test page.

`omni-ai`, `omni-flows` and `omni-voice` run in production too. A setting that is missing stops them with one line, for example
`omni-ai does not start: OMNI_AI_CONTEXT_KEY_FILE or OMNI_AI_CONTEXT_KEY must be set in production`; an update asks each of them before it
copies the database or stops anything. Custom tools stay off (`OMNI_AI_SANDBOX`, the image has no sandbox), and photos that customers send go
to the AI model only from `PUBLIC_URL` (`OMNI_AI_IMAGE_HOSTS` adds other hosts, comma separated; the log of `omni-ai` names a host that is
missing).

**Before the first update to a version with this**, on every server:

1. Run the new `production-check.sh` (step 1 fetches it, step 3 runs it as `new/deploy/production-check.sh`). The update is installed by the
   script that is already on the server, and that one does not ask the services for their settings yet: a missing `OMNI_AI_CONTEXT_KEY` would
   only show when the update is refused.
2. Find the companies without a real AI provider:

       ./fonex-deploy.sh compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
       SELECT DISTINCT a.account_id FROM omni_ai.agents a LEFT JOIN omni_ai.llm_settings s ON s.account_id = a.account_id
       WHERE a.is_active AND (COALESCE(s.chat_provider, 'fake') = 'fake'
         OR (a.keeps_connection AND a.chat_provider = 'fake'));
       SQL

   In production the "Test provider" answers nobody: in these companies every conversation of an AI Agent goes to a person. Choose a real
   provider for them (AI provider settings), or tell them first. Then publish the draft of each AI Agent: until that, it still uses the old
   provider. Run the query again: it must list nothing.

Go back for these three services with one line, `OMNI_SERVICES_ENV=development` in `SITE_DIR/.env`, then

    ./fonex-deploy.sh compose up -d --no-build --no-deps omni-ai omni-ai-worker omni-ai-voice-worker omni-flows omni-voice

Go back to the old version and its old database (**new data since step 4 leaves the database**): `./fonex-deploy.sh rollback`.

**Step 5. nginx.** `deploy/nginx.server.conf.template` has the security headers, HSTS and the public paths.
Copy it beside the site file, replace `__DOMAIN__`, `__TLS_CERT__`, `__TLS_KEY__`, keep your own extra
rules (compare with the current file first), and keep a copy of the old file. Then:

    ./fonex-deploy.sh compose exec nginx nginx -t      # after the site file mounts the new file
    ./fonex-deploy.sh compose restart nginx            # a few seconds without the site

Each nginx process (one for each core) holds 8192 connections, about 4000 open chats and inboxes. It needs 20480 open files:
`./fonex-deploy.sh compose exec nginx sh -c 'ulimit -Hn'` must show at least that. If it shows less, nginx still starts, but
writes `setrlimit(RLIMIT_NOFILE) failed` in its log and refuses people earlier: give the nginx service of the site file
`ulimits: { nofile: { soft: 20480, hard: 20480 } }` and create it again.

The template closes the Keycloak admin console. Add `allow <your address>;` if you need it.
It answers only to the names in `__DOMAIN__`, on port 443. Write every one that is used, with spaces between them and the
main one first: the server's name, its address if people open it by address, and the name in `META_WEBHOOK_BASE_URL` if
that is another one. Without it Meta gets no answer and messages stop.
HSTS tells browsers to use only https for a year: use it only with a real certificate that renews itself.
Go back: put the old nginx file back and restart nginx.

**Step 6. Own database login for each service.** The apps are down about 1 to 2 minutes.
First look at Keycloak: `docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$PROJECT-keycloak-1" | grep ^KC_DB`.
No `KC_DB` means Keycloak keeps its own file database: leave `KEYCLOAK_DB_PASSWORD` unset.
If Keycloak uses PostgreSQL, it must have its **own database or schema** (set `KEYCLOAK_DB_NAME` /
`KEYCLOAK_DB_SCHEMA`). If its tables are in the `public` schema of the product database, stop here and ask.

Add to `SITE_DIR/.env`, one new value each (`openssl rand -hex 32`):

    OMNI_CORE_DB_PASSWORD=...
    OMNI_AI_DB_PASSWORD=...
    OMNI_FLOWS_DB_PASSWORD=...
    OMNI_VOICE_DB_PASSWORD=...

Then:

    APPS="omni-core omni-worker omni-worker-ai omni-worker-background omni-ai omni-ai-worker omni-ai-voice-worker omni-flows omni-voice"
    ./fonex-deploy.sh compose stop $APPS
    bash assets/db-roles.sh apply          # safe to run again
    ./fonex-deploy.sh compose up -d --no-build --no-deps $APPS
    bash assets/db-roles.sh check

For Keycloak on PostgreSQL also set `KC_DB_USERNAME=omni_keycloak` and `KC_DB_PASSWORD` in the site file,
and recreate only Keycloak (nobody can sign in for about a minute).

Deployments run migrations as the administrator and then give new tables to the service logins.

Go back: delete the `*_DB_PASSWORD` lines, then `./fonex-deploy.sh compose up -d --no-build --no-deps $APPS`
(the services use the administrator again), then `bash assets/db-roles.sh remove`.

**Step 7. Daily backup and alerts.** Nothing stops. In `deploy.conf`:

    BACKUP_COPY_TO="/mnt/backup"                 # a mounted folder, or user@host:/folder (rsync over ssh)
    ALERT_WEBHOOK_URL="https://..."              # and/or:
    ALERT_EMAIL="admin@example.com"
    ALERT_SMTP_URL="smtp://mail.example.com:587" # without it the server's sendmail is used
    ALERT_SMTP_NETRC="$HOME/.alert-netrc"        # machine, login, password; chmod 600

With no webhook and no e-mail nothing is sent; `state/alert-status.txt` still shows the result.

    for f in fonex-backup fonex-alert; do for t in service timer; do
      sed "s/DEPLOY_USER/$USER/g" assets/systemd/$f.$t | sudo tee /etc/systemd/system/$f.$t >/dev/null
    done; done
    sudo systemctl daemon-reload && sudo systemctl enable --now fonex-backup.timer fonex-alert.timer

Go back: `sudo systemctl disable --now fonex-backup.timer fonex-alert.timer`.

**Step 8. Automatic deployments again.** `sudo systemctl enable --now fonex-deploy.timer`.
Then delete `new/`.

### A server with a development key

If `production-check.sh` says the server encrypts with a development key: stop. Do not put a new key in
`.env`; the stored channel passwords and AI provider keys would be lost. Production mode refuses the
development key, so there are two ways: start the customer on a new installation with new keys, or write a
re-encryption migration first (not built). `KEY_CHANGE_INTENDED=1` only turns off the deploy script's check;
use it only after such a migration.

### Close the sign-in of a running server

A server that started with the development realm has a test client and four `@demo.local` people whose passwords are
public, and nothing stops wrong passwords. Nobody is signed out and nothing restarts:

    grep -q '^KEYCLOAK_ADMIN_PASSWORD=' "$SITE_DIR/.env" || echo "KEYCLOAK_ADMIN_PASSWORD=$(openssl rand -hex 32)" >> "$SITE_DIR/.env"
    bash assets/keycloak-harden.sh          # what is open, and the names of the demo people
    bash assets/keycloak-harden.sh apply    # closes it; safe to run again

**First give everybody who still works with a `@demo.local` account a real one**: `apply` deletes those accounts, and
only a backup brings them back. After 15 wrong passwords an account waits 1 to 15 minutes, never for good.
Go back (rules only): in the Keycloak admin console, Realm settings, Security defenses / Authentication / Events.

### Keycloak keeps its accounts

A Keycloak without its own database keeps **every account inside its container**. If the container is made
again, all accounts are gone. `fonex-deploy.sh compose` refuses the commands that could do that (`up` without `--no-deps`,
`down`, `create`, `scale`, an option before the command); it allows `up` with `--no-deps` that ends with names of services.
Plain `docker compose` is not guarded. `production-check.sh` warns while it is so.

### Update Keycloak

A deployment never changes Keycloak. `keycloak-update.sh` brings it to the version of the release (`dev/docker-compose.yml`), by
hand and in a quiet hour. If the accounts are still inside the container, they move to PostgreSQL in the same step.

    bash assets/backup.sh run                  # a fresh backup
    bash assets/keycloak-update.sh rehearse    # the whole update with a copy; the running Keycloak only stands still for seconds
    bash assets/keycloak-update.sh update      # the real one

`rehearse` first says what must leave the `keycloak` part of `docker-compose.site.yml` (`image`, `command`, `KC_DB*`, a data volume):
changing that file restarts nothing. It loads the new image, then does everything with a temporary PostgreSQL and a temporary
Keycloak: the accounts into PostgreSQL with the **old** version, compare; the new version on that database, compare again. Compared
are every account with its password, roles and groups, the realm roles, the clients with their secrets and the signing keys. It
also asks the new version what omni-core asks for an invitation. It needs about 2 GB of memory and changes nothing.

`update` asks for a good rehearsal of the last 7 days, stops Keycloak and does the same with the real database. **The old
container is replaced only after the new version has shown the same accounts.** Nobody can sign in meanwhile; the rehearsal says how
long it takes. After a move from inside the container everybody signs in again once; with accounts already in PostgreSQL who
is signed in stays signed in. Then sign in with two accounts yourself and run `keycloak-harden.sh` and `production-check.sh`.

| It fails | What happens |
|---|---|
| before the new version touched the database | the old container starts again, nothing was changed |
| after that | the old database comes back from its dump, then the old container starts again |
| when the new container does not work | the old version comes back with the accounts it had |
| you want back later | `bash assets/keycloak-update.sh back`; what was made since is kept in `keycloak-before-update/written-since-*.dump` |
| the power fails, and the accounts were inside the container | `docker start "$PROJECT-keycloak-1"`; if that container is gone, `keycloak-update.sh back` |
| the power fails, and they were in PostgreSQL | `keycloak-update.sh back`, never `docker start`: the database may already be the new version's |

**Directly after the update** make a new backup, `bash assets/backup.sh run` and `bash assets/backup.sh verify`: a restore of an older one
does not bring the accounts back when they were inside the container. A closed terminal does not stop the update;
`logs/keycloak-update.log` has every line.

Keep the way back for some weeks. **`docker image prune -a` deletes it** while the new version runs: do not use it meanwhile. Then delete it, it holds password hashes: the folder `keycloak-before-update`, and
`docker rmi fonex-keycloak-before-update` (and `fonex-keycloak-old`).

**"Forgot password".** On versions before 26.7.2 (26.4.15, 26.6.6) it gives any account to a stranger (CVE-2026-18963).
`production-check.sh` fails while it is on there, and `keycloak-harden.sh apply` switches it off. After the update:
`bash assets/keycloak-harden.sh forgot-password on` (it needs a mail server in the realm).

### Update nginx

The nginx of a server is in its own site file, so this is by hand. Under 1.30.9 a stranger can probably stop it.

    grep -n "nginx:" "$SITE_DIR/docker-compose.site.yml"                       # is the image set there?
    cp "$SITE_DIR/docker-compose.site.yml" "$SITE_DIR/docker-compose.site.yml.before-nginx"
    # put  image: nginx:1.30.9-alpine  into its nginx part (or take the line out: then the version of the release counts)
    docker pull nginx:1.30.9-alpine
    ./fonex-deploy.sh compose run --rm --no-deps nginx nginx -t                # the new version reads your file
    ./fonex-deploy.sh compose up -d --no-deps nginx                            # some seconds without the site
    ./fonex-deploy.sh compose exec nginx nginx -v

Go back: put the copied file back, then the same `up`.

### A new server

Make every secret and database password once with `openssl rand -hex 32` and put them in `SITE_DIR/.env`, also
`KEYCLOAK_ADMIN_PASSWORD` and `KEYCLOAK_DB_PASSWORD` (and `KEYCLOAK_DB_NAME=keycloak` for its own database).
The two service token secrets must differ. Keep a copy of `.env` in a password manager.
Copy `deploy/keycloak/realm-fonex-omni.json` and `dev/keycloak/themes` to `~/fonex-omni-deploy/keycloak/`. Start `postgres` first, create the
database `keycloak`, run `db-roles.sh apply`, then start `keycloak`: it makes a realm without people, test client or
secrets. Then run `keycloak-invitations.sh` and `production-check.sh`.
Then run `size-server.sh apply`: it sets the memory and the connections of PostgreSQL and the number of workers.
PostgreSQL, Redis and Keycloak publish no port. If the site file must publish one, use `127.0.0.1:` only.

The sign-in page of Keycloak (`dev/keycloak/themes`) is copied to the folder that the running Keycloak reads, after each deployment and rollback.

## After you add cores or memory

    bash assets/size-server.sh          # shows the numbers for this server, changes nothing
    bash assets/size-server.sh apply    # one to two minutes without the site

It sets the number of worker processes and the memory and connections of PostgreSQL. `size-server.sh undo` goes back.
The numbers for one server are computed from what was measured on 2026-12-25; `load/` measures yours.

## More messages: add processes

`size-server.sh` writes these. One Ruby process uses one processor core, so a bigger server helps only with more processes. In the server `.env`:

| Setting | Default | Does |
|---|---|---|
| `OMNI_MESSAGE_WORKERS` | 1 | workers for customers' messages and replies |
| `OMNI_AI_JOB_WORKERS` | 1 | workers that wait for the AI (15 conversations at a time each) |
| `OMNI_BACKGROUND_WORKERS` | 1 | campaigns, sweeps, exports, clean-up |
| `OMNI_WEB_WORKERS` | 2 | web processes |
| `OMNI_AI_WEB_WORKERS` | 1 | processes of omni-ai that answer; together they open at most 30 database connections |
| `OMNI_AI_REPLY_THREADS` | 100 | AI replies each of them waits for at a time |
| `OMNI_AI_MEM_LIMIT` | 4g | memory of omni-ai: about 250 MB for each process, 1 GB for each file that is checked (two at a time with one process, one for each process with more) |
| `OMNI_AI_WORKER_MEM_LIMIT` | 6g | memory of omni-ai-worker (syncs, nightly jobs) |
| `OMNI_VOICE_NOTE_WORKERS` | 1 | voice notes written at a time; each loads the model, so raise `OMNI_VOICE_MEM_LIMIT` (3g) by the same factor and set `OMNI_AI_WHISPER_CPU_THREADS` to the cores of one |
| `OMNI_WEBHOOK_WORKERS` | 4 | threads of each background worker that send webhooks (public API) |
| `OMNI_MAIL_WORKERS` | 3 | threads of each background worker that send e-mail |
| `OMNI_WEBHOOK_COMPANY_WORKERS` | 2 | how many of them one company may hold, over all processes |

Then `./fonex-deploy.sh compose up -d --no-build --no-deps omni-core omni-worker omni-worker-ai omni-worker-background`.
For the `OMNI_AI_*` and `OMNI_VOICE_*` lines restart `omni-ai`, `omni-ai-worker` and `omni-ai-voice-worker` instead.
Each web process opens 5 database connections, each message worker 10, each background worker 17, each AI worker 15: keep the sum,
with the other services, under `max_connections` of Postgres.

omni-flows (`OMNI_FLOWS_PROCESSES`, default 2) runs its processes inside one container, 10 database connections each.
If you set more yourself, give it `OMNI_FLOWS_MEM_LIMIT` (512 MB for each and 512 MB more) and the container for code
`OMNI_CODE_MEM_LIMIT` (512 MB for each and 256 MB more). Then:
`./fonex-deploy.sh compose up -d --no-build --no-deps omni-flows`.

## Code in flows (off until you turn it on)

An Action or a Condition with code, and Functions, run JavaScript that your admins write. It runs in the container
`omni-code`, which has no network, no secret and nothing it can write to; each company's code runs in a process and
as a user of its own. Its `http()` and actions are done by omni-flows, which allows public addresses only.

1. In `SITE_DIR/.env`: `OMNI_FLOWS_SANDBOX=container` and `COMPOSE_PROFILES=code`.
2. `./fonex-deploy.sh compose up -d --no-build --no-deps omni-code omni-flows`
3. `bash assets/production-check.sh` must say `ok   code in flows runs in its own container`.

To turn it off: `./fonex-deploy.sh compose rm -sf omni-code`, remove both lines, then
`./fonex-deploy.sh compose up -d --no-build --no-deps omni-flows`. A step with code then ends its run as failed, and
the customer goes on to the AI Agent or a workgroup.

## Backup and restore

Each night (`fonex-backup.timer`): every database, the logins, the uploaded files, `SITE_DIR`, `deploy.conf`,
the deploy key and Keycloak's data folder, encrypted with AES-256 (openssl). Then `verify` restores it into
scratch databases and compares the row count of every table. Kept: 14 daily and 8 weekly copies in
`backups/daily`. A failed or old backup raises an alert.

Settings in `deploy.conf`: `BACKUP_DIR`, `BACKUP_KEY_FILE` (default `~/.fonex-omni-backup.key`, never inside a
backup folder), `BACKUP_COPY_TO`, `BACKUP_EXTRA_PATHS` (for example the certificate folder), `KEEP_DAILY`,
`KEEP_WEEKLY`. A copy made over ssh is not deleted by this server: delete old files there yourself.
A backup or its test does not start when the disk has no room for it (`BACKUP_KEEP_FREE_GB`, default 5, must stay free): it is
marked as failed and the alert says so. Then keep fewer copies here (`KEEP_DAILY`, `KEEP_WEEKLY`) or use another disk (`BACKUP_DIR`).
Not in the backup: Redis (the job queues) and the downloaded speech model. If Keycloak uses its file
database, its copy is taken while it runs and may not be usable: export the realm after you change users.

Restore on the same server (the apps stop while it runs):

    bash assets/backup.sh list
    bash assets/backup.sh restore latest --overwrite

Without `--overwrite` it refuses when there is already data. **Everything newer than the backup is lost.**

**A restore turns the deletion of old messages off**, also on a new server: the backup holds the times of its own day, and a
shorter one that was taken back since would delete again. Check the message retention period of the companies, wait for the count of
the next night, and turn it on in the list of workspaces.

**After every restore**, before customers write again: people whose data was erased since the backup are back. Name them, then erase
them again (`docs/privacy-data-map.md`, section 4):

    ./fonex-deploy.sh compose exec -u app omni-core bundle exec rake omni:privacy:repeat_erases
    ./fonex-deploy.sh compose exec -u app omni-core bundle exec rake omni:privacy:repeat_erases RUN=1

The list of erased people is in `storage/privacy-erased/`: ids and dates only. A restore on the same server keeps the newer files.

Restore on a new server: "The server is gone: what now", below.

### What the owner chooses in the product

The installation owner has a card "Backups and alerts" (Workspaces Hub): where a copy goes, a backup password, and the e-mail for
alerts. The scripts read it from the database (`lib-owner.sh`); without the database they use what they read last. Nobody has to open
it: then all is as described above. How it works, and its weak points: `docs/backup-screen-design.md`.

- `BACKUP_COPY_TO` and `ALERT_EMAIL` in `deploy.conf` win over the card, and the card says so. Take the line out to let the owner choose.
- Python 3 must be on the server (Ubuntu has it). Without it the backup is made and opens with the key file only, and the alert says so.
- With a backup password the key file makes itself. It is still used for every backup: the server opens its own backups with it.
- Quick answers in the card, and a backup at once after the first password, need a timer of its own, once (without it `alert.sh`
  answers within 5 minutes, and the password counts from the next night):

      for t in service timer; do sed "s/DEPLOY_USER/$USER/g" assets/systemd/fonex-owner.$t | sudo tee /etc/systemd/system/fonex-owner.$t >/dev/null; done
      sudo systemctl daemon-reload && sudo systemctl enable --now fonex-owner.timer

  Go back: `sudo systemctl disable --now fonex-owner.timer`.

## The server is gone: what now

You need: **a backup file** (`fonex-....tar.enc`, from the other disk, the other server or the cloud storage: take the newest),
**the backup password that was valid on that day**, and the folder `deploy` of the product, from whoever supplied it to you.
Without a backup password you need the old server's key file instead: put it at `~/.fonex-omni-backup.key`.

1. Get a new server with Ubuntu 24.04, at least as big as the old one, with internet. Make the account that will run the product, with
   **the same name as on the old server**, and sign in with it. Do not install anything of the product.
2. Install what the product needs. Then sign out and in again:

       sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 docker-buildx git jq openssl python3 curl rsync
       sudo usermod -aG docker "$USER"

3. Copy the backup file and the folder `deploy` to the server.
4. Start. It asks for the backup password (you see nothing while you type) and then works for 30 minutes or more:

       bash deploy/new-server.sh fonex-....tar.enc

   "wrong password": the date it shows says which password is meant. "not made by your installation": do not use this file, take another.
   If it stops half way (for example no internet), repair that and start the same command again. When certificates lay outside the
   product it stops once and shows the one command that puts them back.
   When it says that everything is back but the product did not start, do not start it again: it shows the command to use instead.
   "WITHOUT the sign-in accounts": the backup is older than Keycloak's move to PostgreSQL; ask who supplied the product to you.
5. When it says DONE, lead your name to the new server: change the address in the DNS, or give the new server the old address.
6. Turn the timers on, or there are no backups, no alerts and no updates:

       cd ~/fonex-omni-deploy
       for f in assets/systemd/fonex-*; do sed "s/DEPLOY_USER/$USER/g" "$f" | sudo tee "/etc/systemd/system/$(basename "$f")" >/dev/null; done
       sudo systemctl daemon-reload && sudo systemctl enable --now fonex-deploy.timer fonex-backup.timer fonex-alert.timer fonex-owner.timer

7. People whose data was erased after the backup are back: run the two commands under "After every restore" above.
8. Sign in and look at a conversation. Open the card "Backups and alerts": another disk is not there yet, and another server must be
   confirmed again only if its address changed. Everything newer than the backup is lost.

## Alerts

Every 5 minutes: containers up and healthy, the addresses of the health check (after two silent looks), disk over 85 % (also the
disk of the database), no second place for backups (`BACKUP_COPY_TO` or the owner's card), a job that has waited 60 minutes, free memory under 10 %, newest backup older than
26 hours or failed, certificate ending within 14 days, a job queue that has not moved for 15 minutes, no
Sidekiq worker, 500 million messages or 500 GB of them (then the table is split by id). One message when a problem starts, one when it ends. Change the limits with `ALERT_DISK_PERCENT`,
`ALERT_MEMORY_MIN_PERCENT`, `ALERT_BACKUP_HOURS`, `ALERT_CERT_DAYS`, `ALERT_QUEUE_STUCK_MIN`,
`ALERT_QUEUE_WAIT_MIN`, `ALERT_DEPLOY_MIN`, `ALERT_MESSAGES_MILLION`, `ALERT_MESSAGES_GB`.
Also about updates: one that needs a person, one that has not ended for 60 minutes, a newest version that could not be installed,
one that has no room, and data that is only in a dump. While a deployment runs, stopped containers and a silent site are not told.
It runs on the same server: if the server is off, it cannot tell you. Also watch `https://<name>/api/omni/v1/health` from outside.

## Encryption keys per service (plan only)

Today every service gets the same `OMNI_SECRETS_KEY`. No service reads a value that another service encrypted:

| Service | Encrypts and reads only |
|---|---|
| omni-core, omni-worker* | channel credentials, campaign rows and variables, Chatwoot's own encrypted columns; it also signs widget sessions and phone hashes with this key |
| omni-ai and its workers | provider keys, source credentials, custom-tool and MCP secrets, masking vault, voice results, in `omni_ai` |
| omni-flows | webhook API keys, in `omni_flows` |
| omni-voice | nothing |

So a split needs no shared key, only a data migration on a server that has data:
1. Keep `OMNI_SECRETS_KEY` for omni-core (its data and signatures stay valid).
2. Make `OMNI_AI_SECRETS_KEY` and `OMNI_FLOWS_SECRETS_KEY` and pass each to its service as `OMNI_SECRETS_KEY`.
3. Before the service starts with the new key, run a command in it that reads every encrypted column with
   the old key and writes it with the new one, in one transaction, with a backup first. Not built.
On a new server with no data, step 2 alone is enough.
