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
 *  1. **settle** — every section's waiting save is sent now, every section whose LAST save
 *     failed is sent again (#1884), and every save in flight is awaited, so the server's
 *     automatic *Pre-restore* snapshot holds them and none lands after the restore. 🔴 **A
 *     section still unsaved after that STOPS the restore** (`UnsavedSectionsError`, said by
 *     `unsavedSectionsNotice`): its editor holds the only copy of the change, and the rebuild
 *     would discard it — 1.8.0 said such a change was kept in the Pre-restore snapshot, which
 *     was true only of one still WAITING. Nothing else has happened yet: no history cleared,
 *     no save closed, the editors live. A 404 does not stop it — the section left the canvas,
 *     so no retry can save it (its failure was already said);
 *  2. **close** — from then on THIS Writing view sends no save: its editors hold the content
 *     from before, and a save from one (a debounce, a figure seed, the closing save of
 *     #1807) would write it into whatever row now has its id;
 *  3. **forget the page's undo history** (#1835) — its entries name sections by id, and after
 *     the restore those ids can name OTHER sections: *Create theme*'s undo deletes by id, so
 *     Ctrl+Z deleted a restored section (the review's probe: A = 1, B = 2, C = 3 restored as
 *     2 = C, 3 = B — undoing *Create C* deleted B). Queued behind a step already running, so no
 *     undo races the restore. A restore the server refuses has cleared it too — fail closed,
 *     and said (`RESTORE_HISTORY_NOTICE`). ⚠️ It ran FIRST until #1884: after the settle, so a
 *     restore that stops keeps the history, and the notice never says a restore that did not
 *     happen replaced the canvas;
 *  4. the restore;
 *  5. **rebuild**, whatever the answer, and AWAITED — the page resets the canvas query, waits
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
  /**
   * Send every section's waiting save now, and again every section whose last save failed, then
   * wait for every save in flight. Never rejects: resolves to the ids of the mounted sections
   * whose last save still failed (#1884) — empty when everything on screen is saved.
   */
  settle: () => Promise<number[]>
  /** This Writing view sends no save from now on (its editors predate a restore). */
  close: () => void
}

/** #1884 — a restore stopped before it was sent: these sections' changes could not be saved. */
export class UnsavedSectionsError extends Error {
  readonly themeIds: number[]
  constructor(themeIds: number[]) {
    super('Some sections have changes that could not be saved')
    this.name = 'UnsavedSectionsError'
    this.themeIds = themeIds
  }
}

const quoted = (name: string) => `“${name}”`

/** #1884 — what the Canvas says when a restore stops on unsaved sections (named, in their order). */
export function unsavedSectionsNotice(names: string[]): { title: string; description: string } {
  const list = names.length === 0
    ? 'A section'
    : names.length === 1
      ? quoted(names[0])
      : `${names.slice(0, -1).map(quoted).join(', ')} and ${quoted(names[names.length - 1])}`
  const has = names.length > 1 ? 'have' : 'has'
  return {
    title: 'Snapshot not restored',
    description: `${list} ${has} changes that could not be saved, so nothing was restored. They are still on screen.`,
  }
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
  if (saves) {
    const unsaved = await saves.settle()
    if (unsaved.length > 0) throw new UnsavedSectionsError(unsaved)
    saves.close()
  }
  try {
    await forgetHistory()
    return await restore()
  } finally {
    await rebuild()
  }
}
