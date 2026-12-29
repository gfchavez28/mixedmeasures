import type {
  CodeVariableProgress, CodeVariablesChoice, CodeVariableSource, CodeVariablesPreview,
  CodeVariablesState, CodingMark, CodingMarkSource,
} from '@/lib/api'
import { countLabel, listNames, plural } from '@/lib/format'
import { markState } from '@/lib/fully-coded'

/**
 * ROADMAP row 62 — the setup window's rules and words: which codes become participant
 * variables, what the researcher has finished coding, and who that fills in.
 *
 * Who is filled in is the SERVER's answer (`POST …/code-variables/preview`). Nothing here
 * works it out: the rule (every piece of a person's material, one mark for a whole synonym
 * group, answers added since) lives in `services/code_variables.py` alone.
 */

export type SourceKey = string
export const sourceKey = (s: CodingMarkSource): SourceKey => `${s.source_type}:${s.source_id}`

/** Whose coding: the team's, one coder by id, the one already chosen whom a blind viewer is not
 *  told of (`coder_hidden`), or one who did not come with the project's file. */
export type Whose = 'team' | 'unnamed' | 'gone' | number

/** What the window holds while it is open. Only what was TOUCHED is in `ticks`, so a source
 *  nobody touched is never written. */
export interface Draft {
  ticks: ReadonlyMap<SourceKey, boolean>
  questions: ReadonlySet<number>
  codes: ReadonlySet<number>
  whose: Whose
}

/**
 * The draft the window opens on.
 *
 * Questions (D406): as saved; and before anything was chosen, those already holding coding —
 * otherwise one question nobody means to code would leave everyone blank.
 */
export function openingDraft(state: CodeVariablesState): Draft {
  const first = state.code_ids.length === 0
  return {
    ticks: new Map(),
    questions: new Set(state.sources
      .filter(s => s.source_type === 'dataset_column' && (s.counted || (first && s.has_coding === true)))
      .map(s => s.source_id)),
    codes: new Set(state.code_ids),
    whose: state.basis === 'team_decision' ? 'team'
      : state.coder_id ?? (state.coder_hidden ? 'unnamed' : 'gone'),
  }
}

/** A source's box: the press this window holds, else the stored mark. `'indeterminate'` is a
 *  mark that stands and does not cover everything that is here now. */
export function tickState(
  source: CodingMarkSource, draft: Draft, marks: ReadonlyMap<SourceKey, CodingMark>,
): boolean | 'indeterminate' {
  const key = sourceKey(source)
  const pressed = draft.ticks.get(key)
  if (pressed !== undefined) return pressed
  const state = markState(marks.get(key))
  return state === 'check' ? 'indeterminate' : state === 'marked'
}

/**
 * #2233 — whether the viewer's own mark finishes a source for the `chosen` codes. Asked only while colleagues'
 * work is hidden, when the server does not say what holds anybody (`FinishedSourcesList`'s `waiting`); then the
 * viewer's marks are all there is to go by. `services/coding_marks.py`'s rule: every chosen code listed, with
 * every code that counts as one with it, and no answer that is new.
 */
export function ownMarkFinishes(
  mark: CodingMark | undefined, chosen: ReadonlySet<number>, synonyms: CodeVariablesState['synonyms'],
): boolean {
  if (!mark || mark.new_answers > 0 || chosen.size === 0) return false
  const needed = new Set([...chosen, ...synonyms.filter(group => group.some(id => chosen.has(id))).flat()])
  return !mark.codes_to_check.some(code => needed.has(code.id))
}

/** Press sources. One pressed back to where it started is untouched again, and nothing is
 *  written for it — so a part-covering mark goes to "checked again" and back to as it stands. */
export function press(
  draft: Draft, sources: readonly CodingMarkSource[], marks: ReadonlyMap<SourceKey, CodingMark>,
  ticked: boolean,
): Draft {
  const ticks = new Map(draft.ticks)
  for (const source of sources) {
    const key = sourceKey(source)
    if (ticked === (markState(marks.get(key)) === 'marked')) ticks.delete(key)
    else ticks.set(key, ticked)
  }
  return { ...draft, ticks }
}

const parseKey = (key: SourceKey): CodingMarkSource => {
  const [type, id] = key.split(':')
  return { source_type: type as CodingMarkSource['source_type'], source_id: Number(id) }
}

/** The request the draft is. Sorted, so the same choice is the same query key. */
export function choiceOf(draft: Draft): CodeVariablesChoice {
  const ticked = (want: boolean) =>
    [...draft.ticks].filter(([, t]) => t === want).map(([k]) => k).sort().map(parseKey)
  const ascending = (ids: ReadonlySet<number>) => [...ids].sort((a, b) => a - b)
  return {
    code_ids: ascending(draft.codes),
    question_ids: ascending(draft.questions),
    basis: draft.whose === 'team' ? 'team_decision' : 'one_coder',
    ...(typeof draft.whose === 'number' ? { coder_id: draft.whose } : {}),
    mark: ticked(true),
    unmark: ticked(false),
  }
}

/** Is there anything to save? Which questions count and whose coding is used say how the
 *  variables are worked out, so with no code chosen they are nothing on their own. */
export function isChanged(draft: Draft, opened: Draft): boolean {
  const same = (a: ReadonlySet<number>, b: ReadonlySet<number>) =>
    a.size === b.size && [...a].every(x => b.has(x))
  return draft.ticks.size > 0 || !same(draft.codes, opened.codes)
    || (draft.codes.size > 0
      && (draft.whose !== opened.whose || !same(draft.questions, opened.questions)))
}

// ── Who is filled in ─────────────────────────────────────────────────────────

export const everyone = (p: CodeVariableProgress): number =>
  p.fully_coded + p.partly + p.unfinished + p.no_material

/** "24 of 30 participants are fully coded. The other 6 are blank." — the toasts (D402: every
 *  refresh says it). */
export function progressSentence(p: CodeVariableProgress): string {
  const total = everyone(p)
  const blank = p.unfinished + p.no_material
  const joined = p.on_a_joined_turn ?? 0
  const lead = `${p.fully_coded} of ${countLabel(total, 'participant is', 'participants are')} fully coded.`
  const rest = [
    p.partly > 0 && `${p.partly} ${plural(p.partly, 'is', 'are')} filled in for some codes only.`,
    blank > 0 && (p.fully_coded + p.partly === 0
      ? `Everyone is blank.`
      : `The other ${blank === 1 ? 'one is' : `${blank} are`} blank.`),
    // #2164: nothing left to finish there, so the count alone would send them looking.
    joined > 0 && `${joined} ${plural(joined, 'has', 'have')} a code on a turn joined with someone else’s, `
      + `so ${plural(joined, 'that answer is', 'those answers are')} blank.`,
  ].filter(Boolean)
  return [lead, ...rest].join(' ')
}

/** "filled in" — and where somebody has only some of the codes, what the number counts. */
export const filledInWords = (p: CodeVariableProgress): string =>
  p.partly > 0 ? 'filled in for every code' : 'filled in'

/**
 * Why the rest are blank, by name. `sources` is the window's own list, so a name is the one
 * beside its box.
 *
 * ⚠️ Two reasons, kept apart by the server. A source marked before a code was added leaves the
 * other codes filled in: named among the unfinished, it would be blamed for blanks it is not
 * the cause of.
 */
export function blankReasons(
  preview: Pick<CodeVariablesPreview, 'progress' | 'unfinished' | 'partly_finished'>,
  sources: readonly CodeVariableSource[],
): string[] {
  const p = preview.progress
  if (!p) return []
  const because = (held: readonly CodingMarkSource[] | null, one: string, many: string) => {
    const keys = new Set((held ?? []).map(sourceKey))
    const names = sources.filter(s => keys.has(sourceKey(s))).map(s => s.name)
    return names.length > 0 ? `: ${listNames(names)} ${plural(names.length, one, many)}.` : '.'
  }
  return [
    p.unfinished > 0 && `${p.unfinished} ${plural(p.unfinished, 'stays', 'stay')} blank`
      + because(preview.unfinished, 'isn’t finished', 'aren’t finished'),
    p.partly > 0 && `${p.partly} ${plural(p.partly, 'is', 'are')} filled in for some of these codes only`
      + because(preview.partly_finished, 'has codes to check', 'have codes to check'),
    p.no_material > 0
      && `${p.no_material} ${plural(p.no_material, 'has', 'have')} nothing to code, so ${plural(p.no_material, 'that person stays', 'they stay')} blank.`,
  ].filter((s): s is string => Boolean(s))
}

/** D402's residual, said where it applies. */
export const BLANK_BIAS_NOTE =
  'If the people left blank differ from the rest, shares based on these variables can be off.'

// ── The footer ───────────────────────────────────────────────────────────────

/** "Adds 4 variables to the participant table · marks 2 sources as fully coded". Where only the
 *  questions or whose coding moved, that the same variables are worked out another way: a line
 *  beside *Save changes* is never empty once the server has answered. */
export function savingSentence(
  preview: Pick<CodeVariablesPreview, 'columns_added' | 'columns_removed'> | undefined, draft: Draft,
): string {
  const added = preview?.columns_added ?? 0
  const removed = preview?.columns_removed ?? 0
  const marks = [...draft.ticks.values()].filter(Boolean).length
  const unmarks = draft.ticks.size - marks
  const variables = (n: number) => countLabel(n, 'variable', 'variables')
  const parts = [
    added > 0 && `adds ${variables(added)} to the participant table`,
    removed > 0 && `removes ${added > 0 ? removed : `${variables(removed)} from the participant table`}`,
    marks > 0 && `marks ${countLabel(marks, 'source', 'sources')} as fully coded`,
    unmarks > 0 && `removes your mark from ${countLabel(unmarks, 'source', 'sources')}`,
  ].filter(Boolean).join(' · ') || (preview ? 'changes how these variables are worked out' : '')
  return parts.charAt(0).toUpperCase() + parts.slice(1)
}

/** The button: what pressing it does, from what the table holds and what is chosen. */
export function saveLabel(state: CodeVariablesState, draft: Draft): string {
  if (draft.codes.size === 0 && state.code_ids.length > 0) return 'Remove variables'
  // With no code chosen yet, only a tick makes it something other than adding.
  return state.code_ids.length === 0 && (draft.codes.size > 0 || draft.ticks.size === 0)
    ? 'Add variables' : 'Save changes'
}

/** What the toast says once it is saved. */
export function savedSentence(
  saved: { columns_added: number; columns_removed: number; progress: CodeVariableProgress | null },
): string {
  const variables = (n: number) => countLabel(n, 'variable', 'variables')
  const did = [
    saved.columns_added > 0 && `Added ${variables(saved.columns_added)}.`,
    saved.columns_removed > 0 && `Removed ${variables(saved.columns_removed)}.`,
  ].filter(Boolean).join(' ') || 'Saved.'
  return saved.progress ? `${did} ${progressSentence(saved.progress)}` : did
}

// ── From a code to its comparison (D407) ─────────────────────────────────────

/** The comparison page with *Compare By* on this variable and no score chosen yet. */
export const scoresByCodePath = (projectId: number, columnId: number): string =>
  `/projects/${projectId}/analysis/quantitative?tab=rc&rcView=comparisons&compareBy=${columnId}`

export const COMPARE_BY_CODE_LABEL = 'Compare scores by this code'

/** Why a code cannot compare scores, to complete the item's name; null when it can. `hidden`: the
 *  answers would rest on colleagues' coding, and the viewer is blind to it. */
export function compareByCodeBlocked(
  code: { is_universal: boolean; is_active: boolean }, hidden: boolean,
): string | null {
  if (code.is_universal) return 'this code sets passages aside, so it says nothing about a participant'
  if (!code.is_active) return 'activate this code first'
  return hidden ? 'hidden while blind: it rests on your colleagues’ coding too' : null
}

// ── A blank cell in the Data view ────────────────────────────────────────────

/** What an empty code cell says (mockup 3 A). Only where *Fully coded* says *No*: a person with
 *  no material has nothing to finish, and the table says nothing of them. */
export const NOT_FINISHED_TEXT = 'not finished'

/** …and one whose code stands only on a turn joined with somebody else's (#2164). The turn is
 *  nobody's, so finishing changes nothing: giving it a speaker does. */
export const ON_A_JOINED_TURN_TEXT = 'on a joined turn'
