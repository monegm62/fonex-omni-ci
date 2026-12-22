"""omni-ai reads a workspace's three On/Off switches from omni-core (read-only)."""

import httpx
import pytest

from app.config import Settings
from app.core_client import CoreUnavailable, OmniCoreClient
from app.service_token import verify
from app.workspace_switches import (
    WorkspaceSwitches,
    fetch_or_safe_default,
    fetch_workspace_switches,
)

SECRET = "switches-secret-with-enough-characters"


def _client(handler: object) -> OmniCoreClient:
    settings = Settings(omni_core_url="http://core.test", omni_service_token_secret=SECRET)
    return OmniCoreClient(settings, httpx.Client(transport=httpx.MockTransport(handler)))  # type: ignore[arg-type]


def test_reads_the_three_switches_for_the_token_workspace() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        claims = verify(
            request.headers["authorization"].removeprefix("Bearer "),
            SECRET,
            audience="omni-core",
            issuer="omni-ai",
        )
        assert claims["account_id"] == 12
        return httpx.Response(
            200,
            json={
                "agent_assist_enabled": True,
                "voice_note_transcription_enabled": False,
                "mask_personal_data_enabled": True,
            },
        )

    switches = fetch_workspace_switches(_client(handler), account_id=12)

    assert switches == WorkspaceSwitches(
        agent_assist=True, voice_note_transcription=False, mask_personal_data=True
    )
    assert len(calls) == 1
    assert calls[0].method == "GET"
    assert str(calls[0].url) == "http://core.test/api/omni/internal/v1/workspace-switches"


def test_a_missing_or_non_boolean_value_reads_as_off() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"agent_assist_enabled": "yes"})

    assert fetch_workspace_switches(_client(handler), account_id=3) == WorkspaceSwitches(
        agent_assist=False, voice_note_transcription=False, mask_personal_data=False
    )


@pytest.mark.parametrize("status", [401, 404, 500])
def test_an_error_answer_raises_core_unavailable(status: int) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": "x"})

    with pytest.raises(CoreUnavailable):
        fetch_workspace_switches(_client(handler), account_id=3)


def test_a_non_object_body_or_network_failure_raises_core_unavailable() -> None:
    def bad_body(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[1, 2])

    with pytest.raises(CoreUnavailable):
        fetch_workspace_switches(_client(bad_body), account_id=3)

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(CoreUnavailable):
        fetch_workspace_switches(_client(down), account_id=3)


@pytest.mark.parametrize("status", [401, 500, 503])
def test_fetch_or_safe_default_falls_back_when_core_answers_an_error(status: int) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": "x"})

    assert fetch_or_safe_default(_client(handler), account_id=3) == WorkspaceSwitches(
        agent_assist=False, voice_note_transcription=False, mask_personal_data=True
    )


def test_fetch_or_safe_default_falls_back_when_core_is_unreachable() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    assert fetch_or_safe_default(_client(down), account_id=3) == WorkspaceSwitches(
        agent_assist=False, voice_note_transcription=False, mask_personal_data=True
    )


def test_fetch_or_safe_default_returns_the_stored_switches_when_core_answers() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "agent_assist_enabled": True,
                "voice_note_transcription_enabled": True,
                "mask_personal_data_enabled": False,
            },
        )

    assert fetch_or_safe_default(_client(handler), account_id=3) == WorkspaceSwitches(
        agent_assist=True, voice_note_transcription=True, mask_personal_data=False
    )


# --- Mask card numbers (wayfinder #28): a sub-switch, independent of Mask personal data ------


@pytest.mark.parametrize("stored", [True, False])
def test_reads_mask_card_numbers_on_its_own(stored: bool) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"mask_personal_data_enabled": False, "mask_card_numbers_enabled": stored},
        )

    switches = fetch_workspace_switches(_client(handler), account_id=3)

    assert switches.mask_card_numbers is stored
    assert switches.mask_personal_data is False


def test_mask_card_numbers_reads_as_on_when_core_does_not_send_it() -> None:
    # Unknown is never "send more out": a card stays masked.
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"mask_personal_data_enabled": False})

    assert fetch_workspace_switches(_client(handler), account_id=3).mask_card_numbers is True


def test_mask_card_numbers_is_on_in_the_safe_default() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    assert fetch_or_safe_default(_client(down), account_id=3).mask_card_numbers is True
