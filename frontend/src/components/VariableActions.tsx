import { ArrowLeftRight, FunctionSquare, RefreshCw, Settings2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { DatasetColumn } from '@/lib/api'
import { variableDeleteEndpoint, type VariableRulesRefusal } from '@/lib/dataset-constants'
import { swapNameLabelValues, swapNameLabelWords } from '@/lib/dataset-column-label'

/**
 * The per-variable controls that used to live only in the Data view's column
 * header popover (design note Decision E — the popover thinning).
 *
 * 🔴 **Why this exists before the removal, and not after.** E4's planned slab
 * was to THIN the popover, and the pre-implementation review found it blocked:
 * five affordances — demographic subtype, swap name↔label, Column details,
 * Edit formula, Recompute — had no home on the Variables view, so removing them
 * would have deleted features rather than relocated them. Homes first, removal
 * second.
 *
 * ⚠️ **The five are NOT one class, and that decided what moves.** Four are
 * property FORMS — they change what the variable IS, which is this view's whole
 * subject. `Recompute` is a VERB acting on state the Data view RENDERS (the
 * amber pulse on a stale computed column, `DatasetGridComponents.tsx`), so
 * sending a researcher to another screen to act on what is in front of them
 * would be worse than the duplication. Forms move; the verb stays on both.
 *
 * ⚠️ **This component DISPLAYS and DELEGATES; it owns no mutation.** The page
 * owns them, because two of these edits ride the undo stack and `useHistory`
 * lives there (E4). Keeping the markup here is what lets it be tested without
 * mounting ~1,900 lines behind six queries — the `definitionCard` pattern.
 */

// ── Demographic subtype ──────────────────────────────────────────────────────

/** The subtypes `PATCH …/columns/{id}/subtype` accepts. `''` clears it. */
const DEMOGRAPHIC_SUBTYPES = [
  { value: 'role', label: 'Role' },
  { value: 'gender', label: 'Gender' },
  { value: 'race', label: 'Race' },
  { value: 'age', label: 'Age' },
  { value: 'other', label: 'Other' },
] as const

// ── The actions row ──────────────────────────────────────────────────────────

export function VariableActions({
  column,
  onSubtypeChange,
  onSwapNameLabel,
  onOpenDetails,
  onDelete,
}: {
  column: DatasetColumn
  onSubtypeChange: (columnId: number, subtype: string | null) => void
  onSwapNameLabel: (column: DatasetColumn) => void
  /** Manual columns only — see the gate below. */
  onOpenDetails: (column: DatasetColumn) => void
  /** Optional so a surface that has no delete flow wired simply doesn't offer
   *  it, rather than offering a button that does nothing (#812). */
  onDelete?: (column: DatasetColumn) => void
}) {
  const canSwap = swapNameLabelValues(column) !== null
  // #575: "Variable details" saves through the manual-only PATCH, which 403s on
  // an imported column. The popover had this gate and its two SIBLING surfaces
  // did not — the Data view's context menu offered it for `manual || imported`,
  // and the analysis ColumnPicker offered it with no source test at all, so it
  // failed for every column in a corpus with no manual ones. Both were thinned
  // rather than gated; this is now the single entry point, so the gate is here.
  const isManual = column.source === 'manual'

  return (
    <div className="flex flex-wrap items-center gap-2 mt-3">
      {column.column_type === 'demographic' && (
        <label className="flex items-center gap-1.5 text-xs text-mm-text-secondary">
          <span>Subtype</span>
          {/* `|| null` and not `|| ''` — the endpoint distinguishes "no
              subtype" from a value, and an empty string would be stored as
              though it were one. */}
          <select
            value={column.demographic_subtype || ''}
            onChange={e => onSubtypeChange(column.id, e.target.value || null)}
            className="h-7 text-xs border border-mm-border-subtle rounded px-1.5 bg-mm-surface text-mm-text"
          >
            <option value="">No subtype</option>
            {DEMOGRAPHIC_SUBTYPES.map(s => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </label>
      )}

      <Button
        variant="outline"
        size="sm"
        className="h-7 text-xs gap-1"
        disabled={!canSwap}
        onClick={() => onSwapNameLabel(column)}
        title="The short name is the machine identifier; the label is the question wording."
      >
        <ArrowLeftRight className="w-3 h-3" aria-hidden="true" />
        {swapNameLabelWords(column)}
      </Button>

      {isManual && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs gap-1"
          onClick={() => onOpenDetails(column)}
        >
          <Settings2 className="w-3 h-3" aria-hidden="true" />
          Variable details...
        </Button>
      )}

      {/* #812 — the missing half of Decision B's asymmetry. This view can CREATE
          a variable (a derive, a computed column, a blank one) and had no way to
          remove one, so the first thing a researcher did after an experimental
          derive was leave the page they were working on.

          ⚠️ **Rendered only when something can actually delete it**, rather than
          greyed for everything else. The mode-disabled rule (#754) covers a
          control blocked by a state the researcher can CHANGE — an imported
          variable is not that: it is part of the file they brought in, there is
          no remedy on this screen, and 41 permanently-dead trash cans on an
          ordinary survey is noise that teaches nothing.

          ⚠️ **NOT on the properties grid's rows.** A per-row control costs a tab
          stop per row (#771/#785), and a destructive one is the worst thing to
          spend them on — Observations' keyboard tour of 13 clips meeting nothing
          but Delete is the measured precedent. */}
      {variableDeleteEndpoint(column) !== null && onDelete && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs gap-1 text-red-600 hover:text-red-700"
          onClick={() => onDelete(column)}
        >
          <Trash2 className="w-3 h-3" aria-hidden="true" />
          Delete variable…
        </Button>
      )}
    </div>
  )
}

// ── The computed-variable panel ──────────────────────────────────────────────

/**
 * A computed variable's definition IS its formula, and this is the only place
 * that says so.
 *
 * 🔴 **Found by DRIVING the page.** Before this, selecting a computed variable
 * here showed a seeded 25-row value-label editor, a missing-value tri-state and
 * a full rule editor — all three of which the backend 403s for
 * `source == 'computed'` — and said NOTHING about the formula or about the
 * column being stale. Three editors that cannot save, and the one fact that
 * defines the variable was absent.
 */
export function ComputedVariablePanel({
  column,
  onEditFormula,
  onRecompute,
  isRecomputing,
}: {
  column: DatasetColumn
  onEditFormula: (column: DatasetColumn) => void
  onRecompute: (column: DatasetColumn) => void
  isRecomputing: boolean
}) {
  return (
    <section className="mb-6" aria-labelledby="computed-variable-heading">
      {/* #810: one weight for every section lead on this view — matches
          `ColumnDictionaryEditor`'s heading and `ValueFrequenciesPanel`'s. */}
      <h3
        id="computed-variable-heading"
        className="text-sm font-semibold text-mm-text mb-2"
      >
        Formula
      </h3>
      <div className="border rounded-lg p-3 space-y-3">
        <code className="block text-xs font-mono text-mm-text break-all">
          {column.expression || <span className="text-mm-text-faint italic">No formula recorded</span>}
        </code>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1"
            onClick={() => onEditFormula(column)}
          >
            <FunctionSquare className="w-3 h-3" aria-hidden="true" />
            Edit formula...
          </Button>

          {/* The state, then the verb for it. A stale computed column is
              recomputable from the Data view too (that is where the amber
              pulse marking it lives) — this is parity, not the only way in. */}
          {column.stale ? (
            <>
              <span className="text-xs text-amber-600">
                Out of date — a variable it depends on has changed.
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1"
                disabled={isRecomputing}
                onClick={() => onRecompute(column)}
              >
                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                {isRecomputing ? 'Recomputing...' : 'Recompute'}
              </Button>
            </>
          ) : (
            <span className="text-xs text-mm-text-faint">Up to date.</span>
          )}
        </div>
      </div>
    </section>
  )
}

// ── Why a variable carries no dictionary or rules ────────────────────────────

/**
 * #1826 — the SERVER's sentence for a missing-values rule on a tool-maintained column
 * (`services/participant_dataset.py::_COLUMN_REFUSALS[ACTION_MISSING_VALUES]`, after its
 * "This variable is maintained by the tool." lead), held equal to it by
 * `backend/tests/test_managed_rules_copy_1826.py` — one sentence, two languages.
 */
export const MANAGED_NO_MISSING_VALUES =
  'An empty cell already means “no usable rating”, so it takes no missing values of its own.'

/**
 * #2019 (b) — the same sentence for a CODE variable, whose empty cell means something else
 * (`_CODE_REFUSALS[ACTION_MISSING_VALUES]`), held equal by the same test.
 */
export const MANAGED_CODE_NO_MISSING_VALUES =
  'An empty cell already means that the person’s material is not fully coded, or that they have none, so it takes no missing values of its own.'

/**
 * #1894 — the participant table's ID column, in the server's terms (its refusals for
 * this column, `participant_dataset._IDENTIFIER_REFUSALS`, say the same two facts):
 * what the column holds, and where an ID is changed.
 */
export const MANAGED_IDENTIFIER_NOTE =
  'This column holds each participant’s ID and is kept in step with the Participants page — change an ID there.'

/**
 * The honest replacement for three editors that could not save.
 *
 * ⚠️ **Each refusal needs its OWN words.** A computed variable is defined by its
 * formula — labelling its output is meaningless, not merely disallowed. An
 * open-text or identifier column has no codes to label. A MANAGED one holds
 * scores recomputed from the project's coding: an empty cell already means "no
 * usable rating", and a refresh rewrites its CELLS — so a recode's output would
 * not last — but never its rules (#1799, #1826: this said a refresh overwrote
 * anything declared). Collapsing them into "not available for this column"
 * teaches the researcher nothing, and the layer separation this whole arc is
 * about is exactly what the first sentence has to convey.
 *
 * 🔴 **`satisfies Record<VariableRulesRefusal, …>` is load-bearing: a fourth
 * refusal is a COMPILE error here rather than silently falling into whichever
 * branch happens to be the `else`.** That is not hypothetical — adding
 * `'managed'` to the predicate (#926) landed it in the TYPE branch, which told
 * the researcher their participant score was ineligible *because it is numeric*
 * and invited them to change a type the server also refuses.
 */
const RULES_UNAVAILABLE = {
  computed: () => ({
    lead: 'Value labels, missing-value rules and recodes apply to collected variables.',
    detail:
      'This variable is derived from its formula, so its values are recomputed rather '
      + 'than declared. Edit the formula above to change what it holds.',
  }),
  // #1826: this said anything declared here "would be overwritten by the next refresh" — false
  // since #1799 found it so (a refresh rewrites cells, never a column's rules); only a RECODE's
  // output is rewritten. The missing-values sentence is the server's own.
  managed: () => ({
    lead: 'Value labels, missing-value rules and recodes apply to variables you collected or entered.',
    detail:
      'Its values are scores recomputed from your coding. ' + MANAGED_NO_MISSING_VALUES + ' '
      + 'To recode it, derive a new variable from it — the next refresh would overwrite what a '
      + 'rule wrote into this one.',
  }),
  // #2019 (b): *Applied / Not applied* and *Fully coded* are answers, not scores. What works
  // is a computed variable: a recode rule is refused here, and deriving needs one.
  managed_code: () => ({
    lead: 'Value labels, missing-value rules and recodes apply to variables you collected or entered.',
    detail:
      'Its answers are worked out from coding and from what is marked as fully coded. '
      + MANAGED_CODE_NO_MISSING_VALUES
      + ' To group or word them another way, add a computed variable that uses this one.',
  }),
  // #1894: the participant table's ID column. The `managed` arm said its values were
  // "scores recomputed from your coding" — of a column of participant IDs.
  managed_identifier: () => ({
    lead: 'Value labels, missing-value rules and recodes apply to variables you collected or entered.',
    detail: MANAGED_IDENTIFIER_NOTE,
  }),
  ineligible_type: (columnType: string) => ({
    lead: `Value labels, missing-value rules and recodes are not available for ${columnType} variables.`,
    detail: 'Change the variable type above if this was misdetected.',
  }),
} satisfies Record<VariableRulesRefusal, (columnType: string) => { lead: string; detail: string }>

export function VariableRulesUnavailable({
  refusal,
  columnType,
}: {
  refusal: VariableRulesRefusal
  columnType: string
}) {
  const { lead, detail } = RULES_UNAVAILABLE[refusal](columnType)
  return (
    <div
      className="mb-4 p-4 rounded-lg border border-dashed border-mm-border-medium text-center"
      role="note"
    >
      <p className="text-sm text-mm-text-faint">{lead}</p>
      <p className="text-xs text-mm-text-faint mt-1">{detail}</p>
    </div>
  )
}
