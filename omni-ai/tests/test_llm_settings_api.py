"""Admin LLM settings API: workspace scoping, roles, masked keys, keep-on-blank."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import AuthenticatedActor, get_current_actor
from app.db import get_session
from app.main import app
from app.models import LlmSettings
from app.routers.llm_settings import _serialize
from app.workspace import WorkspaceActor, get_access_client


class _FakeAccess:
    def __init__(self, members: dict[int, str]) -> None:
        self.members = members

    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
        role = self.members.get(workspace_id)
        return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None


@pytest.fixture()
def client(db: Session) -> Iterator[TestClient]:
    access = _FakeAccess({1: "admin", 2: "supervisor"})
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    app.dependency_overrides[get_session] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.clear()


def _put(client: TestClient, workspace: int, **body: object):  # type: ignore[no-untyped-def]
    return client.put(
        "/v1/admin/llm-settings", json=body, headers={"X-Omni-Workspace-Id": str(workspace)}
    )


def test_defaults_then_save_with_masked_key(client: TestClient, db: Session) -> None:
    headers = {"X-Omni-Workspace-Id": "1"}
    assert client.get("/v1/admin/llm-settings", headers=headers).json()["chat_provider"] == "fake"

    saved = _put(
        client,
        1,
        chat_provider="anthropic",
        chat_model="claude-sonnet-5-5",
        chat_api_key="sk-ant-secret-9876",
    )
    assert saved.status_code == 200
    assert saved.json()["chat_api_key"] == {"configured": True, "last4": "9876"}
    assert "sk-ant-secret-9876" not in saved.text

    row = db.scalar(select(LlmSettings).where(LlmSettings.account_id == 1))
    assert (
        row is not None
        and row.chat_api_key_enc is not None
        and row.chat_api_key_enc.startswith("v1:")
    )

    # A blank key keeps the stored one.
    kept = _put(client, 1, chat_provider="anthropic", chat_model="claude-opus-5-5")
    assert kept.json()["chat_api_key"] == {"configured": True, "last4": "9876"}
    assert kept.json()["chat_model"] == "claude-opus-5-5"


def test_roles_workspace_and_validation(client: TestClient) -> None:
    assert client.get("/v1/admin/llm-settings").status_code == 400
    assert (
        client.get("/v1/admin/llm-settings", headers={"X-Omni-Workspace-Id": "abc"}).status_code
        == 400
    )
    assert (
        client.get("/v1/admin/llm-settings", headers={"X-Omni-Workspace-Id": "2"}).status_code
        == 403
    )
    assert (
        client.get("/v1/admin/llm-settings", headers={"X-Omni-Workspace-Id": "3"}).status_code
        == 403
    )
    assert _put(client, 1, chat_provider="nope").status_code == 422
    assert (
        _put(client, 1, chat_provider="openai", embedding_provider="anthropic").status_code == 422
    )
    assert (
        _put(client, 1, chat_provider="openai_compatible", chat_base_url="ftp://x").status_code
        == 422
    )
    assert (
        _put(client, 1, chat_provider="openai", per_conversation_cost_cap_cents=-1).status_code
        == 422
    )


def test_workspaces_do_not_see_each_other(client: TestClient) -> None:
    _put(client, 1, chat_provider="openai", chat_model="m-ws1", chat_api_key="key-ws1-aaaa")
    other = _FakeAccess({3: "admin"})
    app.dependency_overrides[get_access_client] = lambda: other
    body = client.get("/v1/admin/llm-settings", headers={"X-Omni-Workspace-Id": "3"}).json()
    assert body["chat_provider"] == "fake"
    assert body["chat_api_key"]["configured"] is False


def test_fake_provider_refused_in_production(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.config import Settings, get_settings

    monkeypatch.setenv("OMNI_SECRETS_KEY", "prod-key")
    prod = Settings(
        app_env="production",
        omni_oidc_issuer="https://auth.example.test/realms/x",
        omni_oidc_jwks_url="https://auth.example.test/certs",
        omni_oidc_client_id="omni-web",
        omni_service_token_secret="s" * 32,
    )
    monkeypatch.setenv("OMNI_SECRETS_KEY", "prod-key")
    app.dependency_overrides[get_settings] = lambda: prod
    assert _put(client, 1, chat_provider="fake").status_code == 422
    assert _put(client, 1, chat_provider="openai", chat_api_key="k-prod-1234").status_code == 200


def test_a_supervisor_cannot_save_and_nothing_is_written(client: TestClient, db: Session) -> None:
    assert _put(client, 2, chat_provider="openai", chat_api_key="k-1234").status_code == 403
    assert db.scalar(select(LlmSettings).where(LlmSettings.account_id == 2)) is None


def test_production_needs_a_public_https_base_url(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    import socket

    from app.config import Settings, get_settings

    def resolve(host, *args, **kwargs):  # type: ignore[no-untyped-def]
        ip = "10.0.0.9" if host == "intranet.example.com" else "93.184.216.34"
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443))]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setenv("OMNI_SECRETS_KEY", "prod-key")
    prod = Settings(
        app_env="production",
        omni_oidc_issuer="https://auth.example.test/realms/x",
        omni_oidc_jwks_url="https://auth.example.test/certs",
        omni_oidc_client_id="omni-web",
        omni_service_token_secret="s" * 32,
    )
    app.dependency_overrides[get_settings] = lambda: prod
    for url in (
        "https://127.1/",
        "https://localhost./v1",
        "https://intranet.example.com/v1",
        "http://llm.example.com/v1",
        "https://169.254.169.254/",
        "https://10.0.0.5/v1",
        "https://omni-core:3000",
        "https://localhost/v1",
    ):
        response = _put(client, 1, chat_provider="openai_compatible", chat_base_url=url)
        assert response.status_code == 422, url
    ok = _put(client, 1, chat_provider="openai_compatible", chat_base_url="https://llm.example.com")
    assert ok.status_code == 200
    # With no saved settings, production reports no provider rather than the test one.
    assert _serialize(None, b"k" * 32, production=True)["chat_provider"] is None


def test_a_key_stored_with_another_secrets_key_shows_as_set(
    client: TestClient, db: Session
) -> None:
    db.add(LlmSettings(account_id=1, chat_provider="openai", chat_api_key_enc="v1:" + "A" * 60))
    db.commit()
    body = client.get("/v1/admin/llm-settings", headers={"X-Omni-Workspace-Id": "1"}).json()
    assert body["chat_api_key"] == {"configured": True, "last4": None}


_SAVED = {
    "chat_provider": "openai_compatible",
    "chat_model": "m",
    "chat_base_url": "https://one.example/v1",
    "chat_api_key": "chat-key-1111",
    "embedding_provider": "openai_compatible",
    "embedding_model": "e",
    "embedding_base_url": "https://one.example/v1",
    "embedding_api_key": "embed-key-2222",
}
_UNKEYED = {k: v for k, v in _SAVED.items() if not k.endswith("_api_key")}


@pytest.mark.parametrize(
    ("kind", "change"),
    [
        ("chat", {"chat_base_url": "https://two.example/v1"}),
        ("chat", {"chat_provider": "azure_openai"}),
        ("embedding", {"embedding_base_url": "https://two.example/v1"}),
        ("embedding", {"embedding_provider": "azure_openai"}),
        ("embedding", {"embedding_provider": None}),
    ],
)
def test_a_stored_key_never_follows_to_another_provider_or_address(
    client: TestClient, kind: str, change: dict[str, object]
) -> None:
    assert _put(client, 1, **_SAVED).status_code == 200

    saved = _put(client, 1, **{**_UNKEYED, **change}).json()

    other = "embedding" if kind == "chat" else "chat"
    assert saved[f"{kind}_api_key"] == {"configured": False, "last4": None}
    assert saved[f"{other}_api_key"]["configured"] is True


def test_a_save_that_moves_nothing_keeps_both_keys(client: TestClient) -> None:
    assert _put(client, 1, **_SAVED).status_code == 200

    saved = _put(client, 1, **{**_UNKEYED, "monthly_cost_cap_cents": 100}).json()

    assert saved["chat_api_key"]["last4"] == "1111"
    assert saved["embedding_api_key"]["last4"] == "2222"


def test_a_key_sent_with_a_new_address_is_stored(client: TestClient) -> None:
    assert _put(client, 1, **_SAVED).status_code == 200

    moved = {**_SAVED, "chat_base_url": "https://two.example/v1", "chat_api_key": "chat-key-3333"}

    assert _put(client, 1, **moved).json()["chat_api_key"]["last4"] == "3333"


def test_catalog_enrichment_is_kept_when_a_client_leaves_it_out(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.routers import llm_settings

    queued: list[int] = []
    monkeypatch.setattr(llm_settings, "enqueue_enrichment", queued.append)
    on = _put(client, 1, chat_provider="fake", catalog_enrichment=True)
    assert on.status_code == 200 and on.json()["catalog_enrichment"] is True
    assert queued == [1]
    kept = _put(client, 1, chat_provider="fake")
    assert kept.json()["catalog_enrichment"] is True
    assert queued == [1]  # already on: nothing new to read
    off = _put(client, 1, chat_provider="fake", catalog_enrichment=False)
    assert off.json()["catalog_enrichment"] is False


def test_the_first_key_comes_with_a_monthly_limit_and_a_saved_one_stays(client: TestClient) -> None:
    """B25: no company starts without a limit; 0 still means none, for who chooses it."""
    shown = client.get("/v1/admin/llm-settings", headers={"X-Omni-Workspace-Id": "1"}).json()
    assert shown["monthly_cost_cap_cents"] == 10_000
    first = _put(client, 1, chat_provider="fake").json()
    assert first["monthly_cost_cap_cents"] == 10_000
    none = _put(client, 1, chat_provider="fake", monthly_cost_cap_cents=0).json()
    assert none["monthly_cost_cap_cents"] == 0
    assert _put(client, 1, chat_provider="fake").json()["monthly_cost_cap_cents"] == 0


def test_the_nightly_sales_analysis_is_off_until_it_is_turned_on(client: TestClient) -> None:
    assert _put(client, 1, chat_provider="fake").json()["sales_analysis"] is False
    assert _put(client, 1, chat_provider="fake", sales_analysis=True).json()["sales_analysis"]
    assert _put(client, 1, chat_provider="fake").json()["sales_analysis"]  # left out: it stays
