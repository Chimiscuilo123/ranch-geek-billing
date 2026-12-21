"""hardware_readings table

Revision ID: d4e5f6a7b8c9
Revises: c3d4e5f6a7b8
Create Date: 2026-03-30 00:00:00.000000
"""
from alembic import op
import sqlalchemy as sa

revision = "d4e5f6a7b8c9"
down_revision = "c3d4e5f6a7b8"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "hardware_readings",
        sa.Column("id",             sa.Integer(),    primary_key=True, autoincrement=True),
        sa.Column("station_id",     sa.Integer(),    sa.ForeignKey("stations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("cpu_percent",    sa.Float(),      nullable=True),
        sa.Column("cpu_temp",       sa.Float(),      nullable=True),
        sa.Column("gpu_percent",    sa.Float(),      nullable=True),
        sa.Column("gpu_temp",       sa.Float(),      nullable=True),
        sa.Column("ram_percent",    sa.Float(),      nullable=True),
        sa.Column("mb_temp",        sa.Float(),      nullable=True),
        sa.Column("fan_rpm",        sa.Integer(),    nullable=True),
        sa.Column("lan_mbps",       sa.Float(),      nullable=True),
        sa.Column("uptime_seconds", sa.BigInteger(), nullable=True),
        sa.Column("recorded_at",    sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index("ix_hw_station_id",  "hardware_readings", ["station_id"])
    op.create_index("ix_hw_recorded_at", "hardware_readings", ["recorded_at"])


def downgrade():
    op.drop_index("ix_hw_recorded_at", "hardware_readings")
    op.drop_index("ix_hw_station_id",  "hardware_readings")
    op.drop_table("hardware_readings")
