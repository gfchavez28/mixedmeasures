from sqlalchemy import Column, Integer, String, DateTime, Enum, Text, ForeignKey
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from uuid import uuid4
import enum
from ..database import Base


class SegmentationMode(str, enum.Enum):
    PARAGRAPH = "paragraph"
    SENTENCE = "sentence"
    HEADING = "heading"
    PAGE = "page"
    DOUBLE_NEWLINE = "double_newline"


# Every format a document's original can be stored as — what
# `routers/documents.py::_format_from_filename` returns, and the keys of its
# `_CONTENT_TYPES`. The original is stored as `original.{source_format}`, so the
# column is a PATH COMPONENT: `routers/documents.py::_document_original_path` refuses
# any other value, and a `.mmproject` carrying one is refused at import (#1723).
DOCUMENT_SOURCE_FORMATS = frozenset({"docx", "pdf", "txt"})


class Document(Base):
    __tablename__ = "documents"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(255), nullable=False)
    description = Column(Text, nullable=True)
    source_filename = Column(String(500), nullable=False)
    source_format = Column(String(10), nullable=False)  # "docx", "pdf", "txt"
    segmentation_mode = Column(
        Enum(SegmentationMode, values_callable=lambda x: [e.value for e in x]),
        default=SegmentationMode.PARAGRAPH,
        nullable=False,
    )
    page_count = Column(Integer, nullable=True)
    summary = Column(Text, nullable=True)
    # Row 46: "this document is about <person / organisation / department>".
    # DELIBERATELY NOT UNIQUE — the sibling link on ``DatasetRow`` carries a
    # partial unique index (one row per participant per dataset) and copying
    # that here would cap a participant at one document, which is the exact
    # case this exists for: several years of workplans, or an interview plus
    # the artefacts that go with it. Many documents → one participant.
    participant_id = Column(Integer, ForeignKey("participants.id", ondelete="SET NULL"), nullable=True, index=True)
    # Track J · J3-2-0: stable cross-instance identity for merge matching
    uuid = Column(String(36), unique=True, index=True, nullable=True, default=lambda: str(uuid4()))
    # #1639 (r2-1): a deleted row's id is never handed to the next row — a joint display
    # (and every other stored reference) names rows by id with no FK. Migration
    # `c3a7e1f9b5d8` makes the same table; `schema_diff_harness` compares.
    __table_args__ = {"sqlite_autoincrement": True}
    created_at = Column(DateTime, default=func.now(), nullable=False)
    updated_at = Column(DateTime, default=func.now(), onupdate=func.now(), nullable=False)

    # Relationships
    project = relationship("Project", back_populates="documents")
    participant = relationship("Participant", back_populates="documents")
    # #1035: passive — the database's ON DELETE CASCADE removes what is not loaded
    # (project.py explains; never on a SET NULL relationship).
    segments = relationship("Segment", back_populates="document",
                            cascade="all, delete-orphan", passive_deletes=True,
                            order_by="Segment.sequence_order")
    notes = relationship("Note", back_populates="document",
                         cascade="all, delete-orphan", passive_deletes=True)
