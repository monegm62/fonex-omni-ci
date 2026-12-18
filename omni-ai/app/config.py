"""Configuration for omni-ai service."""

import re

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_LOCALHOST_RE = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:|/|$)", re.IGNORECASE)

_DEV_ISSUER = "http://localhost:8088/auth/realms/fonex-omni"
_DEV_JWKS_URL = "http://localhost:8080/auth/realms/fonex-omni/protocol/openid-connect/certs"
_DEV_CLIENT_ID = "omni-web"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="", extra="ignore")

    app_env: str = "development"
    database_url: str = "postgresql+psycopg://fonex:fonex_dev_password@localhost:5432/fonex_omni_dev"
    redis_url: str = "redis://localhost:6379/1"
    omni_oidc_issuer: str = ""
    omni_oidc_jwks_url: str = ""
    omni_oidc_client_id: str = ""

    @model_validator(mode="after")
    def _validate_oidc(self) -> "Settings":
        is_prod = self.app_env.strip().lower() == "production"
        if is_prod:
            missing = [
                name
                for name, val in (
                    ("OMNI_OIDC_ISSUER", self.omni_oidc_issuer),
                    ("OMNI_OIDC_JWKS_URL", self.omni_oidc_jwks_url),
                    ("OMNI_OIDC_CLIENT_ID", self.omni_oidc_client_id),
                )
                if not val.strip()
            ]
            if missing:
                raise ValueError(
                    f"Missing required OIDC env vars in production: {', '.join(missing)}"
                )
            for name, val in (
                ("OMNI_OIDC_ISSUER", self.omni_oidc_issuer),
                ("OMNI_OIDC_JWKS_URL", self.omni_oidc_jwks_url),
            ):
                if _LOCALHOST_RE.match(val.strip()):
                    raise ValueError(f"{name} cannot point to localhost in production")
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
