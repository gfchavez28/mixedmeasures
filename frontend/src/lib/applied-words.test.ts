/**
 * ROADMAP row 62, D407 — a code is APPLIED to a person; a person does not "use" one. The
 * participant table says *Applied / Not applied*, and every sentence about the same fact says
 * it that way: the comparison, its exports and the joint display.
 *
 * Asked of what each function RETURNS, not of the source. *Unused codes* (the Codebook, the
 * comparison's hidden rows) is about a code nobody applied at all, and stays.
 */
import { describe, expect, it } from 'vitest'
import type { DemographicComparisonResponse, JointDisplayCaseFacts } from '@/lib/api'
import { ciCaveat } from './ci-label'
import { noCodingNote } from './coding-completeness'
import { comparisonMethodNote, describeOmittedTest } from './comparison-basis'
import { caseCodeText } from './joint-display-cases'
import * as W from './joint-display-vocabulary'
import { absentHeading } from './participant-codes'
import { describeUndefined } from './stat-format'

const basis = { unit: 'participant', test_omitted_reason: 'no_variance', tested_groups: [], grouping_codes: [] }
const facts = (used: boolean) => ({
  has_material: true, coded: true, codes: [{ code_id: 3, passages: used ? 2 : 0, used }],
}) as unknown as JointDisplayCaseFacts
const eight = { role: null, people: 8, without_coding: 0, codes: [] }

const SENTENCES: Record<string, string | null | undefined> = {
  'the method note': comparisonMethodNote({ basis, codes: [], groups: [] } as unknown as DemographicComparisonResponse),
  'a code not tested': describeOmittedTest('no_variance'),
  'an odds ratio with no value': describeUndefined('zero_cell'),
  'the difference’s interval': ciCaveat('newcombe_hybrid_score'),
  'people with no coding': noCodingNote([['A', 1]], 'every'),
  'a case it was applied to': caseCodeText(facts(true), 3, 'codes'),
  'an answer it was applied to': caseCodeText(facts(true), 3, 'text_codes'),
  'a case it was not': caseCodeText(facts(false), 3, 'codes'),
  'a rule’s yes': W.RULE_CODE_PRESENT_TEXT,
  'a rule’s no': W.RULE_CODE_ABSENT_TEXT,
  'the rule’s field': W.ruleFieldLabel(1, 'applied'),
  // Row 63 — one person's page.
  'codes their group has and they do not': absentHeading({ value: 'role', group: eight }),
  'codes everyone has and they do not': absentHeading({ value: 'everyone', group: eight }),
}

describe('a code is applied, never "used"', () => {
  it.each(Object.entries(SENTENCES))('%s', (_where, sentence) => {
    expect(sentence).toMatch(/\bappl(ied|y)\b/)
    expect(sentence).not.toMatch(/\bus(e|ed|es|ing)\b/)
  })

  it('a case reads as the participant table does, with its passages where it has them', () => {
    expect(caseCodeText(facts(true), 3, 'codes')).toBe('applied (2 passages)')
    expect(caseCodeText(facts(true), 3, 'text_codes')).toBe('applied')
    expect(caseCodeText(facts(false), 3, 'codes')).toBe('not applied')
  })
})
