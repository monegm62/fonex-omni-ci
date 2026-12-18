"""Configuration for omni-ai service."""

import re

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.context_keys import ContextKeyError, signing_key
from app.secret_box import SecretBoxError, resolve_key

APP_ENVS = frozenset({"production", "development", "test"})

_LOCALHOST_RE = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:|/|$)", re.IGNORECASE)

_DEV_ISSUER = "http://localhost:8088/auth/realms/fonex-omni"
_DEV_JWKS_URL = "http://localhost:8080/auth/realms/fonex-omni/protocol/openid-connect/certs"
_DEV_CLIENT_ID = "omni-web"
# HS256 service tokens: a shorter secret can be brute-forced offline from one token.
MIN_SERVICE_SECRET_CHARS = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="", extra="ignore")

    app_env: str = "development"
    database_url: str = (
        "postgresql+psycopg://fonex:fonex_dev_password@localhost:5432/fonex_omni_dev"
    )
    redis_url: str = "redis://localhost:6379/1"
    omni_oidc_issuer: str = ""
    omni_oidc_jwks_url: str = ""
    omni_oidc_client_id: str = ""
    omni_core_url: str = "http://localhost:3000"
    omni_service_token_secret: str = ""
    # Staging area for Knowledge Base uploads between the API and the worker.
    omni_ai_data_dir: str = "./data"
    workspace_access_cache_seconds: int = 60
    # MCP servers started as a local command (stdio): off unless the operator turns them on.
    omni_ai_allow_stdio_mcp: bool = False
    # S6: a tool call held for approval on a channel conversation hands the customer over to
    # a person after this many minutes without a decision.
    omni_ai_channel_approval_minutes: int = Field(default=5, ge=1, le=1440)
    # S6: hosts omni-core serves attachments from (comma separated); in production only https
    # image URLs from these hosts go to the model.
    omni_ai_image_hosts: str = ""
    # S7 nightly Sales extraction: per workspace and night, the spend (US cents) and the number
    # of conversations sent to the model; the workspace's monthly cap applies as well.
    omni_ai_extraction_cost_cap_cents: int = Field(default=500, ge=0)
    omni_ai_extraction_max_conversations: int = Field(default=500, ge=0, le=100_000)
    # Custom-tool sandbox (S5): ``bubblewrap``/``bwrap`` or ``subprocess``. Unset means
    # bubblewrap in production and subprocess elsewhere; production refuses anything else.
    omni_ai_sandbox: str | None = None
    # Wrap bubblewrap in a ``systemd-run --scope`` (process / memory / CPU cgroup limits).
    # Unset means on; production refuses ``false`` at start-up.
    omni_ai_sandbox_systemd_scope: bool | None = None

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @model_validator(mode="after")
    def _validate_oidc(self) -> "Settings":
        if self.app_env not in APP_ENVS:
            # A typo such as "prod" must never run as development (dev keys, dev sandbox).
            raise ValueError(f"APP_ENV must be one of {', '.join(sorted(APP_ENVS))}")
        is_prod = self.is_production
        if is_prod:
            missing = [
                name
                for name, val in (
                    ("OMNI_OIDC_ISSUER", self.omni_oidc_issuer),
                    ("OMNI_OIDC_JWKS_URL", self.omni_oidc_jwks_url),
                    ("OMNI_OIDC_CLIENT_ID", self.omni_oidc_client_id),
                    ("OMNI_SERVICE_TOKEN_SECRET", self.omni_service_token_secret),
                )
                if not val.strip()
            ]
            if missing:
                raise ValueError(
                    f"Missing required OIDC env vars in production: {', '.join(missing)}"
                )
            if len(self.omni_service_token_secret.strip()) < MIN_SERVICE_SECRET_CHARS:
                raise ValueError(
                    "OMNI_SERVICE_TOKEN_SECRET must be at least 32 characters in production"
                )
            for name, val in (
                ("OMNI_OIDC_ISSUER", self.omni_oidc_issuer),
                ("OMNI_OIDC_JWKS_URL", self.omni_oidc_jwks_url),
            ):
                if _LOCALHOST_RE.match(val.strip()):
                    raise ValueError(f"{name} cannot point to localhost in production")
            try:
                resolve_key(production=True)
            except SecretBoxError as exc:
                raise ValueError(str(exc)) from exc
            try:
                signing_key(production=True)
            except ContextKeyError as exc:
                raise ValueError(str(exc)) from exc
            return self

        if not self.omni_oidc_issuer.strip():
            self.omni_oidc_issuer = _DEV_ISSUER
        if not self.omni_oidc_jwks_url.strip():
            self.omni_oidc_jwks_url = _DEV_JWKS_URL
        if not self.omni_oidc_client_id.strip():
            self.omni_oidc_client_id = _DEV_CLIENT_ID
        return self


def get_settings() -> Settings:
    return Settings()
