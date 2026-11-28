/**
 * What *Restore* says about an archived note (#1761, #1802).
 *
 * A restore un-archives the note where it is. When a merge or split has hidden its
 * passage since, the note stays on that passage — counted by a withdrawal, listed
 * with the source's notes, and back in place when the merge or split is undone —
 * and the server says so (`passage_hidden`), because a jump to that passage lands
 * on nothing until then. (#1761 had moved such a note onto the whole source, which
 * took it out of a withdrawal's count.)
 */
export function restoredNoteMessage(passageHidden: 'merged' | 'split' | null | undefined): string {
  if (passageHidden === 'merged') {
    return 'Note restored. Its passage has been merged since, so the note shows on it again if the merge is undone.'
  }
  if (passageHidden === 'split') {
    return 'Note restored. Its passage has been split since, so the note shows on it again if the split is undone.'
  }
  return 'Note restored'
}
