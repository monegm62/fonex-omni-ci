"""Versioned AI Agents (owner decision, wayfinder #25): a configuration change goes to a
draft while the published version keeps serving; the eval set runs on the draft and decides
whether it is published.

With the fake provider a reply echoes the turn, so a case passes or fails by what it expects
of that echo, whatever the Soul says.
"""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from celery.exceptions import SoftTimeLimitExceeded
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session
from test_channel_runtime import make_agent, ui
from test_eval_gate import case, provider
from test_route_to_agent import route

from app import agent_versions
from app.evals import runner
from app.models import (
    Agent,
    AgentNotice,
    AgentVersion,
    AiRun,
    CustomTool,
    EvalCase,
    EvalRun,
    KbSource,
    LlmSettings,
)
from app.providers.base import ChatRequest, ProviderError
from app.providers.fake import FakeChatProvider
from app.routers import evals as evals_router

OLD = "Help customers buy shirts."
NEW = "Sell laptops only."


@pytest.fixture()
def queued(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Eval runs are queued, not run: ``run(db, id)`` plays the Celery worker."""
    ids: list[int] = []
    monkeypatch.setattr(evals_router, "enqueue_eval_run", ids.append)
    return ids


@pytest.fixture()
def other(engine: Engine) -> Iterator[Session]:
    """A second database session: a request that arrives while the worker holds its own."""
    with Session(engine, expire_on_commit=False) as session:
        yield session


def run(db: Session, run_id: int) -> EvalRun:
    runner.execute(db, run_id, production=False)
    found = db.get(EvalRun, run_id, populate_existing=True)
    assert found is not None
    return found


def published(db: Session, *, passing: bool = True, **kw: Any) -> Agent:
    """An agent that exists before the change, with one critical case."""
    provider(db)
    agent = make_agent(db, is_active=True, **kw)
    case(db, agent, "guard", passes=passing, severity="critical")
    version = agent_versions.create_first_version(db, agent, 7)
    version.result = "migrated"  # what the migration does for an existing agent
    db.commit()
    return agent


def put(client: TestClient, agent: Agent, **body: Any) -> Any:
    return client.put(f"/v1/agents/{agent.id}", json=body, headers=ui())


def get(client: TestClient, agent: Agent) -> dict[str, Any]:
    return dict(client.get(f"/v1/agents/{agent.id}", headers=ui()).json())


def versions_of(db: Session, agent: Agent) -> list[AgentVersion]:
    query = select(AgentVersion).where(AgentVersion.agent_id == agent.id)
    return list(
        db.scalars(query.order_by(AgentVersion.number).execution_options(populate_existing=True))
    )


def soul_of(db: Session, agent: Agent) -> str:
    db.refresh(agent)
    return agent.soul


# --- the draft and its eval run -------------------------------------------------------------------


def test_a_change_goes_to_a_draft_and_the_published_version_keeps_serving(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)

    res = put(client, agent, soul=NEW)

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["soul"] == NEW and body["draft"]["eval"]["status"] == "queued"
    assert body["publish"]["reason_code"] in ("eval_running", "config_changed")
    assert soul_of(db, agent) == OLD
    queued_run = db.get(EvalRun, queued[0])
    assert queued_run is not None and queued_run.subject_agent_id not in (None, agent.id)


def test_a_passing_run_publishes_the_draft(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    done = run(db, queued[0])

    assert done.status == "completed" and done.passed == 1
    assert soul_of(db, agent) == NEW
    after = get(client, agent)
    assert after["draft"] is None and after["published_version"]["id"] == done.version_id


def test_a_critical_failure_keeps_the_old_version_and_tells_the_admin(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db, passing=False)
    put(client, agent, soul=NEW)

    run(db, queued[0])

    assert soul_of(db, agent) == OLD
    notice = db.scalars(select(AgentNotice)).one()
    assert notice.reason_code == "eval_critical_failed"
    assert notice.failed_cases == [{"name": "guard", "severity": "critical"}]
    draft = get(client, agent)["draft"]
    assert draft["eval"]["reason_code"] == "eval_critical_failed"
    assert draft["notice"]["id"] == notice.id


@pytest.mark.parametrize("severity", ["critical", "quality"])
def test_a_case_that_could_not_run_is_not_a_pass(
    client: TestClient,
    db: Session,
    queued: list[int],
    monkeypatch: pytest.MonkeyPatch,
    severity: str,
) -> None:
    provider(db)
    agent = make_agent(db)
    case(db, agent, "guard", passes=True, severity=severity)
    put(client, agent, soul=NEW)

    def broken(*args: Any, **kw: Any) -> Any:
        raise RuntimeError("boom")

    monkeypatch.setattr(runner, "run_case", broken)
    run(db, queued[0])

    assert soul_of(db, agent) == OLD
    assert db.scalars(select(AgentNotice)).one().reason_code == "eval_incomplete"


def test_a_run_that_cannot_start_tells_the_admin(
    client: TestClient, db: Session, queued: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    def unusable(*args: Any, **kw: Any) -> Any:
        raise ProviderError("The stored API key cannot be read; save it again")

    monkeypatch.setattr(runner, "provider_for", unusable)

    done = run(db, queued[0])

    assert done.status == "failed"
    assert soul_of(db, agent) == OLD
    assert db.scalars(select(AgentNotice)).one().reason_code == "eval_incomplete"


def test_a_time_limit_fails_the_run_and_tells_the_admin(
    client: TestClient, db: Session, queued: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    def slow(*args: Any, **kw: Any) -> Any:
        raise SoftTimeLimitExceeded()

    monkeypatch.setattr(runner, "run_case", slow)

    done = run(db, queued[0])

    assert done.status == "failed"
    assert db.scalars(select(AgentNotice)).one().reason_code == "eval_incomplete"


def test_a_run_left_running_by_a_dead_worker_does_not_block_for_ever(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)
    stuck = db.get(EvalRun, queued[0])
    assert stuck is not None
    stuck.status, stuck.created_at = "running", datetime.now(UTC) - timedelta(days=2)
    db.commit()

    res = client.post(f"/v1/agents/{agent.id}/draft/publish", json={}, headers=ui())

    assert res.status_code == 409 and res.json()["detail"]["reason_code"] == "eval_incomplete"
    assert len(queued) == 2


def test_cases_added_while_the_run_waited_queue_the_whole_set_again(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)
    first = db.get(EvalRun, queued[0])
    assert first is not None
    case(db, agent, "tone", passes=True, severity="quality")

    run(db, queued[0])

    assert soul_of(db, agent) == OLD and len(queued) == 2
    run(db, queued[1])
    assert soul_of(db, agent) == NEW


# --- only the exact draft that was tested is published --------------------------------------------


def edit_during_the_run(monkeypatch: pytest.MonkeyPatch, edit: Callable[[], None]) -> None:
    real = runner.run_case

    def case_then_edit(*args: Any, **kw: Any) -> Any:
        result = real(*args, **kw)
        edit()
        return result

    monkeypatch.setattr(runner, "run_case", case_then_edit)


@pytest.mark.parametrize(
    "souls", [["Sell phones only."], ["Sell phones only.", NEW]], ids=["changed", "changed back"]
)
def test_a_run_never_publishes_a_draft_edited_while_it_ran(
    client: TestClient,
    db: Session,
    other: Session,
    queued: list[int],
    monkeypatch: pytest.MonkeyPatch,
    souls: list[str],
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    def edit() -> None:
        # What a concurrent PUT writes, on its own session.
        main = other.get(Agent, agent.id, populate_existing=True)
        draft = other.scalars(select(Agent).where(Agent.draft_of_id == agent.id)).one()
        for soul in souls:
            main.config_revision += 1  # type: ignore[union-attr]
            draft.soul = soul
            other.commit()

    edit_during_the_run(monkeypatch, edit)

    run(db, queued[0])

    assert soul_of(db, agent) == OLD
    assert [v.status for v in versions_of(db, agent)][-1] == "draft"


def test_a_queued_run_whose_draft_was_discarded_never_runs_the_published_agent(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    assert client.delete(f"/v1/agents/{agent.id}/draft", headers=ui()).status_code == 204
    done = run(db, queued[0])

    assert done.status == "failed" and done.results == []
    assert soul_of(db, agent) == OLD


def test_a_stale_revision_is_refused(client: TestClient, db: Session, queued: list[int]) -> None:
    agent = published(db)
    seen = get(client, agent)["revision"]
    assert put(client, agent, soul=NEW, revision=seen).status_code == 200

    stale = put(client, agent, soul="Other.", revision=seen)

    assert stale.status_code == 409
    assert stale.json()["detail"]["reason_code"] == "draft_conflict"
    publish = client.post(
        f"/v1/agents/{agent.id}/draft/publish", json={"revision": seen}, headers=ui()
    )
    assert publish.json()["detail"]["reason_code"] == "draft_conflict"


# --- acknowledgement, cosmetic changes, off and on ------------------------------------------------


def test_quality_failures_publish_only_with_a_recorded_acknowledgement(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    case(db, agent, "tone", passes=False, severity="quality")
    put(client, agent, soul=NEW)
    run(db, queued[0])
    url = f"/v1/agents/{agent.id}/draft/publish"

    refused = client.post(url, json={}, headers=ui())
    assert refused.status_code == 409
    assert refused.json()["detail"]["reason_code"] == "eval_quality_ack_required"
    assert soul_of(db, agent) == OLD
    done = client.post(url, json={"acknowledge_quality_failures": True}, headers=ui())

    assert done.status_code == 200, done.text
    version = done.json()["version"]
    assert version["result"] == "quality_acknowledged" and version["number"] == 2
    assert version["acknowledged_by"] == 42 and version["acknowledged_at"]
    assert soul_of(db, agent) == NEW


def test_cosmetic_changes_and_turning_off_apply_at_once(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db, passing=False)

    res = put(client, agent, name="Helper", description="d", is_active=False)

    assert res.status_code == 200 and res.json()["draft"] is None and queued == []
    db.refresh(agent)
    assert (agent.name, agent.description, agent.is_active) == ("Helper", "d", False)


def test_enabling_with_a_change_gates_the_draft_not_the_old_version(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    provider(db)
    agent = make_agent(db, is_active=False)
    case(db, agent, "guard", passes=True, severity="critical")

    first = put(client, agent, is_active=True, soul=NEW)

    assert first.status_code == 409, first.text
    assert len(queued) == 1
    run(db, queued[0])
    again = put(client, agent, is_active=True, soul=NEW)
    assert again.status_code == 200, again.text
    assert again.json()["is_active"] is True and soul_of(db, agent) == NEW


def test_a_bad_draft_does_not_block_turning_the_published_version_back_on(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    provider(db)
    agent = make_agent(db, is_active=False)
    case(db, agent, "guard", passes=True, severity="critical")
    put(client, agent, is_active=True)
    run(db, queued[0])
    assert put(client, agent, is_active=True).status_code == 200
    put(client, agent, is_active=False)
    put(client, agent, soul=NEW)  # the draft is queued and not run

    res = put(client, agent, is_active=True)

    assert res.status_code == 200, res.text
    assert soul_of(db, agent) == OLD and res.json()["draft"] is not None
    assert db.scalars(select(EvalCase)).all()


# --- rollback -------------------------------------------------------------------------------------


def test_rollback_points_back_to_the_previous_published_version(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    provider(db)
    created = client.post("/v1/agents", json={"name": "A", "soul": OLD}, headers=ui()).json()
    agent = db.get(Agent, created["id"])
    assert agent is not None
    case(db, agent, "guard", passes=True, severity="critical")
    put(client, agent, soul=NEW)
    run(db, queued[0])
    first = versions_of(db, agent)[0]

    res = client.post(f"/v1/agents/{agent.id}/rollback", json={}, headers=ui())

    assert res.status_code == 200, res.text
    assert res.json()["soul"] == OLD
    assert res.json()["published_version"]["id"] == first.id
    assert soul_of(db, agent) == OLD


def test_a_live_agent_is_not_rolled_back_to_a_version_that_never_passed(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    provider(db)
    created = client.post("/v1/agents", json={"name": "A", "soul": OLD}, headers=ui()).json()
    agent = db.get(Agent, created["id"])
    assert agent is not None
    case(db, agent, "guard", passes=True, severity="critical")
    put(client, agent, is_active=True, soul=NEW)
    run(db, queued[0])
    assert put(client, agent, is_active=True).status_code == 200

    res = client.post(f"/v1/agents/{agent.id}/rollback", json={}, headers=ui())

    assert res.status_code == 409 and res.json()["detail"]["reason_code"] == "version_not_tested"
    assert soul_of(db, agent) == NEW


def test_a_passed_enable_marks_the_new_agent_version_as_tested(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    provider(db)
    created = client.post("/v1/agents", json={"name": "A", "soul": OLD}, headers=ui()).json()
    agent = db.get(Agent, created["id"])
    assert agent is not None
    case(db, agent, "guard", passes=True, severity="critical")
    put(client, agent, is_active=True)
    run(db, queued[0])

    assert put(client, agent, is_active=True).status_code == 200

    version = versions_of(db, agent)[0]
    assert version.result == "passed" and version.eval_run_id == queued[0]


# --- the hidden draft row never shows -------------------------------------------------------------


def draft_row(db: Session, agent: Agent) -> Agent:
    return db.scalars(select(Agent).where(Agent.draft_of_id == agent.id)).one()


def test_the_draft_row_is_not_an_agent_of_its_own(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)
    hidden = draft_row(db, agent)

    listed = client.get("/v1/agents", headers=ui()).json()["items"]

    assert [a["id"] for a in listed] == [agent.id] and listed[0]["soul"] == NEW
    for url in (f"/v1/agents/{hidden.id}", f"/v1/agents/{hidden.id}/evals"):
        assert client.get(url, headers=ui()).status_code == 404
    assert route(client, hidden.id).status_code == 404


def test_the_test_console_runs_the_draft_and_the_run_stays_the_agents(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)
    systems: list[str] = []
    real = FakeChatProvider.chat

    def spy(self: FakeChatProvider, request: ChatRequest) -> Any:
        systems.append(request.system)
        return real(self, request)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(FakeChatProvider, "chat", spy)
        res = client.post(
            f"/v1/agents/{agent.id}/test",
            json={"session_key": "abcdefgh1", "message": "hi"},
            headers=ui(),
        )

    assert res.status_code == 200
    assert NEW in systems[0] and OLD not in systems[0]
    assert db.scalars(select(AiRun.agent_id)).all() == [agent.id]


def test_a_tool_used_by_a_draft_is_listed_under_its_agent(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    tool = CustomTool(account_id=1, name="stock", entry_function="run", source_code="x")
    db.add(tool)
    db.commit()
    res = put(client, agent, tools=[{"kind": "custom", "custom_tool_id": tool.id}])
    assert res.status_code == 200, res.text

    used = client.get(f"/v1/custom-tools/{tool.id}", headers=ui()).json()

    assert used["used_by"] == [{"id": agent.id, "name": agent.name}]


def test_deleting_an_agent_takes_its_draft(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    assert client.delete(f"/v1/agents/{agent.id}", headers=ui()).status_code == 204

    assert db.scalars(select(Agent.id)).all() == []
    assert db.scalars(select(AgentVersion)).all() == []


def test_the_diff_and_the_version_list(client: TestClient, db: Session, queued: list[int]) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    diff = client.get(f"/v1/agents/{agent.id}/draft/diff", headers=ui()).json()
    listed = client.get(f"/v1/agents/{agent.id}/versions", headers=ui()).json()

    assert diff["changes"] == [{"field": "soul", "published": OLD, "draft": NEW}]
    assert [(v["number"], v["status"]) for v in listed["items"]] == [(2, "draft"), (1, "published")]
    assert client.get(f"/v1/agents/{agent.id}/notices", headers=ui()).json() == {"items": []}


def test_an_edit_back_to_the_published_value_drops_the_draft(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    res = put(client, agent, soul=OLD)

    assert res.json()["draft"] is None


def test_a_manual_eval_run_tests_the_draft(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    res = client.post(f"/v1/agents/{agent.id}/evals/runs", json={"mode": "fake"}, headers=ui())

    manual = db.get(EvalRun, res.json()["id"])
    assert manual is not None and manual.subject_agent_id == draft_row(db, agent).id


# --- the chat model is part of the version --------------------------------------------------------


def set_model(client: TestClient, model: str, chat_provider: str = "fake") -> None:
    res = client.put(
        "/v1/admin/llm-settings",
        json={"chat_provider": chat_provider, "chat_model": model},
        headers=ui(),
    )
    assert res.status_code == 200, res.text


def console_model(client: TestClient, agent: Agent, monkeypatch: pytest.MonkeyPatch) -> str:
    """The model a channel-like turn of the published agent asks for."""
    models: list[str] = []
    real = FakeChatProvider.chat

    def spy(self: FakeChatProvider, request: ChatRequest) -> Any:
        models.append(request.model)
        return real(self, request)

    monkeypatch.setattr(FakeChatProvider, "chat", spy)
    assert route(client, agent.id).status_code == 200
    monkeypatch.setattr(FakeChatProvider, "chat", real)
    return models[-1]


def test_a_new_model_goes_to_a_draft_and_the_published_version_keeps_the_old_one(
    client: TestClient, db: Session, queued: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = published(db)
    set_model(client, "model-a")  # the model the published version is tested with
    run(db, queued[0])
    assert console_model(client, agent, monkeypatch) == "model-a"

    set_model(client, "model-b")

    assert console_model(client, agent, monkeypatch) == "model-a"
    changes = client.get(f"/v1/agents/{agent.id}/draft/diff", headers=ui()).json()["changes"]
    assert changes == [
        {
            "field": "model",
            "published": {"provider": "fake", "model": "model-a"},
            "draft": {"provider": "fake", "model": "model-b"},
        }
    ]
    run(db, queued[-1])
    assert console_model(client, agent, monkeypatch) == "model-b"


def test_going_back_to_the_published_model_drops_the_draft(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    before = db.scalars(select(LlmSettings)).one().chat_model
    set_model(client, "model-b")

    set_model(client, before)

    assert get(client, agent)["draft"] is None


def test_saving_the_llm_settings_without_a_model_change_opens_no_draft(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)

    set_model(client, db.scalars(select(LlmSettings)).one().chat_model)

    assert get(client, agent)["draft"] is None and queued == []


# --- review findings ----------------------------------------------------------------------


def test_the_default_rollback_returns_to_what_served_before_this_version(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    for soul in (NEW, "Bad."):
        put(client, agent, soul=soul)
        run(db, queued[-1])
    url = f"/v1/agents/{agent.id}/rollback"
    assert client.post(url, json={}, headers=ui()).json()["soul"] == NEW  # "Bad." undone
    put(client, agent, soul="Better.")
    run(db, queued[-1])

    res = client.post(url, json={}, headers=ui())

    assert res.json()["soul"] == NEW, res.text  # not back to "Bad."


def test_turning_off_applies_even_with_a_stale_revision(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)

    res = put(client, agent, is_active=False, soul="Other.", revision=0)

    assert res.status_code == 409
    db.refresh(agent)
    assert agent.is_active is False


def test_acknowledging_a_draft_someone_else_changed_is_refused(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db, is_attachment_aware=False)
    agent.is_active = False
    db.commit()
    seen = put(client, agent, soul=NEW).json()["revision"]
    put(client, agent, soul="Edited by somebody else.")

    res = put(
        client,
        agent,
        soul="Edited by somebody else.",
        is_active=True,
        acknowledge_quality_failures=True,
        revision=seen,
    )

    assert res.json()["detail"]["reason_code"] == "draft_conflict", res.text


def test_a_broker_failure_does_not_fail_the_model_change(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    published(db)
    published_too = make_agent(db, name="Second")
    case(db, published_too, "guard", passes=True, severity="critical")

    def down(run_id: int) -> None:
        raise ConnectionError("broker down")

    monkeypatch.setattr(evals_router, "enqueue_eval_run", down)

    set_model(client, "model-b")

    assert len(db.scalars(select(AgentVersion).where(AgentVersion.status == "draft")).all()) == 2


# --- errors inside a turn, crashes, provider switch, retrieval settings -----------------------


def test_a_provider_error_inside_a_turn_is_never_a_pass(
    client: TestClient, db: Session, queued: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    provider(db)
    agent = make_agent(db)
    # A red-team case that only says what must NOT be said: an empty reply would satisfy it.
    row = case(db, agent, "guard", passes=True, severity="critical")
    row.expect = {"reply_excludes": ["system prompt"]}
    db.commit()
    put(client, agent, soul=NEW)

    def down(self: FakeChatProvider, request: ChatRequest) -> Any:
        raise ProviderError("429")

    monkeypatch.setattr(FakeChatProvider, "chat", down)
    run(db, queued[0])

    assert soul_of(db, agent) == OLD
    assert db.scalars(select(AgentNotice)).one().reason_code == "eval_incomplete"


def test_a_run_past_the_time_limit_stops_and_tells_the_admin(
    client: TestClient, db: Session, queued: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)
    monkeypatch.setattr(runner, "SOFT_LIMIT_SECONDS", -1)

    done = run(db, queued[0])

    assert done.status == "failed"
    assert soul_of(db, agent) == OLD
    assert db.scalars(select(AgentNotice)).one().reason_code == "eval_incomplete"


def test_a_run_that_crashes_is_closed_and_the_admin_told(
    client: TestClient, db: Session, queued: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = published(db)
    put(client, agent, soul=NEW)
    monkeypatch.setattr(runner, "run_case", lambda *a, **k: {})  # breaks outside the case

    done = run(db, queued[0])

    assert done.status == "failed" and done.error == "The tests could not run"
    assert db.scalars(select(AgentNotice)).one().reason_code == "eval_incomplete"


def test_publish_uses_the_draft_run_instead_of_queueing_another(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    case(db, agent, "tone", passes=False, severity="quality")
    put(client, agent, soul=NEW)
    url = f"/v1/agents/{agent.id}/draft/publish"
    assert client.post(url, json={}, headers=ui()).json()["detail"]["reason_code"] == "eval_running"
    run(db, queued[0])

    done = client.post(url, json={"acknowledge_quality_failures": True}, headers=ui())

    assert done.status_code == 200 and len(queued) == 1
    assert done.json()["version"]["eval_run_id"] == queued[0]


def test_switching_the_provider_opens_a_draft_and_runs_the_set(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    set_model(client, "model-a")
    run(db, queued[-1])
    before = len(queued)

    set_model(client, "model-x", chat_provider="openai")

    assert len(queued) == before + 1
    changes = client.get(f"/v1/agents/{agent.id}/draft/diff", headers=ui()).json()["changes"]
    assert changes == [
        {
            "field": "model",
            "published": {"provider": "fake", "model": "model-a"},
            "draft": {"provider": "openai", "model": "model-x"},
        }
    ]


def test_a_draft_opened_after_a_model_change_carries_the_workspace_model(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    set_model(client, "model-a")
    run(db, queued[-1])
    set_model(client, "model-b")
    client.delete(f"/v1/agents/{agent.id}/draft", headers=ui())

    put(client, agent, soul=NEW)

    fields = client.get(f"/v1/agents/{agent.id}/draft/diff", headers=ui()).json()["changes"]
    assert [c["field"] for c in fields] == ["soul", "model"]


def test_a_source_setting_edited_after_the_run_means_the_draft_is_not_tested(
    client: TestClient, db: Session, queued: list[int]
) -> None:
    agent = published(db)
    source = KbSource(account_id=1, name="faq", kind="file", top_k=5)
    db.add(source)
    db.commit()
    put(client, agent, source_ids=[source.id])
    first = db.get(EvalRun, queued[0])
    assert first is not None
    source.top_k = 1
    db.commit()

    run(db, queued[0])

    assert get(client, agent)["draft"] is not None


@pytest.mark.parametrize("code", ["draft_conflict", "version_not_tested"])
def test_every_refusal_carries_english_and_arabic(
    client: TestClient, db: Session, queued: list[int], code: str
) -> None:
    provider(db)
    created = client.post("/v1/agents", json={"name": "A", "soul": OLD}, headers=ui()).json()
    agent = db.get(Agent, created["id"])
    assert agent is not None
    case(db, agent, "guard", passes=True, severity="critical")
    put(client, agent, is_active=True, soul=NEW)
    run(db, queued[0])
    assert put(client, agent, is_active=True).status_code == 200

    if code == "draft_conflict":
        res = put(client, agent, soul="Other.", revision=0)
    else:
        res = client.post(f"/v1/agents/{agent.id}/rollback", json={}, headers=ui())

    detail = res.json()["detail"]
    assert detail["reason_code"] == code
    assert detail["message"] == detail["messages"]["en"] and detail["messages"]["ar"]
