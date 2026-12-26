"""Unit and API tests for omni-ai Phase 0 foundation."""

import json
import threading
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from typing import Annotated

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from jwt.algorithms import RSAAlgorithm

from app.auth import AuthenticatedActor, JwtAuthenticator, get_authenticator, signing_keys
from app.celery_app import ping
from app.config import Settings
from app.main import app
from app.workspace import WorkspaceActor, get_access_client, require_workspace_role


def _make_rsa_pair() -> tuple[rsa.RSAPrivateKey, rsa.RSAPublicKey]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return private_key, private_key.public_key()


def _make_token(private_key: rsa.RSAPrivateKey, overrides: dict[str, object] | None = None) -> str:
    now = datetime.now(UTC)
    payload: dict[str, object] = {
        "iss": "http://localhost:8088/auth/realms/fonex-omni",
        "sub": "demo-sub-1",
        "azp": "omni-web",
        "email": "admin@demo.local",
        "email_verified": True,
        "omni_roles": ["omni_admin"],
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=10)).timestamp()),
    }
    if overrides:
        payload.update(overrides)
    return jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": "test-kid"})


class _StubJwkClient:
    def __init__(self, public_key: rsa.RSAPublicKey) -> None:
        self._public_key = public_key

    def get_signing_key_from_jwt(self, _token: str) -> SimpleNamespace:
        return SimpleNamespace(key=self._public_key)


def _client_with_key(public_key: rsa.RSAPublicKey) -> TestClient:
    settings = Settings()
    auth = JwtAuthenticator(settings=settings, jwk_client=_StubJwkClient(public_key))  # type: ignore[arg-type]
    app.dependency_overrides[get_authenticator] = lambda: auth
    return TestClient(app)


def test_health_endpoint() -> None:
    client = TestClient(app)
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["service"] == "omni-ai"


def test_info_requires_authentication() -> None:
    app.dependency_overrides.clear()
    client = TestClient(app)
    res = client.get("/v1/info")
    assert res.status_code == 401


def test_info_with_valid_jwt() -> None:
    priv, pub = _make_rsa_pair()
    client = _client_with_key(pub)

    res = client.get("/v1/info", headers={"Authorization": f"Bearer {_make_token(priv)}"})
    assert res.status_code == 200
    assert res.json()["actor_email"] == "admin@demo.local"


def test_false_tokens_do_not_ask_keycloak_each_time() -> None:
    """Anybody can make up a key id, and PyJWT asks for the keys again for each."""
    priv, pub = _make_rsa_pair()
    keys = {"keys": [{**json.loads(RSAAlgorithm.to_jwk(pub)), "kid": "test-kid", "use": "sig"}]}
    asked: list[str] = []

    class _Keycloak(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            asked.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(keys).encode())

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Keycloak)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    signing_keys.cache_clear()
    settings = Settings(
        omni_oidc_jwks_url=f"http://127.0.0.1:{server.server_port}/certs",
        omni_oidc_issuer="http://localhost:8088/auth/realms/fonex-omni",
    )

    def accepted(kid: str) -> bool:
        payload = jwt.decode(_make_token(priv), options={"verify_signature": False})
        token = jwt.encode(payload, priv, algorithm="RS256", headers={"kid": kid})
        try:
            get_authenticator(settings).verify(token)  # a new one for each request
        except HTTPException:
            return False
        return True

    try:
        assert accepted("test-kid")
        assert not any(accepted(f"made-up-{n}") for n in range(5))
        assert len(asked) == 1
    finally:
        server.shutdown()
        server.server_close()
        signing_keys.cache_clear()


def test_rejects_audience_mismatch_and_missing_email() -> None:
    priv, pub = _make_rsa_pair()
    client = _client_with_key(pub)

    bad_aud = _make_token(priv, {"azp": "wrong-client", "aud": "wrong-client"})
    assert client.get("/v1/info", headers={"Authorization": f"Bearer {bad_aud}"}).status_code == 401

    no_email = _make_token(priv, {"email": ""})
    res_no_email = client.get("/v1/info", headers={"Authorization": f"Bearer {no_email}"})
    assert res_no_email.status_code == 401


def test_a_keycloak_role_gives_no_access_and_its_absence_takes_none_away() -> None:
    """omni-core decides both who may sign in and the role (ADR 0009)."""
    priv, pub = _make_rsa_pair()

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            member = actor.subject == "member"
            return WorkspaceActor(workspace_id, 7, "admin", actor.email) if member else None

    small = FastAPI()
    auth = JwtAuthenticator(Settings(), jwk_client=_StubJwkClient(pub))  # type: ignore[arg-type]
    small.dependency_overrides[get_authenticator] = lambda: auth
    small.dependency_overrides[get_access_client] = _Access

    @small.get("/admin-only")
    def admin_only(
        actor: Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))],
    ) -> int:
        return actor.user_id

    def status_for(**claims: object) -> int:
        token = _make_token(priv, claims)
        headers = {"Authorization": f"Bearer {token}", "X-Omni-Workspace-Id": "5"}
        return TestClient(small).get("/admin-only", headers=headers).status_code

    assert status_for(sub="stranger", omni_roles=["omni_admin"]) == 403
    assert status_for(sub="member", omni_roles=[], email_verified=False) == 200


def test_production_settings_fail_fast_without_oidc_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("OMNI_SECRETS_KEY", raising=False)
    monkeypatch.delenv("OMNI_SECRETS_KEY_FILE", raising=False)
    with pytest.raises(ValueError, match="OMNI_OIDC_ISSUER"):
        Settings(app_env="production")

    with pytest.raises(ValueError, match="OMNI_SERVICE_TOKEN_SECRET"):
        Settings(
            app_env="production",
            omni_oidc_issuer="https://auth.example.com/realms/fonex-omni",
            omni_oidc_jwks_url="https://auth.example.com/certs",
            omni_oidc_client_id="omni-web",
        )

    with pytest.raises(ValueError, match="localhost"):
        Settings(
            app_env="production",
            omni_oidc_issuer="http://localhost:8088/auth/realms/fonex-omni",
            omni_oidc_jwks_url="https://auth.example.com/certs",
            omni_oidc_client_id="omni-web",
            omni_service_token_secret="prod-service-secret-0123456789abcdef",
        )

    with pytest.raises(ValueError, match="OMNI_SECRETS_KEY"):
        Settings(
            app_env="production",
            omni_oidc_issuer="https://auth.example.com/realms/fonex-omni",
            omni_oidc_jwks_url="https://auth.example.com/certs",
            omni_oidc_client_id="omni-web",
            omni_service_token_secret="prod-service-secret-0123456789abcdef",
        )

    monkeypatch.setenv("OMNI_SECRETS_KEY", "prod-secrets-key")
    monkeypatch.setenv("OMNI_FLOWS_URL", "http://omni-flows:8002")
    valid = Settings(
        app_env="production",
        omni_oidc_issuer="https://auth.example.com/realms/fonex-omni",
        omni_oidc_jwks_url="https://auth.example.com/realms/fonex-omni/protocol/openid-connect/certs",
        omni_oidc_client_id="omni-web",
        omni_service_token_secret="prod-service-secret-0123456789abcdef",
    )
    assert valid.omni_oidc_client_id == "omni-web"

    with pytest.raises(ValueError, match="at least 32 characters"):
        Settings(
            app_env="production",
            omni_oidc_issuer="https://auth.example.com/realms/fonex-omni",
            omni_oidc_jwks_url="https://auth.example.com/certs",
            omni_oidc_client_id="omni-web",
            omni_service_token_secret="short-secret",
        )


def test_production_needs_a_separate_long_omni_flows_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OMNI_FLOWS_URL", "http://omni-flows:8002")
    monkeypatch.setenv("OMNI_SECRETS_KEY", "prod-secrets-key")
    monkeypatch.delenv("OMNI_FLOWS_SERVICE_TOKEN_SECRET", raising=False)
    prod = {
        "app_env": "production",
        "omni_oidc_issuer": "https://auth.example.com/realms/fonex-omni",
        "omni_oidc_jwks_url": "https://auth.example.com/certs",
        "omni_oidc_client_id": "omni-web",
        "omni_service_token_secret": "prod-service-secret-0123456789abcdef",
    }
    with pytest.raises(ValueError, match="OMNI_FLOWS_SERVICE_TOKEN_SECRET"):
        Settings(**prod)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="OMNI_FLOWS_SERVICE_TOKEN_SECRET must be at least 32"):
        Settings(**prod, omni_flows_service_token_secret="short")  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="must differ from OMNI_SERVICE_TOKEN_SECRET"):
        Settings(  # type: ignore[arg-type]
            **prod, omni_flows_service_token_secret=prod["omni_service_token_secret"]
        )
    valid = Settings(  # type: ignore[arg-type]
        **prod, omni_flows_service_token_secret="prod-flows-secret-0123456789abcdefgh"
    )
    assert valid.omni_flows_service_token_secret.startswith("prod-flows")


def test_celery_ping_task() -> None:
    assert ping() == {"status": "pong"}


@pytest.mark.parametrize("url", [None, "", "omni-flows:8002", "ftp://flows.example.com"])
def test_production_needs_the_address_of_omni_flows(
    monkeypatch: pytest.MonkeyPatch, url: str | None
) -> None:
    monkeypatch.delenv("OMNI_FLOWS_URL", raising=False)
    monkeypatch.setenv("OMNI_SECRETS_KEY", "prod-secrets-key")
    with pytest.raises(ValueError, match="OMNI_FLOWS_URL"):
        Settings(
            app_env="production",
            omni_oidc_issuer="https://auth.example.com/realms/fonex-omni",
            omni_oidc_jwks_url="https://auth.example.com/certs",
            omni_oidc_client_id="omni-web",
            omni_service_token_secret="prod-service-secret-0123456789abcdef",
            omni_flows_service_token_secret="prod-flows-secret-0123456789abcdefgh",
            **({} if url is None else {"omni_flows_url": url}),
        )


def test_more_web_processes_share_the_database_connections() -> None:
    from app.db import pool_options

    assert pool_options(1) == {}
    for processes in (2, 3, 6, 7, 12, 15):
        options = pool_options(processes)
        assert processes * (options["pool_size"] + options["max_overflow"]) <= 30


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_the_description_of_the_service_is_not_public(path: str) -> None:
    assert TestClient(app).get(path).status_code == 404


def test_many_first_requests_share_one_pool_of_connections(monkeypatch: pytest.MonkeyPatch) -> None:
    """Two threads that both found no engine each made one, with its own connections."""
    import time
    from concurrent.futures import ThreadPoolExecutor

    from app import db

    made: list[object] = []

    def slow(*_a: object, **_k: object) -> object:
        time.sleep(0.05)
        made.append(object())
        return made[-1]

    monkeypatch.setattr(db, "create_engine", slow)
    db.get_engine.cache_clear()
    db._made_once.cache_clear()
    try:
        with ThreadPoolExecutor(10) as threads:
            factories = set(threads.map(lambda _n: db._session_factory(), range(20)))
        assert len(made) == len(factories) == 1
    finally:
        db.get_engine.cache_clear()
        db._made_once.cache_clear()
