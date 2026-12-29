/**
 * #2023 — a list in a request's parameters goes as one parameter per item. The client joined it
 * with commas, so the group "Lee, A" reached the CSV's route as "Lee" and "A", neither of which
 * exists: the file kept the group and its first line said it was left out.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { comparisonsApi } from './comparisons'

const asked = vi.fn()
beforeEach(() => {
  asked.mockReset()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked(new URL(url, 'http://x').searchParams)
    return new Response('a,b', { status: 200, headers: { 'content-type': 'text/csv' } })
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

const request = (exclude_groups?: string[]) =>
  comparisonsApi.groupComparisonCsv(1, {
    column_ids: [26, 27], domain_ids: [], grouping_column_id: 24, test_type: 'auto', correction: 'none', exclude_groups,
  })

it('each excluded group is its own parameter, whole; ids stay one joined value', async () => {
  await request(['Lee, A', 'Moss & Co'])
  const sent: URLSearchParams = asked.mock.calls[0][0]
  expect(sent.getAll('exclude_groups')).toEqual(['Lee, A', 'Moss & Co'])
  expect(sent.getAll('column_ids')).toEqual(['26,27'])
  expect(sent.get('correction')).toBe('none')
})

it('#1607 E-2: the visit goes as one parameter, its JSON whole; none sends none', async () => {
  const visit = JSON.stringify({ groupings: ['Lee, A', 'School × Teacher_ID'], current: 'Lee, A', variables: 2 })
  await comparisonsApi.groupComparisonCsv(1, {
    column_ids: [26], domain_ids: [], grouping_column_id: 24, test_type: 'auto', correction: 'none', groupingsTried: visit,
  })
  await request()
  expect(asked.mock.calls[0][0].getAll('groupings_tried')).toEqual([visit])
  expect((asked.mock.calls[1][0] as URLSearchParams).has('groupings_tried')).toBe(false)
})

it('nothing excluded sends nothing', async () => {
  await request()
  await request([])
  for (const [sent] of asked.mock.calls) expect((sent as URLSearchParams).has('exclude_groups')).toBe(false)
})
