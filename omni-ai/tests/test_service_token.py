"""Service tokens between omni-core and omni-ai."""

import time

import jwt
import pytest

from app.service_token import ServiceTokenError, issue, verify

SECRET = "unit-service-secret"


def test_issue_and_verify() -> None:
    token = issue(SECRET, issuer="omni-ai", audience="omni-core", account_id=7)
    claims = verify(token, SECRET, audience="omni-core", issuer="omni-ai")
    assert claims["account_id"] == 7
    assert claims["exp"] - claims["iat"] == 60


def test_rejects_wrong_secret_audience_issuer_expiry_and_account() -> None:
    token = issue(SECRET, issuer="omni-ai", audience="omni-core", account_id=7)
    with pytest.raises(ServiceTokenError):
        verify(token, "other-secret", audience="omni-core", issuer="omni-ai")
    with pytest.raises(ServiceTokenError):
        verify(token, SECRET, audience="omni-ai", issuer="omni-ai")
    with pytest.raises(ServiceTokenError):
        verify(token, SECRET, audience="omni-core", issuer="omni-core")

    expired = jwt.encode(
        {
            "iss": "omni-ai",
            "aud": "omni-core",
            "account_id": 7,
            "iat": 1,
            "exp": int(time.time()) - 60,
        },
        SECRET,
        algorithm="HS256",
    )
    with pytest.raises(ServiceTokenError):
        verify(expired, SECRET, audience="omni-core", issuer="omni-ai")

    no_account = jwt.encode(
        {
            "iss": "omni-ai",
            "aud": "omni-core",
            "account_id": 0,
            "iat": int(time.time()),
            "exp": int(time.time()) + 60,
        },
        SECRET,
        algorithm="HS256",
    )
    with pytest.raises(ServiceTokenError, match="account_id"):
        verify(no_account, SECRET, audience="omni-core", issuer="omni-ai")


def test_refuses_without_secret_or_unknown_service() -> None:
    with pytest.raises(ServiceTokenError):
        issue("", issuer="omni-ai", audience="omni-core", account_id=1)
    with pytest.raises(ServiceTokenError):
        issue(SECRET, issuer="someone", audience="omni-core", account_id=1)
    with pytest.raises(ServiceTokenError):
        verify("x", "", audience="omni-core", issuer="omni-ai")


def test_a_token_issued_by_a_clock_a_few_seconds_ahead_is_accepted() -> None:
    now = int(time.time())
    ahead = jwt.encode(
        {"iss": "omni-ai", "aud": "omni-core", "account_id": 3, "iat": now + 5, "exp": now + 65},
        SECRET,
        algorithm="HS256",
    )
    assert verify(ahead, SECRET, audience="omni-core", issuer="omni-ai")["account_id"] == 3
    flagged = jwt.encode(
        {"iss": "omni-ai", "aud": "omni-core", "account_id": True, "iat": now, "exp": now + 60},
        SECRET,
        algorithm="HS256",
    )
    with pytest.raises(ServiceTokenError):
        verify(flagged, SECRET, audience="omni-core", issuer="omni-ai")
