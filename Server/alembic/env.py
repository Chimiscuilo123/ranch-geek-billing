import sys
import os
from logging.config import fileConfig

from sqlalchemy import engine_from_config, pool
from alembic import context

# Make the project root importable
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from backend.models.database import Base  # noqa: E402
import backend.models.models  # noqa: E402, F401 — registers all ORM models

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def _get_url() -> str:
    """Return the synchronous DB URL for Alembic.

    Reads from the alembic.ini [alembic] section first; if not set there
    falls back to the app settings so migrations always target the same DB.
    """
    url = config.get_main_option("sqlalchemy.url")
    if url and url != "driver://user:pass@localhost/dbname":
        return url

    from config import get_settings
    settings = get_settings()

    # For local SQLite development
    from backend.models.database import USE_POSTGRES, _DB_PATH
    if not USE_POSTGRES:
        return f"sqlite:///{_DB_PATH}"

    return settings.DATABASE_URL_SYNC


def run_migrations_offline() -> None:
    url = _get_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=True,  # required for SQLite ALTER support
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = _get_url()

    connectable = engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            render_as_batch=True,  # required for SQLite ALTER support
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
