"""add points_per_amount column to tier_configs

Revision ID: i9j0k1l2m3n4
Revises: h8i9j0k1l2m3
Create Date: 2026-04-26
"""
from alembic import op
import sqlalchemy as sa

revision = 'i9j0k1l2m3n4'
down_revision = 'h8i9j0k1l2m3'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        'tier_configs',
        sa.Column('points_per_amount', sa.Float(), server_default='100.0', nullable=True)
    )


def downgrade():
    op.drop_column('tier_configs', 'points_per_amount')
