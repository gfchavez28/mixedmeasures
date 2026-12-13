/**
 * #1903 — the compact rail shows one crumb, and a dataset's Variables view named
 * only "Variables" while its Data view named the dataset. The leaf now names both.
 */
import { describe, it, expect } from 'vitest'
import { compactLeafLabel, deriveBreadcrumbs } from './breadcrumbs'

/** The layout fills an entity crumb's empty label; this does the same for a test. */
function filled(pathname: string, entity: string) {
  return deriveBreadcrumbs(pathname, 'Ferncrest', 1).map(c => (c.label === '' ? { ...c, label: entity } : c))
}

describe('#1903 — the compact rail names the dataset on both views', () => {
  it('the Variables view reads "‹dataset› · Variables"', () => {
    expect(compactLeafLabel(filled('/projects/1/datasets/4/variables', 'Student Assessments')))
      .toBe('Student Assessments · Variables')
  })

  it('the Append page reads "‹dataset› · Append"', () => {
    expect(compactLeafLabel(filled('/projects/1/datasets/4/append', 'Student Assessments')))
      .toBe('Student Assessments · Append')
  })

  it('the Data view reads the dataset, as before (the positive control)', () => {
    expect(compactLeafLabel(filled('/projects/1/datasets/4', 'Student Assessments'))).toBe('Student Assessments')
  })

  it('an unresolved leaf shows nothing, and an unresolved dataset shows the sub-view alone', () => {
    expect(compactLeafLabel(deriveBreadcrumbs('/projects/1/datasets/4', 'Ferncrest', 1))).toBeUndefined()
    expect(compactLeafLabel(deriveBreadcrumbs('/projects/1/datasets/4/variables', 'Ferncrest', 1))).toBe('Variables')
  })

  it('a leaf that is not a dataset sub-view is never prefixed', () => {
    expect(compactLeafLabel(deriveBreadcrumbs('/projects/1/analysis/ratings', 'Ferncrest', 1))).toBe('Ratings')
  })
})
