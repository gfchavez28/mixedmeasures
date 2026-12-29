"""#1629 (ROADMAP row 62, D403) — `coding_marks`: a coder's "I have finished coding this source"

Revision ID: c7e2a94d5f16
Revises: bdf1ffd93239

A new table and nothing else. No data moves: nobody has marked anything, and there is no way to
work out from existing codings who read what (a passage with no code is the same row whether it
was read or not), so nothing is backfilled.

One row per source and coder — a conversation, a document or an open-text question, exactly one —
with the codes the coder had when they said it (`code_ids`, a JSON list). The three partial unique
indexes make marking again an update rather than a second row.

It also fences the database: an app older than this revision refuses to open it, as the project
file's format version 9 refuses the file (#1476's pairing).

On the connection it is given, inside the chain's one transaction; imports nothing from `app.`.
"""
from alembic import op
import sqlalchemy as sa


revision = 'c7e2a94d5f16'
down_revision = 'bdf1ffd93239'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "coding_marks",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("project_id", sa.Integer(),
                  sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("conversation_id", sa.Integer(),
                  sa.ForeignKey("conversations.id", ondelete="CASCADE"), nullable=True),
        sa.Column("document_id", sa.Integer(),
                  sa.ForeignKey("documents.id", ondelete="CASCADE"), nullable=True),
        sa.Column("dataset_column_id", sa.Integer(),
                  sa.ForeignKey("dataset_columns.id", ondelete="CASCADE"), nullable=True),
        sa.Column("user_id", sa.Integer(),
                  sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("marked_at", sa.DateTime(), nullable=False),
        sa.Column("code_ids", sa.Text(), nullable=False),
        sa.CheckConstraint(
            '(conversation_id IS NOT NULL AND document_id IS NULL AND dataset_column_id IS NULL) OR '
            '(conversation_id IS NULL AND document_id IS NOT NULL AND dataset_column_id IS NULL) OR '
            '(conversation_id IS NULL AND document_id IS NULL AND dataset_column_id IS NOT NULL)',
            name="ck_coding_mark_exactly_one_source",
        ),
    )
    op.create_index("ix_coding_marks_project_id", "coding_marks", ["project_id"])
    op.create_index("ix_coding_mark_conversation_user_unique", "coding_marks",
                    ["conversation_id", "user_id"], unique=True,
                    sqlite_where=sa.text("conversation_id IS NOT NULL"))
    op.create_index("ix_coding_mark_document_user_unique", "coding_marks",
                    ["document_id", "user_id"], unique=True,
                    sqlite_where=sa.text("document_id IS NOT NULL"))
    op.create_index("ix_coding_mark_column_user_unique", "coding_marks",
                    ["dataset_column_id", "user_id"], unique=True,
                    sqlite_where=sa.text("dataset_column_id IS NOT NULL"))


def downgrade() -> None:
    op.drop_index("ix_coding_mark_column_user_unique", "coding_marks")
    op.drop_index("ix_coding_mark_document_user_unique", "coding_marks")
    op.drop_index("ix_coding_mark_conversation_user_unique", "coding_marks")
    op.drop_index("ix_coding_marks_project_id", "coding_marks")
    op.drop_table("coding_marks")
