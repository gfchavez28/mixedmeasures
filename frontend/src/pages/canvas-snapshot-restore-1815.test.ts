/**
 * #1815 — the Canvas page's half of a snapshot restore, pinned by source because `CanvasView`
 * needs a dozen queries, a `DndContext` and every editor to mount (the reason its other wiring
 * guards are scans too). What must hold:
 *
 * 1. every door to `canvasApi.restoreSnapshot` goes through `restoreSnapshotSafely` (settle and
 *    close the Writing view's saves first, rebuild after), with the MOUNTED view's saves;
 * 2. the rebuild RESETS `['canvas', projectId, canvasId]` — an invalidate keeps the mounted
 *    editors, which bound their content once, and that was the defect;
 * 3. the Writing view is handed that same ref, so `saves` is not always `null`;
 * 4. the confirm stays open and busy while the restore runs (`ConfirmDialog`'s `loading`).
 *
 * The order itself is pinned in `components/canvas/writing-saves-1815.test.ts`, the view's
 * gate in `WritingCanvas.restore-saves-1815.test.tsx`, the editor's flush in
 * `ThemeEditor.flush-1815.test.tsx`.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'

const FILE = join(__dirname, 'CanvasView.tsx')
const src = stripComments(readFileSync(FILE, 'utf8'), FILE)

/** The text from `anchor` to the first `end` after it, with a self-check that it resolved. */
function slice(anchor: string, end: string): string {
  const start = src.indexOf(anchor)
  expect(start, `${anchor} no longer resolves — re-anchor this scan`).toBeGreaterThan(-1)
  const stop = src.indexOf(end, start + anchor.length)
  expect(stop, `no ${JSON.stringify(end)} after ${anchor}`).toBeGreaterThan(start)
  return src.slice(start, stop + end.length)
}

const mutation = () => slice('const restoreSnapshotMut = useMutation({', '\n  })')

describe('#1815 — a snapshot restore rebuilds the Writing view, its saves settled and closed first', () => {
  it('🔴 every call of canvasApi.restoreSnapshot in the app sits inside restoreSnapshotSafely', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const files = sourceFiles({ ext: 'both', floor: 300, sentinels: ['pages/CanvasView.tsx', 'lib/api/canvas.ts'] })
    const callers = files
      .filter(abs => srcRel(abs) !== 'lib/api/canvas.ts')
      .filter(abs => stripComments(readFileSync(abs, 'utf8'), abs).includes('canvasApi.restoreSnapshot('))
      .map(srcRel)
    expect(callers).toEqual(['pages/CanvasView.tsx'])
    expect(src.split('canvasApi.restoreSnapshot(').length - 1).toBe(1)
    const body = mutation()
    expect(body).toContain('canvasApi.restoreSnapshot(')
    expect(body).toMatch(/restoreSnapshotSafely\(\{[\s\S]*restore: \(\) => canvasApi\.restoreSnapshot\(/)
  })

  it('🔴 #1835 — the restore forgets the page’s undo history, in the notice’s words', () => {
    // Its entries name sections by id; after a restore those ids can be other sections'.
    expect(mutation()).toContain('forgetHistory: () => history.clear(RESTORE_HISTORY_NOTICE)')
    expect(src).toMatch(/const history = useHistory\(\)/)
  })

  it('🔴 #1884 — a restore STOPPED on unsaved sections names them, and closes the confirm so the text is reachable', () => {
    const body = mutation()
    const onError = body.slice(body.indexOf('onError:'))
    expect(onError, 'the mutation has its own onError').toContain('err instanceof UnsavedSectionsError')
    const arm = onError.slice(0, onError.indexOf('return'))
    expect(arm).toContain('unsavedSectionsNotice(')
    expect(arm).toContain('setRestoreTarget(null)')
    // Its own onError replaces the app's default reporter, so every other failure is still said.
    expect(onError).toContain('toast.error(saveFailureMessage(err))')
  })

  it('the mounted Writing view’s saves are the ones settled and closed', () => {
    expect(mutation()).toContain('saves: writingSavesRef.current')
    const mount = slice('<WritingCanvas', '/>')
    expect(mount).toContain('savesRef={writingSavesRef}')
  })

  it('🔴 the rebuild RESETS the canvas query, and the restore never merely invalidates it', () => {
    const body = mutation()
    expect(body).toMatch(/rebuild: async \(\) => \{[\s\S]*await queryClient\.resetQueries\(\{ queryKey: \['canvas', projectId, canvasId\] \}\)/)
    expect(body).not.toContain("invalidateQueries({ queryKey: ['canvas', projectId, canvasId] })")
  })

  it('🔴 …and REMOUNTS the Writing view by its key once the canvas is re-read (a reset alone may not)', () => {
    // The review's probe: when the refetch lands before React's batched notify, the empty
    // state is never rendered, so nothing unmounts — the closed editors would stay.
    const body = mutation()
    const reset = body.indexOf('await queryClient.resetQueries(')
    const bump = body.indexOf('setWritingGeneration(')
    expect(reset).toBeGreaterThan(-1)
    expect(bump).toBeGreaterThan(reset)
    expect(slice('<DisplayDialogHost', '>')).toContain('key={writingGeneration}')
  })

  it('the confirm stays open and busy until the restore answers', () => {
    const dialog = slice('<ConfirmDialog\n        open={restoreTarget !== null}', '/>')
    expect(dialog).toContain('loading={restoreSnapshotMut.isPending}')
    expect(dialog).toContain('restoreSnapshotMut.mutate(restoreTarget.id)')
  })
})
