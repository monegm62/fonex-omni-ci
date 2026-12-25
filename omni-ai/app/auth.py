"""Keycloak OIDC JWT verification and RBAC helpers for omni-ai."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Any

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient

from app.config import Settings, get_settings

bearer_scheme = HTTPBearer(auto_error=False)

ROLE_RANK: dict[str, int] = {"agent": 1, "supervisor": 2, "admin": 3}
ROLE_PRIORITY: tuple[tuple[str, str], ...] = (
    ("omni_admin", "admin"),
    ("omni_supervisor", "supervisor"),
    ("omni_agent", "agent"),
)


@dataclass(frozen=True)
class AuthenticatedActor:
    subject: str
    email: str
    role: str


class JwtAuthenticator:
    def __init__(self, settings: Settings, jwk_client: PyJWKClient | None = None) -> None:
        self._settings = settings
        self._jwk_client = jwk_client or PyJWKClient(settings.omni_oidc_jwks_url, cache_keys=True)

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

        if payload.get("email_verified") is not True:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Email address must be verified",
            )

        role = self._extract_role(payload)
        if role is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="No Fonex Omni role assigned to this account",
            )

        return AuthenticatedActor(subject=sub, email=email, role=role)

    def _extract_role(self, payload: dict[str, Any]) -> str | None:
        roles: list[str] = []
        omni_roles = payload.get("omni_roles")
        if isinstance(omni_roles, list):
            roles.extend(str(r) for r in omni_roles)
        realm_roles = payload.get("realm_access", {}).get("roles", [])
        if isinstance(realm_roles, list):
            roles.extend(str(r) for r in realm_roles)
        for kc_role, omni_role in ROLE_PRIORITY:
            if kc_role in roles:
                return omni_role
        return None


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


def require_role(minimum_role: str) -> Callable[..., AuthenticatedActor]:
    def _guard(
        actor: Annotated[AuthenticatedActor, Depends(get_current_actor)],
    ) -> AuthenticatedActor:
        if ROLE_RANK.get(actor.role, 0) < ROLE_RANK.get(minimum_role, 999):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Requires at least '{minimum_role}' role",
            )
        return actor

    return _guard
