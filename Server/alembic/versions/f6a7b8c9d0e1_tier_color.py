"""add color column to tier_configs

Revision ID: f6a7b8c9d0e1
Revises: e5f6a7b8c9d0
Create Date: 2026-04-05
"""
from alembic import op
import sqlalchemy as sa

revision = 'f6a7b8c9d0e1'
down_revision = 'e5f6a7b8c9d0'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('tier_configs', sa.Column('color', sa.String(20), server_default='', nullable=True))


def downgrade():
    op.drop_column('tier_configs', 'color')
