"""CodingMark — one coder's statement that they have finished coding one source.

ROADMAP row 62 / #1629 (D403, D404). "Not applied" is only true of a code when someone
read all of the material FOR that code, and nothing else in the database can say so: a
passage with no code is the same row whether it was read and judged to need none, or
never opened. So the coder says it, per source.

🔴 **The mark stores the CODES it covers (`code_ids`), because a date cannot decide it.**
A merge inserts a colleague's code with the `created_at` it had in their copy, so a code
you never saw can look older than your mark. Every question about a mark is answered in
`services/coding_marks.py`; nothing else reads `code_ids`.

Exactly one source per row, the `ConsensusStaleTarget` shape. An open-text QUESTION is the
third source (its answers are what is read), never a dataset. An observation is not one: it
links to no participant, so nothing would read its mark.
"""
from sqlalchemy import CheckConstraint, Column, DateTime, ForeignKey, Index, Integer, Text, text

from ..database import Base


class CodingMark(Base):
    __tablename__ = "coding_marks"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    conversation_id = Column(Integer, ForeignKey("conversations.id", ondelete="CASCADE"), nullable=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="CASCADE"), nullable=True)
    #: An open-text question.
    dataset_column_id = Column(Integer, ForeignKey("dataset_columns.id", ondelete="CASCADE"), nullable=True)
    #: Whose statement it is. A mark with no coder says nothing, so it goes with one.
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    #: Written by the service at WHOLE seconds, never by a column default: a question's
    #: answers are covered by comparing their records' `created_at` with it, and those are
    #: whole seconds too (`services/coding_marks.py::answered_since_clause`).
    marked_at = Column(DateTime, nullable=False)
    #: A JSON list of `codes.id`, sorted — the active, non-universal codes at that moment.
    #: `codes` never reissues an id (#1639), so a held one cannot come to name another code.
    code_ids = Column(Text, nullable=False)
    #: A question only (#2175): a JSON list of the words the project counted as no answer at that
    #: moment (`treat_as_empty`). An answer that was one of them was never shown as something to
    #: read, so the mark does not cover it once the list is shortened. NULL = the standard list.
    non_answers = Column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint(
            '(conversation_id IS NOT NULL AND document_id IS NULL AND dataset_column_id IS NULL) OR '
            '(conversation_id IS NULL AND document_id IS NOT NULL AND dataset_column_id IS NULL) OR '
            '(conversation_id IS NULL AND document_id IS NULL AND dataset_column_id IS NOT NULL)',
            name='ck_coding_mark_exactly_one_source',
        ),
        Index("ix_coding_mark_conversation_user_unique", "conversation_id", "user_id",
              unique=True, sqlite_where=text("conversation_id IS NOT NULL")),
        Index("ix_coding_mark_document_user_unique", "document_id", "user_id",
              unique=True, sqlite_where=text("document_id IS NOT NULL")),
        Index("ix_coding_mark_column_user_unique", "dataset_column_id", "user_id",
              unique=True, sqlite_where=text("dataset_column_id IS NOT NULL")),
    )
