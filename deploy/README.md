# Automatic deployment to one Docker server

The server pulls. Nothing connects to it from outside, so it also works for work done in a cloud session.

## How a change reaches the server
1. Push the commit to the deploy branch (`BRANCH` in `deploy.conf`) of the private repository.
2. Run `bash scripts/ci-mirror.sh <branch>` for that commit. **Without this step nothing is deployed**:
   a push to the private repository does not start CI. It needs push access to the public CI repository.
3. When every CI job is green, the server's timer (every 5 minutes) deploys the commit.

The green run may come from another branch name, as long as it is the same commit (its short sha is in the run title).

## What one deployment does
Build the images while the old version keeps running → stop the apps → dump the database → migrate → start →
health check. The apps are down from the stop until the health check passes.
If anything fails, the database is dropped and restored from that dump, the old images start again, and the
commit is written to `state/failed/` and never retried by the timer. A newer green commit is tried as usual.

The health check wants: the web, core, AI, flows, voice and Keycloak URLs answering through nginx, every app
container running the new image without restarts, and no pending Rails or Alembic migration.

Postgres, Redis, Keycloak and nginx are never recreated. Changes to those services, to nginx settings or to the
Keycloak realm are applied by hand. nginx only reads the services' new addresses again (`nginx -s reload`);
`./fonex-deploy.sh compose up|start|restart` does the same.

## Commands (on the server, in `~/fonex-omni-deploy`)
| Command | Does |
|---|---|
| `./fonex-deploy.sh status` | running version, failed commits, containers |
| `./fonex-deploy.sh deploy <sha>` | deploy one commit now (CI must be green); also retries a failed one |
| `./fonex-deploy.sh rollback` | back to the previous version and its database. **Data written since that deployment leaves the database**; a dump is taken first |
| `./fonex-deploy.sh compose logs -f omni-core` | any docker compose command |
| `./fonex-deploy.sh test <branch> [spec path] [--load]` | the omni-core CI job on a throwaway database |
| `journalctl -u fonex-deploy -n 50` | what the timer did |
| `sudo systemctl disable --now fonex-deploy.timer` | stop automatic deployments |

`test` reads its steps from the branch's own `ci.yml`. Its timings do not count for the performance limits: only CI does.
Rollback drill: `FORCE_UNHEALTHY=1 ./fonex-deploy.sh deploy <sha>`.

## Files on the server
- `~/fonex-omni-deploy/deploy.conf`: `REPO_SSH`, `CI_REPO`, `BRANCH`, `SITE_DIR`, `PROJECT`, `IMAGE_PREFIX`,
  `PUBLIC_URL`, and `CA_FILE` when a firewall re-signs TLS.
- `~/fonex-omni-deploy/keys/`: a read-only deploy key made on the server, and GitHub's verified host key.
- `SITE_DIR/.env` (secrets) and `SITE_DIR/docker-compose.site.yml` (stateful services, published addresses, local limits).
- omni-ai keeps its outbound-address checks and its custom-tool sandbox on for every server (`OMNI_AI_DEV_UNSAFE` is `"false"` in the server file; never set it to true on a server). Stores, AI providers, MCP servers and websites must then be public https addresses. The image has no bubblewrap yet, so custom tools are refused on the server.
- `OMNI_AI_ALLOWED_INTERNAL_HOSTS` (optional, in `SITE_DIR/.env`): host names inside the network that omni-ai may call, comma separated, for example a store adapter that runs beside it. A listed host is allowed on every port and without https, so list only services you run yourself.
- `OMNI_MAIL_ALLOWED_INTERNAL_HOSTS` (optional, in `SITE_DIR/.env`): the company mail server, when it is inside the network. Exact host names or addresses, comma separated. E-mail channels may otherwise use public addresses only.
- Channel tokens and mail passwords are encrypted with keys derived from `OMNI_SECRETS_KEY` (or set all three `ACTIVE_RECORD_ENCRYPTION_*` to use your own). Keep the key: without it the channels stop working. Once, after the first deployment with encryption, run `./fonex-deploy.sh compose exec omni-core bundle exec rails omni:secrets:encrypt_existing`; it is safe to run again.
- `OMNI_FILE_LINK_TTL_DAYS` (optional, default 7): how long a link to a conversation file works. Links in e-mails to customers work at least 30 days; avatars and logos do not expire.
- `META_WEBHOOK_BASE_URL` (optional, in `SITE_DIR/.env`; its name must also stand in the nginx file, step 5 below): the public https address Meta calls, when
  `PUBLIC_URL` is private and only the webhook paths are published: `/webhooks/whatsapp` and below; if used,
  `/api/omni/v1/webhooks/meta/comments` (comments) and `/bot` (Messenger, Instagram DM).
  Blank means `PUBLIC_URL`. A number already subscribed keeps its old address until it is subscribed again.
- `KEYCLOAK_ADMIN_PASSWORD` (required): the administrator of Keycloak. Without it nothing is deployed.
- Inviting users. Run `bash assets/keycloak-invitations.sh` once: it makes the secret, gives the Keycloak client its rights and writes `.env`. The settings (in `SITE_DIR/.env`):
  - `OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET`: the secret of the Keycloak client `omni-backend`. Its service account needs the roles `manage-users` and `view-users` of the client `realm-management`, and nothing else. Whoever has this secret can reset any password in the realm: guard it like the owner's password. Blank: inviting is refused with a message, all the rest works.
  - `OMNI_KEYCLOAK_ADMIN_URL`: Keycloak as omni-core reaches it, default `http://keycloak:8080/auth`. `OMNI_KEYCLOAK_ADMIN_CLIENT_ID`: default `omni-backend`.
  - `SMTP_ADDRESS`, `SMTP_PORT`, `SMTP_DOMAIN`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_AUTHENTICATION`, `SMTP_TLS` (`true` for port 465), `MAILER_SENDER_EMAIL`: the invitation e-mail. Without `SMTP_ADDRESS` the Admin gets the link to copy. Set it before a second company joins: with a copied link the Admin can learn whether an address has an account.
  - `OMNI_OIDC_JIT_PROVISION=false`: people join only by invitation. Today's default is `true`.
  - `OMNI_KEYCLOAK_ROLE_CEILING=true` brings the old rule back: nobody is more in a workspace than their Keycloak role.
- `releases/` and images: the running and the previous version. `backups/`: the last five dumps taken by deployments.

A successful deployment also updates `fonex-deploy.sh` and `assets/` from the deployed commit.
A new service in `dev/docker-compose.yml` needs an entry in `docker-compose.server.yml` (image and restart).
Dumps stay on the same server: they undo a bad deployment, they are not an off-site backup.

## Production mode, database logins, backup and alerts

`omni-core` and the three `omni-worker*` services run with `RAILS_ENV=production`. They do not start without their own secrets
(`SECRET_KEY_BASE`, `OMNI_SECRETS_KEY`, `OMNI_SERVICE_TOKEN_SECRET`, `OMNI_FLOWS_SERVICE_TOKEN_SECRET`,
`POSTGRES_PASSWORD`) or with a `localhost` sign-in address (`OMNI_OIDC_ISSUER`).
`FORCE_SSL` stays off: services call `omni-core:3000` over http inside the network, and nginx sends HSTS.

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

Go back, without losing data (about one minute, only `omni-core` and the workers restart):
add `OMNI_RAILS_ENV=development` to `SITE_DIR/.env`, then

    ./fonex-deploy.sh compose up -d --no-build --no-deps omni-core omni-worker omni-worker-ai omni-worker-background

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

Moving the accounts to PostgreSQL is a separate job for a quiet hour, never part of a deployment. Nobody can sign in for about
ten minutes; people who are signed in can work for up to 15. **These steps have not been run on a real server:
rehearse them on a restored copy first.**

    . ./deploy.conf; KC="$PROJECT-keycloak-1"
    bash assets/backup.sh run
    ls keycloak/realm-fonex-omni.json                         # put there by the last deployment
    docker inspect -f '{{json .Config.Volumes}}' "$KC"        # must say null: else stop here and ask
    # 1. An image with everything in it. The way back. Keycloak stays stopped, so no change is lost.
    docker stop "$KC" && docker commit "$KC" fonex-keycloak-before-move
    # 2. Write the realm with its people to files.
    install -d -m 777 kc-export
    docker run --rm --network none -v "$PWD/kc-export:/export" fonex-keycloak-before-move export --dir /export --realm fonex-omni --users realm_file
    ls -l kc-export                                           # fonex-omni-realm.json, not empty
    # 3. Its own database: a rollback of the product then leaves the accounts alone.
    printf 'KEYCLOAK_DB_NAME=keycloak\nKEYCLOAK_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> "$SITE_DIR/.env"
    docker exec "$PROJECT-postgres-1" sh -c 'createdb -U "$POSTGRES_USER" keycloak'
    bash assets/db-roles.sh apply
    # 4. Take KC_DB*, `command` and `volumes` of keycloak out of docker-compose.site.yml, then read the files in.
    ./fonex-deploy.sh compose run --rm --no-deps -v "$PWD/kc-export:/export" keycloak import --dir /export
    # 5. The new container. This deletes the old one; its data is in the image of step 1 and in the backup.
    KEYCLOAK_RECREATE=1 ./fonex-deploy.sh compose up -d --no-build --no-deps keycloak
    bash assets/keycloak-harden.sh && bash assets/production-check.sh

Sign in with two accounts, then delete `kc-export` (it holds secrets). Go back, at any step:

    ./fonex-deploy.sh compose stop keycloak
    docker run -d --name keycloak-before-move --restart unless-stopped --network "${PROJECT}_default" --network-alias keycloak \
      -v "$PWD/keycloak/themes/fonex-omni:/opt/keycloak/themes/fonex-omni:ro" fonex-keycloak-before-move
    ./fonex-deploy.sh compose exec nginx nginx -s reload

### A new server

Make every secret and database password once with `openssl rand -hex 32` and put them in `SITE_DIR/.env`, also
`KEYCLOAK_ADMIN_PASSWORD` and `KEYCLOAK_DB_PASSWORD` (and `KEYCLOAK_DB_NAME=keycloak` for its own database).
The two service token secrets must differ. Keep a copy of `.env` in a password manager.
Copy `deploy/keycloak/realm-fonex-omni.json` and `dev/keycloak/themes` to `~/fonex-omni-deploy/keycloak/`. Start `postgres` first, create the
database `keycloak`, run `db-roles.sh apply`, then start `keycloak`: it makes a realm without people, test client or
secrets. Then run `keycloak-invitations.sh` and `production-check.sh`.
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
| `OMNI_WEBHOOK_WORKERS` | 4 | threads of each background worker that send webhooks (public API) |
| `OMNI_MAIL_WORKERS` | 3 | threads of each background worker that send e-mail |
| `OMNI_WEBHOOK_COMPANY_WORKERS` | 2 | how many of them one company may hold, over all processes |

Then `./fonex-deploy.sh compose up -d --no-build --no-deps omni-core omni-worker omni-worker-ai omni-worker-background`.
Each web process opens 5 database connections, each message worker 10, each background worker 17, each AI worker 15: keep the sum,
with the other services, under `max_connections` of Postgres.

## Backup and restore

Each night (`fonex-backup.timer`): every database, the logins, the uploaded files, `SITE_DIR`, `deploy.conf`,
the deploy key and Keycloak's data folder, encrypted with AES-256 (openssl). Then `verify` restores it into
scratch databases and compares the row count of every table. Kept: 14 daily and 8 weekly copies in
`backups/daily`. A failed or old backup raises an alert.

Settings in `deploy.conf`: `BACKUP_DIR`, `BACKUP_KEY_FILE` (default `~/.fonex-omni-backup.key`, never inside a
backup folder), `BACKUP_COPY_TO`, `BACKUP_EXTRA_PATHS` (for example the certificate folder), `KEEP_DAILY`,
`KEEP_WEEKLY`. A copy made over ssh is not deleted by this server: delete old files there yourself.
Not in the backup: Redis (the job queues) and the downloaded speech model. If Keycloak uses its file
database, its copy is taken while it runs and may not be usable: export the realm after you change users.

Restore on the same server (the apps stop while it runs):

    bash assets/backup.sh list
    bash assets/backup.sh restore latest --overwrite

Without `--overwrite` it refuses when there is already data. **Everything newer than the backup is lost.**

**After every restore**, before customers write again: people whose data was erased since the backup are back. Name them, then erase
them again (`docs/privacy-data-map.md`, section 4):

    ./fonex-deploy.sh compose exec omni-core bundle exec rake omni:privacy:repeat_erases
    ./fonex-deploy.sh compose exec omni-core bundle exec rake omni:privacy:repeat_erases RUN=1

The list of erased people is in `storage/privacy-erased/`: ids and dates only. A restore on the same server keeps the newer files.

Restore on a new server:
1. Install Docker, put `deploy.conf` in place, copy the backup file and the key to the server.
2. `bash backup.sh unpack <file> /tmp/set`, then unpack `/tmp/set/site.tar` into `SITE_DIR` (settings and `.env`).
3. Start only the stateful services, and create (do not start) the apps:
   `docker compose ... up -d postgres redis` and `docker compose ... create`.
4. `bash backup.sh restore <file> --overwrite`, then start everything. Delete `/tmp/set`: it holds secrets in clear.

## Alerts

Every 5 minutes: containers up and healthy, disk over 85 %, free memory under 10 %, newest backup older than
26 hours or failed, certificate ending within 14 days, a job queue that has not moved for 15 minutes, no
Sidekiq worker. One message when a problem starts, one when it ends. Change the limits with `ALERT_DISK_PERCENT`,
`ALERT_MEMORY_MIN_PERCENT`, `ALERT_BACKUP_HOURS`, `ALERT_CERT_DAYS`, `ALERT_QUEUE_STUCK_MIN`.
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
