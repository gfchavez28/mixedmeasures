/**
 * #1815 / #1835 — the order a snapshot restore runs in (`writing-saves.ts::restoreSnapshotSafely`):
 * forget the page's undo history, settle the Writing view's saves, close them, restore, then
 * rebuild — whatever the answer.
 */
import { describe, expect, it } from 'vitest'
import { restoreSnapshotSafely, type WritingSaves } from './writing-saves'

function recorder() {
  const steps: string[] = []
  let releaseSettle: () => void = () => {}
  const saves: WritingSaves = {
    settle: () => new Promise<void>(resolve => {
      steps.push('settle')
      releaseSettle = () => { steps.push('settled'); resolve() }
    }),
    close: () => { steps.push('close') },
  }
  return { steps, saves, releaseSettle: () => releaseSettle() }
}

const tick = () => new Promise(r => setTimeout(r, 0))

describe('#1815 / #1835 — a snapshot restore forgets the history, then settles and closes the saves', () => {
  it('the order: forget → settle → close → restore → rebuild, and a save in flight holds the restore back', async () => {
    const { steps, saves, releaseSettle } = recorder()
    const run = restoreSnapshotSafely({
      forgetHistory: async () => { steps.push('forget') },
      saves,
      restore: async () => { steps.push('restore'); return 'answer' },
      rebuild: async () => { steps.push('rebuild') },
    })
    await tick()
    expect(steps).toEqual(['forget', 'settle'])
    releaseSettle()
    await expect(run).resolves.toBe('answer')
    expect(steps).toEqual(['forget', 'settle', 'settled', 'close', 'restore', 'rebuild'])
  })

  it('🔴 #1835 — nothing is settled or sent until the history is forgotten (a running undo finishes first)', async () => {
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
    expect(steps).toEqual(['forget', 'settle', 'settled', 'close', 'restore', 'rebuild'])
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
