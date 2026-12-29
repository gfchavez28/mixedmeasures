/**
 * Every mount of `MagnitudeStrip` is KEYED on its target (#870 c).
 *
 * The strip initialises its cursor and its focus effect once. Mounted without a
 * `key`, a target swap on a live mount (click code A in the panel, then code B)
 * kept the old cursor and left focus on the button that was clicked — and the
 * next digit then went to the window chord layer. A `key` on
 * `(segmentId, codeId)` makes the swap a remount.
 *
 * A POPULATION scan, because the strip is mounted on more than one workbench
 * now (#868 b added the document one; #868 c/d the observation and text-coding
 * ones, #35 variant B the rating sweep) and the next mount must inherit the
 * rule without anyone remembering it. Self-checks: the mount count is asserted
 * non-empty, and the file list is derived, not typed.
 *
 * ⚠️ **A mount may key through `entryKey(...)` instead of a literal template**,
 * and that is a WIDENING made deliberately rather than a hole. The sweep's
 * target is a `(kind, id, code)` triple it must not re-derive at the mount —
 * `lib/rating-commit.ts` owns that identity, and a literal key there would be
 * a second derivation of the thing that module exists to single-source. The
 * contract the widening rests on is pinned separately, in
 * `lib/rating-commit.test.ts`: `entryKey` names the unit AND the code, a
 * segment and a dataset cell sharing an id do not collide, and one target
 * under two codes gives two keys. **Do not widen this further without a
 * contract test of the same shape.**
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { sourceFiles } from '@/test-support/source-tree'

// #1040 — computed ONCE, and a page is stripped only when its RAW text holds the
// tag (stripping removes text, so a raw miss can never hide a stripped mount).
// Stripping every page for each of four tests cost ~1.4 s.
let found: { file: string; tag: string }[] | null = null
function mounts(): { file: string; tag: string }[] {
  if (found) return found
  const out: { file: string; tag: string }[] = []
  // The pages directory, one level, and every component (#1949: the Ratings page's two mounts are in
  // `components/ratings/`), `.tsx` only — a mount is JSX. The walk and its floor live in
  // `sourceFiles()` (#729/#730).
  for (const abs of [
    ...sourceFiles({ root: 'pages', ext: 'tsx', floor: 10, recursive: false }),
    ...sourceFiles({ root: 'components', ext: 'tsx', floor: 100 }),
  ]) {
    const name = basename(abs)
    const raw = readFileSync(abs, 'utf-8')
    if (!raw.includes('<MagnitudeStrip')) continue
    const src = stripComments(raw, name)
    const re = /<MagnitudeStrip\b[\s\S]*?\/>/g
    for (const m of src.matchAll(re)) out.push({ file: name, tag: m[0] })
  }
  found = out
  return out
}

/** The Ratings page's two mounts: one entry at a time, and an entry opened in a list (#1949). */
const RATINGS_PAGE = ['RatingRow.tsx', 'RatingWalk.tsx']

describe('MagnitudeStrip mounts (#870 c)', () => {
  it('finds the mounts it exists to check — four workbenches, the Ratings page’s walk and its list', () => {
    const files = new Set(mounts().map(m => m.file))
    expect([...files].sort()).toEqual([
      'CodingWorkbench.tsx', 'DocumentCodingWorkbench.tsx', 'ObservationWorkbench.tsx',
      ...RATINGS_PAGE, 'TextCodingView.tsx',
    ])
  })

  it('every mount carries a key built from the target unit AND the code', () => {
    for (const { file, tag } of mounts()) {
      expect(tag, `${file}: the strip must be keyed on its target`).toMatch(/\bkey=\{/)
      // A key through the shared derivation satisfies the rule on its own —
      // see the header note and `lib/rating-commit.test.ts`.
      if (/key=\{entryKey\(/.test(tag)) continue
      // Otherwise it must name both halves literally. The unit is a segment on
      // three surfaces and a dataset cell on the fourth; either name satisfies
      // the rule, a bare code key does not.
      expect(tag, `${file}: the key must name the unit`).toMatch(/segmentId|clipId|valueId/)
      expect(tag, `${file}: the key must name the code`).toMatch(/code\.id/)
    }
  })

  /**
   * #1112 — every WORKBENCH mount shows the live code and remounts on a new
   * scale. Each held `ratingTarget = { unit, code }` and read the scale from that
   * copy, so a scale saved while the strip was open never reached it (measured:
   * saved step 0.5, strip still on step 1). The Ratings page's two mounts read it
   * through `rating-save.ts::onLiveScale`: their entries are snapshots, and the
   * codebook slide-out edits scales over them (`RatingSweep.lists-1949.test.tsx`).
   */
  it('every workbench mount reads the LIVE code and keys on the scale signature (#1112)', () => {
    const workbench = mounts().filter(m => !RATINGS_PAGE.includes(m.file))
    expect(workbench.length).toBe(4)
    for (const { file, tag } of workbench) {
      expect(tag, `${file}: the strip must not read the captured copy`).not.toMatch(/ratingTarget\.code\.(magnitude_scale|name)/)
      expect(tag, `${file}: the scale must come from the live code`).toMatch(/scale=\{ratingCode\.magnitude_scale\}/)
      expect(tag, `${file}: a new step must remount the strip`).toMatch(/key=\{`[^`]*\$\{scaleSignature\(ratingCode\.magnitude_scale\)\}`\}/)
      const src = stripComments(readFileSync(
        sourceFiles({ root: 'pages', ext: 'tsx', floor: 10, recursive: false }).find(f => basename(f) === file)!,
        'utf-8'), file)
      expect(src, `${file}: the live code comes from the shared helper`).toMatch(
        /const ratingCode = ratingTarget \? liveRatingCode\(ratingTarget\.code, codeMap\) : null/)
    }
  })

  /**
   * 🔴 #1965 — every workbench CLOSES its strip when the researcher moves to another source.
   * The routes are not keyed, so the page survives the move; an open strip stayed on the next
   * source's page, a click rated the old source's passage, and its undo read "previous" from the
   * new page's cache — null — and erased the stored rating. Each page clears `ratingTarget` in the
   * adjusted-while-rendering block that already resets its selection on a source change; Text
   * Coding, whose "source" is a list, a column or a record, keys its own block on all three. The
   * mounted proofs (each with a positive control) are in the four page test files' #1965 cases.
   */
  it('every workbench closes its strip on a move to another source (#1965)', () => {
    const RESET: Record<string, RegExp> = {
      'CodingWorkbench.tsx': /if \(selectionSourceId !== cid\) \{[^}]*setRatingTarget\(null\)/,
      'DocumentCodingWorkbench.tsx': /if \(selectionSourceId !== documentId\) \{[^}]*setRatingTarget\(null\)/,
      'ObservationWorkbench.tsx': /if \(selectionSourceId !== observationId\) \{[^}]*setRatingTarget\(null\)/,
      'TextCodingView.tsx': /if \(ratingPlace !== ratingPlaceKey\) \{[^}]*setRatingTarget\(null\)/,
    }
    // The population is DERIVED: every page holding strip state must be decided above.
    const holders = sourceFiles({ root: 'pages', ext: 'tsx', floor: 10, recursive: false })
      .filter(abs => readFileSync(abs, 'utf-8').includes('const [ratingTarget, setRatingTarget]'))
      .map(abs => basename(abs)).sort()
    expect(holders, 'a page holds a rating strip target this check has not decided').toEqual(Object.keys(RESET).sort())
    for (const file of holders) {
      const abs = sourceFiles({ root: 'pages', ext: 'tsx', floor: 10, recursive: false }).find(f => basename(f) === file)!
      const src = stripComments(readFileSync(abs, 'utf-8'), file)
      expect(src, `${file}: a source change must close the strip`).toMatch(RESET[file])
    }
    // Text Coding's key names the column AND the record, or a move between them keeps the strip.
    const tc = sourceFiles({ root: 'pages', ext: 'tsx', floor: 10, recursive: false }).find(f => basename(f) === 'TextCodingView.tsx')!
    expect(stripComments(readFileSync(tc, 'utf-8'), 'TextCodingView.tsx')).toMatch(
      /const ratingPlaceKey = `\$\{textsListKey\}\|\$\{viewMode === 'by_record' \? selectedRecordId : activeColumnId\}`/)
  })

  /**
   * 🔴 #2221 — …and when the researcher chooses another PASSAGE of the same source, through the one hook that
   * tells their choice from a playing recording's and from a filter's (`hooks/useScaleClosesOnChoice.test.tsx`).
   * Here: every page holding a scale calls it for its own target, sends its selection GESTURES through
   * `choose`, sends playback through `follow`, and has the scale name a passage that is not selected. What each
   * page then does is in the four page test files' #2221 cases.
   */
  it('every workbench closes its strip when another passage is chosen, and names one that is not selected (#2221)', () => {
    /** Each page's name for `choose`, and what must be handed it: a click, an arrow, Escape. */
    const WIRED: Record<string, { choose: string; gestures: RegExp[]; playback?: RegExp }> = {
      'CodingWorkbench.tsx': { choose: 'chooseSegments', playback: /onFollow=\{followRecording\}/, gestures: [
        /onSelectionChange=\{chooseSegments\}/, /onSelectionChange: chooseSegments/, /clearSelection: \(\) => chooseSegments\(\[\]\)/] },
      'DocumentCodingWorkbench.tsx': { choose: 'chooseSegments', gestures: [
        /onSelectionChange: chooseSegments/, /onRightClickSelect=\{\(\) => chooseSegments\(\[seg\.id\]\)\}/, /clearSelection: \(\) => chooseSegments\(\[\]\)/] },
      'ObservationWorkbench.tsx': { choose: 'chooseClips', playback: /onFollow: followRecording/, gestures: [
        /onSelectionChange: chooseClips,\s*scrollToIndex/, /onSelectionChange: chooseClips,\s*onFollow/, /clearSelection: \(\) => chooseClips\(\[\]\)/] },
      'TextCodingView.tsx': { choose: 'chooseTexts', gestures: [/onSelectionChange=\{chooseTexts\}/, /onSelectComment=\{[\s\S]{0,600}?chooseTexts\(\[dvId\]\)/] },
    }
    const pages = sourceFiles({ root: 'pages', ext: 'tsx', floor: 10, recursive: false })
      .filter(abs => readFileSync(abs, 'utf-8').includes('const [ratingTarget, setRatingTarget]'))
    expect(pages.map(abs => basename(abs)).sort(), 'a page holds a scale this check has not decided').toEqual(Object.keys(WIRED).sort())
    for (const abs of pages) {
      const file = basename(abs), src = stripComments(readFileSync(abs, 'utf-8'), file), { choose, gestures, playback } = WIRED[file]
      expect(src, `${file}: the hook is asked about this page's own scale`).toMatch(
        new RegExp(`choose: ${choose}\\b[^}]*\\} = useScaleClosesOnChoice\\(\\{[^}]*ratedId: ratingTarget\\?\\.(segmentId|clipId|valueId) \\?\\? null, closeScale`))
      for (const gesture of gestures) expect(src, `${file}: a choice goes through ${choose}`).toMatch(gesture)
      if (playback) expect(src, `${file}: playback's selections go through follow`).toMatch(playback)
      else expect(src, `${file}: a page that plays a recording must be decided here`).not.toMatch(/usePlayback\(|<TranscriptPanel/)
    }
    for (const { file, tag } of mounts().filter(m => !RATINGS_PAGE.includes(m.file))) {
      expect(tag, `${file}: the scale must be able to name its passage`).toMatch(/\bpassage=\{/)
    }
  })

  /**
   * 🔴 #2270 — the Ratings page's scale takes the keyboard and said only which code it was for. Its passage is
   * on screen already, so each mount points the scale at the element that draws the entry's words. ⚠️ Not
   * `passage`, which prints them in the header's budgeted line.
   */
  it('both mounts of the Ratings page name their passage by the words on screen (#2270)', () => {
    const page = mounts().filter(m => RATINGS_PAGE.includes(m.file))
    expect(page.map(m => m.file).sort()).toEqual(RATINGS_PAGE)
    for (const { file, tag } of page) {
      expect(tag, `${file}: the scale must be described by the passage`).toMatch(/\bpassageElementId=\{wordsId\}/)
      expect(tag, `${file}: the words are on screen already`).not.toMatch(/\bpassage=\{/)
      const abs = sourceFiles({ root: 'components', ext: 'tsx', floor: 100 }).find(f => basename(f) === file)!
      expect(stripComments(readFileSync(abs, 'utf-8'), file), `${file}: the id is on the words themselves`)
        .toMatch(/<(p|blockquote) id=\{wordsId\}[^>]*>\s*\{entry\.text \|\| /)
    }
  })

  it('the entryKey escape hatch is NARROW — only that call satisfies it', () => {
    // Falsifier: without this, widening the branch to any helper call would
    // pass silently and the rule would be gone rather than widened.
    const tag = '<MagnitudeStrip key={somethingElse(x)} />'
    expect(/key=\{entryKey\(/.test(tag)).toBe(false)
  })
})
