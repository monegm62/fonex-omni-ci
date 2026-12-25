"""Alembic environment for omni_ai schema."""

import os
from alembic import context
from sqlalchemy import engine_from_config, pool, text

config = context.config
if db_url := os.getenv("DATABASE_URL"):
    config.set_main_option("sqlalchemy.url", db_url)


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url, target_metadata=None, literal_binds=True, version_table_schema="omni_ai"
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        # The version table lives in omni_ai: the schema must exist before the first run. Ask first:
        # CREATE SCHEMA IF NOT EXISTS needs database rights the service's own login does not have.
        if not connection.execute(text("SELECT to_regnamespace('omni_ai')")).scalar():
            connection.execute(text("CREATE SCHEMA omni_ai"))
        connection.commit()
        context.configure(
            connection=connection, target_metadata=None, version_table_schema="omni_ai"
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
