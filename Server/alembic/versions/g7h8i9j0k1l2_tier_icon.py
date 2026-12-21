"""add icon column to tier_configs

Revision ID: g7h8i9j0k1l2
Revises: f6a7b8c9d0e1
Create Date: 2026-04-05
"""
from alembic import op
import sqlalchemy as sa

revision = 'g7h8i9j0k1l2'
down_revision = 'f6a7b8c9d0e1'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('tier_configs', sa.Column('icon', sa.String(10), server_default='', nullable=True))


def downgrade():
    op.drop_column('tier_configs', 'icon')
