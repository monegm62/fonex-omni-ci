"""omni_ai tables (Phase 7, slice S1: settings and the audit trail).

Every table but ``ai_run_steps`` (reached only through its run) carries ``account_id``;
every query filters on it. Index names match the Alembic migrations. JSON columns are JSONB on
PostgreSQL and plain JSON elsewhere so the unit tests can run on SQLite.
"""

from datetime import datetime
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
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
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class AiRun(Base):
    __tablename__ = "ai_runs"
    __table_args__ = (
        Index("ix_ai_runs_account_started", "account_id", "started_at"),
        Index("ix_ai_runs_session", "session_id"),
        Index("ux_ai_runs_account_flow_run", "account_id", "flow_run_id", unique=True),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    session_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.sessions.id", ondelete="SET NULL")
    )
    agent_id: Mapped[int | None] = mapped_column(BigInteger)
    trigger: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="running")
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cost_cents: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # display
    cost_microcents: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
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


class AiRunStep(Base):
    __tablename__ = "ai_run_steps"
    __table_args__ = (Index("ix_ai_run_steps_run", "run_id"), {"schema": SCHEMA})

    id: Mapped[int] = mapped_column(Id, primary_key=True, autoincrement=True)
    run_id: Mapped[int] = mapped_column(
        ForeignKey(f"{SCHEMA}.ai_runs.id", ondelete="CASCADE"), nullable=False
    )
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    tool_name: Mapped[str | None] = mapped_column(String(200))
    arguments: Mapped[dict[str, Any] | None] = mapped_column(Json)
    result_excerpt: Mapped[str | None] = mapped_column(Text)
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
    created_by: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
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
    """A tool an AI Agent may call: an MCP tool, a built-in or a custom tool, with its HITL
    and Terminal flags (HITL implies Terminal)."""

    __tablename__ = "agent_tools"
    __table_args__ = (
        CheckConstraint(
            "(tool_kind = 'mcp' AND mcp_tool_id IS NOT NULL AND builtin_key IS NULL"
            " AND custom_tool_id IS NULL)"
            " OR (tool_kind = 'builtin' AND builtin_key IS NOT NULL AND mcp_tool_id IS NULL"
            " AND custom_tool_id IS NULL)"
            " OR (tool_kind = 'custom' AND custom_tool_id IS NOT NULL AND mcp_tool_id IS NULL"
            " AND builtin_key IS NULL)",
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
    custom_tool_id: Mapped[int | None] = mapped_column(
        ForeignKey(f"{SCHEMA}.custom_tools.id", ondelete="CASCADE")
    )
    hitl: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    terminal: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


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
    call_id: Mapped[str] = mapped_column(String(200), nullable=False)
    arguments: Mapped[dict[str, Any]] = mapped_column(Json, nullable=False, default=dict)
    messages: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    # What the decided turn ended with (the ``done`` event), to answer a repeated decision.
    outcome: Mapped[dict[str, Any] | None] = mapped_column(Json)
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
    uses the workspace's provider and live tools."""

    __tablename__ = "eval_runs"
    __table_args__ = (
        Index("ix_eval_runs_agent_created", "agent_id", "created_at"),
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
    created_by: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentActivation(Base):
    """Audit of an AI Agent being enabled (S7 review, wayfinder #25): who, when, which eval run
    of which configuration, and whether quality failures were acknowledged."""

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
    result: Mapped[str] = mapped_column(String(30), nullable=False)  # passed | quality_acknowledged
    failed_cases: Mapped[list[dict[str, Any]]] = mapped_column(Json, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
