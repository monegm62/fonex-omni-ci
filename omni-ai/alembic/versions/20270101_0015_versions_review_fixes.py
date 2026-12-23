"""Fixes of the agent versions review (phase 7 versions).

Revision ID: 20270101_0015
Revises: 20261231_0014
Create Date: 2027-01-01
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20270101_0015"
down_revision = "20261231_0014"
branch_labels = None
depends_on = None

S = "omni_ai"
JSONB = postgresql.JSONB(astext_type=sa.Text())


# The frozen copies of what agents already link (``app.frozen.FIELDS``): what serves today.
SKILL = "jsonb_build_object('name', s.name, 'instructions', s.instructions)"
SOURCE = (
    "jsonb_build_object('name', k.name, 'description', k.description, "
    "'top_k', k.top_k, 'column_config', k.column_config)"
)
MCP = (
    "jsonb_build_object('name', t.name, 'description', t.description, "
    "'input_schema', t.input_schema)"
)
CUSTOM = (
    "jsonb_build_object('name', t.name, 'description', t.description, "
    "'language', t.language, 'source_code', t.source_code, "
    "'entry_function', t.entry_function, 'parameters', t.parameters, "
    "'env_prefix', t.env_prefix, 'network_allow_list', t.network_allow_list)"
)
BACKFILL_LINKS = (
    f"UPDATE {S}.agent_skills l SET frozen = {SKILL} FROM {S}.skills s WHERE s.id = l.skill_id",
    f"UPDATE {S}.agent_sources l SET frozen = {SOURCE} "
    f"FROM {S}.kb_sources k WHERE k.id = l.kb_source_id",
    f"UPDATE {S}.agent_tools l SET definition = {MCP} "
    f"FROM {S}.mcp_tools t WHERE t.id = l.mcp_tool_id",
    f"UPDATE {S}.agent_tools l SET definition = {CUSTOM} "
    f"FROM {S}.custom_tools t WHERE t.id = l.custom_tool_id",
)
# Versions published before get the same shape as ``app.agent_versions.snapshot``, so a
# rollback restores it. Retrieval settings they recorded stay; skill text and tool
# definitions were not recorded, so they take today's.
BACKFILL_SNAPSHOTS = f"""
UPDATE {S}.agent_versions v SET snapshot = v.snapshot || jsonb_build_object(
    'skills', COALESCE((SELECT jsonb_agg(
            jsonb_build_object('id', s.id) || {SKILL} ORDER BY s.id)
        FROM {S}.skills s
        WHERE s.account_id = v.account_id AND v.snapshot->'skill_ids' @> to_jsonb(s.id)),
        '[]'::jsonb),
    'retrieval', COALESCE((SELECT jsonb_agg(
            r.entry || jsonb_build_object('name', k.name, 'description', k.description)
            ORDER BY k.id)
        FROM jsonb_array_elements(v.snapshot->'retrieval') AS r(entry)
        JOIN {S}.kb_sources k ON k.id = (r.entry->>'source_id')::bigint),
        '[]'::jsonb),
    'definitions', COALESCE((SELECT jsonb_agg(d.entry ORDER BY d.kind_order, d.id)
        FROM (
            SELECT 1 AS kind_order, t.id,
                jsonb_build_object('kind', 'mcp_tool', 'id', t.id) || {MCP} AS entry
            FROM {S}.mcp_tools t
            WHERE t.account_id = v.account_id AND v.snapshot->'tools'
                @> jsonb_build_array(jsonb_build_object('mcp_tool_id', t.id))
            UNION ALL
            SELECT 2, t.id,
                jsonb_build_object('kind', 'custom_tool', 'id', t.id) || {CUSTOM}
            FROM {S}.custom_tools t
            WHERE t.account_id = v.account_id AND v.snapshot->'tools'
                @> jsonb_build_array(jsonb_build_object('custom_tool_id', t.id))
        ) d),
        '[]'::jsonb)
)
WHERE v.snapshot IS NOT NULL
"""
# A workspace with its own provider address: versions keep a fingerprint of it.
BACKFILL_ENDPOINTS = f"""
UPDATE {S}.agent_versions v SET snapshot = jsonb_set(
    v.snapshot, '{{model,endpoint}}',
    to_jsonb(substr(encode(sha256(convert_to(m.chat_base_url, 'UTF8')), 'hex'), 1, 16)))
FROM {S}.llm_settings m
WHERE m.account_id = v.account_id AND m.chat_base_url <> ''
    AND v.snapshot->'model'->>'provider' = m.chat_provider
"""
INDEXES = (
    ("ix_eval_runs_version", "eval_runs", "version_id"),
    ("ix_eval_runs_subject_agent", "eval_runs", "subject_agent_id"),
    ("ix_agent_notices_version", "agent_notices", "version_id"),
    ("ix_agent_notices_agent", "agent_notices", "agent_id"),
)


def upgrade() -> None:
    op.add_column(
        "eval_runs",
        sa.Column("live_tools", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema=S,
    )
    op.add_column("eval_runs", sa.Column("started_at", sa.DateTime(timezone=True)), schema=S)

    op.add_column(
        "agents",
        sa.Column("keeps_connection", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema=S,
    )
    op.add_column("agents", sa.Column("chat_base_url", sa.String(500)), schema=S)
    op.add_column("agents", sa.Column("chat_api_key_enc", sa.Text()), schema=S)

    op.add_column("agent_skills", sa.Column("frozen", JSONB), schema=S)
    op.add_column("agent_sources", sa.Column("frozen", JSONB), schema=S)
    op.add_column("agent_tools", sa.Column("definition", JSONB), schema=S)

    op.add_column("eval_runs", sa.Column("cases_hash", sa.String(64)), schema=S)
    for statement in (*BACKFILL_LINKS, BACKFILL_SNAPSHOTS, BACKFILL_ENDPOINTS):
        op.execute(statement)
    for name, table, column in INDEXES:
        op.create_index(name, table, [column], schema=S)


def downgrade() -> None:
    for name, table, _column in INDEXES:
        op.drop_index(name, table, schema=S)
    op.drop_column("eval_runs", "cases_hash", schema=S)
    op.drop_column("agent_tools", "definition", schema=S)
    op.drop_column("agent_sources", "frozen", schema=S)
    op.drop_column("agent_skills", "frozen", schema=S)
    op.drop_column("agents", "chat_api_key_enc", schema=S)
    op.drop_column("agents", "chat_base_url", schema=S)
    op.drop_column("agents", "keeps_connection", schema=S)
    op.drop_column("eval_runs", "started_at", schema=S)
    op.drop_column("eval_runs", "live_tools", schema=S)
