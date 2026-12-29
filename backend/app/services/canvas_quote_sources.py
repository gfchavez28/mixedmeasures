"""A quote on a Canvas follows its source: the words it quotes (#2133) and the name under them (#2128).

A quote on a Canvas is a COPY: its words (`displayText`) and its source line (`sourceContext`, the
conversation's, document's, observation's or *dataset › question*'s name) are text, stored when it
was placed. Through 1.9.0 nothing touched either again, so a name the researcher replaced with an
ID, or took out of a turn, stayed on the Canvas, in its saved versions, in every report and in the
project file. That the words follow too is the developer's decision (D449).

**Both are stored still, and kept true at every door:**

- **a source is renamed** — `follow_rename`; **a turn, a passage, a clip's label or an answer is
  corrected** — `follow_words`: every section and every saved version of the project;
- **a section is written** — `settle_section`, from `canvas.update_theme_content`: a page opened
  before the change, an undone delete, a pasted quote. The page never writes either itself;
- **a project file is opened** — `settle_imported`;
- **an older database is opened** — `settle_older_projects`, once per database.

So a duplicate and a restored version copy text that is already right.

🔴 **Which words are a quote's own from before (`_words_of`).** At the correction it is known: a copy
that says exactly what the quote said. Later, the section as stored says what the quote says now, or
the copy says nearly that (`_alike`), or the audit trail shows that this quote said this once.
Anything else that differs is left: the id can have been given to another quote. A document's trail
holds no words (D6), only how many letters.

🔴 **Whose name it takes (`_source_of`).** Until migration `c3a7e1f9b5d8` a deleted quote's id was
given out again, and so was a deleted conversation's, so an id alone proves nothing. It counts when
one more thing agrees: the live quote says the words shown, which are corrected first; or the source
it leads to WAS CALLED what the line says; or the source holds the words; or, in an imported
project, which has no trail that could say otherwise, the quote is live in the very conversation the
copy names. None of it counts where the copy is of another quote than the one that has its id now
(`of_another`): it names another source by its id or by its line. That is asked before its words are
changed too, or one person's sentence becomes another's under the first one's name (#2177).

A quote deleted from the project leaves a copy with no id to follow, and one of a document or an
answer names no source at all. Its line changes when it equals a name that ONE source ever had and
none has now, **the deleted ones counted (#2166)**. Where another had it too, or may have (a name
of its own is in no entry: nobody logs a survey's headings, or a dataset's new name), the words
decide, and the entry that made the quote must not say otherwise. A copy that names a deleted source
by its id stays as it is. All this is known at the rename, and later from the audit trail, which
keeps names (#2093). An imported project has no trail.

**Left as it is, on purpose:** the words of a deleted quote's copy (a withdrawal finds it by them);
the line of a source that was deleted (what it was called then, as in the audit trail); an empty
line; the times of a clip whose cut was moved; and any line the rule cannot place. Never guessed: a
wrong source under a quote is a false citation.

⚠️ `_each_section` writes `content` itself and not through `update_theme_content`, which would put
the old line back from the section as stored. So it rebuilds the search text; the listed ids are the
same.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, field

from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.orm import Session, joinedload

from ..models.audit import AuditEntry
from ..models.canvas import Canvas, CanvasSnapshot, CanvasTheme
from ..models.conversation import Conversation
from ..models.dataset import Dataset, DatasetColumn, DatasetValue
from ..models.document import Document
from ..models.excerpt import (
    Excerpt,
    answer_source_name,
    excerpt_source_pair,
    excerpt_text_from,
)
from ..models.observation import Observation
from ..models.segment import Segment
from . import chart_names, kept_names
from .audit import rarely_in
from .canvas import extract_theme_searchable_text, walk_tiptap_nodes
from .canvas_embed_scrub import EXCERPT_EMBED, _as_int
from .id_set import in_id_set
from .joint_display_node import JOINT_DISPLAY_NODE, display_of, display_pins
from .segment_operations import plan_text_edit_rebase
from .split_parts import first_part_id
from .withdrawal_history import history_starts

logger = logging.getLogger(__name__)

CONVERSATION, DOCUMENT, OBSERVATION, ANSWER = "conversation", "document", "observation", "text"
#: A source, as `excerpt_source_pair` names its kind. An answer's is its variable (the column's id).
Source = tuple[str, int]

#: A clip's line is its observation's name and the clip's times (`lib/canvas-excerpt.ts`).
_CLOCK = r"\d+(?::\d\d){1,2}(?:\.\d)?"
_TIMES = re.compile(rf" · {_CLOCK}(?:–{_CLOCK})?\Z")

#: Where the audit trail says what a source was called: its entity type, then the entries that start
#: its life, those that can rename it, and those that end it. Nobody logs a survey's own columns.
_TRAIL = {
    CONVERSATION: ({"imported"}, {"updated"}, {"deleted"}),
    DOCUMENT: ({"imported"}, {"updated"}, {"deleted"}),
    OBSERVATION: ({"observation_create"}, {"observation_update"}, {"observation_delete"}),
    "dataset": ({"imported", "dataset_created"}, {"dataset_updated"}, {"deleted"}),
    "dataset_column": ({"manual_column_created"}, {"updated_header", "manual_column_updated"},
                       {"manual_column_deleted"}),
}
#: Which of a line's three parents a source is.
_PARENT = {CONVERSATION: Segment.conversation_id, DOCUMENT: Segment.document_id,
           OBSERVATION: Segment.observation_id}

#: `PRAGMA user_version`, SQLite's own number in the database file. It travels with every copy and
#: backup, so an older one that is restored is settled too. Nothing else in the app uses it. 1 was
#: the names alone (#2128, never released); 2 is the words with them.
_SETTLED = 2


def quoted_as(source) -> str:
    """What a quote's line calls this row. A variable's share of it is what follows the "›"."""
    if isinstance(source, DatasetColumn):
        return source.column_name or source.column_text or ""
    return source.name or ""


def _quotes(doc) -> list[dict]:
    """Every quote in one section, embeds and a joint display's pins, as the live dicts. A display
    that cannot be read is passed over: this must not stop a save (the withdrawal's walk refuses)."""
    found: list[dict] = []

    def collect(node: dict) -> None:
        attrs = node.get("attrs")
        if not isinstance(attrs, dict):
            return
        if node["type"] == EXCERPT_EMBED:
            found.append(attrs)
        elif (display := display_of(attrs, strict=False)) is not None:
            found.extend(display_pins(display, strict=False))

    walk_tiptap_nodes(doc, {EXCERPT_EMBED, JOINT_DISPLAY_NODE}, collect)
    return found


def _line(quote: dict) -> str:
    line = quote.get("sourceContext")
    return line if isinstance(line, str) else ""


def _shown(quote: dict) -> str:
    return str(quote.get("displayText") or "").strip()


def _parsed(details: str | None) -> dict:
    """An audit entry's details. One that cannot be read says nothing."""
    try:
        said = json.loads(details or "{}")
    except ValueError:
        return {}
    return said if isinstance(said, dict) else {}


def _which(quote: dict) -> tuple:
    """The same quote in two copies of a section."""
    return (_as_int(quote.get("excerptId")), str(quote.get("displayText")),
            _as_int(quote.get("conversationId")), _as_int(quote.get("observationId")))


def _split(line: str) -> tuple[str, str]:
    """A clip's line as its name and its times."""
    times = _TIMES.search(line)
    return (line[:times.start()], times.group()) if times else (line, "")


def _as_shown(words: str, quote: dict) -> str:
    """A quote's words as this copy of it shows them (`lib/canvas-excerpt.ts::excerptDisplayLabel`).
    A clip's are its label, and one with no label shows its times."""
    if _as_int(quote.get("observationId")) is None:
        return words
    times = _split(_line(quote))[1].removeprefix(" · ")
    return words.strip() or f"Clip {times}".strip()


@dataclass(frozen=True)
class _Live:
    """A quote that is still in the project."""

    source: Source
    name: str
    words: str
    #: The turn, passage or clip it is on, or the answer.
    target: tuple[str, int]
    #: It marks part of its line, not the whole of it.
    part: bool
    #: Its line is hidden: a turn that was joined to another, or split.
    hidden: bool


@dataclass
class _Life:
    """What the audit trail tells of one source, from its start to its end. An id that was given out
    again has had two."""

    names: set[str] = field(default_factory=set)
    #: The entry that starts it. 0: it came in a project file, or before it was logged.
    start: int = 0
    #: What it is called at this point is in `names`.
    known: bool = False
    #: It was called something that no entry says.
    unseen: bool = False
    #: A variable's dataset.
    within: int | None = None

    def called(self, name: str | None, *, renamed: bool = False) -> None:
        self.unseen |= renamed and not self.known
        self.known = bool(name)
        if name:
            self.names.add(name)

    def may_have_been(self, name: str) -> bool:
        return self.unseen or name in self.names


def _may_say(lives: tuple[_Life, ...], line: str) -> bool:
    """Whether a line can be a source's by these lives: its own, or a dataset's and its variable's."""
    if len(lives) == 1:
        return lives[0].may_have_been(line)
    parts = line.split(" › ")
    return any(lives[0].may_have_been(" › ".join(parts[:i]))
               and lives[1].may_have_been(" › ".join(parts[i:])) for i in range(1, len(parts) + 1))


@dataclass(frozen=True)
class _Had:
    """Who had one name: until this act, and by the audit trail."""

    #: Sources of the project that have it or had it.
    here: frozenset[Source]
    #: Others that may have had it: a name of theirs is in no entry.
    maybe: frozenset[Source]
    #: Deleted ones that had it, or may have. 🔴 An id given out again is in here for the source
    #: that had it first, whoever has it now.
    gone: frozenset[Source]

    def of(self, kinds: Collection[str]) -> _Had:
        return _Had(*(frozenset(s for s in group if s[0] in kinds)
                      for group in (self.here, self.maybe, self.gone)))

    @property
    def one(self) -> bool:
        """ONE source ever had the name, as far as can be known."""
        return not self.gone and len(self.here | self.maybe) == 1


#: How much of a copy's words must stand in the quote's, in order, for one to be the other
#: corrected: *They pay me little* and *They pay me fairly*. Another quote given the same id is
#: other words.
_ALIKE = 0.7
_WORDS_COMPARED = 500


def _alike(quote: dict, live: _Live) -> bool:
    """Whether a copy with a live quote's id says nearly what that quote says."""
    a, b = (words.split()[:_WORDS_COMPARED]
            for words in (_shown(quote), _as_shown(live.words, quote)))
    return bool(a and b) and 2 * _in_common(a, b) / (len(a) + len(b)) >= _ALIKE


def _in_common(a: list[str], b: list[str]) -> int:
    """How many words the two have in common, in the same order: the longest such run of picks
    (Hyyrö 2004). A word of ``b`` is one bit of a whole number.

    🔴 One step for each word of ``a``, whatever the words are. `difflib` compared every pair: one
    word written 500 times took a second, in a file made to do that, and the app's start waited
    (#2179)."""
    at: dict[str, int] = {}
    for i, word in enumerate(b):
        at[word] = at.get(word, 0) | 1 << i
    full = (1 << len(b)) - 1
    unmatched = full
    for word in a:
        hit = unmatched & at.get(word, 0)
        unmatched = (unmatched + hit | unmatched - hit) & full
    return len(b) - unmatched.bit_count()


class _Budget:
    """How much text one run may look through for quotes' words. The app's start waits for a run, and
    a project file of 100 KB can hold 20 MB of text and a thousand quotes to look for in it: half a
    second each (#2179). Past the limit a copy stays as it is, like any the rule cannot place.

    In characters. 150 million is 2,500 searches of an hour's interview, or 15,000 comparisons: about
    six seconds at the slowest text there is. A project that nobody made to do harm asks for a few
    dozen, for the names decide first."""

    WHOLE = 150_000_000
    #: What one comparison of 500 words with 500 is worth, and one line of a source beside its text.
    COMPARISON, LINE = 10_000, 20

    def __init__(self) -> None:
        self.left = self.WHOLE

    def spend(self, characters: int) -> bool:
        self.left -= characters
        return self.left >= 0


class QuoteSources:
    """What each quote of one project should say, and say under it. Everything is read when first
    asked: a section whose quotes are all live costs one query."""

    def __init__(self, db: Session, project_id: int, renamed: Iterable[tuple[Source, str]] = (),
                 budget: _Budget | None = None):
        self._db = db
        self._project_id = project_id
        self._budget = budget or _Budget()
        #: How much text each source holds, once it is searched.
        self._sizes: dict[Source, int] = {}
        #: A quote's id → the entries that made one of that id: the entry, its turn, its answer.
        self._made: dict[int, list[tuple[int, int | None, int | None]]] | None = None
        #: What sources were called until this act.
        self._renamed: dict[str, set[Source]] = {}
        for source, line in renamed:
            self._renamed.setdefault(line, set()).add(source)
        #: The entry each source here starts with. None: the audit trail has not been read.
        self._starts: dict[Source, int] | None = None
        #: A name → the sources that have or had it, and the deleted ones that did.
        self._called: dict[str, set[Source]] = {}
        self._were_called: dict[str, set[Source]] = {}
        #: The sources one of whose names is in no entry; and the deleted ones no list of names
        #: tells: those, and every dataset's and variable's.
        self._unseen: list[tuple[Source, tuple[_Life, ...]]] = []
        self._over: list[tuple[Source, tuple[_Life, ...]]] = []
        #: The entry of the last project file that took this project's place.
        self._replaced = 0
        self._holders: dict[str, _Had] = {}
        self._names: dict[str, dict[int, str]] = {}
        #: What an edited line said before, by the turn, passage, clip or answer.
        self._edits: dict[tuple[str, int], list[dict]] | None = None
        #: A quote's id → the quote. None: not in this project.
        self._live: dict[int, _Live | None] = {}

    def settle(self, doc, stored=None) -> bool:
        """Correct one section's quotes, in place: their words, then their source lines. True if
        any changed.

        ``stored``: the section as it is held now. It is right already, so a quote nothing else
        can place takes the line it has there."""
        quotes = _quotes(doc)
        if not quotes:
            return False
        self._read_quotes(quotes)
        # A quote a withdrawal blanked has no id, and two of them look the same: never by this.
        held: dict[tuple, str] = {}
        #: A quote's id → what the section as stored says of it, where that is what it says now.
        says: dict[int, str] = {}
        for quote in _quotes(stored):
            if (quote_id := _as_int(quote.get("excerptId"))) is not None:
                held.setdefault(_which(quote), _line(quote))
                live = self._live.get(quote_id)
                if live and (live.hidden or _shown(quote) == _as_shown(live.words, quote).strip()):
                    says.setdefault(quote_id, str(quote.get("displayText") or ""))
        changed = False
        for quote in quotes:
            if _which(quote) not in held and (words := self._words_of(quote, says)) is not None:
                quote["displayText"] = words
                changed = True
            if not (line := _line(quote)):
                continue
            right = self._line_of(quote, held.get(_which(quote)))
            if right != line:
                quote["sourceContext"] = right
                changed = True
        return changed

    def _words_of(self, quote: dict, says: dict[int, str]) -> str | None:
        """What a copy that says a line's words from before a correction should say, or None.

        The section as stored says what the quote says now, so this copy is from before that; or
        the audit trail shows that the quote once said this. An id alone is not enough: the quote
        that has it now may be another. ⚠️ Of a turn that was joined or split, the quote says what
        it said then, and only the section as stored knows of a correction since."""
        quote_id = _as_int(quote.get("excerptId"))
        live = self._live.get(quote_id)
        if live is None:
            return None
        words = says.get(quote_id) if live.hidden else _as_shown(live.words, quote)
        if words is None or _shown(quote) == words.strip() or self.of_another(quote):
            return None
        if live.hidden or quote_id in says or (
                self._budget.spend(_Budget.COMPARISON) and _alike(quote, live)):
            return words
        return words if self._once_said(quote_id, live, quote) else None

    def _line_of(self, quote: dict, held: str | None) -> str:
        line = _line(quote)
        clip = _as_int(quote.get("observationId")) is not None
        name, times = _split(line) if clip else (line, "")
        live = self._live_source(quote, name)
        if live is not None:
            return live + times
        if held is not None:
            return held
        source = self._source_of(quote, name)
        return line if source is None else self._name(source) + times

    # ── the rule ──

    def _live_source(self, quote: dict, name: str) -> str | None:
        """The name of the source of the live quote this one is a copy of, or None."""
        live = self._live.get(_as_int(quote.get("excerptId")))
        if live is None or not live.name or _shown(quote) != _as_shown(live.words, quote).strip():
            return None
        return None if live.name != name and self.of_another(quote) else live.name

    def of_another(self, quote: dict) -> bool:
        """Whether a copy is of another quote than the live one that has its id now: what it names
        and what its line says are another source's (#2177). Ask before its words are changed, and
        before its line is.

        ⚠️ The conversation a quote names may be another project's: an import did not translate
        that id before #1068. So a different one is believed only when the line agrees with it."""
        if (quote_id := _as_int(quote.get("excerptId"))) not in self._live:
            self._read_quotes([quote])
        if (live := self._live.get(quote_id)) is None:
            return False
        line, named = _line(quote), self._named(quote)
        name = _split(line)[0] if _as_int(quote.get("observationId")) is not None else line
        if name == live.name and named in (None, live.source):
            return False
        if named is None:
            had = self._had(name).of({live.source[0], DOCUMENT, ANSWER})
            return live.source not in had.here | had.maybe and bool(had.here or had.gone)
        if named[0] != live.source[0]:
            return True
        had = self._had(name)
        if named == live.source:        # both ids can have been given out again
            return named in had.gone and named not in had.here | had.maybe
        return named in had.here | had.gone

    @staticmethod
    def _named(quote: dict) -> Source | None:
        """The source a quote names by id: a conversation's and a clip's do."""
        for kind, key in ((CONVERSATION, "conversationId"), (OBSERVATION, "observationId")):
            if (source_id := _as_int(quote.get(key))) is not None:
                return kind, source_id
        return None

    def _source_of(self, quote: dict, name: str) -> Source | None:
        """The source of a quote whose words are not a live quote's (see the module)."""
        named = self._named(quote)
        live = None if self.of_another(quote) else self._live.get(_as_int(quote.get("excerptId")))
        candidate = named or (live.source if live else None)
        if candidate is not None and not self._name(candidate):
            candidate = None
        if candidate is not None and self._name(candidate) == name:
            return candidate
        had = self._had(name).of({named[0]} if named else {
            DOCUMENT, ANSWER, *([live.source[0]] if live else [])})
        if named is not None and named in had.gone:
            # The id is a deleted source's, or was until it was given out again.
            return named if named in had.here and self._holds(named, quote) else None
        if candidate is not None:
            if candidate in had.here and (named or had.one):
                return candidate
            if (named or not had.gone) and self._holds(candidate, quote):
                return candidate
            if live and named == live.source and not self._start(named):
                return candidate  # both ids say so, and nothing here could say otherwise
        if any(self._name(s) == name for s in had.here):
            return None  # still somebody's name
        found = [s for s in had.here if had.one or self._holds(s, quote)]
        return found[0] if len(found) == 1 else None

    def _holds(self, source: Source, quote: dict) -> bool:
        """Whether the quote's words are in the source, and the trail does not say that this quote
        was made in another: *No* and *Nothing* are in every survey."""
        return self._says(source, str(quote.get("displayText") or "")) and not (
            self._made_elsewhere(source, _as_int(quote.get("excerptId"))))

    def _made_elsewhere(self, source: Source, quote_id: int | None) -> bool:
        """Whether every entry that made a quote of this id put it on another source's line, or is
        from before this source was here. No entry (a project file brought it) says nothing."""
        if quote_id is None:
            return False
        start = self._start(source)
        if self._made is None:
            self._made = {}
            for entry_id, made_id, details in self._db.query(
                AuditEntry.id, AuditEntry.entity_id, AuditEntry.details,
            ).filter(rarely_in(self._project_id), AuditEntry.entity_type == "excerpt",
                     AuditEntry.action == "created", AuditEntry.id > self._replaced):
                said = _parsed(details)
                on = _as_int(said.get("segment_id")), _as_int(said.get("dataset_value_id"))
                if on != (None, None):
                    self._made.setdefault(made_id, []).append((entry_id, *on))
        made = self._made.get(quote_id, ())
        return bool(made) and not any(
            entry_id > start and self._is_on(source, line, answer) for entry_id, line, answer in made)

    def _is_on(self, source: Source, line: int | None, answer: int | None) -> bool:
        kind, source_id = source
        if kind == ANSWER:
            return answer is not None and self._db.query(DatasetValue.id).filter(
                DatasetValue.id == answer, DatasetValue.column_id == source_id).first() is not None
        return line is not None and self._db.query(Segment.id).filter(
            Segment.id == line, _PARENT[kind] == source_id).first() is not None

    def _says(self, source: Source, words: str) -> bool:
        """Whether the source holds the words. A quote of an answer is the whole answer."""
        kind, source_id = source
        if not words.strip():
            return False
        if kind == ANSWER:
            of_it, words_of = DatasetValue.column_id == source_id, DatasetValue.value_text
            found = words_of == words
        else:
            of_it, words_of = _PARENT[kind] == source_id, Segment.text
            found = words_of.contains(words, autoescape=True)
        if source not in self._sizes:
            self._sizes[source] = self._db.query(func.sum(
                func.coalesce(func.length(words_of), 0) + _Budget.LINE)).filter(of_it).scalar() or 0
        if not self._budget.spend(self._sizes[source]):
            return False
        return self._db.query(words_of).filter(of_it, found).first() is not None

    # ── what it reads ──

    def _read_quotes(self, quotes: list[dict]) -> None:
        ids = {_as_int(q.get("excerptId")) for q in quotes} - {None, *self._live}
        if not ids:
            return
        self._live.update(dict.fromkeys(ids))
        turn, answer = joinedload(Excerpt.segment), joinedload(Excerpt.dataset_value)
        for quote in self._db.query(Excerpt).options(
            turn.joinedload(Segment.conversation), turn.joinedload(Segment.document),
            turn.joinedload(Segment.observation),
            answer.joinedload(DatasetValue.column).joinedload(DatasetColumn.dataset),
        ).filter(Excerpt.project_id == self._project_id, in_id_set(Excerpt.id, ids)):
            kind, name = excerpt_source_pair(quote)
            seg, value = quote.segment, quote.dataset_value
            source_id = (seg.conversation_id or seg.document_id or seg.observation_id
                         if seg is not None else value.column_id)
            self._live[quote.id] = _Live(
                source=(kind, source_id), name=name,
                words=excerpt_text_from(
                    seg.text if seg is not None else None, quote.start_offset, quote.end_offset,
                    value.value_text if value is not None else None),
                target=("segment", seg.id) if seg is not None else ("dataset_value", value.id),
                part=quote.start_offset is not None,
                hidden=seg is not None and (
                    seg.merged_into_id is not None or seg.split_into_id is not None))

    def _once_said(self, quote_id: int, live: _Live, quote: dict) -> bool:
        """Whether this quote said what the copy says before its line was edited: by the words the
        trail keeps, or for a document's passage, whose words it does not keep (D6), by their
        number."""
        shown = _shown(quote)
        if not shown:
            return False
        if self._edits is None:
            self._edits = self._read_edits()
        for edit in self._edits.get(live.target, ()):
            if live.source[0] == ANSWER and edit.get("column_id") != live.source[1]:
                continue                                                        # another answer's
            old, length = edit.get("old_text", edit.get("old_value")), edit.get("old_length")
            if isinstance(edit.get("old"), dict):                               # a clip's label
                old = edit["old"].get("text")
            if live.part:
                spans = [q["old"] for q in edit.get("quote_rebase") or []
                         if q.get("excerpt_id") == quote_id]
                if not spans:
                    continue
                ((start, end),) = spans
                old, length = old[start:end] if isinstance(old, str) else None, end - start
            if (old.strip() == shown if isinstance(old, str)
                    else length == len(str(quote["displayText"]))):
                return True
        return False

    def _read_edits(self) -> dict[tuple[str, int], list[dict]]:
        """Every edit of a line this project quotes, within the line's own life: a turn's id can
        have been another's before (#1547)."""
        quoted = select(Excerpt.segment_id, Excerpt.dataset_value_id).where(
            Excerpt.project_id == self._project_id).subquery()
        out: dict[tuple[str, int], list[dict]] = {}
        rows = self._db.query(
            AuditEntry.id, AuditEntry.entity_type, AuditEntry.entity_id, AuditEntry.details,
        ).filter(
            rarely_in(self._project_id),
            AuditEntry.action.in_(["segment_updated", "clip_update", "value_updated"]),
            or_(and_(AuditEntry.entity_type == "segment",
                     AuditEntry.entity_id.in_(select(quoted.c.segment_id))),
                and_(AuditEntry.entity_type == "dataset_value",
                     AuditEntry.entity_id.in_(select(quoted.c.dataset_value_id)))),
        ).order_by(AuditEntry.id).all()
        turns = {entity_id for _, kind, entity_id, _ in rows if kind == "segment"}
        starts = history_starts(self._db, self._project_id, {
            seg_id: conversation_id or 0 for seg_id, conversation_id in self._db.query(
                Segment.id, Segment.conversation_id).filter(in_id_set(Segment.id, turns))
        }) if turns else {}
        for entry_id, kind, entity_id, details in rows:
            if kind == "segment" and entry_id < starts.get(entity_id, 0):
                continue
            if said := _parsed(details):
                out.setdefault((kind, entity_id), []).append(said)
        return out

    def _name(self, source: Source) -> str | None:
        return self._names_of(source[0]).get(source[1])

    def _names_of(self, kind: str) -> dict[int, str]:
        """Every source of the kind in this project, by id, as a quote's line calls it."""
        if kind not in self._names:
            if kind == ANSWER:
                rows = self._db.query(
                    DatasetColumn.id, Dataset.name, DatasetColumn.column_name,
                    DatasetColumn.column_text,
                ).join(Dataset, DatasetColumn.dataset_id == Dataset.id).filter(
                    Dataset.project_id == self._project_id)
                self._names[kind] = {
                    column_id: answer_source_name(dataset, short or full)
                    for column_id, dataset, short, full in rows}
            else:
                model = {CONVERSATION: Conversation, DOCUMENT: Document,
                         OBSERVATION: Observation}[kind]
                self._names[kind] = dict(self._db.query(model.id, model.name).filter(
                    model.project_id == self._project_id).all())
        return self._names[kind]

    def _had(self, name: str) -> _Had:
        """Who had this name, now, until this act, or by the audit trail."""
        self._read_trail()
        if name not in self._holders:
            here = self._called.get(name, set()) | self._renamed.get(name, set())
            self._holders[name] = _Had(
                here=frozenset(here),
                maybe=frozenset(s for s, lives in self._unseen if _may_say(lives, name)) - here,
                gone=frozenset(self._were_called.get(name, set())) | {
                    s for s, lives in self._over if _may_say(lives, name)})
        return self._holders[name]

    def _start(self, source: Source) -> int:
        """The entry the trail has this source from. 0 in an imported project, which has no trail."""
        self._read_trail()
        return self._starts.get(source, 0)

    def _read_trail(self) -> None:
        """Every source's life, once: those still here, and those that were deleted."""
        if self._starts is not None:
            return
        self._starts = {}
        here: dict[Source, _Life] = {}
        gone: list[tuple[Source, _Life]] = []
        actions = {"project_import"}.union(*(a for entries in _TRAIL.values() for a in entries))
        for entry_id, kind, entity_id, action, details in self._db.query(
            AuditEntry.id, AuditEntry.entity_type, AuditEntry.entity_id, AuditEntry.action,
            AuditEntry.details,
        ).filter(
            rarely_in(self._project_id), AuditEntry.entity_type.in_([*_TRAIL, "project"]),
            AuditEntry.action.in_(sorted(actions)),
        ).order_by(AuditEntry.id):
            said, source = _parsed(details), (kind, entity_id)
            if kind == "project":
                if said.get("import_mode") == "overwrite":
                    # What went before is of the project that this file took the place of.
                    here, gone, self._replaced = {}, [], entry_id
                continue
            starts, renames, ends = _TRAIL[kind]
            if action not in starts | renames | ends or (
                    action in {"updated", "observation_update"} and "name" not in said):
                continue
            if action in starts and source in here:
                gone.append((source, here.pop(source)))     # its id was given out again
            life = here.setdefault(source, _Life())
            if action in starts:
                life.start = entry_id
            if kind == "dataset_column":
                name = said.get("column_name") or said.get("column_text")
                life.within = _as_int(said.get("dataset_id")) or life.within
            else:
                name = said.get("name")
            life.called(name if isinstance(name, str) else None, renamed=action in renames)
            if action in ends:
                gone.append((source, here.pop(source)))
        self._place(here, gone)

    def _place(self, here: dict[Source, _Life], gone: list[tuple[Source, _Life]]) -> None:
        """The lives, by the names they had. ``here`` holds some that went without an entry."""
        for kind in (CONVERSATION, DOCUMENT, OBSERVATION):
            for source_id, name in self._names_of(kind).items():
                source = (kind, source_id)
                life = here.pop(source, None) or _Life()
                self._starts[source] = life.start
                for was in life.names | {name}:
                    self._called.setdefault(was, set()).add(source)
                if life.unseen:
                    self._unseen.append((source, (life,)))
        datasets: dict[int, _Life] = {}
        for column_id, dataset_id, dataset, short, full in self._db.query(
            DatasetColumn.id, Dataset.id, Dataset.name, DatasetColumn.column_name,
            DatasetColumn.column_text,
        ).select_from(Dataset).outerjoin(DatasetColumn, DatasetColumn.dataset_id == Dataset.id).filter(
            Dataset.project_id == self._project_id):
            if (its := datasets.get(dataset_id)) is None:
                its = datasets[dataset_id] = here.pop(("dataset", dataset_id), None) or _Life()
                its.names.add(dataset)
            if column_id is None:
                continue
            source = (ANSWER, column_id)
            life = here.pop(("dataset_column", column_id), None) or _Life()
            life.names.add(short or full or "")
            self._starts[source] = max(its.start, life.start)
            for a in its.names:
                for b in life.names:
                    self._called.setdefault(answer_source_name(a, b), set()).add(source)
            if its.unseen or life.unseen:
                self._unseen.append((source, (its, life)))
        for (kind, source_id), life in [*gone, *here.items()]:
            if kind == "dataset":           # nothing says what its variables were called
                self._over.append(((ANSWER, 0), (life, _Life(unseen=True))))
            elif kind == "dataset_column":
                if life.within in datasets:
                    self._over.append(((ANSWER, source_id), (datasets[life.within], life)))
            else:
                for was in life.names:
                    self._were_called.setdefault(was, set()).add((kind, source_id))
                if life.unseen:
                    self._over.append(((kind, source_id), (life,)))


# ── The doors ───────────────────────────────────────────────────────────────


@dataclass
class Settled:
    """What one run changed. Counts only: the log never says a name."""

    sections: int = 0
    versions: int = 0
    #: Copies left as they were because they could not be read.
    unread: int = 0


def settle_section(db: Session, theme: CanvasTheme, content: dict | None) -> None:
    """Before a section is written: its quotes' words and source lines, from the project and not
    from the page."""
    if not _quotes(content):
        return
    project_id = db.query(Canvas.project_id).filter(Canvas.id == theme.canvas_id).scalar()
    if project_id is None:
        return
    try:
        stored = json.loads(theme.content) if theme.content else None
    except ValueError:
        stored = None
    QuoteSources(db, project_id).settle(content, stored)


def follow_rename(db: Session, project_id: int, source, was: str) -> None:
    """A conversation, document, observation, dataset or variable has a new name.

    ``was``: `quoted_as(source)` from before. Call it before the commit, so the name and its copies
    change together: the ones on a Canvas here, a saved chart's in `chart_names`, the others in
    `kept_names`. Costs nothing when the name is the same."""
    if quoted_as(source) == was:
        return
    db.flush()
    kept_names.follow_rename(db, project_id, source, was)
    if isinstance(source, Dataset):
        renamed = [
            ((ANSWER, column_id), answer_source_name(was, short or full))
            for column_id, short, full in db.query(
                DatasetColumn.id, DatasetColumn.column_name, DatasetColumn.column_text,
            ).filter(DatasetColumn.dataset_id == source.id)]
    elif isinstance(source, DatasetColumn):
        dataset = db.query(Dataset.name).filter(Dataset.id == source.dataset_id).scalar()
        renamed = [((ANSWER, source.id), answer_source_name(dataset, was))]
    else:
        kind = {Conversation: CONVERSATION, Document: DOCUMENT, Observation: OBSERVATION}[type(source)]
        renamed = [((kind, source.id), was)]
    _each_section(db, project_id, QuoteSources(db, project_id, renamed).settle, Settled())
    if isinstance(source, Dataset):
        settle_chart_names(db, project_id)
    elif isinstance(source, DatasetColumn):
        settle_chart_names(db, project_id, column=source.id, was=was)


def settle_chart_names(
    db: Session, project_id: int, *, column: int | None = None, was: str | None = None,
    only: Collection[int] | None = None, theme_ids: Collection[int] | None = None,
) -> int:
    """#2248: the name the app gave a saved chart, and its copy over the chart on a Canvas, in every
    section and every saved version. `chart_names` owns the rule. ``only``, ``theme_ids``: the charts and
    the sections a project file brought in. Returns how many charts changed. The caller commits."""
    changed = chart_names.settle(db, project_id, column=column, was=was, only=only)
    if changed:
        _each_section(
            db, project_id, chart_names.retitle(changed), Settled(), theme_ids=theme_ids, charts=True)
    return len(changed)


@dataclass(frozen=True)
class Said:
    """What a line and its quotes say, read before an edit."""

    text: str
    #: Its quotes' words, by the quote's id.
    quotes: dict[int, str]
    #: The quotes on the turns it was joined or split from. Those turns are hidden, so no edit
    #: reaches them, and a Canvas can still show their quotes.
    earlier: frozenset[int]

    def became(self, shown: str, changed: dict[int, tuple[str, str]], text: str) -> str | None:
        """What an earlier quote's copy says after the edit: as the quote the split carried onto
        this line, or else where its words stood. None: they did not change, or are not here."""
        carried = {now for was, now in changed.values() if was.strip() == shown}
        if len(carried) == 1:
            return carried.pop()
        if not shown or self.text.count(shown) != 1 or shown in map(str.strip, self.quotes.values()):
            return None
        at = self.text.index(shown)
        (moved,) = plan_text_edit_rebase(self.text, text, [(0, at, at + len(shown))]).quotes
        return None if moved.new_start is None else text[moved.new_start:moved.new_end]


def words_on(db: Session, project_id: int, line: Segment | DatasetValue) -> Said:
    """Ask before an edit of a turn, a passage, a clip's label or an answer: `follow_words` needs it."""
    if isinstance(line, DatasetValue):
        return Said(line.value_text or "", _quotes_of(db, project_id, line), frozenset())
    hidden: set[int] = set()
    asking = {line.id}
    while asking:
        firsts = {first for i in asking if (first := first_part_id(db, i)) is not None}
        asking = {i for (i,) in db.query(Segment.id).filter(or_(
            Segment.merged_into_id.in_(asking), Segment.split_into_id.in_(firsts)))} - hidden
        hidden |= asking
    earlier = db.query(Excerpt.id).filter(
        Excerpt.segment_id.in_(hidden), Excerpt.project_id == project_id) if hidden else ()
    return Said(line.text or "", _quotes_of(db, project_id, line), frozenset(i for (i,) in earlier))


def _quotes_of(db: Session, project_id: int, line: Segment | DatasetValue) -> dict[int, str]:
    answer = isinstance(line, DatasetValue)
    return {
        quote_id: excerpt_text_from(
            None if answer else line.text or "", start, end, line.value_text if answer else None)
        for quote_id, start, end in db.query(
            Excerpt.id, Excerpt.start_offset, Excerpt.end_offset,
        ).filter(
            (Excerpt.dataset_value_id if answer else Excerpt.segment_id) == line.id,
            Excerpt.project_id == project_id)}


def follow_words(
    db: Session, project_id: int, line: Segment | DatasetValue, said: Said,
) -> None:
    """A turn, a passage, a clip's label or an answer was corrected (#2133, D449): the copies of
    its quotes say what it says now.

    ``said``: `words_on(…)` from before. Call it before the commit. Only a copy that says exactly
    what its quote said is changed. Where the edit removed the quote, its copy is a deleted
    quote's, and stays."""
    text = (line.value_text if isinstance(line, DatasetValue) else line.text) or ""
    if text == said.text or not (said.quotes or said.earlier):
        return
    db.flush()
    now = _quotes_of(db, project_id, line)
    changed = {i: (was, now[i]) for i, was in said.quotes.items() if i in now and now[i] != was}
    if not (changed or said.earlier):
        return

    sources = QuoteSources(db, project_id)

    def follow(content) -> bool:
        hit = False
        for quote in _quotes(content):
            quote_id, shown, words = _as_int(quote.get("excerptId")), _shown(quote), None
            if quote_id in changed:
                was, new = changed[quote_id]
                if shown == _as_shown(was, quote).strip():
                    words = _as_shown(new, quote)
            elif quote_id in said.earlier:
                words = said.became(shown, changed, text)
            if words is not None and words.strip() != shown and not sources.of_another(quote):
                quote["displayText"] = words
                hit = True
        return hit

    _each_section(db, project_id, follow, Settled(), quote_ids=changed.keys() | said.earlier)


def settle_imported(db: Session, project_id: int, theme_ids: Collection[int]) -> None:
    """The sections a project file brought in, once their ids are this project's. Its saved versions
    do not travel. Only what the import inserted (#714)."""
    if theme_ids:
        _each_section(
            db, project_id, QuoteSources(db, project_id).settle, Settled(), theme_ids=theme_ids)


def settle_older_projects(db: Session) -> Settled:
    """What older versions left, once per database: a settled install pays one short query.
    The caller commits.

    The app's start waits for it, and a start that is stopped begins it again. So what grows faster
    than the file, looking for words, has one budget for all the projects together."""
    report, budget = Settled(), _Budget()
    if (db.execute(text("PRAGMA user_version")).scalar() or 0) >= _SETTLED:
        return report
    for (project_id,) in db.query(Canvas.project_id).distinct().all():
        _each_section(db, project_id, QuoteSources(db, project_id, budget=budget).settle, report)
    db.execute(text(f"PRAGMA user_version = {_SETTLED}"))
    return report


def _holds_quotes(column, quote_ids: Collection[int] | None):
    """A first look, in SQL: any quote, or one of these. The number may be the start of a longer
    one; what is read decides."""
    if quote_ids is None:
        return or_(column.contains(EXCERPT_EMBED), column.contains(JOINT_DISPLAY_NODE))
    # As JSON writes it, and as a saved version holds JSON inside JSON.
    return or_(*(column.contains(f'excerptId{end}:{gap}{i}', autoescape=True)
                 for i in quote_ids for end in ('"', '\\"') for gap in ("", " ")))


def _each_section(
    db: Session, project_id: int, change: Callable[[object], bool], report: Settled, *,
    theme_ids: Collection[int] | None = None, quote_ids: Collection[int] | None = None,
    charts: bool = False,
) -> None:
    """Every section and every saved version of the project's Canvases, or the sections named. One
    that cannot be read is left and logged: neither an edit nor the app's start waits on it.
    ``charts``: those that hold a chart, and not those that hold a quote."""
    def holds(column):
        return column.contains(chart_names.CHART_EMBED) if charts else _holds_quotes(column, quote_ids)

    canvases = select(Canvas.id).where(Canvas.project_id == project_id)
    themes = db.query(CanvasTheme).populate_existing().filter(
        CanvasTheme.canvas_id.in_(canvases), holds(CanvasTheme.content))
    if theme_ids is not None:
        themes = themes.filter(in_id_set(CanvasTheme.id, theme_ids))
    for theme in themes:
        try:
            content = json.loads(theme.content)
            if change(content):
                theme.content = json.dumps(content)
                theme.searchable_text = extract_theme_searchable_text(content)
                report.sections += 1
        except Exception:
            report.unread += 1
            logger.exception("Canvas quotes (#2128): section %s left as it was", theme.id)
    if theme_ids is None:
        for version in db.query(CanvasSnapshot).filter(
            CanvasSnapshot.canvas_id.in_(canvases),
            holds(CanvasSnapshot.snapshot_data),
        ):
            try:
                if _changed_version(version, change):
                    report.versions += 1
            except Exception:
                report.unread += 1
                logger.exception(
                    "Canvas quotes (#2128): saved version %s left as it was", version.id)
    db.flush()


def _changed_version(version: CanvasSnapshot, change: Callable[[object], bool]) -> bool:
    data = json.loads(version.snapshot_data)
    changed = False
    for item in data.get("themes") or []:
        raw = item.get("content")
        content = json.loads(raw) if isinstance(raw, str) and raw else raw
        if change(content):
            item["content"] = json.dumps(content) if isinstance(raw, str) else content
            item["searchable_text"] = extract_theme_searchable_text(content)
            changed = True
    if changed:
        version.snapshot_data = json.dumps(data)
    return changed
