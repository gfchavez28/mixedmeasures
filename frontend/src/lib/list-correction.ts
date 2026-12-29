/**
 * The correction for a page that runs a LIST of tests (#1859 and #2018, D413): the
 * correlation matrix runs one per pair, a group comparison one per variable. What a
 * researcher may choose, how a saved chart or a link says it, and the words for what the
 * server did.
 *
 * 🔴 **The server corrects and STATES it; this module displays it** (the stated-basis
 * family, the internal design notes). Every sentence reads `correction` and
 * `family_size` from the payload, never the control's setting. `p` is the test's own
 * p-value and never changes; a star reads `p_adjusted`, through `starredP` and nowhere else.
 *
 * The words are hand-mirrored with `services/multiplicity.py::LIST_CORRECTIONS` and
 * `COMPARISON_CORRECTIONS`, pinned by `tests/test_correlation_correction_2018.py` and
 * `tests/test_comparison_correction_1859.py`, each in its `TestCrossLanguageContract`.
 */
import { formatPValue } from '@/lib/chart-data'
import {
  CORRECTION_BONFERRONI,
  CORRECTION_HOLM,
  CORRECTION_NONE,
  correctionName,
} from '@/lib/comparison-basis'

export const LIST_CORRECTIONS = [CORRECTION_HOLM, CORRECTION_NONE, CORRECTION_BONFERRONI] as const
export type ListCorrection = (typeof LIST_CORRECTIONS)[number]

/** R's own practice: a function that runs a SET of tests corrects with Holm. */
export const DEFAULT_LIST_CORRECTION: ListCorrection = CORRECTION_HOLM

/** What ONE test of the list is about: a correlation's is a pair, a group comparison's a variable. */
export type ListUnit = 'pair' | 'variable'

const UNIT = {
  pair: { one: 'pair', many: 'pairs' },
  variable: { one: 'variable', many: 'variables' },
} satisfies Record<ListUnit, { one: string; many: string }>

/** The control's options, and the line under it saying what the chosen one does. */
export const LIST_CORRECTION_CHOICE = {
  [CORRECTION_HOLM]: { label: 'Holm', hint: unit => `Stars allow for how many ${UNIT[unit].many} are tested.` },
  [CORRECTION_NONE]: { label: 'None', hint: unit => `Stars do not allow for how many ${UNIT[unit].many} are tested.` },
  [CORRECTION_BONFERRONI]: {
    label: 'Bonferroni',
    hint: unit => `Stars allow for how many ${UNIT[unit].many} are tested. Holm gives the same protection and misses less.`,
  },
} satisfies Record<ListCorrection, { label: string; hint: (unit: ListUnit) => string }>

/** Holm and None, and Bonferroni only while a saved chart or a link holds it. */
export function offeredCorrections(current: ListCorrection): ListCorrection[] {
  return LIST_CORRECTIONS.filter(c => c !== CORRECTION_BONFERRONI || c === current)
}

/**
 * What a group comparison can be corrected by. The two views share ONE setting, as they
 * share the star levels; Bonferroni is kept only for what a correlation was saved with, and
 * the comparison's request refuses it, so it reads as Holm here.
 */
export const COMPARISON_CORRECTIONS = [CORRECTION_HOLM, CORRECTION_NONE] as const
export type ComparisonCorrection = (typeof COMPARISON_CORRECTIONS)[number]

/** The shared setting, or a saved comparison's `correction`, as the comparison means it.
 *  Mirrors `multiplicity.saved_comparison_correction`. */
export function comparisonCorrection(word: unknown): ComparisonCorrection {
  return COMPARISON_CORRECTIONS.find(c => c === word) ?? CORRECTION_HOLM
}

/**
 * What a saved chart or a link means. `correction` is the word; `bonferroni` is how
 * Bonferroni is saved, before this control and since, so a chart made with the old tick
 * box keeps it. Anything else is the default, which the page then names. Mirrors
 * `multiplicity.saved_list_correction`.
 */
export function readListCorrection(word: unknown, bonferroni: unknown): ListCorrection {
  const known = LIST_CORRECTIONS.find(c => c === word)
  if (known) return known
  return bonferroni ? CORRECTION_BONFERRONI : DEFAULT_LIST_CORRECTION
}

/** How the server said the list was corrected. */
export interface ListBasis {
  correction: string
  /** How many tests RAN: one that could not be computed is not in the family. */
  family_size: number
}

interface ListTest {
  p: number | null
  p_adjusted?: number | null
}

/** One test is never corrected, so there is one p to show, not two. */
export function isAdjusted(basis: ListBasis): boolean {
  return basis.correction !== CORRECTION_NONE && basis.family_size > 1
}

/** The p a star reads. `null` — so no star — when the server sent no adjusted value. */
export function starredP(test: ListTest): number | null {
  return test.p_adjusted ?? null
}

/** "p = .003, adjusted p = .009", or the one p when nothing was corrected. */
export function describeListP(test: ListTest, basis: ListBasis): string {
  if (test.p == null) return ''
  const own = formatPValue(test.p)
  return isAdjusted(basis) && test.p_adjusted != null
    ? `${own}, adjusted ${formatPValue(test.p_adjusted)}`
    : own
}

/** What the table prints beside each test: stars, the adjusted p in brackets, the adjusted p
 *  in a column of its own with no star (a file), or neither. */
export type ListCell = 'stars' | 'p' | 'column' | 'none'

const TAIL = {
  stars: '; the stars read the adjusted p.',
  p: '; the p in brackets is the adjusted one.',
  column: '.',
  none: '.',
} satisfies Record<ListCell, string>


/** How many were tested and what was done about it. */
function familySentence(basis: ListBasis, unit: ListUnit, cell: ListCell): string {
  const n = basis.family_size
  if (n === 1) return `1 ${UNIT[unit].one} was tested, so there is nothing to correct for.`
  return isAdjusted(basis)
    ? `p is adjusted across the ${n} ${UNIT[unit].many} tested (${correctionName(basis.correction)})${TAIL[cell]}`
    : `p is not corrected for the ${n} ${UNIT[unit].many} tested, so some can fall below .05 by chance.`
}

function untestedSentence(untested: number): string[] {
  return untested > 0
    ? [`${untested} more could not be tested and ${untested === 1 ? 'is' : 'are'} not counted.`]
    : []
}

/** The sentences under a correlation matrix: how many pairs were tested, and what was done
 *  about it. (D417's "these tests are exploratory" sentence was removed in #1607's session E,
 *  2026-12-18: advice a researcher does not need, where the correction and the visit's line
 *  already state the facts.) */
export function pairsMethodNote(basis: ListBasis, pairs: number, cell: ListCell): string | null {
  if (basis.family_size < 1) return null
  return [
    familySentence(basis, 'pair', cell),
    ...untestedSentence(pairs - basis.family_size),
  ].join(' ')
}

/**
 * Which of a comparison's sentences: a box or Q–Q plot is one exported picture per
 * VARIABLE, so each carries `basis` (what its star read) and the page says `rest` once
 * under them all. Everything else says `all`.
 */
export type NotePart = 'all' | 'basis' | 'rest'

/**
 * The sentences under a group comparison. One variable is not a list, so it says nothing,
 * and neither does a list in which no test ran. `intervalOf` names the effect size whose
 * interval is printed: it is each variable's own, so beside an adjusted p it is said to be
 * (#1323 D3). The CSV's line is `services/comparisons.py::comparison_method_note`.
 */
export function variablesMethodNote(
  basis: ListBasis, variables: number, intervalOf: string | null, part: NotePart = 'all', cell: ListCell = 'stars',
): string | null {
  if (variables < 2 || basis.family_size < 1) return null
  const sentences = [
    ...(part === 'rest' ? [] : [
      familySentence(basis, 'variable', cell),
      ...(intervalOf && isAdjusted(basis) ? [`The interval of ${intervalOf} is not adjusted.`] : []),
    ]),
    ...(part === 'basis' ? [] : [
      ...untestedSentence(variables - basis.family_size),
    ]),
  ]
  return sentences.length ? sentences.join(' ') : null
}
