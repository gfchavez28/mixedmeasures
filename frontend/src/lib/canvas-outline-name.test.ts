import { describe, it, expect } from 'vitest'
import { outlineItemName } from './canvas-outline-name'

/**
 * #1839 — name-sweep run 18 read `button "Assessment outcomes Q N 0"`: the Q and N said the same
 * whether the section held that kind of material or not. The name now states each fact in the
 * hover tooltips' words. CanvasView is not rendered by any test, so the mount is checked in
 * Chrome's tree (the drive); this pins the words.
 */
describe('outlineItemName (#1839)', () => {
  it('states each badge, the missing tags and the count', () => {
    expect(outlineItemName('Assessment outcomes', 0, { hasQual: false, hasQuant: false, hasAnyTag: false }))
      .toBe('Assessment outcomes: no qualitative materials, no quantitative materials, no tags; 0 materials')
  })

  it('says what a section holds, and leaves out the tag mark when it has tags', () => {
    expect(outlineItemName('Implementation barriers', 2, { hasQual: true, hasQuant: false, hasAnyTag: true }))
      .toBe('Implementation barriers: qualitative materials, no quantitative materials; 2 materials')
    expect(outlineItemName('Survey trends', 3, { hasQual: false, hasQuant: true, hasAnyTag: true }))
      .toBe('Survey trends: no qualitative materials, quantitative materials; 3 materials')
  })

  it('one material is singular', () => {
    expect(outlineItemName('Intro', 1, null)).toBe('Intro, 1 material')
  })

  it('with integration hidden (or a non-theme section) it is the name and the count', () => {
    expect(outlineItemName('Introduction', 4, null)).toBe('Introduction, 4 materials')
  })

  it('the name starts with the visible section name (WCAG 2.5.3)', () => {
    const name = outlineItemName('Implementation barriers', 2, { hasQual: true, hasQuant: true, hasAnyTag: false })
    expect(name.startsWith('Implementation barriers')).toBe(true)
    expect(name).toContain('2 materials')
  })
})
