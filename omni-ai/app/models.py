"""omni_ai tables (Phase 7, slice S1: settings and the audit trail).

Every table but ``ai_run_steps`` (reached only through its run) carries ``account_id``;
every query filters on it. Index names match the Alembic migrations. JSON columns are JSONB on
PostgreSQL and plain JSON elsewhere so the unit tests can run on SQLite.
"""

from datetime import date, datetime
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import SCHEMA, Base

Json = JSON().with_variant(JSONB(), "postgresql")
Id = BigInteger().with_variant(Integer(), "sqlite")
EMBEDDING_DIMS = 1536
# pgvector on PostgreSQL; a JSON list elsewhere (unit tests).
Embedding = JSON().with_variant(Vector(EMBEDDING_DIMS), "postgresql")


class LlmSettings(Base):
    __tablename__ = "llm_settings"
    __table_args__ = {"schema": SCHEMA}

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, unique=True, nullable=False)
    chat_provider: Mapped[str] = mapped_column(String(40), nullable=False, default="fake")
    chat_model: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    chat_base_url: Mapped[str | None] = mapped_column(String(500))
    chat_api_key_enc: Mapped[str | None] = mapped_column(Text)
    embedding_provider: Mapped[str | None] = mapped_column(String(40))
    embedding_model: Mapped[str | None] = mapped_column(String(120))
    embedding_base_url: Mapped[str | None] = mapped_column(String(500))
    embedding_api_key_enc: Mapped[str | None] = mapped_column(Text)
    embedding_dims: Mapped[int] = mapped_column(Integer, nullable=False, default=1536)
    per_conversation_cost_cap_cents: Mapped[int] = mapped_column(
        Integer, nullable=False, default=50
    )
    monthly_cost_cap_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Off unless the workspace turns it on: its model reads each product once at sync time
    # (``app.kb.enrich``).
    catalog_enrichment: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Off unless the workspace turns it on: up to 500 conversations a night go to its provider for
    # the Sales Insights dashboard. Empty: nobody chose (``app.sales_extraction.is_on``).
    sales_analysis: Mapped[bool | None] = mapped_column(Boolean)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AiSession(Base):
    __tablename__ = "sessions"
    __table_args__ = (
        # S6: a channel conversation has one session per workspace.
        Index(
            "ux_sessions_account_conversation",
            "account_id",
            "conversation_id",
            unique=True,
            postgresql_where=text("conversation_id IS NOT NULL"),
            sqlite_where=text("conversation_id IS NOT NULL"),
        ),
        Index(
            "ux_sessions_test_key",
            "account_id",
            "agent_id",
            "test_key",
            unique=True,
            postgresql_where=text("test_key IS NOT NULL"),
            sqlite_where=text("test_key IS NOT NULL"),
        ),
        Index(
            "ix_sessions_private_until",
            "private_until",
            postgresql_where=text("private_until IS NOT NULL"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    conversation_id: Mapped[int | None] = mapped_column(BigInteger)
    test_key: Mapped[str | None] = mapped_column(String(80))
    agent_id: Mapped[int | None] = mapped_column(BigInteger)
    state: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False, default=dict)
    cost_cents_total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # The exact sum (1 cent = 1,000,000 micro-cents); caps compare against this.
    cost_microcents_total: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    # When the daily clean-up looks at ``state`` again (a vault, a stored answer); None while it
    # holds neither (``app.privacy.masking``).
    private_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AiRun(Base):
    __tablename__ = "ai_runs"
    __table_args__ = (
        Index("ix_ai_runs_account_started", "account_id", "started_at"),
        Index("ix_ai_runs_session", "session_id"),
        Index("ux_ai_runs_account_flow_run", "account_id", "flow_run_id", unique=True),
        # The daily clean-up finds the few runs that still hold a text.
        Index(
            "ix_ai_runs_flow_answer",
            "started_at",
            postgresql_where=text("flow_answer IS NOT NULL"),
        ),
        Index("ix_ai_runs_question", "started_at", postgresql_where=text("question IS NOT NULL")),
        Index(
            "ix_ai_runs_conversation",
            "account_id",
            "conversation_id",
            postgresql_where=text("conversation_id IS NOT NULL"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    session_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.sessions.id", ondelete="SET NULL")
    )
    # The conversation it was made for. An erase finds the customer's words by it: the rows that
    # point to a run (a suggestion, a nightly mark) are deleted or move on to the next run.
    conversation_id: Mapped[int | None] = mapped_column(BigInteger)
    agent_id: Mapped[int | None] = mapped_column(BigInteger)
    trigger: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="running")
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cost_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # display
    # ``active_history``: the month's total grows by the difference (``app.runtime.costs``).
    cost_microcents: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0", active_history=True
    )
    error: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # S7 AI analytics: the channel (omni-core inbox) of a channel run, the customer's question
    # (first 500 characters, kept only when it went unanswered and cleared after
    # OMNI_AI_QUESTION_RETENTION_DAYS), why it handed over (``app.runtime.engine.REASON_CODES``)
    # and whether the question went unanswered (``no_kb_hit`` / ``model_unsure``).
    inbox_id: Mapped[int | None] = mapped_column(BigInteger)
    question: Mapped[str | None] = mapped_column(Text)
    reason_code: Mapped[str | None] = mapped_column(String(40))
    unanswered: Mapped[str | None] = mapped_column(String(20))
    # A Trigger Agent run (S7): the flow's run id (unique per workspace, so a retried request
    # gets the stored answer instead of a second run) and the answer the flow received.
    flow_run_id: Mapped[str | None] = mapped_column(String(100))
    flow_answer: Mapped[dict[str, Any] | None] = mapped_column(Json)


class MonthCost(Base):
    """What a workspace's runs cost in one month (UTC): written with the runs themselves
    (``app.runtime.costs``), read before every AI message of a workspace with a monthly cap."""

    __tablename__ = "month_costs"
    __table_args__ = {"schema": SCHEMA}

    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    month: Mapped[date] = mapped_column(Date, primary_key=True)  # its first day
    cost_microcents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    # The last notice about the monthly limit: 0, 80 or 100 (``app.cost_alerts``).
    told_percent: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )


class AiRunStep(Base):
    __tablename__ = "ai_run_steps"
    __table_args__ = (
        Index("ix_ai_run_steps_run", "run_id"),
        Index("ix_ai_run_steps_evidence", "run_id", postgresql_where=text("evidence IS NOT NULL")),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.ai_runs.id", ondelete="CASCADE"), nullable=False
    )
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    tool_name: Mapped[str | None] = mapped_column(String(200))
    arguments: Mapped[dict[str, Any] | None] = mapped_column(Json)
    result_excerpt: Mapped[str | None] = mapped_column(Text)
    # What a tool or the Knowledge Base returned, longer than the excerpt: kept only for
    # simulations and while AI Agent scoring is on, for the judge.
    evidence: Mapped[str | None] = mapped_column(Text)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class Agent(Base):
    __tablename__ = "agents"
    __table_args__ = (Index("ix_agents_account_name", "account_id", "name"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(
        String(1000), nullable=False, default="", server_default=""
    )
    soul: Mapped[str] = mapped_column(Text, nullable=False)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    is_attachment_aware: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Versioned AI Agents (wayfinder #25, 2026-12-19, ``app.agent_versions``). This row and its
    # links are always the PUBLISHED configuration; the draft is a hidden row of its own with
    # ``draft_of_id`` set, never listed nor reachable by id. ``config_revision`` counts every
    # configuration write (the optimistic lock of the draft).
    draft_of_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), index=True
    )
    published_version_id: Mapped[int | None] = mapped_column(BigInteger)
    config_revision: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    # The chat model of this version (None: the workspace's, ``app.runtime.provider.served``).
    chat_provider: Mapped[str | None] = mapped_column(String(40))
    chat_model: Mapped[str | None] = mapped_column(String(120))
    # The workspace's provider or address changed: until the draft passes, this published row
    # is served from its own address and key (``app.runtime.provider.served``).
    keeps_connection: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    chat_base_url: Mapped[str | None] = mapped_column(String(500))
    chat_api_key_enc: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentVersion(Base):
    """One version of an AI Agent (wayfinder #25): the draft (at most one per agent) or a
    published version with its frozen ``snapshot``, the eval run that let it out and, for
    quality failures, who acknowledged them and when."""

    __tablename__ = "agent_versions"
    __table_args__ = (
        Index("ux_agent_versions_agent_number", "agent_id", "number", unique=True),
        Index(
            "ux_agent_versions_one_draft",
            "agent_id",
            unique=True,
            postgresql_where=text("status = 'draft'"),
            sqlite_where=text("status = 'draft'"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)  # draft | published
    base_version_id: Mapped[int | None] = mapped_column(BigInteger)
    snapshot: Mapped[dict[str, Any] | None] = mapped_column(Json)
    config_hash: Mapped[str | None] = mapped_column(String(64))
    # No foreign key: ``eval_runs.version_id`` points back here (a cycle).
    eval_run_id: Mapped[int | None] = mapped_column(BigInteger)
    # passed | quality_acknowledged | migrated (existing agents became v1) | created (v1 of a
    # new agent, still off: enabling it is gated)
    result: Mapped[str | None] = mapped_column(String(30))
    failed_cases: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    acknowledged_by: Mapped[int | None] = mapped_column(BigInteger)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    published_by: Mapped[int | None] = mapped_column(BigInteger)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The last rollback that made this version current again.
    restored_by: Mapped[int | None] = mapped_column(BigInteger)
    restored_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentNotice(Base):
    """What the Admin is told when a draft was not published after its eval run (wayfinder
    #25): a critical failure, a run that did not finish, or quality failures to acknowledge."""

    __tablename__ = "agent_notices"
    __table_args__ = (
        Index("ix_agent_notices_account_created", "account_id", "created_at"),
        Index("ix_agent_notices_version", "version_id"),
        Index("ix_agent_notices_agent", "agent_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    version_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.agent_versions.id", ondelete="SET NULL")
    )
    eval_run_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.eval_runs.id", ondelete="SET NULL")
    )
    reason_code: Mapped[str] = mapped_column(String(40), nullable=False)
    failed_cases: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class Skill(Base):
    __tablename__ = "skills"
    __table_args__ = (Index("ix_skills_account_name", "account_id", "name"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(String(1000), nullable=False, default="")
    instructions: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentSkill(Base):
    __tablename__ = "agent_skills"
    __table_args__ = (Index("ix_agent_skills_skill", "skill_id"), {"schema": SCHEMA})

    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), primary_key=True
    )
    skill_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.skills.id", ondelete="CASCADE"), primary_key=True
    )
    frozen: Mapped[dict[str, Any] | None] = mapped_column(Json)  # ``app.frozen``


class AgentTeam(Base):
    """A sub-agent edge. Cycles are refused by the service (app.agents_service)."""

    __tablename__ = "agent_team"
    __table_args__ = (
        CheckConstraint("parent_agent_id <> child_agent_id", name="ck_agent_team_no_self"),
        Index("ix_agent_team_child", "child_agent_id"),
        {"schema": SCHEMA},
    )

    parent_agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), primary_key=True
    )
    child_agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), primary_key=True
    )


class KbSource(Base):
    """A Knowledge Base source: a file, a Shopify store or a Magento store (design §4)."""

    __tablename__ = "kb_sources"
    __table_args__ = (Index("ix_kb_sources_account_name", "account_id", "name"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)  # file | shopify | magento
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(
        String(1000), nullable=False, default="", server_default=""
    )
    structured: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    column_config: Mapped[dict[str, Any] | None] = mapped_column(Json)
    columns: Mapped[list[str] | None] = mapped_column(Json)
    top_k: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")
    options: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False, default=dict)
    credentials_enc: Mapped[str | None] = mapped_column(Text)
    file_name: Mapped[str | None] = mapped_column(String(255))
    file_size: Mapped[int | None] = mapped_column(Integer)
    sync_status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    sync_error: Mapped[str | None] = mapped_column(Text)
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sync_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    periodic_sync: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    agent_desktop: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    item_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class KbRow(Base):
    """One row of a structured source. ``search_tsv`` (PostgreSQL only) is a generated column
    over ``search_text`` created by the migration; ``embedding`` is filled when embeddings
    are configured."""

    __tablename__ = "kb_rows"
    __table_args__ = (Index("ix_kb_rows_source", "kb_source_id"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    kb_source_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.kb_sources.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    row_key: Mapped[str] = mapped_column(String(255), nullable=False)
    cols: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False)
    search_text: Mapped[str] = mapped_column(Text, nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(Embedding)


class KbItemFacts(Base):
    """What the workspace's model said about one product (``app.kb.enrich``). Kept by the hash
    of the product's name and brand, so a sync that deletes and reloads the rows
    asks the model again only for a product that is new or changed."""

    __tablename__ = "kb_item_facts"
    __table_args__ = (
        Index("ux_kb_item_facts_source_hash", "kb_source_id", "item_hash", unique=True),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    kb_source_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.kb_sources.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    item_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    facts: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False)
    model: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class KbChunk(Base):
    __tablename__ = "kb_chunks"
    __table_args__ = (Index("ix_kb_chunks_source", "kb_source_id"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    kb_source_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.kb_sources.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    search_text: Mapped[str] = mapped_column(Text, nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(Embedding)


class AgentSource(Base):
    __tablename__ = "agent_sources"
    __table_args__ = (Index("ix_agent_sources_source", "kb_source_id"), {"schema": SCHEMA})

    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), primary_key=True
    )
    kb_source_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.kb_sources.id", ondelete="CASCADE"), primary_key=True
    )
    frozen: Mapped[dict[str, Any] | None] = mapped_column(Json)  # ``app.frozen``


class McpConnection(Base):
    """An installed MCP server (design §13). ``headers_enc`` is the ordered list of headers,
    ``{"name", "value_enc"}`` with each value in its own AES-GCM envelope: an edit keeps a saved
    value by copying its envelope, so only the MCP client ever decrypts one."""

    __tablename__ = "mcp_connections"
    __table_args__ = (
        Index("ux_mcp_connections_account_name", "account_id", "name", unique=True),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(
        String(1000), nullable=False, default="", server_default=""
    )
    transport: Mapped[str] = mapped_column(String(20), nullable=False)  # streamable_http|sse|stdio
    url: Mapped[str | None] = mapped_column(String(2083))
    command: Mapped[str | None] = mapped_column(Text)  # stdio only
    headers_enc: Mapped[list[dict[str, str]]] = mapped_column(Json, nullable=False, default=list)
    # requires_sync | syncing | synced | failed
    sync_status: Mapped[str] = mapped_column(String(20), nullable=False, default="requires_sync")
    sync_error: Mapped[str | None] = mapped_column(Text)
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sync_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    auto_sync: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    next_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class McpTool(Base):
    """A tool a server listed at its last sync; ``available`` is false once it disappears."""

    __tablename__ = "mcp_tools"
    __table_args__ = (
        Index("ux_mcp_tools_connection_name", "connection_id", "name", unique=True),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    connection_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.mcp_connections.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    input_schema: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False, default=dict)
    # The server's own ``readOnlyHint``: decides only whether approval starts On.
    read_only: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    available: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )


class CustomTool(Base):
    """A Python function written by an admin that agents call as a tool (S5, design §8).

    ``parameters`` is the entry function's signature as detected from the source
    (``name``, ``type``, ``required``, ``default``) plus the admin's ``description`` of each.
    ``secrets_enc`` is ``[{"name", "value_enc"}]``, each value in its own AES-GCM envelope:
    only the run decrypts one. ``network_allow_list`` is stored; a tool with hosts in it does
    not run until the egress proxy exists (the sandbox has no network)."""

    __tablename__ = "custom_tools"
    __table_args__ = (
        Index("ux_custom_tools_account_name", "account_id", "name", unique=True),
        CheckConstraint("language IN ('python', 'javascript')", name="ck_custom_tools_language"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    description: Mapped[str] = mapped_column(
        String(1000), nullable=False, default="", server_default=""
    )
    language: Mapped[str] = mapped_column(String(20), nullable=False, default="python")
    source_code: Mapped[str] = mapped_column(Text, nullable=False)
    entry_function: Mapped[str] = mapped_column(String(255), nullable=False)
    parameters: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    secrets_enc: Mapped[list[dict[str, str]]] = mapped_column(Json, nullable=False, default=list)
    env_prefix: Mapped[str] = mapped_column(String(64), nullable=False, default="OMNI")
    network_allow_list: Mapped[list[str]] = mapped_column(Json, nullable=False, default=list)
    created_by: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgentTool(Base):
    """A tool an AI Agent may call: an MCP tool, a built-in, a custom tool or a Function, with
    its HITL and Terminal flags (HITL implies Terminal)."""

    __tablename__ = "agent_tools"
    __table_args__ = (
        CheckConstraint(
            "(tool_kind = 'mcp' AND mcp_tool_id IS NOT NULL AND builtin_key IS NULL"
            " AND custom_tool_id IS NULL AND function_id IS NULL)"
            " OR (tool_kind = 'builtin' AND builtin_key IS NOT NULL AND mcp_tool_id IS NULL"
            " AND custom_tool_id IS NULL AND function_id IS NULL)"
            " OR (tool_kind = 'custom' AND custom_tool_id IS NOT NULL AND mcp_tool_id IS NULL"
            " AND builtin_key IS NULL AND function_id IS NULL)"
            " OR (tool_kind = 'function' AND function_id IS NOT NULL AND mcp_tool_id IS NULL"
            " AND builtin_key IS NULL AND custom_tool_id IS NULL)",
            name="ck_agent_tools_kind",
        ),
        CheckConstraint("terminal OR NOT hitl", name="ck_agent_tools_hitl_terminal"),
        Index(
            "ux_agent_tools_mcp",
            "agent_id",
            "mcp_tool_id",
            unique=True,
            postgresql_where=text("mcp_tool_id IS NOT NULL"),
            sqlite_where=text("mcp_tool_id IS NOT NULL"),
        ),
        Index(
            "ux_agent_tools_builtin",
            "agent_id",
            "builtin_key",
            unique=True,
            postgresql_where=text("builtin_key IS NOT NULL"),
            sqlite_where=text("builtin_key IS NOT NULL"),
        ),
        Index(
            "ux_agent_tools_custom",
            "agent_id",
            "custom_tool_id",
            unique=True,
            postgresql_where=text("custom_tool_id IS NOT NULL"),
            sqlite_where=text("custom_tool_id IS NOT NULL"),
        ),
        Index(
            "ux_agent_tools_function",
            "agent_id",
            "function_id",
            unique=True,
            postgresql_where=text("function_id IS NOT NULL"),
            sqlite_where=text("function_id IS NOT NULL"),
        ),
        Index("ix_agent_tools_mcp_tool", "mcp_tool_id"),
        Index("ix_agent_tools_custom_tool", "custom_tool_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    tool_kind: Mapped[str] = mapped_column(String(20), nullable=False)
    mcp_tool_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.mcp_tools.id", ondelete="CASCADE")
    )
    builtin_key: Mapped[str | None] = mapped_column(String(40))
    # A Function of omni-flows (design 8.6): another service's row, so no foreign key.
    function_id: Mapped[int | None] = mapped_column(BigInteger)
    custom_tool_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.custom_tools.id", ondelete="CASCADE")
    )
    hitl: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    terminal: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # The MCP or custom tool as this version has it (``app.frozen``); never a secret.
    definition: Mapped[dict[str, Any] | None] = mapped_column(Json)
    # Parameter -> ``phone``, ``email`` or ``identifier``: filled with the customer's own, never by
    # the model (``app.runtime.customer``).
    customer_params: Mapped[dict[str, str] | None] = mapped_column(Json)


class Approval(Base):
    """A HITL tool call waiting for a reviewer. ``messages`` is the paused conversation (up
    to the call), so the run can resume after the decision."""

    __tablename__ = "approvals"
    __table_args__ = (
        Index(
            "ux_approvals_pending_session",
            "session_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
            sqlite_where=text("status = 'pending'"),
        ),
        Index("ix_approvals_run", "run_id"),
        Index("ix_approvals_outcome", "decided_at", postgresql_where=text("outcome IS NOT NULL")),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    session_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.sessions.id", ondelete="CASCADE"), nullable=False
    )
    run_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.ai_runs.id", ondelete="SET NULL")
    )
    agent_id: Mapped[int | None] = mapped_column(BigInteger)
    tool_name: Mapped[str] = mapped_column(String(200), nullable=False)
    # The tool itself, so a decision runs it even after a rename changed ``tool_name``.
    mcp_tool_id: Mapped[int | None] = mapped_column(BigInteger)
    builtin_key: Mapped[str | None] = mapped_column(String(40))
    custom_tool_id: Mapped[int | None] = mapped_column(BigInteger)
    function_id: Mapped[int | None] = mapped_column(BigInteger)
    call_id: Mapped[str] = mapped_column(String(200), nullable=False)
    arguments: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False, default=dict)
    messages: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    # What the decided turn ended with (the ``done`` event), to answer a repeated decision.
    outcome: Mapped[dict[str, Any] | None] = mapped_column(Json)
    # Held in a Trigger Agent run: ``flow_run_id`` (where its answer is kept) and ``schema``.
    flow: Mapped[dict[str, Any] | None] = mapped_column(Json)
    decided_by: Mapped[int | None] = mapped_column(BigInteger)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class ChannelAgent(Base):
    """The AI Agent connected to a channel (an omni-core inbox) with its routing percentage
    (S6). Only the inbox id is stored: the channel itself lives in omni-core."""

    __tablename__ = "channel_agents"
    __table_args__ = (
        Index("ux_channel_agents_account_inbox", "account_id", "inbox_id", unique=True),
        Index("ix_channel_agents_agent", "agent_id"),
        CheckConstraint(
            "routing_percentage BETWEEN 1 AND 100", name="ck_channel_agents_routing_percentage"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    inbox_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    routing_percentage: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AiTask(Base):
    """An async job the UI follows (``kb_sync``, ``mcp_sync``)."""

    __tablename__ = "tasks"
    __table_args__ = (
        Index("ix_tasks_account_created", "account_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    target_id: Mapped[int | None] = mapped_column(BigInteger)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="queued")
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class ConversationExtraction(Base):
    """The nightly Sales extraction's mark per conversation (S7): ``stamp`` is the
    conversation's last activity when it was read, so an unchanged conversation is never sent
    to the model twice."""

    __tablename__ = "conversation_extractions"
    __table_args__ = (
        Index(
            "ux_conversation_extractions_account_conversation",
            "account_id",
            "conversation_id",
            unique=True,
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    conversation_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    stamp: Mapped[str] = mapped_column(String(40), nullable=False)
    # written (a failed extraction is never marked: it is tried again on the next night)
    outcome: Mapped[str] = mapped_column(String(20), nullable=False)
    run_id: Mapped[int | None] = mapped_column(BigInteger)
    extracted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class EvalCase(Base):
    """A stored test case of an AI Agent (S7, owner ideas 7 + 8): the customer's turns and
    what must happen. ``fake_script`` / ``stub_results`` replay it with the fake provider."""

    __tablename__ = "eval_cases"
    __table_args__ = (
        Index("ux_eval_cases_agent_name", "agent_id", "name", unique=True),
        Index("ix_eval_cases_account", "account_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    language: Mapped[str] = mapped_column(String(20), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="scenario")
    # S7 review (wayfinder #25): a failed ``critical`` case blocks enabling the AI Agent; a
    # failed ``quality`` case only needs an acknowledgement.
    severity: Mapped[str] = mapped_column(
        String(20), nullable=False, default="quality", server_default="quality"
    )
    turns: Mapped[list[str]] = mapped_column(Json, nullable=False, default=list)
    expect: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False, default=dict)
    fake_script: Mapped[list[dict[str, Any]] | None] = mapped_column(Json)
    stub_results: Mapped[dict[str, Any] | None] = mapped_column(Json)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class EvalRun(Base):
    """One run of an AI Agent's eval cases (S7): ``fake`` replays the scripts, ``workspace``
    uses the workspace's provider (live tools only when ``live_tools``)."""

    __tablename__ = "eval_runs"
    __table_args__ = (
        Index("ix_eval_runs_agent_created", "agent_id", "created_at"),
        Index("ix_eval_runs_version", "version_id"),
        Index("ix_eval_runs_subject_agent", "subject_agent_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    mode: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="queued")
    case_ids: Mapped[list[int]] = mapped_column(Json, nullable=False, default=list)
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    passed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    results: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    cost_microcents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    error: Mapped[str | None] = mapped_column(Text)
    # The AI Agent's configuration the run tested (``app.evals.gate.config_hash``); None when it
    # changed while the run went on, so the run proves nothing for enabling.
    config_hash: Mapped[str | None] = mapped_column(String(64))
    # Versioned AI Agents: the row whose configuration ran (a draft; None = ``agent_id``) and
    # the draft version it tested (its result decides whether that draft is published).
    subject_agent_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="SET NULL")
    )
    version_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.agent_versions.id", ondelete="SET NULL")
    )
    # Set on the runs of a draft only: the agent's ``config_revision`` when queued. An edit
    # after that (even one that was undone) makes the run prove nothing.
    config_revision: Mapped[int | None] = mapped_column(Integer)
    # True only for a run an Admin started by hand: a run the gate queued answers MCP and
    # custom tool calls from the case's stubs, never from the real server.
    live_tools: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # The eval set as queued (``app.evals.gate.cases_hash``).
    cases_hash: Mapped[str | None] = mapped_column(String(64))
    # When the worker took it: "running" past the task's hard limit means it was lost.
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class OwnerCostLimit(Base):
    """The installation owner's upper bound on a workspace's monthly AI cost (omni-core sets it)."""

    __tablename__ = "owner_cost_limits"
    __table_args__ = {"schema": SCHEMA}

    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    monthly_cost_cap_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class TranscriptionSettings(Base):
    """A workspace's voice-note transcription engine (Phase 7 voice add-on, wayfinder #27).

    ``engine`` is ``local`` (faster-whisper on this server, the default) or ``openai`` (the
    workspace's own key, AES-GCM like the LLM keys). The local model itself is a server setting
    (``OMNI_AI_WHISPER_MODEL``), shared by every workspace. ``monthly_cloud_minutes_cap`` 0 means
    no cap, as for the LLM monthly cost cap."""

    __tablename__ = "transcription_settings"
    __table_args__ = {"schema": SCHEMA}

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, unique=True, nullable=False)
    engine: Mapped[str] = mapped_column(String(20), nullable=False, default="cohere_nano")
    cloud_model: Mapped[str] = mapped_column(
        String(80), nullable=False, default="gpt-4o-transcribe"
    )
    cloud_base_url: Mapped[str | None] = mapped_column(String(500))
    cloud_api_key_enc: Mapped[str | None] = mapped_column(Text)
    max_note_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=300)
    monthly_cloud_minutes_cap: Mapped[int] = mapped_column(Integer, nullable=False, default=300)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class VoiceTranscription(Base):
    """One voice note, claimed by one job before anything is downloaded (the unique
    constraint keeps a duplicate from transcribing it again): which engine ran (and why, when
    the choice fell back), the outcome and the audio seconds. The cloud seconds of the month are
    the workspace's cloud-minutes usage. ``result_enc`` holds the encrypted report only until
    omni-core has it."""

    __tablename__ = "voice_transcriptions"
    __table_args__ = (
        UniqueConstraint("account_id", "message_id", name="uq_voice_transcriptions_message"),
        Index("ix_voice_transcriptions_account_created", "account_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    message_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    engine: Mapped[str | None] = mapped_column(String(20))  # local | openai | None (none ran)
    fallback: Mapped[str | None] = mapped_column(String(40))  # mask_card_numbers | cloud_cap …
    outcome: Mapped[str] = mapped_column(String(20), nullable=False)  # pending | done | failed
    reason: Mapped[str | None] = mapped_column(String(40))
    task_id: Mapped[str | None] = mapped_column(String(64))
    result_enc: Mapped[str | None] = mapped_column(Text)
    seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AgentActivation(Base):
    """Audit of an AI Agent being enabled (S7 review, wayfinder #25): who, when, which eval run
    of which configuration, and whether quality failures were acknowledged. Turning it off,
    a rollback and a discarded draft leave a row too."""

    __tablename__ = "agent_activations"
    __table_args__ = (
        Index("ix_agent_activations_agent_created", "agent_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    eval_run_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.eval_runs.id", ondelete="SET NULL")
    )
    config_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    version_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.agent_versions.id", ondelete="SET NULL")
    )
    # passed | quality_acknowledged (turned on), rollback | off | discarded
    result: Mapped[str] = mapped_column(String(30), nullable=False)
    failed_cases: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AssistSuggestion(Base):
    """One Agent Assist suggestion (Phase 7 add-on, wayfinder #26): a reply drafted for a human
    agent, never sent by omni-ai. Cached per conversation, mode and latest customer message;
    ``pending`` while it is being written (the claim), then ``ready``, ``no_source`` (a factual
    reply with no Knowledge Base source: no suggestion) or ``failed``."""

    __tablename__ = "assist_suggestions"
    __table_args__ = (
        Index(
            "ux_assist_suggestions_key",
            "account_id",
            "conversation_id",
            "mode",
            "last_customer_message_id",
            unique=True,
        ),
        Index("ix_assist_suggestions_account_created", "account_id", "created_at"),
        Index("ix_assist_suggestions_vault", "id", postgresql_where=text("vault IS NOT NULL")),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    conversation_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    mode: Mapped[str] = mapped_column(String(20), nullable=False)  # first_reply | on_demand
    last_customer_message_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    requested_by: Mapped[int | None] = mapped_column(BigInteger)
    run_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.ai_runs.id", ondelete="SET NULL")
    )
    text: Mapped[str | None] = mapped_column(Text)  # with placeholders when masking is on
    # The draft's own placeholders -> values, sealed (``app.privacy.masking.seal``).
    vault: Mapped[str | None] = mapped_column(Text)
    sources: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    grounded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # How much of the draft its sources cover: full | partial | none (owner decision #26).
    coverage: Mapped[str | None] = mapped_column(String(10))
    language: Mapped[str | None] = mapped_column(String(20))
    reason: Mapped[str | None] = mapped_column(String(40))
    cost_microcents: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    # Paid attempts that gave no draft (two at most per customer message).
    failed_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AssistAuto(Base):
    """An agent's automatic suggestions for one conversation (owner decision 2026-12-23):
    a row is On, no row is Off (the default)."""

    __tablename__ = "assist_auto"
    __table_args__ = {"schema": SCHEMA}

    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AssistEvent(Base):
    """What an agent did with an Agent Assist suggestion: ``shown``, ``inserted``, ``sent``
    (with the word-level edit distance between the suggestion and the sent text, never the
    text itself) or ``feedback`` (``up`` / ``down``)."""

    __tablename__ = "assist_events"
    __table_args__ = (
        Index("ix_assist_events_suggestion", "suggestion_id"),
        Index("ix_assist_events_account_created", "account_id", "created_at"),
        # shown / inserted / feedback once per agent (a second tab adds nothing; feedback is
        # updated in place); every send is its own row.
        Index(
            "ux_assist_events_once",
            "suggestion_id",
            "user_id",
            "kind",
            unique=True,
            postgresql_where=text("kind <> 'sent'"),
            sqlite_where=text("kind <> 'sent'"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    suggestion_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.assist_suggestions.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    feedback: Mapped[str | None] = mapped_column(String(10))
    edit_distance: Mapped[int | None] = mapped_column(Integer)
    suggestion_words: Mapped[int | None] = mapped_column(Integer)
    sent_words: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AssistWebSearch(Base):
    """One employee-triggered web search after a Knowledge Base gap (Q2). Cached per
    conversation, customer message and cleaned query so two tabs never pay twice."""

    __tablename__ = "assist_web_searches"
    __table_args__ = (
        Index(
            "ux_assist_web_searches_key",
            "account_id",
            "conversation_id",
            "last_customer_message_id",
            "query_hash",
            unique=True,
        ),
        Index("ix_assist_web_searches_account_created", "account_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    conversation_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    last_customer_message_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    query_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    requested_by: Mapped[int | None] = mapped_column(BigInteger)
    run_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.ai_runs.id", ondelete="SET NULL")
    )
    query_text: Mapped[str] = mapped_column(Text, nullable=False)
    answer: Mapped[str | None] = mapped_column(Text)
    sources: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    contains_price: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    reason: Mapped[str | None] = mapped_column(String(40))
    cost_microcents: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    failed_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class ConversationSentiment(Base):
    """One customer-sentiment classification per conversation and newest customer message (Q3).
    Prevents duplicate paid calls on retries or overlapping triggers."""

    __tablename__ = "conversation_sentiments"
    __table_args__ = (
        Index(
            "ux_conversation_sentiments_key",
            "account_id",
            "conversation_id",
            "last_customer_message_id",
            unique=True,
        ),
        Index("ix_conversation_sentiments_account_created", "account_id", "created_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    conversation_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    last_customer_message_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    sentiment: Mapped[str | None] = mapped_column(String(20))
    evidence_message_ids: Mapped[list[int]] = mapped_column(Json, nullable=False, default=list)
    run_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.ai_runs.id", ondelete="SET NULL")
    )
    reason: Mapped[str | None] = mapped_column(String(40))
    cost_microcents: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    failed_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class ConversationEvaluation(Base):
    """One nightly AI quality evaluation per resolved conversation, agent, and rubric version (Q4).

    Supervisors see evaluations first (`pending_review`), can override any criterion and confirm
    or dismiss critical flags, and release them (`released`) before the evaluated employee sees
    their own evaluation or disputes it.
    """

    __tablename__ = "conversation_evaluations"
    __table_args__ = (
        Index(
            "ux_conversation_evaluations_key",
            "account_id",
            "conversation_id",
            "agent_user_id",
            "rubric_version",
            unique=True,
        ),
        Index(
            "ix_conversation_evaluations_account_agent_status",
            "account_id",
            "agent_user_id",
            "status",
        ),
        Index("ix_conversation_evaluations_account_created", "account_id", "created_at"),
        Index("ix_conversation_evaluations_rubric", "account_id", "rubric_version", "id"),
        Index("ix_conversation_evaluations_sample", "account_id", "rubric_version", "sample_day"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    conversation_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    display_id: Mapped[int | None] = mapped_column(BigInteger)
    agent_user_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    rubric_version: Mapped[str] = mapped_column(String(20), nullable=False, default="v1")
    model: Mapped[str | None] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="pending_review")
    ai_score: Mapped[float | None] = mapped_column(Float)
    effective_score: Mapped[float | None] = mapped_column(Float)
    ai_criteria: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    human_criteria: Mapped[list[dict[str, Any]] | None] = mapped_column(Json)
    critical_flags: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    went_well: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    to_improve: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    evidence_quotes: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False, default=dict)
    human_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    human_reviewed_by_user_id: Mapped[int | None] = mapped_column(BigInteger)
    blind_calibration_review: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    agreement_pct: Mapped[float | None] = mapped_column(Float)
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    released_by_user_id: Mapped[int | None] = mapped_column(BigInteger)
    dispute_status: Mapped[str | None] = mapped_column(String(20))
    dispute_comment: Mapped[str | None] = mapped_column(Text)
    disputed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    dispute_resolution_note: Mapped[str | None] = mapped_column(Text)
    dispute_resolved_by_user_id: Mapped[int | None] = mapped_column(BigInteger)
    run_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.ai_runs.id", ondelete="SET NULL")
    )
    cost_microcents: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
    # A conversation an AI Agent handled (``rubric_version`` ai-v1; ``agent_user_id`` is 0):
    # which AI Agent, how it ended (answered | no_answer | handed_over), the day it was
    # sampled from, and its critical flags (pending | confirmed).
    ai_agent_id: Mapped[int | None] = mapped_column(BigInteger)
    resolution: Mapped[str | None] = mapped_column(String(20))
    sample_day: Mapped[date | None] = mapped_column(Date)
    critical_state: Mapped[str | None] = mapped_column(String(10))


class AiQualitySettings(Base):
    """A workspace's AI Agent scoring (Off by default) and whether the eval gate also wants
    passing simulations."""

    __tablename__ = "ai_quality_settings"
    __table_args__ = {"schema": SCHEMA}

    account_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    scoring_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    sample_percent: Mapped[int] = mapped_column(
        Integer, nullable=False, default=5, server_default="5"
    )
    daily_max: Mapped[int] = mapped_column(Integer, nullable=False, default=50, server_default="50")
    simulation_gate: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )


class SimScenario(Base):
    """A customer an AI plays against an AI Agent, and what must happen."""

    __tablename__ = "sim_scenarios"
    __table_args__ = (
        Index("ux_sim_scenarios_agent_name", "agent_id", "name", unique=True),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    language: Mapped[str] = mapped_column(String(5), nullable=False)
    persona: Mapped[str] = mapped_column(Text, nullable=False, default="")
    goal: Mapped[str] = mapped_column(Text, nullable=False)
    facts: Mapped[str] = mapped_column(Text, nullable=False, default="")
    success_rules: Mapped[list[str]] = mapped_column(Json, nullable=False, default=list)
    max_turns: Mapped[int] = mapped_column(Integer, nullable=False, default=6)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class SimRun(Base):
    """One simulated conversation: queued | running | completed | failed | cancelled."""

    __tablename__ = "sim_runs"
    __table_args__ = (
        Index("ix_sim_runs_agent", "account_id", "agent_id", "id"),
        Index("ix_sim_runs_scenario", "scenario_id", "id"),
        Index("ix_sim_runs_open", "status", "id"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    agent_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.agents.id", ondelete="CASCADE"), nullable=False
    )
    scenario_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.sim_scenarios.id", ondelete="SET NULL")
    )
    scenario: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False)  # as it ran
    version: Mapped[str] = mapped_column(String(10), nullable=False)  # draft | published
    config_hash: Mapped[str | None] = mapped_column(String(64))  # set when the run starts
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="queued")
    transcript: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    results: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    passed: Mapped[bool | None] = mapped_column(Boolean)
    tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cost_microcents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    error: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
