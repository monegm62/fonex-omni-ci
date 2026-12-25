"""Short-lived HS256 tokens between omni-core and omni-ai.

omni-core and omni-ai sign with ``OMNI_SERVICE_TOKEN_SECRET``; omni-flows (Phase 8) signs with
its own ``OMNI_FLOWS_SERVICE_TOKEN_SECRET`` (the caller picks the secret by issuer). A token
names its issuer and audience, carries the workspace (``account_id``) it acts for, and expires
after 60 s.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import jwt

ALGORITHM = "HS256"
LIFETIME_SECONDS = 60
# Containers may disagree on the clock by a few seconds (PyJWT rejects a future ``iat``).
CLOCK_LEEWAY_SECONDS = 10
# omni-flows (Phase 8) calls route-to-agent (S7).
SERVICES = frozenset({"omni-core", "omni-ai", "omni-flows"})


class ServiceTokenError(Exception):
    """Raised for a missing, expired or mismatched service token."""


def issue(
    secret: str, *, issuer: str, audience: str, account_id: int, extra: dict[str, Any] | None = None
) -> str:
    if not secret:
        raise ServiceTokenError("The service token secret is not set")
    if issuer not in SERVICES or audience not in SERVICES:
        raise ServiceTokenError("Unknown service name")
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "iss": issuer,
        "aud": audience,
        "account_id": int(account_id),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=LIFETIME_SECONDS)).timestamp()),
    }
    if extra:
        payload.update({k: v for k, v in extra.items() if k not in payload})
    return jwt.encode(payload, secret, algorithm=ALGORITHM)


def verify(token: str, secret: str, *, audience: str, issuer: str) -> dict[str, Any]:
    if not secret:
        raise ServiceTokenError("The service token secret is not set")
    try:
        claims: dict[str, Any] = jwt.decode(
            token,
            secret,
            algorithms=[ALGORITHM],
            audience=audience,
            issuer=issuer,
            leeway=CLOCK_LEEWAY_SECONDS,
            options={"require": ["exp", "iat", "iss", "aud", "account_id"]},
        )
    except jwt.PyJWTError as exc:
        raise ServiceTokenError(f"Invalid service token: {exc}") from exc
    account_id = claims.get("account_id")
    if type(account_id) is not int or account_id <= 0:
        raise ServiceTokenError("Service token has no valid account_id")
    return claims
