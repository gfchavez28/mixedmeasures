"""#2052 — the project stops keeping the name a transcript's file gave a speaker

Revision ID: d6b1e9f4a7c3
Revises: a4f7d2c8e1b6

Drops `speakers.original_label` and `segments.original_speaker_label`.

The import wrote both. The first kept the file's own label beside the ID the researcher typed
over it; the second kept, on every turn, the name the speaker had when the transcript came in,
which a later rename left behind. No screen showed either, and an exported project file carried
both: a project whose names had been replaced by IDs still held the names.

What goes with them, on every database this meets: a later withdrawal no longer knows a name
that was typed over, so a transcript imported afterwards under that name is not recognised as
the person who withdrew (#1472). Withdrawals already made keep their record.

A drop, not a blanking: nothing can write a column that is not there, so no import, merge or
restored backup brings a name back, and SQLite rewrites each row without it. MEASURED on 1.2
million turns: 3.0 s plaintext, 5.6 s encrypted.

🔴 A plain DROP COLUMN, never a batch: a batch rebuilds the table, and `segments` holds every
coded passage. Neither column is in an index, a CHECK or a foreign key. The way back adds them
empty; the names are in the copy taken before the update, which this does not touch.
"""
from alembic import op
import sqlalchemy as sa


revision = 'd6b1e9f4a7c3'
down_revision = 'a4f7d2c8e1b6'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_column('segments', 'original_speaker_label')
    op.drop_column('speakers', 'original_label')


def downgrade() -> None:
    op.add_column('speakers', sa.Column('original_label', sa.String(length=255), nullable=True))
    op.add_column(
        'segments', sa.Column('original_speaker_label', sa.String(length=255), nullable=True))
