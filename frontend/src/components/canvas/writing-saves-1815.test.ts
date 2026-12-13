/**
 * #1815 / #1835 / #1884 — the order a snapshot restore runs in
 * (`writing-saves.ts::restoreSnapshotSafely`): settle the Writing view's saves — and STOP if a
 * section is still unsaved (#1884) — close them, forget the page's undo history, restore, then
 * rebuild — whatever the restore's answer.
 */
import { describe, expect, it } from 'vitest'
import {
  restoreSnapshotSafely, UnsavedSectionsError, unsavedSectionsNotice, type WritingSaves,
} from './writing-saves'

function recorder() {
  const steps: string[] = []
  let releaseSettle: (unsaved?: number[]) => void = () => {}
  const saves: WritingSaves = {
    settle: () => new Promise<number[]>(resolve => {
      steps.push('settle')
      releaseSettle = (unsaved = []) => { steps.push('settled'); resolve(unsaved) }
    }),
    close: () => { steps.push('close') },
  }
  return { steps, saves, releaseSettle: (unsaved?: number[]) => releaseSettle(unsaved) }
}

const tick = () => new Promise(r => setTimeout(r, 0))

describe('#1815 / #1835 — a snapshot restore settles and closes the saves, then forgets the history', () => {
  it('the order: settle → close → forget → restore → rebuild, and a save in flight holds the restore back', async () => {
    const { steps, saves, releaseSettle } = recorder()
    const run = restoreSnapshotSafely({
      forgetHistory: async () => { steps.push('forget') },
      saves,
      restore: async () => { steps.push('restore'); return 'answer' },
      rebuild: async () => { steps.push('rebuild') },
    })
    await tick()
    expect(steps).toEqual(['settle'])
    releaseSettle()
    await expect(run).resolves.toBe('answer')
    expect(steps).toEqual(['settle', 'settled', 'close', 'forget', 'restore', 'rebuild'])
  })

  it('🔴 #1884 — a section still unsaved after the settle STOPS the restore: nothing closed, forgotten, sent or rebuilt', async () => {
    const { steps, saves, releaseSettle } = recorder()
    const run = restoreSnapshotSafely({
      forgetHistory: async () => { steps.push('forget') },
      saves,
      restore: async () => { steps.push('restore') },
      rebuild: async () => { steps.push('rebuild') },
    })
    await tick()
    releaseSettle([4, 3])
    const err = await run.then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(UnsavedSectionsError)
    expect((err as UnsavedSectionsError).themeIds).toEqual([4, 3])
    expect(steps).toEqual(['settle', 'settled'])
  })

  it('🔴 #1835 — nothing is sent until the history is forgotten (a running undo finishes first)', async () => {
    const steps: string[] = []
    let forgotten: () => void = () => {}
    const run = restoreSnapshotSafely({
      forgetHistory: () => new Promise<void>(resolve => { steps.push('forget'); forgotten = () => { steps.push('forgotten'); resolve() } }),
      saves: null,
      restore: async () => { steps.push('restore') },
      rebuild: async () => { steps.push('rebuild') },
    })
    await tick()
    expect(steps).toEqual(['forget'])
    forgotten()
    await run
    expect(steps).toEqual(['forget', 'forgotten', 'restore', 'rebuild'])
  })

  it('a refused restore still rebuilds the view (its saves are closed) and still rejects', async () => {
    const { steps, saves, releaseSettle } = recorder()
    const refusal = new Error('refused')
    const run = restoreSnapshotSafely({
      forgetHistory: async () => { steps.push('forget') },
      saves,
      restore: async () => { steps.push('restore'); throw refusal },
      rebuild: async () => { steps.push('rebuild') },
    })
    await tick()
    releaseSettle()
    await expect(run).rejects.toBe(refusal)
    expect(steps).toEqual(['settle', 'settled', 'close', 'forget', 'restore', 'rebuild'])
  })

  it('a history that cannot be forgotten still rebuilds (the saves were closed) and rejects, sending nothing', async () => {
    const { steps, saves, releaseSettle } = recorder()
    const failure = new Error('clear failed')
    const run = restoreSnapshotSafely({
      forgetHistory: async () => { steps.push('forget'); throw failure },
      saves,
      restore: async () => { steps.push('restore') },
      rebuild: async () => { steps.push('rebuild') },
    })
    await tick()
    releaseSettle()
    await expect(run).rejects.toBe(failure)
    expect(steps).toEqual(['settle', 'settled', 'close', 'forget', 'rebuild'])
  })

  it('with no Writing view mounted (the Spatial view) it forgets, restores and rebuilds', async () => {
    const steps: string[] = []
    await restoreSnapshotSafely({
      forgetHistory: async () => { steps.push('forget') },
      saves: null,
      restore: async () => { steps.push('restore') },
      rebuild: async () => { steps.push('rebuild') },
    })
    expect(steps).toEqual(['forget', 'restore', 'rebuild'])
  })

  it('the rebuild comes after the restore answers, never before it', async () => {
    const steps: string[] = []
    let answer: () => void = () => {}
    const run = restoreSnapshotSafely({
      forgetHistory: async () => {},
      saves: null,
      restore: () => new Promise<void>(resolve => { steps.push('restore'); answer = () => { steps.push('answered'); resolve() } }),
      rebuild: async () => { steps.push('rebuild') },
    })
    await tick()
    expect(steps).toEqual(['restore'])
    answer()
    await run
    expect(steps).toEqual(['restore', 'answered', 'rebuild'])
  })

  it('#1884 — the stop names the unsaved sections, in their order, and says their changes are still on screen', () => {
    expect(unsavedSectionsNotice(['Barriers'])).toEqual({
      title: 'Snapshot not restored',
      description: '“Barriers” has changes that could not be saved, so nothing was restored. They are still on screen.',
    })
    expect(unsavedSectionsNotice(['A', 'B', 'C']).description)
      .toBe('“A”, “B” and “C” have changes that could not be saved, so nothing was restored. They are still on screen.')
    expect(unsavedSectionsNotice([]).description).toMatch(/^A section has changes/)
  })

  it('🔴 the restore is not done until the rebuild is (the view is remounted on the re-read canvas)', async () => {
    const steps: string[] = []
    let remounted: () => void = () => {}
    let done = false
    const run = restoreSnapshotSafely({
      forgetHistory: async () => {},
      saves: null,
      restore: async () => { steps.push('restore') },
      rebuild: () => new Promise<void>(resolve => { steps.push('rebuild'); remounted = () => { steps.push('remounted'); resolve() } }),
    }).then(() => { done = true })
    await tick()
    expect(steps).toEqual(['restore', 'rebuild'])
    expect(done).toBe(false)
    remounted()
    await run
    expect(steps).toEqual(['restore', 'rebuild', 'remounted'])
  })
})
