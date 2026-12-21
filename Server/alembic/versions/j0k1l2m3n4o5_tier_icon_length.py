"""expand tier_configs.icon column length to support img: references

Revision ID: j0k1l2m3n4o5
Revises: i9j0k1l2m3n4
Create Date: 2026-04-26
"""
from alembic import op
import sqlalchemy as sa

revision = 'j0k1l2m3n4o5'
down_revision = 'i9j0k1l2m3n4'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('tier_configs') as batch_op:
        batch_op.alter_column(
            'icon',
            existing_type=sa.String(10),
            type_=sa.String(200),
            existing_nullable=True,
        )


def downgrade():
    with op.batch_alter_table('tier_configs') as batch_op:
        batch_op.alter_column(
            'icon',
            existing_type=sa.String(200),
            type_=sa.String(10),
            existing_nullable=True,
        )
