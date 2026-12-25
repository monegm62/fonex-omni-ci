"""omni-ai asks omni-core for a browser user's workspace role, with a short cache."""

import httpx
import pytest
from fastapi import HTTPException

from app.auth import AuthenticatedActor
from app.config import Settings
from app.service_token import verify
from app.workspace import (
    WorkspaceAccessClient,
    WorkspaceActor,
    get_workspace_actor,
    parse_workspace_id,
    require_workspace_role,
)

ACTOR = AuthenticatedActor("sub-9", "sup@demo.local", "supervisor")


def _settings() -> Settings:
    return Settings(omni_core_url="http://core.test", omni_service_token_secret="ws-secret")


def test_resolves_through_omni_core_with_a_service_token_and_caches() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        token = request.headers["authorization"].removeprefix("Bearer ")
        claims = verify(token, "ws-secret", audience="omni-core", issuer="omni-ai")
        assert claims["account_id"] == 5
        assert request.url.params["sub"] == "sub-9"
        return httpx.Response(200, json={"account_id": 5, "user_id": 77, "role": "supervisor"})

    access = WorkspaceAccessClient(
        _settings(), client=httpx.Client(transport=httpx.MockTransport(handler))
    )
    first = access.resolve(ACTOR, 5)
    second = access.resolve(ACTOR, 5)
    assert first is not None and (first.account_id, first.user_id, first.role) == (
        5,
        77,
        "supervisor",
    )
    assert second == first
    assert len(calls) == 1
    assert str(calls[0].url).startswith("http://core.test/api/omni/internal/v1/workspace-access")


@pytest.mark.parametrize(
    ("answered", "expected"),
    [
        ("Asia/Tokyo", "Asia/Tokyo"),
        (None, "Africa/Cairo"),
        ("Not/AZone", "Africa/Cairo"),
        (5, "Africa/Cairo"),
    ],
)
def test_the_workspace_time_zone_comes_from_omni_core(answered: object, expected: str) -> None:
    body: dict[str, object] = {"account_id": 5, "user_id": 77, "role": "supervisor"}
    if answered is not None:
        body["timezone"] = answered
    access = WorkspaceAccessClient(
        _settings(),
        client=httpx.Client(
            transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=body))
        ),
    )
    resolved = access.resolve(ACTOR, 5)
    assert resolved is not None and resolved.timezone == expected


def test_not_a_member_and_core_down() -> None:
    access = WorkspaceAccessClient(
        _settings(),
        client=httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(404))),
    )
    assert access.resolve(ACTOR, 6) is None

    access = WorkspaceAccessClient(
        _settings(),
        client=httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(500))),
    )
    with pytest.raises(HTTPException) as err:
        access.resolve(ACTOR, 6)
    assert err.value.status_code == 503


def test_cache_is_per_workspace_expires_and_never_keeps_a_refusal() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        workspace = verify(
            request.headers["authorization"].removeprefix("Bearer "),
            "ws-secret",
            audience="omni-core",
            issuer="omni-ai",
        )["account_id"]
        if workspace == 8:
            return httpx.Response(404)
        return httpx.Response(200, json={"account_id": workspace, "user_id": 1, "role": "admin"})

    mock = httpx.Client(transport=httpx.MockTransport(handler))
    access = WorkspaceAccessClient(_settings(), client=mock)
    first, second = access.resolve(ACTOR, 5), access.resolve(ACTOR, 6)
    assert first is not None and second is not None
    assert (first.account_id, second.account_id) == (5, 6)
    assert len(calls) == 2
    # The subject is sent with its issuer: a subject is unique only per issuer.
    assert calls[0].url.params["iss"] == _settings().omni_oidc_issuer

    assert access.resolve(ACTOR, 8) is None
    assert access.resolve(ACTOR, 8) is None
    assert len(calls) == 4

    expiring = WorkspaceAccessClient(
        Settings(
            omni_core_url="http://core.test",
            omni_service_token_secret="ws-secret",
            workspace_access_cache_seconds=0,
        ),
        client=mock,
    )
    expiring.resolve(ACTOR, 5)
    expiring.resolve(ACTOR, 5)
    assert len(calls) == 6


@pytest.mark.parametrize("raw", [None, "", "0", "-3", "²", "٣", "1" * 19, "7a"])
def test_workspace_header_must_be_plain_digits(raw: str | None) -> None:
    with pytest.raises(HTTPException) as err:
        parse_workspace_id(raw)
    assert err.value.status_code == 400


def test_workspace_header_accepts_a_normal_id() -> None:
    assert parse_workspace_id("42") == 42


def test_a_collaborator_is_below_every_workspace_role() -> None:
    collaborator = WorkspaceActor(5, 77, "collaborator", "c@demo.local")
    for minimum in ("agent", "supervisor", "admin"):
        with pytest.raises(HTTPException) as err:
            require_workspace_role(minimum)(collaborator)
        assert err.value.status_code == 403


class _Answers:
    def __init__(self, role: str) -> None:
        self._role = role

    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor:
        return WorkspaceActor(workspace_id, 77, self._role, actor.email)


@pytest.mark.parametrize(
    ("token_role", "workspace_role", "expected"),
    [
        ("agent", "admin", "agent"),  # demoted in the identity provider: no admin action here
        ("admin", "agent", "agent"),  # the token never raises a workspace role
        ("supervisor", "supervisor", "supervisor"),
    ],
)
def test_the_token_role_is_a_ceiling_on_the_workspace_role(
    token_role: str, workspace_role: str, expected: str
) -> None:
    actor = AuthenticatedActor("sub-9", "a@demo.local", token_role)
    resolved = get_workspace_actor(actor, _Answers(workspace_role), "5")  # type: ignore[arg-type]
    assert resolved.role == expected
