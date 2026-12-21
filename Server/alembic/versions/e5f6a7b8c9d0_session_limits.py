"""add minutes_limit and money_limit to sessions

Revision ID: e5f6a7b8c9d0
Revises: d4e5f6a7b8c9
Create Date: 2026-04-03 00:00:00.000000
"""
from alembic import op
import sqlalchemy as sa

revision = "e5f6a7b8c9d0"
down_revision = "d4e5f6a7b8c9"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("sessions", sa.Column("minutes_limit", sa.Integer(),   nullable=False, server_default="0"))
    op.add_column("sessions", sa.Column("money_limit",   sa.Float(),     nullable=False, server_default="0.0"))


def downgrade():
    op.drop_column("sessions", "money_limit")
    op.drop_column("sessions", "minutes_limit")
