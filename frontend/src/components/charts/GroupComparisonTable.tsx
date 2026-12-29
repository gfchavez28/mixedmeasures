import { Fragment } from 'react'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import type { ComparisonRow, GroupComparisonResponse, GroupStat, TestResult } from '@/lib/api'
import { formatP, formatPValue, getSignificanceStars } from '@/lib/chart-data'
import ComparisonMethodNote from '@/components/analysis/ComparisonMethodNote'
import PostHocTable from '@/components/analysis/PostHocTable'
import { isAdjusted, starredP, type ListBasis } from '@/lib/list-correction'
import { NO_VALUE, describeUndefined, formatStat } from '@/lib/stat-format'
import { pMethodFooter, pMethodShort } from '@/lib/p-method'
import { SINGLE_VALUE_SD_NOTE, isStatedRefusal, untestedGroupsNote } from '@/lib/untested-groups'
import {
  adjustedPCellText, displayedEffect, groupStatHeaders, groupStatTexts, hasDifferenceColumn, meanDifference, testStatisticLabel,
  testStatisticText,
} from '@/lib/group-comparison-display'

interface GroupComparisonTableProps {
  groups: string[]
  rows: ComparisonRow[]
  sigLevels: { show_05: boolean; show_01: boolean; show_001: boolean }
  /** #1859 — the correction the server applied and how many variables it tested. */
  basis: ListBasis & Pick<GroupComparisonResponse, 'left_out'>
  nonparametric?: boolean
  postHocExpanded?: boolean
  onPostHocToggle?: () => void
  /** #1607 session E — the groups left out by choice, and the groupings-tried line (`ComparisonMethodNote`). */
  excluded?: readonly string[]
  tried?: string | null
}

// ── Formatting helpers ─────────────────────────────────────────────────────

function pColor(p: number): string {
  if (p < 0.05) return 'text-emerald-600 dark:text-emerald-400'
  if (p < 0.10) return 'text-amber-600 dark:text-amber-400'
  return 'text-mm-text'
}

function effectSizeBadge(d: number, type: string, label?: string | null): { bg: string; label: string } {
  // If the backend provides a label, use label-driven coloring
  if (label) {
    switch (label) {
      case 'large': return { bg: 'bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300', label: 'large' }
      case 'medium': return { bg: 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300', label: 'medium' }
      case 'small': return { bg: 'bg-mm-bg text-mm-text-muted', label: 'small' }
      default: return { bg: 'bg-mm-bg text-mm-text-faint', label: '' }
    }
  }
  // Fallback to threshold-based
  const abs = Math.abs(d)
  if (type === 'cohens_d') {
    if (abs >= 0.8) return { bg: 'bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300', label: 'large' }
    if (abs >= 0.5) return { bg: 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300', label: 'medium' }
    if (abs >= 0.2) return { bg: 'bg-mm-bg text-mm-text-muted', label: 'small' }
    return { bg: 'bg-mm-bg text-mm-text-faint', label: '' }
  }
  // eta_squared, epsilon_squared, rank_biserial_r — use label if available
  if (type === 'rank_biserial_r') {
    if (abs >= 0.5) return { bg: 'bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300', label: 'large' }
    if (abs >= 0.3) return { bg: 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300', label: 'medium' }
    if (abs >= 0.1) return { bg: 'bg-mm-bg text-mm-text-muted', label: 'small' }
    return { bg: 'bg-mm-bg text-mm-text-faint', label: '' }
  }
  // eta_squared / epsilon_squared
  if (abs >= 0.14) return { bg: 'bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300', label: 'large' }
  if (abs >= 0.06) return { bg: 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300', label: 'medium' }
  if (abs >= 0.01) return { bg: 'bg-mm-bg text-mm-text-muted', label: 'small' }
  return { bg: 'bg-mm-bg text-mm-text-faint', label: '' }
}

/**
 * The effect-size header for a table whose EVERY row failed to compute — no row
 * carries an `effect_size_type`, and a header still has to be right over a column
 * of dashes. It names what `auto` would have picked for this shape (mirroring the
 * service's `_resolve_test_type`). Whenever a row computed one, the header is that
 * row's own `displayedEffect` (#746, #1424) — never this table.
 */
const HEADER_WHEN_NO_TEST: Record<string, string> = {
  one_way_anova: 'ω²',
  independent_t_test: 'd',
  mann_whitney_u: 'r',
  kruskal_wallis: 'ε²',
}

function testAutoWouldPick(isTwoGroup: boolean, nonparametric?: boolean): string {
  if (nonparametric) return isTwoGroup ? 'mann_whitney_u' : 'kruskal_wallis'
  return isTwoGroup ? 'independent_t_test' : 'one_way_anova'
}

/** Tooltip text for the effect-size cell. ANOVA shows the pair, because a
 *  reader comparing against another tool wants the η² that tool reports.
 *  #1424: both names come from the one resolver (`displayedEffect`). */
function effectTooltip(test: TestResult, ciStr = ''): string {
  const es = displayedEffect(test)
  if (es.omegaOverride) {
    return `ω² = ${es.value.toFixed(3)}, η² = ${test.effect_size.toFixed(3)}`
  }
  return `${es.name} = ${es.value.toFixed(3)}${ciStr}`
}

// ── Component ───────────────────────────────────────────────────────────────

export default function GroupComparisonTable({
  groups,
  rows,
  sigLevels,
  basis,
  nonparametric,
  postHocExpanded,
  onPostHocToggle,
  excluded,
  tried,
}: GroupComparisonTableProps) {
  const numGroups = groups.length
  const isTwoGroup = numGroups === 2

  if (rows.length === 0) {
    return (
      <div className="flex items-center justify-center p-8 text-mm-text-faint text-sm">
        No comparison data available.
      </div>
    )
  }

  const firstTest = rows.find(r => r.test)?.test
  let testTypeLabel = ''
  if (nonparametric) {
    testTypeLabel = isTwoGroup ? 'Mann-Whitney U test' : 'Kruskal-Wallis H test'
    // #1326 STAT-12 (D58): the data chooses Mann–Whitney's method, per row.
    const methodLine = pMethodFooter(rows.map(r => r.test?.p_method))
    if (methodLine) testTypeLabel = `${testTypeLabel} — ${methodLine}`
  } else if (firstTest?.test_type === 'independent_t_test') {
    testTypeLabel = "Welch's t-test (unequal variances)"
  } else if (firstTest?.test_type === 'one_way_anova') {
    testTypeLabel = 'One-way ANOVA'
  }
  // #1782 (F-10): the effect size's basis, said where the test is named — the
  // header above its column is the bare symbol, and Welch pools nothing, so "d"
  // under it reads as the unpooled kind.
  const effectBasis = firstTest ? displayedEffect(firstTest) : null
  if (testTypeLabel && effectBasis?.basis) {
    testTypeLabel = `${testTypeLabel} — ${effectBasis.symbol} on the ${effectBasis.basis}`
  }

  // Sub-column count per group
  const groupSubCols = nonparametric ? 2 : 3

  // #1859: the star reads the adjusted p, so a corrected list shows that p in a column of
  // its own, beside the variable's own p. One test, or no correction, has one p to show.
  const adjusted = isAdjusted(basis)
  const testCols = adjusted ? 4 : 3
  const starP = adjusted ? 'adjusted p' : 'p'
  const pHeaders = (
    <>
      <SubHeader label="p" />
      {adjusted && <SubHeader label="adjusted p" />}
    </>
  )

  // #746 / #1424: the header names the statistic printed under it — the wire's,
  // through the cells' own resolver.
  const effectHeader = firstTest
    ? displayedEffect(firstTest).symbol
    : HEADER_WHEN_NO_TEST[testAutoWouldPick(isTwoGroup, nonparametric)] ?? 'ES'

  return (
    <div>
      {/* #1768 (CB-11): the test's name heads the table; in the footer it sat below
          the fold whenever the rows ran long. */}
      {testTypeLabel && (
        <p className="mb-1.5 text-xs text-mm-text-muted" data-testid="comparison-test-name">{testTypeLabel}</p>
      )}
      <ScrollableTable>
        <table className="border-collapse text-[13px] w-full" aria-label="Group comparison statistics">
          <caption className="sr-only">Group comparison: for each variable, the significance test and effect size, then each group's statistics.</caption>
          <thead>
            {/* Header row 1: group names */}
            <tr>
              <th
                className="px-3 py-2 text-left font-medium text-mm-text-muted border-b-2 border-mm-border-subtle bg-mm-surface sticky left-0 z-10"
                rowSpan={2}
                style={{ minWidth: 160 }}
              >
                Variable
              </th>
              {/* #1768 (CB-11): the test's block comes FIRST, beside the variable —
                  after the groups it sat 3 columns per group to the right, so with
                  nine groups no statistic, p or effect size was on the first screen.
                  r3-9: "Difference" only over the columns that hold Δ — a rank
                  test's two-group columns are U, p and r, not a difference. The
                  predicate is the one the cells below and the export ask. */}
              {hasDifferenceColumn(groups, nonparametric) ? (
                <th
                  scope="colgroup"
                  className="px-2 py-1.5 text-center font-medium text-mm-text-muted border-b border-mm-border-subtle bg-mm-surface"
                  colSpan={testCols}
                >
                  Difference
                </th>
              ) : (
                <th
                  scope="colgroup"
                  className="px-2 py-1.5 text-center font-medium text-mm-text-muted border-b border-mm-border-subtle bg-mm-surface"
                  colSpan={testCols}
                >
                  Test
                </th>
              )}
              {groups.map(g => (
                <th
                  key={g}
                  scope="colgroup"
                  className="px-2 py-1.5 text-center font-medium text-mm-text border-b border-mm-border-subtle bg-mm-surface"
                  colSpan={groupSubCols}
                >
                  {g}
                </th>
              ))}
            </tr>
            {/* Header row 2: sub-columns — the test's three, then each group's */}
            <tr>
              {/* #746: the effect-size header comes from the SAME resolver the
                  cells use, so it names the statistic actually printed below it. */}
              {nonparametric ? (
                <>
                  <SubHeader label={isTwoGroup ? 'U' : 'H'} />
                  {pHeaders}
                  <SubHeader label={effectHeader} />
                </>
              ) : isTwoGroup ? (
                <>
                  {/* The two-group cell shows the mean DIFFERENCE, not the test
                      statistic \u2014 \u0394 is right whichever test ran. */}
                  <SubHeader label={'\u0394'} />
                  {pHeaders}
                  <SubHeader label={effectHeader} />
                </>
              ) : (
                <>
                  <SubHeader label="F/t" />
                  {pHeaders}
                  <SubHeader label={effectHeader} />
                </>
              )}
              {groups.map(g => (
                <GroupSubHeaders key={g} nonparametric={nonparametric} />
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => {
              const test = row.test
              // #1859: opened by the variable's OWN p, so a pair a reader could see before
              // the list was corrected is still there; the pairs state their own adjustment.
              const hasPostHoc = !nonparametric && test?.test_type === 'one_way_anova'
                && test?.post_hoc?.comparisons && test.p < 0.05

              return (
                <Fragment key={`${row.source_id}-${row.source_type}`}>
                  <tr className={idx % 2 === 0 ? 'bg-mm-bg' : 'bg-mm-surface'}>
                    {/* Variable label — sticky row header */}
                    <th
                      scope="row"
                      className="px-3 py-2 text-mm-text font-medium whitespace-nowrap border-r border-mm-border-subtle sticky left-0 z-10 text-left"
                      style={{ background: 'inherit' }}
                      title={row.full_label}
                    >
                      <div className="truncate max-w-[200px]">{row.label}</div>
                    </th>

                    {/* Test results — first, beside the variable (#1768) */}
                    {nonparametric ? (
                      <NonParametricTestCells row={row} sigLevels={sigLevels} adjusted={adjusted} />
                    ) : isTwoGroup ? (
                      <TwoGroupTestCells row={row} groups={groups} sigLevels={sigLevels} adjusted={adjusted} />
                    ) : (
                      <MultiGroupTestCells row={row} sigLevels={sigLevels} adjusted={adjusted} />
                    )}

                    {/* Per-group stats */}
                    {groups.map(g => {
                      const stat = row.group_stats.find(s => s.group === g)
                      return <GroupStatCells key={g} stat={stat} nonparametric={nonparametric} />
                    })}
                  </tr>

                  {/* Post-hoc expandable row */}
                  {hasPostHoc && (
                    <tr className={idx % 2 === 0 ? 'bg-mm-bg' : 'bg-mm-surface'}>
                      <td colSpan={1 + numGroups * groupSubCols + testCols} className="p-0">
                        <PostHocTable
                          comparisons={test!.post_hoc!.comparisons}
                          variableName={row.label}
                          sigLevels={sigLevels}
                          expanded={postHocExpanded ?? true}
                          onToggle={onPostHocToggle ?? (() => {})}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </ScrollableTable>

      {/* #1887 (1.8.1): a CHOSEN t-test the server refused (#1856) is said below the
          table, where it can be read and where the Canvas's capture takes it into the
          Word, HTML and PDF image — the cells' hover title and `sr-only` text alone left
          the default view, the keyboard and every exported picture with three dashes. */}
      <StatedRefusalNotes rows={rows} />

      {/* #1329 (D51): a group shown here and left out of its row's tests is
          SAID, once per row — the server names it; nothing is re-derived. */}
      <UntestedGroupsNotes rows={rows} />

      {/* Footer */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-mm-text-faint">
        {sigLevels.show_05 && <span>* {starP} &lt; .05</span>}
        {sigLevels.show_01 && <span>** {starP} &lt; .01</span>}
        {sigLevels.show_001 && <span>*** {starP} &lt; .001</span>}
        <span className="text-mm-text-faint">|</span>
        <span>Hover cells for details</span>
      </div>
      <ComparisonMethodNote comparison={{ ...basis, rows }} excluded={excluded} tried={tried} />
    </div>
  )
}

// ── Sub-components ──────────────────────────────────────────────────────────

/**
 * #1887 — the refusal the strip says under every other figure (`isStatedRefusal`), said
 * here as visible text. One sentence when every row is refused (it is about all of them,
 * and the rows share one grouping); otherwise each refused row's sentence carries its
 * label, as `UntestedGroupsNotes` does. The first cell's `sr-only` sentence stays: it
 * is the table's own reading of the row.
 */
function StatedRefusalNotes({ rows }: { rows: ComparisonRow[] }) {
  const refused = rows.filter(isStatedRefusal)
  if (refused.length === 0) return null
  const reasons = new Set(refused.map(r => r.test_omitted_reason))
  const notes = refused.length === rows.length && reasons.size === 1
    ? [{ key: 'all', text: describeUndefined(rows[0].test_omitted_reason) }]
    : refused.map(r => ({
        key: `${r.source_id}-${r.source_type}`, text: `${r.label}: ${describeUndefined(r.test_omitted_reason)}`,
      }))
  return (
    <div className="mt-2 space-y-0.5 text-[11px] text-mm-text-muted" data-testid="stated-refusal-notes">
      {notes.map(n => <p key={n.key}>{n.text}</p>)}
    </div>
  )
}

function UntestedGroupsNotes({ rows }: { rows: ComparisonRow[] }) {
  const several = rows.length > 1
  const notes = rows
    .map(r => untestedGroupsNote(r.untested_groups, several ? r.label : undefined))
    .filter((n): n is string => n != null)
  if (notes.length === 0) return null
  return (
    <div className="mt-2 space-y-0.5 text-[11px] text-mm-text-muted" data-testid="untested-groups-notes">
      {notes.map(n => <p key={n}>{n}</p>)}
    </div>
  )
}

function SubHeader({ label }: { label: string }) {
  return (
    <th scope="col" className="px-2 py-1 text-center text-[11px] font-normal text-mm-text-faint border-b-2 border-mm-border-subtle bg-mm-surface">
      {label}
    </th>
  )
}

// #1423: the sub-headers and the cells under them come from the resolvers the
// Canvas export reads (`lib/group-comparison-display.ts`), so the file and the
// table cannot pick different statistics per group.
function GroupSubHeaders({ nonparametric }: { nonparametric?: boolean }) {
  return (
    <>
      {groupStatHeaders(nonparametric).map(h => (
        <th key={h} scope="col" className="px-2 py-1 text-center text-[11px] font-normal text-mm-text-faint border-b-2 border-mm-border-subtle bg-mm-surface">{h}</th>
      ))}
    </>
  )
}

/**
 * The p-values of a test (#1859): the variable's own, then, where the list was corrected,
 * the adjusted one in a cell of its own. The star and its colour sit on the p they read.
 */
function PCells({ test, sigLevels, adjusted, title, method }: {
  test: TestResult
  sigLevels: GroupComparisonTableProps['sigLevels']
  adjusted: boolean
  title: string
  /** #1326 STAT-12 (D58): how the data had the test's OWN p computed. */
  method?: string | null
}) {
  const p = starredP(test)
  const stars = p == null ? '' : getSignificanceStars(p, sigLevels)
  const starMark = stars && <sup className="ml-0.5 text-[0.7em]">{stars}</sup>
  const color = p == null ? 'text-mm-text' : pColor(p)
  return (
    <>
      <td className={`px-2 py-2 text-center tabular-nums ${adjusted ? 'text-mm-text' : `font-medium ${color}`}`} title={title}>
        {formatP(test.p)}{!adjusted && starMark}
        {/* The data chose this p's method; the cell says which, in its title AND as text a
            screen reader reaches (a title is not reachable). */}
        {method && <span className="sr-only"> ({method})</span>}
      </td>
      {adjusted && (
        <td className={`px-2 py-2 text-center tabular-nums font-medium ${color}`}>
          {adjustedPCellText(test)}{starMark}
        </td>
      )}
    </>
  )
}

/**
 * The test cells when no test was run — saying WHY (#566).
 *
 * A blank delta/p/d with no explanation is indistinguishable from a broken
 * tool, and the commonest cause is an honest refusal: a group left with fewer
 * than two usable values after missing-data exclusion. The reason arrives on
 * the row (`test_omitted_reason`) rather than being guessed from the group
 * sizes here, so the table, a tooltip and an export cannot disagree about it.
 *
 * The sentence is `sr-only` on the first cell, because a title is not reachable by
 * keyboard or screen reader. The hover `title` sits on an `aria-hidden` span around each
 * "—" (#1261's shape), never on the `<td>`: there Chrome made it each cell's DESCRIPTION
 * too, so with the first cell's name and #1887's note a refused row's sentence was exposed
 * five times (#1910 d).
 */
function OmittedTestCells({ reason, adjusted }: { reason: string | null; adjusted: boolean }) {
  const text = describeUndefined(reason)
  return (
    <>
      {(adjusted ? [0, 1, 2, 3] : [0, 1, 2]).map(i => (
        <td key={i} className="px-2 py-2 text-center text-mm-text-faint">
          <span aria-hidden="true" title={text ?? undefined}>{NO_VALUE}</span>
          {i === 0 && text && <span className="sr-only"> {text}</span>}
        </td>
      ))}
    </>
  )
}

function GroupStatCells({ stat, nonparametric }: { stat: GroupStat | undefined; nonparametric?: boolean }) {
  const texts = groupStatTexts(stat, nonparametric)
  if (!stat || stat.n === 0) {
    return (
      <>
        {texts.map((t, i) => (
          <td key={i} className="px-2 py-2 text-center text-mm-text-faint tabular-nums">{t}</td>
        ))}
      </>
    )
  }
  if (nonparametric) {
    return (
      <>
        <td className="px-2 py-2 text-center text-mm-text-muted tabular-nums" title={`n = ${stat.n}`}>{texts[0]}</td>
        <td className="px-2 py-2 text-center text-mm-text tabular-nums" title={`Mdn = ${stat.median ?? '—'}`}>
          {texts[1]}
        </td>
      </>
    )
  }
  return (
    <>
      <td className="px-2 py-2 text-center text-mm-text-muted tabular-nums" title={`n = ${stat.n}`}>{texts[0]}</td>
      <td
        className="px-2 py-2 text-center text-mm-text tabular-nums"
        title={stat.ci_lower != null && stat.ci_upper != null ? `M = ${stat.mean}, 95% CI [${stat.ci_lower}, ${stat.ci_upper}]` : `M = ${stat.mean}`}
      >
        {texts[1]}
      </td>
      {/* #1329: a one-value group has no SD (`null`); the title said "SD = null". */}
      <td
        className="px-2 py-2 text-center text-mm-text-muted tabular-nums"
        title={stat.sd != null ? `SD = ${stat.sd}` : stat.n === 1 ? SINGLE_VALUE_SD_NOTE : describeUndefined(stat.undefined_reason) ?? 'No SD'}
      >
        {texts[2]}
      </td>
    </>
  )
}

function TwoGroupTestCells({ row, groups, sigLevels, adjusted }: { row: ComparisonRow; groups: string[]; sigLevels: GroupComparisonTableProps['sigLevels']; adjusted: boolean }) {
  const test = row.test
  if (!test) return <OmittedTestCells reason={row.test_omitted_reason} adjusted={adjusted} />

  // #689: a group with no usable values has no mean, so there is no difference
  // to report (`null`). `0` here would have read as "the groups are identical".
  const delta = meanDifference(row, groups)
  // #746: two groups does NOT mean a t-test — "One-way ANOVA" is selectable in
  // the sidebar at any group count, and this branch then showed η² under a
  // header saying `d`. The resolver decides both.
  const es = displayedEffect(test)
  const badge = effectSizeBadge(es.value, test.effect_size_type, es.label)

  const ciStr = es.ciLower != null && es.ciUpper != null
    ? `, 95% CI [${es.ciLower.toFixed(2)}, ${es.ciUpper.toFixed(2)}]`
    : ''

  return (
    <>
      <td
        className="px-2 py-2 text-center tabular-nums text-mm-text"
        title={`\u0394 = ${formatStat(delta)}`}
      >
        {formatStat(delta)}
      </td>
      <PCells
        test={test} sigLevels={sigLevels} adjusted={adjusted}
        // #1424: the statistic the server ran — an ANOVA over two groups is an F,
        // and this title printed "t(1.0) = 15.14" (df1 as a t's df) for it.
        title={`${testStatisticText(test)}, ${formatPValue(test.p)}`}
      />
      <td
        className="px-2 py-2 text-center tabular-nums"
        title={effectTooltip(test, ciStr)}
      >
        <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] ${badge.bg}`}>
          {es.value.toFixed(2)}
        </span>
      </td>
    </>
  )
}

function MultiGroupTestCells({ row, sigLevels, adjusted }: { row: ComparisonRow; sigLevels: GroupComparisonTableProps['sigLevels']; adjusted: boolean }) {
  const test = row.test
  if (!test) return <OmittedTestCells reason={row.test_omitted_reason} adjusted={adjusted} />

  // #742: `effectSizeBadge` IGNORES the value whenever a label is passed, so
  // handing it eta's label while displaying omega made the badge purely
  // eta-driven — "medium" rendered as a large-effect badge. The label has to
  // travel with the number it describes, which is what the resolver guarantees.
  const es = displayedEffect(test)
  const badge = effectSizeBadge(es.value, test.effect_size_type, es.label)
  const statLabel = testStatisticLabel(test)

  // #746: this branch renders for ANY 3+-group test, including the t-test the
  // sidebar lets a researcher request — whose effect size is Cohen's d, and
  // which this used to tooltip as a NEGATIVE eta-squared (an impossible value).
  const esTooltip = effectTooltip(test)

  return (
    <>
      <td
        className="px-2 py-2 text-center tabular-nums text-mm-text"
        title={`${statLabel} = ${test.statistic.toFixed(2)}`}
      >
        {test.statistic.toFixed(2)}
      </td>
      <PCells
        test={test} sigLevels={sigLevels} adjusted={adjusted}
        title={`${statLabel} = ${test.statistic.toFixed(2)}, ${formatPValue(test.p)}`}
      />
      <td
        className="px-2 py-2 text-center tabular-nums"
        title={esTooltip}
      >
        <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] ${badge.bg}`}>
          {es.value.toFixed(2)}
        </span>
      </td>
    </>
  )
}

function NonParametricTestCells({ row, sigLevels, adjusted }: { row: ComparisonRow; sigLevels: GroupComparisonTableProps['sigLevels']; adjusted: boolean }) {
  const test = row.test
  if (!test) return <OmittedTestCells reason={row.test_omitted_reason} adjusted={adjusted} />

  // #1424: the statistic from the test the server ran and the effect size from
  // the wire's `effect_size_type`; both were named from the GROUP COUNT here.
  // The header reads the same resolver (#430: they must match).
  const es = displayedEffect(test)
  const badge = effectSizeBadge(es.value, test.effect_size_type, es.label)
  const statLabel = testStatisticLabel(test)
  const esLabel = es.name
  const method = pMethodShort(test.p_method)

  return (
    <>
      <td
        className="px-2 py-2 text-center tabular-nums text-mm-text"
        title={`${statLabel} = ${test.statistic.toFixed(2)}`}
      >
        {test.statistic.toFixed(2)}
      </td>
      <PCells
        test={test} sigLevels={sigLevels} adjusted={adjusted} method={method}
        title={`${statLabel} = ${test.statistic.toFixed(2)}, ${formatPValue(test.p)}${method ? ` (${method})` : ''}`}
      />
      <td
        className="px-2 py-2 text-center tabular-nums"
        title={`${esLabel} = ${es.value.toFixed(3)}`}
      >
        <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] ${badge.bg}`}>
          {es.value.toFixed(2)}
        </span>
      </td>
    </>
  )
}
