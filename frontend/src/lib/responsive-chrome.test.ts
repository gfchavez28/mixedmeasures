import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from './strip-comments'
import { sourceFiles, srcRel } from '@/test-support/source-tree'

/**
 * #718 / #717 — the two ways this app's chrome assumed a wide window.
 *
 * Both defects were invisible to every existing gate: jsdom computes no layout, so
 * a unit test cannot see a horizontal overflow or an occluded column. What IS
 * checkable is the *technique* — and in both cases the defect was a specific
 * technique repeated across sites, which is the shape a scan catches and a
 * per-component test does not.
 *
 * Measured before the fix, at a 640×360 viewport:
 *   TopRail   — document 1064px (full layout) / 1017px (compact) against 625px
 *   ByTextTable — sticky columns covered 320 of a 322px scroller, so `Codes` and
 *                 `Notes` had 0px visible at EVERY scroll position
 */

const SRC = join(__dirname, '..')
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8')

/**
 * THE predicate for #718's defect — a label span that collapses at a breakpoint
 * with `hidden`, which drops it out of the accessibility tree.
 *
 * Declared once so the scan and its falsifier cannot diverge. ⚠️ No `/g` flag:
 * a global regex carries `lastIndex` between `.test()` calls, so sharing one
 * would silently make the scan skip every other line.
 */
const HIDDEN_AT_BREAKPOINT = /className=["'{`][^"'`}]*\bhidden\s+\w+:inline/

/**
 * Blank out comments before scanning, preserving line numbers.
 *
 * ⚠️ All three of these scans failed on their first run by matching their OWN
 * documentation — the docblock that explains why `left-[20px]` is banned contains
 * the string `left-[20px]`, and the comment explaining that the prompt moved into
 * "the sticky Text cell" contains the word `sticky`. A guard that flags the prose
 * describing it trains people to weaken the guard. Strip the prose instead.
 */
function code(rel: string): string[] {
  return stripComments(read(rel)).split('\n')
}

/**
 * Every source file under src/ that mentions `needle` (tests excluded).
 *
 * The walk carries its population floor (#730) through `sourceFiles()` — this
 * scan had none of its own until #729's substrate landed, so a narrower root
 * would have made the not-sr-only sweep quietly cover two named files only.
 */
function srcFilesContaining(needle: string): string[] {
  return sourceFiles({ ext: 'both', floor: 250 })
    .map(srcRel)
    .filter(rel => read(rel).includes(needle))
}

/**
 * The class strings a file applies to elements, with `const` class constants inlined.
 *
 * Inlining is the whole point: #718's defect lived across a constant
 * (`sr-only xl:not-sr-only`) and an element (`px-1.5 py-0.5`), so a scan that reads
 * either alone sees nothing wrong.
 */
function classStrings(rel: string): { classes: string; where: string }[] {
  const src = code(rel).join('\n')
  const consts = new Map<string, string>()
  for (const m of src.matchAll(/const\s+([A-Z][A-Z0-9_]*)\s*=\s*'([^']*)'/g)) consts.set(m[1], m[2])

  const inline = (s: string) =>
    s.replace(/\$\{\s*([A-Z][A-Z0-9_]*)\s*\}/g, (whole, name) => consts.get(name) ?? whole)

  const out: { classes: string; where: string }[] = []
  for (const [name, value] of consts) out.push({ classes: value, where: `const ${name}` })
  for (const m of src.matchAll(/className=\{`([\s\S]*?)`\}/g)) {
    out.push({ classes: inline(m[1]), where: `className (line ${src.slice(0, m.index).split('\n').length})` })
  }
  for (const m of src.matchAll(/className="([^"]*)"/g)) {
    out.push({ classes: m[1], where: `className (line ${src.slice(0, m.index).split('\n').length})` })
  }
  for (const m of src.matchAll(/className=\{([A-Z][A-Z0-9_]*)\}/g)) {
    const v = consts.get(m[1])
    if (v) out.push({ classes: v, where: `className={${m[1]}}` })
  }
  return out
}

/**
 * Every property `not-sr-only` resets — read from the SHIPPED stylesheet, not guessed:
 *
 *   .xl\:not-sr-only{clip-path:none;white-space:normal;width:auto;height:auto;
 *                    margin:0;padding:0;position:static;overflow:visible}
 *
 * ⚠️ The guard used to check two of these eight (#725). Padding was simply the one that
 * bit first; a bare `w-32` or `absolute` beside `xl:not-sr-only` loses in exactly the
 * same way, and would have passed. Scope a guard by the MECHANISM, not by the instance
 * that happened to be reported.
 */
const RESET_BY_NOT_SR_ONLY = [
  /^-?p[xytrbles]?-/, // padding, incl. the ps-/pe- logical pair
  /^-?m[xytrbles]?-/, // margin, incl. negative margins (-mt-2)
  /^w-/,
  /^h-/,
  /^overflow(-[xy])?-/,
  /^whitespace-/,
  /^clip-path-/,
  /^(static|fixed|absolute|relative|sticky)$/, // position
]

/**
 * Tokens a variant `not-sr-only` on the same element will override.
 *
 * The rule the docblock states is **same variant, or it loses** — so this flags any
 * resettable utility whose variant differs from the collapsing one, not just the
 * unprefixed case. `xl:not-sr-only` + `lg:px-2` also loses at ≥xl, because Tailwind
 * emits breakpoint blocks in ascending order and `xl` comes last.
 */
function variantNotSrOnlyViolations(classes: string): string[] {
  const tokens = classes.split(/[\s`'"]+/).filter(Boolean)
  const split = (t: string) => {
    const i = t.lastIndexOf(':')
    return { variant: i === -1 ? '' : t.slice(0, i), bare: i === -1 ? t : t.slice(i + 1) }
  }
  const collapsing = new Set(
    tokens.map(split).filter(p => p.bare === 'not-sr-only' && p.variant !== '').map(p => p.variant),
  )
  if (!collapsing.size) return []
  return tokens.filter(t => {
    const { variant, bare } = split(t)
    if (!RESET_BY_NOT_SR_ONLY.some(re => re.test(bare))) return false
    return !collapsing.has(variant) // '' (base) or a different variant: emitted first, so it loses
  })
}

describe('#718 — the rail collapses labels by SCREEN, never by removal', () => {
  /**
   * `hidden` removes an element from the accessibility tree. The rail's icons are
   * `aria-hidden`, so a label hidden that way leaves the control with NO ACCESSIBLE
   * NAME — which is exactly what shipped: below 640px every workspace tab in the
   * compact rail was an unnamed link (WCAG 2.4.4 / 4.1.2). `sr-only` keeps the text
   * in the tree and only stops it painting.
   */
  it('TopRail hides no control label with `hidden`', () => {
    const offenders: string[] = []
    code('components/TopRail.tsx').forEach((line, i) => {
      // a label span collapsing at a breakpoint — `hidden sm:inline` and friends
      if (!HIDDEN_AT_BREAKPOINT.test(line)) return
      // An `aria-hidden` element is by definition NOT a label — the Ctrl+K hint on
      // the search button is decoration, and `hidden` is right for it.
      if (/aria-hidden/.test(line)) return
      offenders.push(`TopRail.tsx:${i + 1}`)
    })
    expect(
      offenders,
      'Use `sr-only <bp>:not-sr-only` (see RAIL_LABEL / TAB_LABEL), not `hidden ' +
        '<bp>:inline`. `hidden` drops the label out of the accessibility tree, and ' +
        'because the icon beside it is aria-hidden the control ends up with no ' +
        'accessible name at all (#718).',
    ).toEqual([])
  })

  it('the scan can actually fail', () => {
    // ⚠️ Exercises `HIDDEN_AT_BREAKPOINT` — the SAME value the scan uses. It used
    // to re-type the regex as a second literal, so a typo in the scan's pattern
    // left this green: it proved *a* regex fired, not *the* one (#729).
    expect(HIDDEN_AT_BREAKPOINT.test('<span className="hidden sm:inline">Label</span>')).toBe(true)
    expect(HIDDEN_AT_BREAKPOINT.test('<span className={TAB_LABEL}>Label</span>')).toBe(false)
  })

  /**
   * The #718 fix shipped with a defect of its own, and this is its guard.
   *
   * `not-sr-only` does not merely undo `sr-only`'s clipping — it declares
   * `padding: 0; margin: 0`. Tailwind emits every variant block AFTER the base
   * utilities, so `xl:not-sr-only` beats an UNPREFIXED `px-1.5` on the same element.
   * Measured in the shipped bundle: `.xl\:not-sr-only` at byte 120165 vs `.px-1\.5`
   * at 69377, and the rail's tab-count pill rendered 14.41×14 at `padding: 0px`
   * instead of 26.41×18 at every width ≥1280px.
   *
   * The mirror case proves the rule rather than the exception: `ProjectLayout`'s skip
   * link pairs `focus:not-sr-only` (110389) with `focus:px-4` (110972) — same variant,
   * emitted after, padding survives. So the rule is **same variant, or it loses**, and
   * only the unprefixed case is provably wrong.
   *
   * ⚠️ This must resolve `const` class strings before judging, because the defect
   * spanned two of them: the constant said `sr-only xl:not-sr-only` and the ELEMENT
   * carried the bare `px-1.5 py-0.5`. A per-line scan sees neither half.
   *
   * Scoped to the whole tree, not to TopRail — the trap belongs to the OPERATION
   * ("collapse a label with not-sr-only"), not to a directory.
   */
  it('no element pairs a variant `not-sr-only` with a utility it would reset', () => {
    const files = [
      'components/TopRail.tsx',
      'layouts/ProjectLayout.tsx',
      ...srcFilesContaining('not-sr-only'),
    ]
    const offenders: string[] = []
    for (const rel of new Set(files)) {
      for (const { classes, where } of classStrings(rel)) {
        offenders.push(...variantNotSrOnlyViolations(classes).map(t => `${rel}: ${where} → ${t}`))
      }
    }
    expect(
      offenders,
      'A utility that `not-sr-only` RESETS (padding · margin · width · height · ' +
        'overflow · white-space · position · clip-path) on an element that also carries ' +
        '`<v>:not-sr-only` MUST carry the SAME `<v>:` prefix — the variant block is ' +
        'emitted last, so any other variant (or none) silently loses (#718 → #725). ' +
        'Put it in the same constant, prefixed.',
    ).toEqual([])
  })

  it('the variant/padding scan can actually fail', () => {
    // the exact pre-fix class list
    expect(variantNotSrOnlyViolations('text-xs px-1.5 py-0.5 rounded-full sr-only xl:not-sr-only'))
      .toEqual(['px-1.5', 'py-0.5'])
    // the fix
    expect(variantNotSrOnlyViolations('text-xs rounded-full sr-only xl:not-sr-only xl:px-1.5 xl:py-0.5'))
      .toEqual([])
    // the skip link's shape — same variant on both, so the padding wins
    expect(variantNotSrOnlyViolations('sr-only focus:not-sr-only focus:px-4 focus:py-2')).toEqual([])
    // a BARE not-sr-only is base-layer on both sides, and padding is emitted after it
    expect(variantNotSrOnlyViolations('not-sr-only px-4')).toEqual([])
  })

  /**
   * #725 — the scan checked 2 of the 8 properties `not-sr-only` resets, and only the
   * unprefixed case. No live site was affected, which is exactly what makes it
   * next-instance debt: the guard would have waved through the next variant of the
   * same mechanism.
   */
  it('flags every property not-sr-only resets, not just padding', () => {
    const cases: [string, string][] = [
      ['sr-only xl:not-sr-only w-32', 'w-32'],
      ['sr-only xl:not-sr-only h-4', 'h-4'],
      ['sr-only xl:not-sr-only overflow-hidden', 'overflow-hidden'],
      ['sr-only xl:not-sr-only overflow-x-auto', 'overflow-x-auto'],
      ['sr-only xl:not-sr-only whitespace-nowrap', 'whitespace-nowrap'],
      ['sr-only xl:not-sr-only absolute', 'absolute'],
      ['sr-only xl:not-sr-only -mt-2', '-mt-2'],
      ['sr-only xl:not-sr-only ps-2', 'ps-2'],
    ]
    for (const [classes, expected] of cases) {
      expect(variantNotSrOnlyViolations(classes), classes).toEqual([expected])
    }
    // …and the same-variant form of each stays clean
    expect(variantNotSrOnlyViolations('sr-only xl:not-sr-only xl:w-32 xl:absolute')).toEqual([])
  })

  it('flags a sibling carrying a DIFFERENT variant, not just an unprefixed one', () => {
    // Breakpoint blocks are emitted in ascending order, so at ≥xl the xl block wins
    // and `lg:px-2` is gone — the docblock's rule is *same variant*, not *any variant*.
    expect(variantNotSrOnlyViolations('sr-only xl:not-sr-only lg:px-2')).toEqual(['lg:px-2'])
    expect(variantNotSrOnlyViolations('sr-only xl:not-sr-only hover:px-2')).toEqual(['hover:px-2'])
    // An element collapsing at two breakpoints accepts either.
    expect(variantNotSrOnlyViolations('sr-only lg:not-sr-only xl:not-sr-only lg:px-2 xl:px-3')).toEqual([])
  })

  it('does not flag utilities not-sr-only leaves alone', () => {
    expect(
      variantNotSrOnlyViolations('sr-only xl:not-sr-only text-xs font-mono rounded-full bg-white/10 min-w-0 gap-1'),
    ).toEqual([])
  })

  it('every rail row designates one element to absorb the pressure', () => {
    // Without a flexible child every item is rigid, the row cannot shrink, and the
    // DOCUMENT grows instead. `min-width: 0` alone was measured and did NOT fix it
    // (1064px → 1064px): the boxes shrink while their content spills.
    const src = read('components/TopRail.tsx')
    expect(src, 'the breadcrumb region must be the flexible child').toMatch(/min-w-0 flex-1/)
    expect(src, 'the action clusters must be rigid so the breadcrumb yields first')
      .toMatch(/ml-auto shrink-0/)
  })
})

describe('#717 — the frozen band yields when it would occlude', () => {
  const src = () => read('components/ByTextTable.tsx')

  it('no hard-coded sticky offset — the geometry comes from one value', () => {
    // `w-5` + `left-[20px]` were two literals in four places. Worse, `width` alone
    // is not authoritative on a table cell: measured, the 20px quote column
    // computed to 22px (the table layout widened it), so the sticky edge sat 2px
    // off. The value is single-sourced AND the cell is clamped.
    expect(
      code('components/ByTextTable.tsx').filter(l => /left-\[\d+px\]/.test(l)),
      'sticky offsets must derive from QUOTE_COL_W',
    ).toEqual([])
    expect(src()).toMatch(/QUOTE_COL_CLAMP/)
  })

  it('every sticky cell carries the relax variant', () => {
    const missing: string[] = []
    code('components/ByTextTable.tsx').forEach((line, i) => {
      if (!/\bsticky\b/.test(line)) return
      if (/STICKY_RELAX_AT/.test(line)) return
      if (/const STICKY_RELAX_AT/.test(line)) return // the declaration, not a use
      // Vertical stickiness is a different affordance and must NOT relax: the
      // header row pinning to the top costs no horizontal room.
      if (/sticky top-|top-0/.test(line)) return
      missing.push(`ByTextTable.tsx:${i + 1}`)
    })
    expect(
      missing,
      'A sticky cell without STICKY_RELAX_AT keeps pinning at container widths ' +
        'where the frozen band covers the whole viewport — measured, that left ' +
        'Codes and Notes at 0px visible at every scroll position (#717).',
    ).toEqual([])
  })

  it('the container context is NOT on the virtualized scroller', () => {
    // container-type: inline-size applies size containment, and #697 already found
    // CSS perturbing the getBoundingClientRect react-virtuoso measures. The context
    // belongs to an ancestor of the scroller.
    expect(src(), 'ByTextTable must not declare its own container context')
      .not.toMatch(/@container/)
    expect(read('pages/TextCodingView.tsx'), 'the wrapper around ByTextTable owns it')
      .toMatch(/@container/)
  })

  /**
   * #719 — By Text pages one column at a time; By Record reads across columns.
   *
   * This replaces a guard that pinned WHERE the per-row prompt was rendered. That
   * prompt has been deleted: it was guarded on `focalColumnIds.length > 1`, the call
   * site narrows the prop to the active column, so it had never painted — and the
   * capability it duplicated already ships in `ByRecordPanel`, which is the mode
   * built for reading across columns.
   *
   * So the guard now pins the DECISION rather than the dead code's address. It fails
   * if the label creeps back into the per-row table (re-introducing the duplicate) or
   * if it disappears from By Record (losing the real one). Implementing the
   * interleaved mode deliberately SHOULD fail this test — that is a design change,
   * and it should have to say so here.
   */
  it('the per-row column label lives in By Record, not in the By Text table', () => {
    const byText = code('components/ByTextTable.tsx').join('\n')
    expect(
      byText,
      'By Text pages by column, so a per-row column label repeats the same question ' +
        'on every row. Reading across columns is ByRecordPanel\'s job (#719).',
    ).not.toMatch(/comment\.column_name \|\| comment\.column_text/)

    const byRecord = code('components/ByRecordPanel.tsx').join('\n')
    expect(
      byRecord,
      'By Record must keep naming the column each answer came from — it is the only ' +
        'view that mixes columns, so without it an answer has no question (#719).',
    ).toMatch(/comment\.column_name \|\| comment\.column_text/)
  })
})


/**
 * #830(a) — the rail overflowed the narrow viewport, and the fix is which
 * label gives way.
 *
 * 🔴 **Measured live at the 625x345 CSS viewport a 1280x720 window has at 200%
 * zoom: `scrollWidth` 667 against `clientWidth` 610.** The page scrolled
 * horizontally (WCAG 1.4.10 reflow) and the overflowing subtree was the
 * `ml-auto shrink-0` action group at 400px, ending in the 128px coder button.
 *
 * ⚠️ **#718's own remedy was ALREADY APPLIED and was not enough**, which is the
 * part worth pinning: the breadcrumb carries `truncate min-w-0` and had already
 * collapsed to 0px. Everything else in the row is fixed, so the row overflowed
 * with a flexible child present and doing its job. Auditing the absence of one
 * would have been a false negative here.
 *
 * ⚠️ jsdom computes no layout, so none of this can be measured in a unit test.
 * These pin the TECHNIQUE — that the label collapses, and collapses the way the
 * rail's other labels do. Re-drive at 625x345 after touching the rail.
 */
describe('#830(a) — the coder name collapses at a breakpoint', () => {
  const railSource = code('components/TopRail.tsx').join('\n')

  it('declares the collapse as a named constant, like RAIL_LABEL and TAB_LABEL', () => {
    // Not hand-rolled at the call site: the rule keeps the collapse and any
    // padding it needs inside ONE constant so the #721 pair cannot separate.
    expect(railSource).toMatch(/const CODER_LABEL =\s*\n?\s*'sr-only @min-\[\d+px\]\/rail:not-sr-only/)
  })

  /**
   * #899 — the three ways this collapse can go silently wrong.
   *
   * It is a CONTAINER query now, because a media query reads the viewport while
   * the rail only ever has the client width: a 15px scrollbar changed no media
   * query, so at a 640px viewport the name un-collapsed into a row that had 625px
   * — 10px of horizontal document scroll. (And the filed 10px was the SHORTEST
   * case: the span is capped at 80px, so a long username overflowed by 33px with
   * no scrollbar at all.)
   *
   * 🔴 **Every failure mode of a container query is SILENT**, which is why these
   * are pinned in source rather than left to a live pass. A variant naming a
   * container that no ancestor declares simply never matches — the label stays
   * hidden forever and nothing errors. jsdom resolves no Tailwind and computes no
   * layout, so only the source agreement is checkable here; the widths themselves
   * were measured live and are recorded in `TopRail.tsx`.
   */
  const containerName = () => railSource.match(/const RAIL_CONTAINER = '@container\/(\w+)'/)?.[1]

  it('both rail rows declare the container the variant asks for', () => {
    // A container variant with no container ancestor NEVER matches. The compact
    // row and the full rail's row 1 each render the same coder button, so the one
    // that forgot would collapse the name permanently on every page it serves.
    const name = containerName()
    expect(name, 'RAIL_CONTAINER must declare a NAMED container').toBeTruthy()
    const rows = code('components/TopRail.tsx').filter(
      l => l.includes('RAIL_CONTAINER') && !l.includes('const RAIL_CONTAINER'),
    )
    expect(rows.length, 'both rail rows must carry RAIL_CONTAINER').toBe(2)
  })

  it('the coder label queries the container by the name that is declared', () => {
    // The pair that fails silently: `@container/rail` + `@min-[…]/toprail:` is
    // valid CSS that matches nothing. Read both ends and compare.
    const name = containerName()
    const used = railSource.match(/@min-\[\d+px\]\/(\w+):not-sr-only/)?.[1]
    expect(used, 'CODER_LABEL must use a NAMED container query').toBeTruthy()
    expect(used).toBe(name)
  })

  it('re-asserts truncate on the same variant as not-sr-only', () => {
    // #721's rider, one utility further than that guard can see: `not-sr-only`
    // declares `overflow: visible; white-space: normal`, so it UNDOES `truncate`
    // in the visible state. Measured at 1280 with the label at its 80px cap: the
    // name wrapped to two lines and the button grew from 24px to 40px inside a
    // 38px row. `RESET_BY_NOT_SR_ONLY` matches `overflow-*`/`whitespace-*` by
    // prefix and cannot see a compound utility that spells them differently.
    const label = railSource.match(/const CODER_LABEL =\s*\n?\s*'([^']+)'/)?.[1]
    expect(label, 'CODER_LABEL must be a single-quoted class string').toBeTruthy()
    const variant = label!.match(/(@min-\[\d+px\]\/\w+):not-sr-only/)?.[1]
    expect(label).toContain(`${variant}:truncate`)
    // And the call site must not re-add a bare one, which would lose again.
    const callSite = code('components/TopRail.tsx').find(l => l.includes('max-w-[80px]'))
    expect(callSite!).not.toMatch(/(^|\s)truncate(\s|`)/)
  })

  it('the coder name USES it', () => {
    // The VISIBLE label span, not the aria-label a line above it — both mention
    // `user.username`, and matching the wrong one is how this test first passed
    // against a hand-rolled class string.
    const line = code('components/TopRail.tsx').find(l => l.includes('max-w-[80px]'))
    expect(line, 'the coder button label must route through CODER_LABEL').toBeTruthy()
    expect(line!).toContain('CODER_LABEL')
  })

  it('collapses LATER than the pills and the tabs', () => {
    // Ordering is a decision, not an accident: at a narrow width, which coder
    // you are attributing work to matters more than a search label does.
    //
    // ⚠️ The two VIEWPORT constants stay viewport-keyed on purpose (#899).
    // Measured at 1280 with a forced scrollbar: the rail overflowed by 0px, i.e.
    // they have the slack this one did not. Converting them would change
    // behaviour at 1024/1280 for no defect — the negative is recorded so the
    // mixed mental model does not read as an oversight and get "fixed".
    const bp = (name: string) => railSource.match(new RegExp(`const ${name} = 'sr-only (\\w+):not-sr-only'`))?.[1]
    expect(bp('RAIL_LABEL')).toBe('xl')
    expect(bp('TAB_LABEL')).toBe('lg')
    // The coder label's threshold is a CONTENT-box width, not a screen size, so
    // it is not comparable to `lg`/`xl` — it is asserted by the #899 cases above.
    // It must still be the one that survives longest, which at 696px it is (656 until
    // the compact rail gained Export, #1764 OT-17).
    const coderPx = Number(railSource.match(/@min-\[(\d+)px\]\/\w+:not-sr-only/)?.[1])
    expect(coderPx, 'the coder label must collapse LAST of the three').toBeLessThan(1024)
  })

  it('the identity survives the collapse', () => {
    // `sr-only` keeps the name in the tree, AND the button carries its own
    // aria-label — so the control is named twice over below `sm`. The colour
    // dot is what a sighted user reads at that width.
    const line = code('components/TopRail.tsx').find(l => l.includes('Coder menu'))
    expect(line, 'the coder button must name itself independently of the visible label').toBeTruthy()
    expect(line!).toContain('user.username')
  })
})


describe("the scanner's own parser", () => {
  /**
   * SELF-CHECK, and the reason it exists rather than being assumed.
   *
   * The previous stripper was a pair of regexes, and a string literal
   * containing `/*` — `matchPath('/projects/:projectId/*', …)` — opened a false
   * comment that swallowed 95 lines of `TopRail.tsx`, the block holding the
   * coder menu. Every scan above ran against a file with a hole in it and
   * reported clean. **A scan that goes blind passes.**
   */
  it('keeps code that follows a string containing a comment opener', () => {
    const src = [
      "const m = matchPath('/projects/:projectId/*', location.pathname)",
      'const keep = <span className="hidden sm:inline">Label</span>',
    ].join('\n')
    const lines = stripComments(src).split('\n')
    expect(lines[1]).toContain('hidden sm:inline')
  })

  it('still removes real comments, and keeps the line count', () => {
    const src = ['/* a\n   b */ const x = 1', '// gone', 'const y = 2'].join('\n')
    const lines = stripComments(src).split('\n')
    expect(lines).toHaveLength(4)
    expect(lines.join('\n')).not.toContain('gone')
    expect(lines[1]).toContain('const x = 1')
    expect(lines[3]).toContain('const y = 2')
  })

  it('does not treat an apostrophe inside a comment as a string', () => {
    // The walk leaves comment bodies as spaces, so a stray quote in prose
    // cannot flip it into string state and swallow the rest of the file.
    const src = ["/* don't do this */", 'const z = 3'].join('\n')
    expect(stripComments(src).split('\n')[1]).toContain('const z = 3')
  })

  it('the real TopRail block that was invisible is now scanned', () => {
    // POPULATION check against the actual file, not a synthetic one: if the
    // stripper regresses, this names the symptom rather than a lost assertion.
    const lines = code('components/TopRail.tsx')
    expect(lines.some(l => l.includes('Coder menu'))).toBe(true)
  })
})

/**
 * #880 — the two coding surfaces that had NO content area at 640×360.
 *
 * MEASURED, at the CSS viewport a 1280×720 window has at 200% zoom, before and
 * after. This is the third instance of #830(a)'s shape: #718's "designate ONE
 * flexible child" was already SATISFIED on both pages — the observation clip list
 * is `flex-1 min-h-0` and was starved to zero anyway — so auditing for that rule's
 * absence returns a false negative here. **With the flexible child doing its job,
 * the only lever left is to shrink FIXED content.**
 *
 *   Text Coding      tabpanel  9px -> 25px   (status-bar hint collapsed)
 *   Observation      clip list 0px -> 23px, and the virtualiser mounts a row for
 *                    the first time (it had `findAllByRole('option') === 0`)
 *                    video pane 381px -> 43px, timeline block 153px -> 81px
 *
 * ⚠️ PARTIAL, deliberately. Both toolbars still wrap to three lines at that
 * viewport, and freeing a wrapped line needs ~500px of content moved behind a
 * disclosure — controls, not redundancy. Nothing here hides a control: the key
 * hints are duplicated in the shortcuts dialog, and the video pane keeps its own
 * "Show video" bar. See the #880 entry for the measured candidate ladder.
 */
describe('#880 — chrome that collapses below `md` on the two starved coding surfaces', () => {
  const SITES: Array<{ rel: string; needle: string; what: string }> = [
    { rel: 'pages/TextCodingView.tsx', needle: 'next uncoded', what: "the status bar's shortcut hint" },
    { rel: 'components/observations/ClipTimeline.tsx', needle: 'next gap', what: "the timeline's key hints" },
  ]

  it('collapses each hint with `sr-only`, never `hidden`', () => {
    for (const { rel, needle, what } of SITES) {
      const line = code(rel).find(l => l.includes(needle))
      expect(line, `${rel}: the line carrying ${what} is gone — re-point this scan`).toBeTruthy()

      // The whole point of #717: `hidden` drops it out of the accessibility tree.
      expect(
        HIDDEN_AT_BREAKPOINT.test(line!),
        `${rel}: ${what} collapses with \`hidden\`, which removes it from the accessibility `
          + 'tree. Use `sr-only md:not-sr-only` (#717).',
      ).toBe(false)
    }
  })

  it('the collapse is breakpoint-scoped, so the stated minimum window is untouched', () => {
    // Both sites must RESTORE above the breakpoint — a bare `sr-only` would hide
    // the hint at every width, which is a different (and worse) change than the
    // one that was measured.
    const textCoding = code('pages/TextCodingView.tsx').find(l => l.includes('next uncoded'))!
    expect(textCoding).toMatch(/\bsr-only\b/)
    expect(textCoding).toMatch(/\bmd:not-sr-only\b/)

    const timelineHints = code('components/observations/ClipTimeline.tsx')
      .find(l => l.includes('sr-only') && l.includes('md:not-sr-only'))
    expect(
      timelineHints,
      'ClipTimeline no longer wraps its key hints in a breakpoint-scoped `sr-only` span',
    ).toBeTruthy()
  })

  it('the timeline lane stack is bounded below `md` and SCROLLS rather than clipping', () => {
    // ⚠️ `overflow-y-auto`, never `hidden`: a bounded stack that clips would hide
    // clips in the lower lanes — the very defect being fixed, one level down.
    const track = code('components/observations/ClipTimeline.tsx').find(l => l.includes('overflow-x-auto'))
    expect(track, 'the ClipTimeline scroll container moved — re-point this scan').toBeTruthy()
    expect(track).toMatch(/max-h-\d+/)
    expect(track).toMatch(/overflow-y-auto/)
    expect(track).toMatch(/md:overflow-y-hidden/)
    expect(track).toMatch(/md:max-h-none/)
  })

  it('the VideoPane opens collapsed below `md` only when nothing is stored', () => {
    const src = stripComments(read('components/VideoPane.tsx'))
    // A stored preference must still win, so the narrow default belongs AFTER the
    // localStorage read, in the fallback — not in place of it.
    expect(src).toMatch(/narrowViewport\(\)\s*\?\s*'collapsed'\s*:\s*'m'/)
    const readIdx = src.indexOf('localStorage.getItem(storageKey')
    const defaultIdx = src.indexOf('narrowViewport() ?')
    expect(readIdx, 'VideoPane no longer reads a stored mode').toBeGreaterThan(-1)
    expect(
      defaultIdx > readIdx,
      'the narrow-viewport default must be the FALLBACK, so a stored preference wins',
    ).toBe(true)
    // jsdom has no matchMedia; the guard must not throw the pane's initializer.
    expect(src).toMatch(/typeof window\.matchMedia !== 'function'/)
  })
})

/**
 * #937 — the breadcrumb painted OVER the action cluster, and no overflow metric
 * could see it.
 *
 * 🔴 **THE MEASUREMENT THAT CLEARED THIS ROW IS THE ONE THAT MISSED IT.** #830(a)
 * and #899 both read `scrollWidth` and both reported the rail clean at 640px —
 * correctly, because the row did not overflow. It did not overflow because two
 * SIBLINGS OVERLAPPED: measured at 640×360, the crumb *Documents* ran x=274–347
 * while the action cluster begins at x=276, so *Search* (276–306) and
 * *Participants* (310–340) were painted over. **An overflow metric cannot see an
 * overlap** — #894's lesson on the other axis. Verify this one with element BOXES.
 *
 * 🔴 **The container was ALREADY the flexible child and was already doing its job.**
 * Auditing for the absence of #718's remedy would have been a false negative here,
 * exactly as it was in #830(a). What was missing sat one level DOWN: each crumb's
 * wrapper carried flexbox's default `min-width: auto`, so the container shrank while
 * its contents refused to, and nothing clipped the difference.
 *
 * ⚠️ jsdom computes no layout, so these pin the TECHNIQUE. **Re-drive at 640×360 and
 * read the boxes** after touching the rail.
 */
describe('#937 — the breadcrumb yields and clips instead of overlapping', () => {
  it('the breadcrumb container clips as well as flexes', () => {
    // BOTH halves, and #894 refuted each alone: granting the collapse without an
    // overflow turns a spill into an OVERLAP (which reads as corrupted text, worse
    // than clipped text); clipping without granting the collapse amputates the crumb
    // instead of ellipsizing it.
    expect(read('components/TopRail.tsx'), 'the flexible breadcrumb child must also clip')
      .toMatch(/min-w-0 flex-1 overflow-hidden/)
  })

  it('every crumb wrapper can shrink', () => {
    // The defect: `<span className="flex items-center">` per crumb with no min-w-0,
    // so the `truncate max-w-[110px]` inside it never got the chance to fire.
    const wrappers = code('components/TopRail.tsx').filter(l => /<span key=\{crumb\./.test(l))
    expect(wrappers.length, 'the crumb wrapper was not found — has the rail moved?')
      .toBeGreaterThanOrEqual(1)
    for (const line of wrappers) expect(line).toMatch(/min-w-0/)
  })

  it('the path separators stay rigid', () => {
    // The characters are what should be spent under pressure, not the separators
    // that say this is a path at all.
    const seps = code('components/TopRail.tsx').filter(l => /text-white\/20/.test(l))
    expect(seps.length).toBeGreaterThanOrEqual(1)
    for (const line of seps) expect(line).toMatch(/shrink-0/)
  })

  it('both truncating crumb variants carry their full text in a title', () => {
    // Both variants truncate and only the non-link one had a `title`, so a truncated
    // project name could not be read at all.
    // ⚠️ Counted over the WHOLE source, not per line: the first draft of this
    // assertion filtered lines containing `max-w-[110px]` and demanded `title=` on
    // the same line — which the `<Link>` variant fails purely because its attributes
    // are formatted across several lines. A line is not an element.
    const src = read('components/TopRail.tsx')
    const truncating = src.match(/max-w-\[110px\]/g) ?? []
    const titled = src.match(/title=\{crumb\.label\}/g) ?? []
    expect(truncating.length, 'expected both crumb variants').toBe(2)
    expect(titled.length, 'each truncating crumb needs its own title').toBe(2)
  })
})

/**
 * #998 — the panel rail at a short viewport.
 *
 * MEASURED on the conversation workbench at 640×360 with a code set rendered:
 * the rail sat at x=470..790, i.e. 150px past the right edge (226px in the
 * state the a11y sweep filed) with no scroll anywhere, and the Codes panel's
 * code list was 0px while holding 1,563px. After: rail at 320..640, code list
 * 180px, 0 off-screen code-set values. The stated minimum window is unchanged —
 * at 1280×720 the panels still measure 275/138/138 with `min-height: 0px`.
 *
 * ⚠️ jsdom computes no layout, so every assertion here pins TECHNIQUE only.
 * Re-drive at 640×360 AND 1280×720 after touching a rail.
 *
 * ⚠️ STATED RESIDUAL: the list population is derived from `ref={listRef}`, so a
 * future rail panel that scrolls some other element escapes this scan.
 * `TextNotesPanel` is already such a case and is safe for its own reason (an
 * unconditional `max-h-[30vh]`), which is why it is asserted by name below.
 */
describe('#998 — the panel rail yields at a short viewport instead of starving', () => {
  /** The rail pages, re-derived rather than listed (#730). */
  const railPages = srcFilesContaining('<CollapsiblePanel')

  it('the population is the four rails, found rather than assumed', () => {
    expect(railPages.length, 'expected the four pages that render a panel rail').toBe(4)
    for (const rel of ['pages/CodingWorkbench.tsx', 'pages/DocumentCodingWorkbench.tsx',
      'pages/ObservationWorkbench.tsx', 'pages/TextCodingView.tsx']) {
      expect(railPages, `${rel} renders a rail and must be scanned`).toContain(rel)
    }
  })

  it('both halves of the height rule live in ONE constant', () => {
    // #721/#830(a)'s rule: the base and the collapse arm cannot be separated, or
    // one of them is edited without the other. `min-h-0` is what keeps a panel a
    // bounded box whose list scrolls internally at a NORMAL viewport — measured
    // at 1280×720, an unconditional floor made the column scroll 900px of content
    // in 550px, i.e. it would regress the stated minimum window.
    const src = stripComments(read('components/CollapsiblePanel.tsx'))
    expect(src, 'the normal-viewport half').toMatch(/PANEL_EXPANDED = '[^']*\bmin-h-0\b/)
    expect(src, 'the short-viewport half').toMatch(/PANEL_EXPANDED = '[^']*max-height:480px\)\]:min-h-\[auto\]/)
    // 480px is the house short-viewport breakpoint (`LoadStatus.tsx`), reused
    // rather than a second one invented.
    expect(stripComments(read('components/LoadStatus.tsx')),
      'the breakpoint this one is borrowed from has moved').toMatch(/max-height:480px/)
  })

  it('no rail re-inlines the height rule it is supposed to import', () => {
    // THE regression this guard exists for: a page going back to a bare
    // `min-h-0`, which reads as correct and silently restores the 0px panel.
    for (const rel of railPages) {
      const src = stripComments(read(rel))
      expect(src, `${rel} must import the shared rule`).toMatch(/PANEL_EXPANDED/)
      expect(src, `${rel} re-inlines min-h-0 instead of using PANEL_EXPANDED`)
        .not.toMatch(/'flex-(?:\[2\]|1) min-h-0'/)
    }
  })

  it('every rail column can scroll once its panels claim their height', () => {
    // Three of the four were `overflow-hidden` and the document one declared no
    // overflow at all, so the over-subscribed state was invisible or a spill.
    //
    // ⚠️ THE FIRST DRAFT OF THIS ASSERTION MATCHED THE WHOLE FILE AND A PLANTED
    // MUTANT SURVIVED IT: removing `PANEL_RAIL_SCROLL` from the column left the
    // IMPORT behind, and an import is not a use. Match the column's own line.
    // ⚠️ The width is what identifies the column, and the first draft used
    // `shrink-0` instead — which `flex-shrink-0` on the COLLAPSED icon rail also
    // contains, so the count assertion failed at 2 and named the right cause.
    for (const rel of railPages) {
      const columns = code(rel).filter(l =>
        l.includes('bg-mm-surface') && /\bw-(?:80|72)\b/.test(l) && l.includes('flex flex-col'))
      expect(columns.length, `${rel}'s rail column was not found — has the rail moved?`).toBe(1)
      expect(columns[0], `${rel}'s rail column cannot scroll`).toMatch(/PANEL_RAIL_SCROLL/)
      expect(columns[0], `${rel}'s rail column still clips its own overflow`)
        .not.toMatch(/\boverflow-hidden\b/)
    }
    expect(stripComments(read('components/CollapsiblePanel.tsx')))
      .toMatch(/PANEL_RAIL_SCROLL = '[^']*overflow-y-auto/)
  })

  it('every growable rail list carries a height bound', () => {
    // #894's rule: cap the thing that GROWS (the list), never the section, whose
    // chrome is fixed. Capping the panel instead was built and measured — under a
    // two-code-set strip the list came back at 8px.
    // #1040 — the needle is checked in the RAW text before any file is stripped.
    // Stripping only REMOVES text, so a raw miss can never hide a stripped hit;
    // stripping all ~280 pages to find six cost ~2 s and timed out under load.
    const NEEDLE = 'ref={listRef} className='
    const scrollers = sourceFiles({ ext: 'tsx', floor: 250 })
      .map(srcRel)
      .filter(rel => read(rel).includes(NEEDLE))
      .flatMap(rel => code(rel)
        .filter(l => l.includes(NEEDLE))
        .map(line => ({ rel, line })))
    expect(scrollers.length, 'the listRef scroller population vanished — has the pattern moved?')
      .toBeGreaterThanOrEqual(6)
    for (const { rel, line } of scrollers) {
      expect(line, `${rel}'s list can be starved to 0px`)
        .toMatch(/PANEL_SCROLLER|max-h-/)
    }
    // The two that solved this before #998 and are deliberately left alone: an
    // unconditional cap is right there and wrong for the four, which would then
    // shorten on a tall monitor where nothing is wrong.
    expect(read('components/TextCodePanel.tsx')).toMatch(/max-h-\[50vh\]/)
    expect(read('components/TextNotesPanel.tsx')).toMatch(/max-h-\[30vh\]/)
  })

  it('the conversation transcript column grants the collapse AND clips', () => {
    // #937's pairing, and each half was refuted alone. Without `min-w-0` this
    // column holds its 470px min-content and pushes the 320px rail off-screen;
    // without the clip its header gutters run to x=443 over a 320px column, kept
    // off the rail only by the rail being an opaque later sibling.
    const line = code('pages/CodingWorkbench.tsx')
      .find(l => l.includes('flex-1') && l.includes('border-r bg-mm-surface'))
    expect(line, 'the transcript column was not found — has the workbench moved?').toBeTruthy()
    expect(line).toMatch(/min-w-0/)
    expect(line).toMatch(/overflow-x-hidden/)
  })

  it("the scan can still see the technique it bans", () => {
    // A self-check per NARROWING (#814): without it a broken matcher reports zero
    // offenders and passes by finding nothing.
    const planted = "className={panelStates.codes.collapsed ? '' : 'flex-[2] min-h-0'}"
    expect(planted).toMatch(/'flex-(?:\[2\]|1) min-h-0'/)
    expect("className={cn('flex-[2]', PANEL_EXPANDED)}").not.toMatch(/'flex-(?:\[2\]|1) min-h-0'/)
  })
})

/**
 * #1180 — the analysis sidebars have a PIXEL floor, and it fits under their ceiling.
 *
 * Both pages sized the sidebar in percent only (22 / min 15 / max 32), so at 640×360
 * it was 136 px and the group detail's button wrapped to three lines. Measured on the
 * live page at 640: 136 → 200 px, the main area 483 → 419. jsdom computes no layout,
 * so this pins TECHNIQUE: one shared size object, a px minimum, and the arithmetic
 * that keeps that minimum below the percentage maximum at the narrowest group.
 */
describe('#1180 — the analysis sidebars have a pixel floor under their ceiling', () => {
  it('the floor is pixels and the ceiling, as a percentage of the narrowest group, is above it', async () => {
    const { ANALYSIS_SIDEBAR_PANEL, NARROWEST_ANALYSIS_GROUP_PX } = await import('./analysis-sidebar')
    // react-resizable-panels: a string ending `px` is pixels; a unit-less string is percent.
    expect(ANALYSIS_SIDEBAR_PANEL.minSize).toMatch(/^\d+px$/)
    expect(ANALYSIS_SIDEBAR_PANEL.maxSize).toMatch(/^\d+$/)
    const floorPx = parseInt(ANALYSIS_SIDEBAR_PANEL.minSize, 10)
    const ceilingPx = (Number(ANALYSIS_SIDEBAR_PANEL.maxSize) / 100) * NARROWEST_ANALYSIS_GROUP_PX
    // 32% of 623 is 199 — a ceiling BELOW a 200-px floor. That inversion is the trap.
    expect(floorPx, `min ${floorPx}px exceeds max ${ceilingPx.toFixed(0)}px at a ${NARROWEST_ANALYSIS_GROUP_PX}px group`)
      .toBeLessThanOrEqual(ceilingPx)
    expect(NARROWEST_ANALYSIS_GROUP_PX).toBe(623)
  })

  it('the sidebar holds its PIXEL width across a window resize, so the floor cannot ratchet it', async () => {
    // Measured: with the default relative behaviour, a visit at 640 raised the stored
    // 22% to 32% and the sidebar came back ~410 px wide at 1280.
    const { ANALYSIS_SIDEBAR_PANEL, ANALYSIS_DEFAULT_LAYOUT } = await import('./analysis-sidebar')
    expect(ANALYSIS_SIDEBAR_PANEL.groupResizeBehavior).toBe('preserve-pixel-size')
    expect(ANALYSIS_DEFAULT_LAYOUT.sidebar).toBe(Number(ANALYSIS_SIDEBAR_PANEL.defaultSize))
    expect(ANALYSIS_DEFAULT_LAYOUT.sidebar + ANALYSIS_DEFAULT_LAYOUT.main).toBe(100)
  })

  it('both analysis pages size the sidebar from the ONE object, with no literal of their own', () => {
    const pages = ['pages/AnalysisView.tsx', 'pages/QualitativeAnalysisView.tsx']
    for (const rel of pages) {
      const src = stripComments(read(rel))
      const panels = src.match(/<Panel\s+id="sidebar"[^>]*>/g) ?? []
      expect(panels, `${rel}: the sidebar Panel was not found — has it moved?`).toHaveLength(1)
      expect(panels[0]).toContain('{...ANALYSIS_SIDEBAR_PANEL}')
      expect(panels[0]).not.toMatch(/\b(?:minSize|maxSize|defaultSize|groupResizeBehavior)=/)
      // A first visit has no stored layout; without one handed in, the library sized
      // the floor against a ~568-px mount-time group and opened the sidebar at 449 px.
      expect(src).toMatch(/defaultLayout=\{defaultLayout \?\? ANALYSIS_DEFAULT_LAYOUT\}/)
    }
  })

  it('no default OptionRow puts a checkbox beside its label — it ran off a 200-px sidebar', () => {
    // MEASURED at the floor: "Show individual variables" kept its width and the
    // control column squeezed to 0, so "Split by variable" ran 72 px past the edge.
    // A Select truncates; a checkbox's text cannot. Such a row is `fullWidth`.
    const files = sourceFiles({ ext: 'tsx', floor: 100 }).filter(f => readFileSync(f, 'utf8').includes('<OptionRow'))
    expect(files.length, 'the OptionRow call sites vanished — has it moved?').toBeGreaterThanOrEqual(2)
    const offenders: string[] = []
    let rows = 0
    for (const abs of files) {
      const src = stripComments(readFileSync(abs, 'utf8'))
      for (const m of src.matchAll(/<OptionRow\b([^>]*)>([\s\S]*?)<\/OptionRow>/g)) {
        rows++
        if (!/\bfullWidth\b/.test(m[1]) && /type="checkbox"|<Checkbox\b|<Switch\b/.test(m[2])) {
          offenders.push(`${srcRel(abs)}: ${m[1].trim().slice(0, 60)}`)
        }
      }
    }
    expect(rows, 'the scan found no OptionRow bodies — has the shape changed?').toBeGreaterThanOrEqual(20)
    expect(offenders).toEqual([])
  })

  it("the group detail's indent leaves the button room at the floor", () => {
    // 58 px of chrome (pl-8 + pr-3 + ml-3 + the rule) left Create scale score 111 of
    // the 113 px it needs at 200; pl-4 + ml-2 gives back 20.
    const src = stripComments(read('components/analysis/DomainPickerDetail.tsx'))
    const cls = src.match(/data-testid=\{`domain-picker-detail-\$\{domain\.id\}`\}\s*className="([^"]+)"/)
    expect(cls, 'the detail container was not found — has it moved?').toBeTruthy()
    expect(cls![1]).toMatch(/\bpl-4\b/)
    expect(cls![1]).toMatch(/\bml-2\b/)
    expect(cls![1]).not.toMatch(/\bpl-8\b|\bml-3\b/)
  })
})
