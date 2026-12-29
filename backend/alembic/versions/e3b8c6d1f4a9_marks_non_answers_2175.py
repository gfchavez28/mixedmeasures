"""#2175 — `coding_marks.non_answers`: which words counted as no answer when a question was marked

Revision ID: e3b8c6d1f4a9
Revises: d6b1e9f4a7c3

A question's "fully coded" mark covers the answers that were there to read. Words on the project's
no-response list ("None", "N/A") are not shown as something to read, so shortening that list brings in
answers nobody has looked at, and the mark could not tell. It keeps the list it was made under.

NULL on every existing row, read as the standard list. No released version has the table: it came
with `c7e2a94d5f16`, in the same release as this.

Schema only, on the connection it is given, inside the chain's one transaction; imports nothing from
`app.`. A plain ADD / DROP COLUMN, never a batch.
"""
from alembic import op
import sqlalchemy as sa


revision = 'e3b8c6d1f4a9'
down_revision = 'd6b1e9f4a7c3'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('coding_marks', sa.Column('non_answers', sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column('coding_marks', 'non_answers')
