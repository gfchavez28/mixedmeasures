/**
 * What *Unmerge* and *Rejoin* say before they run, for a transcript's turns and a document's
 * paragraphs alike (#1370). The server decides what is kept, one way for both
 * (`services/segment_operations.py`): an Unmerge keeps the codes and deletes the result's quotes and
 * notes; a Rejoin keeps the codes and notes and deletes the parts' quotes; neither keeps an edit.
 *
 * 🔴 Each page had its own copy, and both said the opposite: that codes are lost, with no word on
 * quotes. `test_segment_undo_copy_1370.py` holds these sentences to what the server does.
 */
export const UNMERGE_SAYS = {
  keeps: 'This will restore the original segments from before the merge. Codes are kept: any added since the merge go to the first of them.',
  removes: 'Any quotes and notes made on the merged segment will be deleted, and any change to its text will be lost.',
} as const

export const REJOIN_SAYS = {
  keeps: 'This will restore the original segment from before the split, removing all split parts. Codes and notes are kept.',
  removes: 'Any quotes made on the parts will be deleted, and any change to their text will be lost.',
} as const
