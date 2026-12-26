"""Keycloak OIDC JWT verification for omni-ai. The token says who the person is; what they may
do comes from omni-core (``app.workspace``)."""

from dataclasses import dataclass
from functools import lru_cache
from typing import Annotated, Any

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient

from app.config import Settings, get_settings

bearer_scheme = HTTPBearer(auto_error=False)

ROLE_RANK: dict[str, int] = {"agent": 1, "supervisor": 2, "admin": 3}


@dataclass(frozen=True)
class AuthenticatedActor:
    subject: str
    email: str


@lru_cache
def signing_keys(url: str) -> PyJWKClient:
    """One client for all requests. It keeps the keys, and at an unknown key id asks for them again
    at most every 30 seconds; a new client for each request would ask at every false token."""
    return PyJWKClient(url, cache_keys=True)


class JwtAuthenticator:
    def __init__(self, settings: Settings, jwk_client: PyJWKClient | None = None) -> None:
        self._settings = settings
        self._jwk_client = jwk_client or signing_keys(settings.omni_oidc_jwks_url)

    def verify(self, token: str) -> AuthenticatedActor:
        try:
            signing_key = self._jwk_client.get_signing_key_from_jwt(token)
            payload: dict[str, Any] = jwt.decode(
                token,
                signing_key.key,
                algorithms=["RS256"],
                issuer=self._settings.omni_oidc_issuer,
                options={"verify_aud": False},
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Invalid authentication token: {exc}",
            ) from exc

        azp = payload.get("azp")
        aud = payload.get("aud")
        aud_list = aud if isinstance(aud, list) else ([aud] if aud else [])
        if self._settings.omni_oidc_client_id and (
            azp != self._settings.omni_oidc_client_id
            and self._settings.omni_oidc_client_id not in aud_list
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token client/audience mismatch",
            )

        sub = str(payload.get("sub", "")).strip()
        email = str(payload.get("email", "")).strip().lower()
        if not sub or not email:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token missing required sub or email claim",
            )

        return AuthenticatedActor(subject=sub, email=email)


def get_authenticator(
    settings: Annotated[Settings, Depends(get_settings)],
) -> JwtAuthenticator:
    return JwtAuthenticator(settings=settings)


def get_current_actor(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    authenticator: Annotated[JwtAuthenticator, Depends(get_authenticator)],
) -> AuthenticatedActor:
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer token",
        )
    return authenticator.verify(credentials.credentials)
