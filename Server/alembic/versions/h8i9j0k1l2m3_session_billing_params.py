"""add billing params to sessions

Revision ID: h8i9j0k1l2m3
Revises: g7h8i9j0k1l2
Create Date: 2026-04-24
"""
from alembic import op
import sqlalchemy as sa

revision = 'h8i9j0k1l2m3'
down_revision = 'g7h8i9j0k1l2'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('sessions', sa.Column('billing_mode',     sa.String(20), server_default='hourly', nullable=True))
    op.add_column('sessions', sa.Column('flat_rate_amount', sa.Float(),     server_default='0',     nullable=True))
    op.add_column('sessions', sa.Column('minimum_minutes',  sa.Integer(),   server_default='0',     nullable=True))
    op.add_column('sessions', sa.Column('round_to_minutes', sa.Integer(),   server_default='1',     nullable=True))
    op.add_column('sessions', sa.Column('minimum_charge',   sa.Float(),     server_default='0',     nullable=True))


def downgrade():
    op.drop_column('sessions', 'minimum_charge')
    op.drop_column('sessions', 'round_to_minutes')
    op.drop_column('sessions', 'minimum_minutes')
    op.drop_column('sessions', 'flat_rate_amount')
    op.drop_column('sessions', 'billing_mode')
