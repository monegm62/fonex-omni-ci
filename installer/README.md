# Fonex Omni — Native Ubuntu 24.04 Installer (`installer/`)

This directory holds the native production installation stack (architecture decision **A13** — no Docker in production):

- `install.sh` — unattended Ubuntu 24.04 installer (Phase 12)
- `omnictl` — lifecycle CLI (`status`, `restart`, `logs`, `backup`, `restore`, `upgrade`, `rollback`, `health`) (Phase 12)
- `systemd/` — native systemd unit files for `omni-core`, `omni-sidekiq`, `omni-ai`, `omni-celery`, `omni-flows`, `omni-voice`, `keycloak`, `metabase` (Phase 12)
- `nginx/` — production TLS reverse-proxy templates (Phase 12)

## Security Requirement: Keycloak Realm Generation
The Phase 12 installer **must generate its own production Keycloak realm** with unique, randomly generated client secrets and `directAccessGrantsEnabled: false` on `omni-web`. It must **never** import `dev/keycloak/realm-fonex-omni.json` or provision the dev-only `omni-e2e-dev` test client.

Scaffolded in Phase 0 per repository layout specification.
