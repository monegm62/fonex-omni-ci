"""Configuration for omni-ai service."""

import re
import sys
from urllib.parse import urlsplit

from pydantic import Field, ValidationError, model_validator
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
    # An error about one setting would print the others beside it: keys and passwords, in a log.
    model_config = SettingsConfigDict(env_prefix="", extra="ignore", hide_input_in_errors=True)

    app_env: str = "development"
    database_url: str = (
        "postgresql+psycopg://fonex:fonex_dev_password@localhost:5432/fonex_omni_dev"
    )
    redis_url: str = "redis://localhost:6379/1"
    omni_oidc_issuer: str = ""
    omni_oidc_jwks_url: str = ""
    omni_oidc_client_id: str = ""
    omni_core_url: str = "http://localhost:3000"
    # Told when an approval a flow may wait for is decided (design 8.5).
    omni_flows_url: str = "http://localhost:8002"
    omni_service_token_secret: str = ""
    # S7 review: omni-flows (Phase 8) signs its service tokens with its own secret, so the secret
    # omni-core and omni-ai share cannot mint an omni-flows token, and the reverse.
    omni_flows_service_token_secret: str = ""
    # Staging area for Knowledge Base uploads between the API and the worker.
    omni_ai_data_dir: str = "./data"
    # White-label product name used in honest outbound User-Agent headers.
    omni_ai_product_name: str = "Fonex Omni"
    # Replies one web process waits for at the same moment (``routers.runtime.reply_threads``).
    omni_ai_reply_threads: int = Field(default=100, ge=1, le=1000)
    workspace_access_cache_seconds: int = 60
    # MCP servers started as a local command (stdio): off unless the operator turns them on.
    omni_ai_allow_stdio_mcp: bool = False
    # S6: a tool call held for approval on a channel conversation hands the customer over to
    # a person after this many minutes without a decision.
    omni_ai_channel_approval_minutes: int = Field(default=5, ge=1, le=1440)
    # S6: hosts omni-core serves attachments from (comma separated, a name or its whole address); in
    # production only https image URLs from these hosts go to the model.
    omni_ai_image_hosts: str = ""
    # S7 nightly Sales extraction: per workspace and night, the spend (US cents) and the number
    # of conversations sent to the model; the workspace's monthly cap applies as well.
    omni_ai_extraction_cost_cap_cents: int = Field(default=500, ge=0)
    omni_ai_extraction_max_conversations: int = Field(default=500, ge=0, le=100_000)
    # Voice-note transcription (Phase 7 voice add-on): the local faster-whisper model, shared by
    # every workspace on this server. Needs the optional extra: ``pip install .[voice]``.
    # ``small`` until the models are measured on the minimum server (8 GB, wayfinder #27).
    omni_ai_whisper_model: str = "small"
    omni_ai_whisper_compute_type: str = "int8"
    omni_ai_whisper_device: str = "cpu"
    # 0 = faster-whisper's default (all cores up to 4).
    omni_ai_whisper_cpu_threads: int = Field(default=0, ge=0, le=64)
    # S7 review: the text of an unanswered question (``ai_runs.question``) is cleared after this
    # many days by the daily purge; the run and its counts stay.
    omni_ai_question_retention_days: int = Field(default=90, ge=1, le=3650)
    # The steps of a run (tool arguments and 500 characters of each result) are deleted after this
    # many days; the longest report on tools (92 days) still finds its steps.
    omni_ai_step_retention_days: int = Field(default=100, ge=1, le=3650)
    # Custom-tool sandbox (S5): ``bubblewrap``/``bwrap`` or ``subprocess``. Unset means
    # bubblewrap on every guarded service (see ``guarded``) and subprocess on a developer's
    # machine. A guarded service takes only bubblewrap or ``off``: it starts, and runs no custom
    # tool.
    omni_ai_sandbox: str | None = None
    # Wrap bubblewrap in a ``systemd-run --scope`` (process / memory / CPU cgroup limits).
    # Unset means on; production refuses ``false`` at start-up.
    omni_ai_sandbox_systemd_scope: bool | None = None
    # A developer's own machine only: skips the outbound-address checks and lets custom tools
    # run in a plain child process. A server never sets it, whatever its APP_ENV says.
    omni_ai_dev_unsafe: bool = False
    # Hosts inside the network that the operator allows as outbound targets (comma separated),
    # for example a store adapter that runs beside this service.
    omni_ai_allowed_internal_hosts: str = ""

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def guarded(self) -> bool:
        """The address checks and the sandbox are on, unless a developer turned them off."""
        return not (
            self.app_env == "test" or (self.app_env == "development" and self.omni_ai_dev_unsafe)
        )

    @property
    def allowed_internal_hosts(self) -> frozenset[str]:
        names = self.omni_ai_allowed_internal_hosts.split(",")
        return frozenset(name.strip().lower() for name in names if name.strip())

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
            self._check_flows_secret()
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
            self._check_flows_url()
            return self

        if not self.omni_oidc_issuer.strip():
            self.omni_oidc_issuer = _DEV_ISSUER
        if not self.omni_oidc_jwks_url.strip():
            self.omni_oidc_jwks_url = _DEV_JWKS_URL
        if not self.omni_oidc_client_id.strip():
            self.omni_oidc_client_id = _DEV_CLIENT_ID
        return self

    def _check_flows_url(self) -> None:
        # The default is this machine: a flow waiting for an approval would never hear of it.
        url = urlsplit(self.omni_flows_url.strip())
        set_ = "omni_flows_url" in self.model_fields_set
        if not (set_ and url.scheme in ("http", "https") and url.netloc):
            raise ValueError("OMNI_FLOWS_URL must be set to an http(s) URL in production")

    def _check_flows_secret(self) -> None:
        flows = self.omni_flows_service_token_secret.strip()
        if not flows:
            raise ValueError("Missing OMNI_FLOWS_SERVICE_TOKEN_SECRET in production")
        if len(flows) < MIN_SERVICE_SECRET_CHARS:
            raise ValueError(
                "OMNI_FLOWS_SERVICE_TOKEN_SECRET must be at least 32 characters in production"
            )
        if flows == self.omni_service_token_secret.strip():
            raise ValueError(
                "OMNI_FLOWS_SERVICE_TOKEN_SECRET must differ from OMNI_SERVICE_TOKEN_SECRET"
            )


def get_settings() -> Settings:
    return Settings()


def settings_or_exit() -> Settings:
    """The settings where a process starts. A wrong one ends it with one line that names it: a
    service that goes on with half of its settings fails later, at a customer."""
    try:
        return get_settings()
    except ValidationError as exc:
        # ``loc`` names the setting; a check of several settings together names them itself.
        found = "; ".join(
            ": ".join([*(str(x).upper() for x in e["loc"]), e["msg"].removeprefix("Value error, ")])
            for e in exc.errors()
        )
        print(f"omni-ai does not start: {found}", file=sys.stderr, flush=True)
        raise SystemExit(1) from None
