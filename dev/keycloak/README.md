# Fonex Omni — Local Development Keycloak Realm (DEV ONLY)

> [!CAUTION]
> **NEVER import `realm-fonex-omni.json` into staging or production.**

`realm-fonex-omni.json` is strictly for local development via `dev/docker-compose.yml`:
- It contains deterministic demo accounts (`admin@demo.local`, `supervisor@demo.local`, `agent@demo.local`) with fixed passwords.
- It includes the dev-only confidential ROPC test client `omni-e2e-dev` with a hardcoded secret (`dev-e2e-only-secret`) and a hardcoded `omni-backend` client secret.
- A server uses `deploy/keycloak/realm-fonex-omni.json`: no people, no test client, no secret. A new setting of the realm belongs in both files (`deploy/tests/run.sh` compares them).
- The Phase 12 production installer (`installer/install.sh`) **must generate a fresh Keycloak realm with newly generated cryptographic client secrets, no `omni-e2e-dev` client, and `directAccessGrantsEnabled: false` on `omni-web`**.
- `scripts/guardrails.mjs` automatically fails CI if any file under `installer/` or `packer/` references `realm-fonex-omni.json` or `omni-e2e-dev`.
