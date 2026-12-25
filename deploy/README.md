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
Keycloak realm are applied by hand.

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
- `META_WEBHOOK_BASE_URL` (optional, in `SITE_DIR/.env`): the public https address Meta calls, when
  `PUBLIC_URL` is private and only the webhook paths are published: `/webhooks/whatsapp` and below; if used,
  `/api/omni/v1/webhooks/meta/comments` (comments) and `/bot` (Messenger, Instagram DM).
  Blank means `PUBLIC_URL`. A number already subscribed keeps its old address until it is subscribed again.
- `releases/` and images: the running and the previous version. `backups/`: the last five dumps taken by deployments.

A successful deployment also updates `fonex-deploy.sh` and `assets/` from the deployed commit.
A new service in `dev/docker-compose.yml` needs an entry in `docker-compose.server.yml` (image and restart).
Dumps stay on the same server: they undo a bad deployment, they are not an off-site backup.
