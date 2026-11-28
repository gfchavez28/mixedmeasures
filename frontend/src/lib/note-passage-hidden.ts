/**
 * #1819 — what a note's jump says when its passage is no longer shown.
 *
 * A merge or split HIDES the passages it replaced, and a note stays on the passage it was
 * written on (#1802 — so a withdrawal counts it and the merge's undo brings it back in place).
 * Its jump used to select that hidden passage anyway: the status bar read *1 selected* with no
 * row highlighted, and a code shortcut then coded it where nobody could see. A jump to a
 * passage the workbench does not show now selects nothing and says why, in these words (the
 * server refuses a coding there too — `routers/coding.py::_refuse_hidden_segment`).
 */
export const NOTE_PASSAGE_HIDDEN_MESSAGE =
  'This note’s passage has since been merged or split, so it isn’t shown. Undo the merge or split to see it.'

/** One notice however many times it is clicked. */
export const NOTE_PASSAGE_HIDDEN_TOAST_ID = 'note-passage-hidden'

/**
 * #1841 (b) — the same state reached through a LINK: `?segment=` on the conversation and
 * document workbenches, `?clip=` on the observation one. A search result, a quote, a note's
 * *Open this note's conversation* or the reconciliation grid can name a passage that a merge or
 * split has since hidden, and the link used to land with nothing selected and nothing said. A
 * link does not know what made it, so these name the passage, not a note.
 */
export const LINKED_PASSAGE_HIDDEN_MESSAGE =
  'The linked passage has since been merged or split, so it isn’t shown. Undo the merge or split to see it.'
export const LINKED_CLIP_HIDDEN_MESSAGE =
  'The linked clip has since been merged or split, so it isn’t shown. Undo the merge or split to see it.'

/** A link is read once, so one notice; its own id, so it never replaces a jump's. */
export const LINKED_PASSAGE_HIDDEN_TOAST_ID = 'linked-passage-hidden'
