/**
 * #1423 — the Canvas comparison table in every export (Markdown; the table under the
 * image in HTML/PDF; Word's table when no image was captured; the joint display's bound
 * saved result) printed the test's wire id (`kruskal_wallis = 48.557`), the MEAN where
 * the figure shows medians, "p = 0.0000" and no effect size.
 *
 * The rule (the internal design notes): an export quotes the DISPLAYED field. So
 * the load-bearing test here renders `GroupComparisonTable` and `ComparisonTestStrip` on
 * the SAME payload and compares the exported cells with what they show, for every arm the
 * table has: two groups (Welch t, an ANOVA chosen over two), three (ANOVA, a t-test chosen
 * over three — refused, or run on the two testable, #1856), the two rank tests, an omitted
 * test and a group left out of the tests.
 *
 * The fixtures are REAL-SHAPED: produced 2026-11-13 by the service's own runners
 * (`comparisons._run_test`, `split_testable`, the row builder's group stats) on the data
 * named beside each — not hand-typed numbers. `p_adjusted` (#1859, 2026-12-16) is
 * `multiplicity.adjust_p_values` over each fixture's own p-values, as the service takes it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { CanvasTheme, GroupComparisonResponse } from '@/lib/api'

vi.mock('html-to-image', () => ({ toPng: vi.fn() }))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: {},
  codesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))

import { comparisonsApi } from '@/lib/api'
import { fetchChartTables, docxChartTables, type ExportTable } from './canvas-export'
import { isAdjusted } from './list-correction'
import { describeUndefined } from './stat-format'
import GroupComparisonTable from '@/components/charts/GroupComparisonTable'
import ComparisonTestStrip from '@/components/analysis/ComparisonTestStrip'

const LENS = { blind: false, self: null, machineCoderIds: new Set<number>() as ReadonlySet<number>, selfName: null }
const SIG = { show_05: true, show_01: true, show_001: true }

/**
 * welch  — Men [3,4,4,5,5,6,4,5] v Women [2,3,3,4,2,3,4,3,2]; Hours [10..13] v [1..3] (p
 *          rounds to 0 at the wire's 6 places); Flat: every value 4 (no_variance).
 * anova3 — Low/Mid/High, six each; Other: High holds ONE value (left out of the tests).
 * anova2 — `test_type: 'anova'` over the two welch groups.
 * t3     — `test_type: 't_test'` over the anova3 data (Low [1,1,2,2,2,3], Mid [3,3,4,4,4,5],
 *          High [5,5,6,6,6,7]; Other's High [6]). Regenerated 2026-12-06 for #1856: Score's
 *          three testable groups are REFUSED (`more_than_two_groups`; it took the first two
 *          until 1.8.1), Other's two run (High left out).
 * mw     — rank test, [1,5,8,9,12] v [2,3,4,6,7] (exact p; medians 8 and 4, means 7 and 4.4).
 * kw     — rank test, 1–20 / 15–34 / 30–49 (p rounds to 0).
 */
const FIX = {
  anova2: {"correction":"holm","family_size":1,"group_column_label":"g","groups":["Men","Women"],"rows":[{"full_label":"Wellbeing (baseline)","group_stats":[{"ci_lower":3.726,"ci_upper":5.274,"group":"Men","mean":4.5,"median":4.5,"n":8,"sd":0.9258,"undefined_reason":null},{"ci_lower":2.288,"ci_upper":3.4898,"group":"Women","mean":2.8889,"median":3,"n":9,"sd":0.7817,"undefined_reason":null}],"label":"Wellbeing","source_id":352,"source_type":"column","test":{"df":1.0,"df2":15.0,"effect_size":0.5024,"effect_size_ci_lower":null,"effect_size_ci_upper":null,"effect_size_label":"large","effect_size_type":"eta_squared","omega_squared":0.4541,"omega_squared_label":"large","p":0.001446,"p_adjusted":0.001446,"post_hoc":{"comparisons":[{"ci_lower":-2.4935,"ci_upper":-0.7287,"group_a":"Men","group_b":"Women","mean_diff":-1.6111,"p":0.0014}],"post_hoc_method":"tukey_hsd"},"statistic":15.1441,"test_type":"one_way_anova"},"test_omitted_reason":null,"untested_groups":[]}],"stale_domain_ids":[],"unavailable_reason":null},
  anova3: {"correction":"holm","family_size":2,"group_column_label":"g","groups":["Low","Mid","High"],"rows":[{"full_label":"Score","group_stats":[{"ci_lower":1.0433,"ci_upper":2.6233,"group":"Low","mean":1.8333,"median":2.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":3.0433,"ci_upper":4.6233,"group":"Mid","mean":3.8333,"median":4.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":5.0433,"ci_upper":6.6233,"group":"High","mean":5.8333,"median":6.0,"n":6,"sd":0.7528,"undefined_reason":null}],"label":"Score","source_id":89,"source_type":"column","test":{"df":2.0,"df2":15.0,"effect_size":0.8496,"effect_size_ci_lower":null,"effect_size_ci_upper":null,"effect_size_label":"large","effect_size_type":"eta_squared","omega_squared":0.8213,"omega_squared_label":"large","p":1e-06,"p_adjusted":2e-06,"post_hoc":{"comparisons":[{"ci_lower":-5.1289,"ci_upper":-2.8711,"group_a":"High","group_b":"Low","mean_diff":-4.0,"p":0.0},{"ci_lower":-3.1289,"ci_upper":-0.8711,"group_a":"High","group_b":"Mid","mean_diff":-2.0,"p":0.0009},{"ci_lower":0.8711,"ci_upper":3.1289,"group_a":"Low","group_b":"Mid","mean_diff":2.0,"p":0.0009}],"post_hoc_method":"tukey_hsd"},"statistic":42.3529,"test_type":"one_way_anova"},"test_omitted_reason":null,"untested_groups":[]},{"full_label":"Other score","group_stats":[{"ci_lower":1.0433,"ci_upper":2.6233,"group":"Low","mean":1.8333,"median":2.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":3.0433,"ci_upper":4.6233,"group":"Mid","mean":3.8333,"median":4.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":null,"ci_upper":null,"group":"High","mean":6,"median":6,"n":1,"sd":null,"undefined_reason":"insufficient_n"}],"label":"Other","source_id":840,"source_type":"column","test":{"df":1.0,"df2":10.0,"effect_size":0.6792,"effect_size_ci_lower":null,"effect_size_ci_upper":null,"effect_size_label":"large","effect_size_type":"eta_squared","omega_squared":0.6271,"omega_squared_label":"large","p":0.000977,"p_adjusted":0.000977,"post_hoc":{"comparisons":[{"ci_lower":1.0316,"ci_upper":2.9684,"group_a":"Low","group_b":"Mid","mean_diff":2.0,"p":0.001}],"post_hoc_method":"tukey_hsd"},"statistic":21.1765,"test_type":"one_way_anova"},"test_omitted_reason":null,"untested_groups":["High"]}],"stale_domain_ids":[],"unavailable_reason":null},
  kw: {"correction":"holm","family_size":1,"group_column_label":"g","groups":["Low","Mid","High"],"rows":[{"full_label":"Score","group_stats":[{"ci_lower":null,"ci_upper":null,"group":"Low","mean":10.5,"median":10.5,"n":20,"sd":5.9161,"undefined_reason":null},{"ci_lower":null,"ci_upper":null,"group":"Mid","mean":24.5,"median":24.5,"n":20,"sd":5.9161,"undefined_reason":null},{"ci_lower":null,"ci_upper":null,"group":"High","mean":39.5,"median":39.5,"n":20,"sd":5.9161,"undefined_reason":null}],"label":"Score","source_id":89,"source_type":"column","test":{"df":2.0,"df2":null,"effect_size":0.823,"effect_size_ci_lower":null,"effect_size_ci_upper":null,"effect_size_label":"large","effect_size_type":"epsilon_squared","omega_squared":null,"omega_squared_label":null,"p":0.0,"p_adjusted":0.0,"post_hoc":null,"statistic":48.5575,"test_type":"kruskal_wallis"},"test_omitted_reason":null,"untested_groups":[]}],"stale_domain_ids":[],"unavailable_reason":null},
  mw: {"correction":"holm","family_size":1,"group_column_label":"g","groups":["Men","Women"],"rows":[{"full_label":"Wellbeing (baseline)","group_stats":[{"ci_lower":null,"ci_upper":null,"group":"Men","mean":7,"median":8,"n":5,"sd":4.1833,"undefined_reason":null},{"ci_lower":null,"ci_upper":null,"group":"Women","mean":4.4,"median":4,"n":5,"sd":2.0736,"undefined_reason":null}],"label":"Wellbeing","source_id":352,"source_type":"column","test":{"df":8.0,"df2":null,"effect_size":-0.44,"effect_size_ci_lower":null,"effect_size_ci_upper":null,"effect_size_label":"medium","effect_size_type":"rank_biserial_r","omega_squared":null,"omega_squared_label":null,"p":0.309524,"p_adjusted":0.309524,"p_method":"exact","post_hoc":null,"statistic":18.0,"test_type":"mann_whitney_u"},"test_omitted_reason":null,"untested_groups":[]}],"stale_domain_ids":[],"unavailable_reason":null},
  t3: {"correction":"holm","family_size":1,"group_column_label":"g","groups":["Low","Mid","High"],"rows":[{"full_label":"Score","group_stats":[{"ci_lower":1.0433,"ci_upper":2.6233,"group":"Low","mean":1.8333,"median":2.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":3.0433,"ci_upper":4.6233,"group":"Mid","mean":3.8333,"median":4.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":5.0433,"ci_upper":6.6233,"group":"High","mean":5.8333,"median":6.0,"n":6,"sd":0.7528,"undefined_reason":null}],"label":"Score","source_id":89,"source_type":"column","test":null,"test_omitted_reason":"more_than_two_groups","untested_groups":[]},{"full_label":"Other score","group_stats":[{"ci_lower":1.0433,"ci_upper":2.6233,"group":"Low","mean":1.8333,"median":2.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":3.0433,"ci_upper":4.6233,"group":"Mid","mean":3.8333,"median":4.0,"n":6,"sd":0.7528,"undefined_reason":null},{"ci_lower":null,"ci_upper":null,"group":"High","mean":6,"median":6,"n":1,"sd":null,"undefined_reason":"insufficient_n"}],"label":"Other","source_id":840,"source_type":"column","test":{"df":10.0,"df2":null,"effect_size":-2.6568,"effect_size_basis":"pooled_sd","effect_size_ci_lower":-4.2805,"effect_size_ci_upper":-1.0332,"effect_size_label":"large","effect_size_type":"cohens_d","omega_squared":null,"omega_squared_label":null,"p":0.000977,"p_adjusted":0.000977,"post_hoc":null,"statistic":-4.6018,"test_type":"independent_t_test"},"test_omitted_reason":null,"untested_groups":["High"]}],"stale_domain_ids":[],"unavailable_reason":null},
  welch: {"correction":"holm","family_size":2,"group_column_label":"g","groups":["Men","Women"],"rows":[{"full_label":"Wellbeing (baseline)","group_stats":[{"ci_lower":3.726,"ci_upper":5.274,"group":"Men","mean":4.5,"median":4.5,"n":8,"sd":0.9258,"undefined_reason":null},{"ci_lower":2.288,"ci_upper":3.4898,"group":"Women","mean":2.8889,"median":3,"n":9,"sd":0.7817,"undefined_reason":null}],"label":"Wellbeing","source_id":352,"source_type":"column","test":{"df":13.8253,"df2":null,"effect_size":1.8909,"effect_size_basis":"pooled_sd","effect_size_ci_lower":0.7227,"effect_size_ci_upper":3.0592,"effect_size_label":"large","effect_size_type":"cohens_d","omega_squared":null,"omega_squared_label":null,"p":0.001803,"p_adjusted":0.001803,"post_hoc":null,"statistic":3.8508,"test_type":"independent_t_test"},"test_omitted_reason":null,"untested_groups":[]},{"full_label":"Hours worked","group_stats":[{"ci_lower":10.6213,"ci_upper":11.9787,"group":"Men","mean":11.3,"median":11.0,"n":10,"sd":0.9487,"undefined_reason":null},{"ci_lower":1.2357,"ci_upper":2.3643,"group":"Women","mean":1.8,"median":2.0,"n":10,"sd":0.7888,"undefined_reason":null}],"label":"Hours","source_id":705,"source_type":"column","test":{"df":17.4199,"df2":null,"effect_size":10.8893,"effect_size_basis":"pooled_sd","effect_size_ci_lower":7.2258,"effect_size_ci_upper":14.5528,"effect_size_label":"large","effect_size_type":"cohens_d","omega_squared":null,"omega_squared_label":null,"p":0.0,"p_adjusted":0.0,"post_hoc":null,"statistic":24.3492,"test_type":"independent_t_test"},"test_omitted_reason":null,"untested_groups":[]},{"full_label":"Flat item","group_stats":[{"ci_lower":4.0,"ci_upper":4.0,"group":"Men","mean":4,"median":4.0,"n":4,"sd":0.0,"undefined_reason":null},{"ci_lower":4.0,"ci_upper":4.0,"group":"Women","mean":4,"median":4.0,"n":4,"sd":0.0,"undefined_reason":null}],"label":"Flat","source_id":768,"source_type":"column","test":null,"test_omitted_reason":"no_variance","untested_groups":[]}],"stale_domain_ids":[],"unavailable_reason":null},
} as unknown as Record<'welch' | 'anova3' | 'anova2' | 't3' | 'mw' | 'kw', GroupComparisonResponse>

const RANK = new Set(['mw', 'kw'])
const TEST_TYPE: Record<string, string> = { anova2: 'anova', t3: 't_test' }

function theme(cfg: Record<string, unknown>): CanvasTheme[] {
  return [{
    id: 1,
    content: { type: 'doc', content: [{ type: 'chart-embed', attrs: { materialId: 1, config: JSON.stringify(cfg) } }] },
  } as unknown as CanvasTheme]
}

async function exported(name: keyof typeof FIX, extra: Record<string, unknown> = {}) {
  vi.mocked(comparisonsApi.groupComparison).mockResolvedValue(FIX[name] as never)
  const tables = await fetchChartTables(theme({
    column_ids: [1], domain_ids: [], compare_by: 9, rc_view: 'comparisons',
    test_type: TEST_TYPE[name] ?? 'auto', nonparametric: RANK.has(name), ...extra,
  }), 4, LENS)
  const entry = tables.get(1)
  return { entry, table: entry?.table as ExportTable, docx: docxChartTables(tables).get(1) }
}

/** What the screen table shows for each variable row: its cells' text and titles. */
function screen(name: keyof typeof FIX) {
  const data = FIX[name]
  const { container } = render(
    <GroupComparisonTable groups={data.groups} rows={data.rows} sigLevels={SIG} basis={data} nonparametric={RANK.has(name)} />,
  )
  // #1768 (CB-11): the screen puts the test's columns FIRST (with nine groups they
  // were off its first screenful); the file keeps the report order — each group's
  // columns, then the test. So the screen's cells are read here in the FILE's order, and
  // every value below is still compared cell for cell. The screen's own order is pinned
  // in `GroupComparisonTable.test-first-1768.test.tsx`.
  const TEST_COLS = isAdjusted(data) ? 4 : 3                   // #1859: the adjusted p's own column
  const toFileOrder = <T,>(cells: T[]) => [...cells.slice(TEST_COLS), ...cells.slice(0, TEST_COLS)]
  const subHeaders = toFileOrder([...container.querySelectorAll('thead tr:nth-child(2) th')].map(th => th.textContent ?? ''))
  const rows = [...container.querySelectorAll('tbody > tr')]
    .filter(tr => tr.querySelector('th[scope="row"]'))
    .map(tr => toFileOrder([...tr.querySelectorAll('td')].map(td => {
      // `text` is what is SEEN; `full` adds the screen-reader text (the p's method).
      const seen = td.cloneNode(true) as HTMLElement
      seen.querySelectorAll('.sr-only').forEach(s => s.remove())
      return { text: seen.textContent ?? '', full: td.textContent ?? '', title: td.getAttribute('title') ?? '' }
    })))
  cleanup()
  const strip = render(<ComparisonTestStrip rows={data.rows} sigLevels={SIG} basis={data} />)
  const stripText = strip.container.textContent ?? ''
  cleanup()
  return { subHeaders, rows, stripText }
}

beforeEach(() => vi.mocked(comparisonsApi.groupComparison).mockReset())
afterEach(cleanup)

describe('#1423 — the exported table is the table on screen', () => {
  for (const name of ['welch', 'anova3', 'anova2', 't3', 'mw', 'kw'] as const) {
    it(`${name}: every group cell, Δ, statistic, p and effect size is the screen's`, async () => {
      const { table } = await exported(name)
      const shown = screen(name)
      const data = FIX[name]
      const perGroup = RANK.has(name) ? 2 : 3
      const delta = !RANK.has(name) && data.groups.length === 2

      // The group sub-headers ARE the screen's, group by group.
      expect(table.headers.slice(1, 1 + perGroup * data.groups.length))
        .toEqual(data.groups.flatMap((g, i) => shown.subHeaders.slice(i * perGroup, (i + 1) * perGroup).map(h => `${g} ${h}`)))

      data.rows.forEach((row, r) => {
        const cells = table.rows[r]
        const tds = shown.rows[r]
        const groupCells = perGroup * data.groups.length
        // n, M, SD (or n, Mdn): the screen's text, cell for cell.
        expect(cells.slice(1, 1 + groupCells)).toEqual(tds.slice(0, groupCells).map(t => t.text))
        let at = 1 + groupCells
        let td = groupCells
        if (delta) expect(cells[at++]).toBe(tds[td++].text)       // Δ — or the screen's dash
        if (!row.test) return                                      // (the omitted row: next test)
        // Statistic: the screen's own words for it (the p cell's title on the Δ branch,
        // the statistic cell's title elsewhere) and the strip's.
        const statTitle = delta ? tds[td].title.split(', p')[0] : tds[td++].title
        expect(cells[at]).toBe(statTitle)
        expect(shown.stripText).toContain(cells[at++])
        // p: the screen's cell without its stars (the export prints none), then the
        // adjusted one, wherever the screen has that column.
        expect(cells[at++]).toBe(tds[td++].full.replace(/\*+/g, ''))
        if (isAdjusted(data)) expect(cells[at++]).toBe(tds[td++].full.replace(/\*+/g, ''))
        // Effect size: the strip's words, whose number is the table's badge.
        const effect = cells[at]
        expect(shown.stripText).toContain(effect)
        expect(effect).toContain(` = ${tds[td].text}`)
        // The symbol is the column header's; #1782 lets a basis follow it ("d (pooled SD)").
        expect(effect.split(' = ')[0].split(' (')[0]).toBe(shown.subHeaders[shown.subHeaders.length - 1])
      })
    })
  }
})

describe('#1423 — what the filing saw, measured', () => {
  it('no cell carries a test id from the wire', async () => {
    for (const name of Object.keys(FIX) as (keyof typeof FIX)[]) {
      const { table } = await exported(name)
      expect(JSON.stringify(table)).not.toMatch(/kruskal_wallis|mann_whitney_u|one_way_anova|independent_t_test/)
    }
  })

  it('#1856: a t-test chosen over three testable groups prints why; over two testable it runs', async () => {
    const { table } = await exported('t3')
    const test = table.headers.indexOf('Test')
    expect(table.rows[0].slice(test)).toEqual([describeUndefined('more_than_two_groups'), '—', '—'])
    expect(table.rows[1][test]).toBe('t(10.0) = -4.60')
  })

  it('a rank test prints each group’s MEDIAN, under Mdn', async () => {
    const { table } = await exported('mw')
    expect(table.headers).toEqual(['Variable', 'Men n', 'Men Mdn', 'Women n', 'Women Mdn', 'Test', 'p', 'Effect size'])
    // Means 7.00 and 4.40; medians 8 and 4.
    expect(table.rows[0]).toEqual(['Wellbeing (baseline)', '5', '8.00', '5', '4.00', 'U = 18.00', '.310 (exact p)', 'r = -0.44 (medium)'])
  })

  it('a p the wire rounds to 0 prints <.001, never 0.0000', async () => {
    const { table } = await exported('kw')
    expect(table.rows[0]).toEqual(['Score', '20', '10.50', '20', '24.50', '20', '39.50', 'H(2) = 48.56', '<.001', 'ε² = 0.82 (large)'])
  })

  it('two groups: n, M, SD, the difference, the t with its df, and d with its interval', async () => {
    const { table, docx } = await exported('welch')
    expect(table.headers).toEqual([
      'Variable', 'Men n', 'Men M', 'Men SD', 'Women n', 'Women M', 'Women SD',
      'Δ (Men − Women)', 'Test', 'p', 'p adjusted (Holm)', 'Effect size',
    ])
    expect(table.rows[0]).toEqual([
      'Wellbeing (baseline)', '8', '4.50', '0.93', '9', '2.89', '0.78',
      '1.61', 't(13.8) = 3.85', '.002', '.002', 'd (pooled SD) = 1.89 [0.72, 3.06] (large)',
    ])
    expect(table.rows[1][9]).toBe('<.001')
    // The omitted test: the reason where the statistic would be, dashes elsewhere (#566).
    expect(table.rows[2].slice(7)).toEqual(['—', 'Every value here is identical, so this cannot be computed.', '—', '—', '—'])
    // #1859: what was done about the number of variables, with no star here to speak of.
    expect(table.note).toBe(
      'p is adjusted across the 2 variables tested (Holm). The interval of d is not adjusted. 1 more could not be tested and is not counted.')
    // Word's table is the same one (#1406 D5).
    expect(docx?.note).toBe(table.note)
    expect(docx?.headers).toEqual(table.headers)
    expect(docx?.rows).toEqual(table.rows)
  })

  it('an ANOVA prints ω² — the displayed field — with its own word, and F with both df', async () => {
    const { table, entry } = await exported('anova3')
    expect(table.rows[0].slice(-4)).toEqual(['F(2, 15) = 42.35', '<.001', '<.001', 'ω² = 0.82 (large)'])
    expect(entry?.html).toContain('ω² = 0.82 (large)')
    expect(entry?.html).toContain('&lt;.001')
  })

  it('the one-value group prints its n and mean and a dash for its SD, as on screen', async () => {
    const { entry } = await exported('anova3')
    expect(entry?.md).toContain('| Other score | 6 | 1.83 | 0.75 | 6 | 3.83 | 0.75 | 1 | 6.00 | — |')
  })

  it('positive control (passes before and after): the left-out group is said under the table', async () => {
    // #1329 (D51) — unchanged by #1423; a fixture or harness that reached no
    // comparison would fail here too.
    const { table } = await exported('anova3')
    expect(table.note).toMatch(/^Other score: High has only one value, so it is shown without an SD and left out of the tests\. p is adjusted across the 2/)
  })

  it('#1859: one tested variable, or no correction, has one p and no second column', async () => {
    const { table } = await exported('anova2')
    expect(table.headers).not.toContain('p adjusted (Holm)')
    expect(table.note).toBeUndefined()
    vi.mocked(comparisonsApi.groupComparison).mockResolvedValue({ ...FIX.welch, correction: 'none' } as never)
    const none = (await fetchChartTables(theme({ column_ids: [1], compare_by: 9, rc_view: 'comparisons', correction: 'none' }), 4, LENS)).get(1)
    expect(vi.mocked(comparisonsApi.groupComparison).mock.lastCall![1].correction).toBe('none')
    expect(none?.table?.headers.filter(h => h.startsWith('p'))).toEqual(['p'])
    expect(none?.md).toContain('p is not corrected for the 2 variables tested')
  })
})

describe('#1607 session E — what the exported table says of the groupings and the groups', () => {
  it('names the groups left out by choice and the saved visit, in Word as on the Canvas', async () => {
    const { table, docx } = await exported('welch', {
      exclude_groups: ['Other'],
      groupings_tried: { groupings: ['Age band', 'g'], current: 'g', variables: 3 },
    })
    expect(table.note).toMatch(/^Group left out by choice: Other\. p is adjusted across the 2 variables tested/)
    expect(table.note).toMatch(/Made in a visit that compared 3 variables by 2 groupings: Age band; g \(this one\)\.$/)
    expect(docx?.note).toBe(table.note)
  })

  it('a chart saved before session E says neither', async () => {
    const { table } = await exported('welch')
    expect(table.note).not.toMatch(/left out by choice|Made in a visit/)
  })
})
