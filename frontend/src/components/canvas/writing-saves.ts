/**
 * #1815 — a snapshot restore and the Writing view's saves.
 *
 * A restore DELETES every section of the canvas and inserts the snapshot's sections as new
 * rows (`services/canvas.py::restore_snapshot`), and `canvas_themes` reissues ids: restoring
 * {A = 3, B = 4} can hand back 3 = B and 4 = A. The Writing view keys each section by its id
 * and `useEditor` binds `content` ONCE, so a section whose id came back kept its editor — and
 * its pre-restore prose. Measured 2026-11-26f: no section showed its restored text, and one
 * keystroke saved section A's old prose into the row that now held B.
 *
 * So a restore runs in this order (`restoreSnapshotSafely`):
 *  0. **forget the page's undo history** (#1835) — its entries name sections by id, and after
 *     the restore those ids can name OTHER sections: *Create theme*'s undo deletes by id, so
 *     Ctrl+Z deleted a restored section (the review's probe: A = 1, B = 2, C = 3 restored as
 *     2 = C, 3 = B — undoing *Create C* deleted B). First, and queued behind a step already
 *     running, so no undo races the restore and none is left to press while it runs. A restore
 *     the server refuses has cleared it too — fail closed, and said (`RESTORE_HISTORY_NOTICE`);
 *  1. **settle** — every section's waiting save is sent now and every save in flight is
 *     awaited, so the server's automatic *Pre-restore* snapshot holds them and none lands
 *     after the restore;
 *  2. **close** — from then on THIS Writing view sends no save: its editors hold the content
 *     from before, and a save from one (a debounce, a figure seed, the closing save of
 *     #1807) would write it into whatever row now has its id;
 *  3. the restore;
 *  4. **rebuild**, whatever the answer, and AWAITED — the page resets the canvas query, waits
 *     for the server's content, then REMOUNTS the Writing view by a key. After a failure too:
 *     step 2 closed the old editors. ⚠️ The key is what makes the remount certain: a reset
 *     alone unmounts the view only if React renders the empty state in between, and when the
 *     refetch lands before React's batched notify (an instant answer, a throttled background
 *     window) it never does — the closed editors would stay, showing the old prose and
 *     dropping every keystroke (the 2026-11-27h review's probe of query-core 5.100.5).
 *
 * ⚠️ The restore's confirm stays open and busy while this runs (`ConfirmDialog`'s `loading`),
 * so nobody types into editors whose saves are closed.
 */

/** #1835 — what the Canvas says when a restore clears its undo history (only when it held steps). */
export const RESTORE_HISTORY_NOTICE = {
  title: 'Undo history cleared',
  description: 'Restoring a snapshot replaced this canvas, so earlier steps can no longer be undone.',
}

export interface WritingSaves {
  /** Send every section's waiting save now, then wait for every save in flight. Never rejects. */
  settle: () => Promise<void>
  /** This Writing view sends no save from now on (its editors predate a restore). */
  close: () => void
}

export async function restoreSnapshotSafely<T>({
  forgetHistory,
  saves,
  restore,
  rebuild,
}: {
  /** Clear the page's undo history (the history hook's `clear`); resolves once it has. */
  forgetHistory: () => Promise<void>
  /** The mounted Writing view's saves, or `null` when it is not mounted (the Spatial view). */
  saves: WritingSaves | null
  restore: () => Promise<T>
  /** Re-read the canvas and remount the Writing view on it; resolves once remounted. */
  rebuild: () => Promise<void>
}): Promise<T> {
  await forgetHistory()
  if (saves) {
    await saves.settle()
    saves.close()
  }
  try {
    return await restore()
  } finally {
    await rebuild()
  }
}
