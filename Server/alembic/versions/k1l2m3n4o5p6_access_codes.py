"""create access_codes and access_code_designs tables

Revision ID: k1l2m3n4o5p6
Revises: j0k1l2m3n4o5
Create Date: 2026-04-28
"""
from alembic import op
import sqlalchemy as sa

revision = 'k1l2m3n4o5p6'
down_revision = 'j0k1l2m3n4o5'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'access_codes',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('code', sa.String(20), nullable=False),
        sa.Column('password', sa.String(20), nullable=True),
        sa.Column('prefix', sa.String(4), nullable=True),
        sa.Column('batch_id', sa.String(40), nullable=True),
        sa.Column('minutes', sa.Integer(), server_default='0'),
        sa.Column('value', sa.Float(), server_default='0'),
        sa.Column('redeemable_account', sa.Boolean(), server_default=sa.text('1')),
        sa.Column('expires_before_use_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('consume_in_one_session', sa.Boolean(), server_default=sa.text('0')),
        sa.Column('expires_after_use_minutes', sa.Integer(), nullable=True),
        sa.Column('status', sa.String(20), server_default='active'),
        sa.Column('redeemed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('redeemed_by_client_id', sa.Integer(), sa.ForeignKey('clients.id', ondelete='SET NULL'), nullable=True),
        sa.Column('redeemed_as', sa.String(10), nullable=True),
        sa.Column('remaining_minutes', sa.Integer(), nullable=True),
        sa.Column('notes', sa.String(255), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.UniqueConstraint('code', name='uq_access_codes_code'),
    )
    op.create_index('ix_access_codes_code', 'access_codes', ['code'])
    op.create_index('ix_access_codes_batch_id', 'access_codes', ['batch_id'])

    op.create_table(
        'access_code_designs',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('name', sa.String(100), nullable=False),
        sa.Column('layout_type', sa.String(20), server_default='visual'),
        sa.Column('width_mm', sa.Float(), server_default='80'),
        sa.Column('height_mm', sa.Float(), server_default='50'),
        sa.Column('margin_color', sa.String(7), server_default='#ffffff'),
        sa.Column('payload_json', sa.Text(), nullable=True),
        sa.Column('is_default', sa.Boolean(), server_default=sa.text('0')),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
    )


def downgrade():
    op.drop_table('access_code_designs')
    op.drop_index('ix_access_codes_batch_id', table_name='access_codes')
    op.drop_index('ix_access_codes_code', table_name='access_codes')
    op.drop_table('access_codes')
