"""ROADMAP row 62 (D405, D406, D409) — codes as participant variables: what the participant
table's code columns were built from, and whose coding they hold

Revision ID: a4f7d2c8e1b6
Revises: c7e2a94d5f16

Two columns on `datasets`, used by the participant table only:

- `managed_settings` — whose coding the code columns state (the team's, or one coder's) and
  which open-text questions count as a person's material. A JSON object.
- `managed_coder_ids` — whose CODINGS and whose "fully coded" marks the cells hold, beside
  `managed_rater_ids` (whose ratings). Blind mode asks it. A JSON list of `users.id`.

NULL on every existing table, and right there: no table holds a code column yet. No backfill.

Schema only, on the connection it is given, inside the chain's one transaction; imports
nothing from `app.`. 🔴 A plain ADD / DROP COLUMN both ways, never a batch: a batch DROP rebuilds
`datasets`, which loses its AUTOINCREMENT and its counter (#1639; caught rehearsing the way back).
"""
from alembic import op
import sqlalchemy as sa


revision = 'a4f7d2c8e1b6'
down_revision = 'c7e2a94d5f16'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('datasets', sa.Column('managed_settings', sa.Text(), nullable=True))
    op.add_column('datasets', sa.Column('managed_coder_ids', sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column('datasets', 'managed_coder_ids')
    op.drop_column('datasets', 'managed_settings')
