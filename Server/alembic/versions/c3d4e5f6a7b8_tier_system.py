"""tier system: TierConfig table, min_tier on Promotion/Reward

Revision ID: c3d4e5f6a7b8
Revises: b2c3d4e5f6a7
Create Date: 2026-03-29
"""
from alembic import op
import sqlalchemy as sa

revision = "c3d4e5f6a7b8"
down_revision = "b2c3d4e5f6a7"
branch_labels = None
depends_on = None


def upgrade():
    # ── tier_configs table ──
    op.create_table(
        "tier_configs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("tier", sa.String(20), nullable=False, unique=True),
        sa.Column("label", sa.String(50), default=""),
        sa.Column("min_points", sa.Integer(), default=0),
        sa.Column("discount_percent", sa.Float(), default=0.0),
        sa.Column("points_multiplier", sa.Float(), default=1.0),
        sa.Column("can_redeem_products", sa.Boolean(), default=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )

    # ── min_tier on promotions ──
    with op.batch_alter_table("promotions") as batch_op:
        batch_op.add_column(sa.Column("min_tier", sa.String(20), nullable=True))

    # ── min_tier on rewards ──
    with op.batch_alter_table("rewards") as batch_op:
        batch_op.add_column(sa.Column("min_tier", sa.String(20), nullable=True))


def downgrade():
    with op.batch_alter_table("rewards") as batch_op:
        batch_op.drop_column("min_tier")
    with op.batch_alter_table("promotions") as batch_op:
        batch_op.drop_column("min_tier")
    op.drop_table("tier_configs")
