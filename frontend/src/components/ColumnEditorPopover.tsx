import { useState, useEffect, useRef, useCallback } from 'react'
import { Link } from 'react-router'
import { SELECTED_SEGMENT } from '@/lib/selection'
import { Trash2, RefreshCw, Users } from 'lucide-react'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/popover'
import {
  type DatasetColumn,
  type RecodeDefinitionSummary,
} from '@/lib/api'
import { COLUMN_TYPES, TYPE_BADGE_CLASSES, variableDeleteEndpoint, variableRulesRefusal } from '@/lib/dataset-constants'
import { columnDisplayLabel } from '@/lib/dataset-column-label'
import { variableViewPath } from '@/lib/dataset-routes'

// ── Types ────────────────────────────────────────────────────────────────────

export type EditorField = 'name' | 'label' | null

interface ColumnEditorPopoverProps {
  column: DatasetColumn
  open: boolean
  onOpenChange: (open: boolean) => void
  activeField: EditorField
  onActiveFieldChange: (field: EditorField) => void
  // Edit callbacks
  onColumnNameEdit: (columnId: number, newName: string) => void
  onColumnTextEdit: (columnId: number, newText: string) => void
  onTypeChange: (columnId: number, newType: string) => void
  onSelectDef: (defId: number | null) => void
  activeDef: RecodeDefinitionSummary | null
  // Navigation
  onNextColumn: (field: EditorField) => void
  onPrevColumn: (field: EditorField) => void
  // Action callbacks
  onDeleteColumn: (column: DatasetColumn) => void
  /** A stale computed column is recomputable from here BY DESIGN — the marker
   * that says it is stale is rendered in this very grid. The formula EDITOR
   * lives in the Variables view (design note E). */
  onRecompute?: (column: DatasetColumn) => void
  /** #414 (DEC-8): retro bulk-link — identifier columns only. Links unlinked
   * rows by this column's values; never overwrites manual links. */
  onLinkByColumn?: (column: DatasetColumn) => void
  /** #1627 — where the keyboard goes when this closes and nothing else has taken it: the heading's
   * arrow, which opens a menu now and so is no `PopoverTrigger`, Radix's own way back. */
  onReturnFocus: () => void
  /** The address's query, whose sort and search the link to the Variables view keeps (D444). */
  keepView: string
  // Context
  projectId: number
  datasetId: number
  columnIndex: number
  columnCount: number
  children: React.ReactNode
}

// ── Component ────────────────────────────────────────────────────────────────

export function ColumnEditorPopover({
  column,
  open,
  onOpenChange,
  activeField,
  onActiveFieldChange,
  onColumnNameEdit,
  onColumnTextEdit,
  onTypeChange,
  onSelectDef,
  activeDef,
  onNextColumn,
  onPrevColumn,
  onDeleteColumn,
  onRecompute,
  onLinkByColumn,
  onReturnFocus,
  keepView,
  projectId,
  datasetId,
  columnIndex,
  columnCount,
  children,
}: ColumnEditorPopoverProps) {
  // ── Internal edit state ──────────────────────────────────────────────
  const [editingField, setEditingField] = useState<'name' | 'label' | null>(null)
  const [editValue, setEditValue] = useState('')
  const pendingCommitRef = useRef<{ field: 'name' | 'label'; value: string } | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const labelInputRef = useRef<HTMLTextAreaElement>(null)
  const [announcement, setAnnouncement] = useState('')
  const pressedElsewhere = useRef(false)

  const defs = column.recode_definitions || []
  const isManual = column.source === 'manual'
  const isComputed = column.source === 'computed'
  const badgeClass = TYPE_BADGE_CLASSES[column.column_type] || 'bg-mm-bg text-mm-text-muted'
  /** #926 — a column the TOOL maintains (a participant table's score and its
   *  n). Its NAME and LABEL stay editable here on purpose: "locked spine, open
   *  columns" puts renaming on the allowed side, and `managed_spec` is what
   *  makes that safe — the refresh finds its column by spec, never by name. */
  const isManaged = column.source === 'managed'

  // ── Commit logic ─────────────────────────────────────────────────────
  const commitEdit = useCallback(() => {
    if (!editingField) return
    const trimmed = editValue.trim()
    if (editingField === 'name') {
      const oldName = column.column_name || ''
      if (trimmed !== oldName) {
        onColumnNameEdit(column.id, trimmed)
      }
    } else {
      if (trimmed && trimmed !== column.column_text) {
        onColumnTextEdit(column.id, trimmed)
      }
    }
    pendingCommitRef.current = null
    setEditingField(null)
  }, [editingField, editValue, column, onColumnNameEdit, onColumnTextEdit])

  const cancelEdit = useCallback(() => {
    pendingCommitRef.current = null
    setEditingField(null)
  }, [])

  const startEdit = useCallback((field: 'name' | 'label') => {
    // Commit any pending edit first
    if (editingField && editingField !== field) {
      commitEdit()
    }
    setEditingField(field)
    setEditValue(field === 'name' ? (column.column_name || '') : column.column_text)
    pendingCommitRef.current = {
      field,
      value: field === 'name' ? (column.column_name || '') : column.column_text,
    }
  }, [editingField, commitEdit, column.column_name, column.column_text])

  // Track pending value for commit-on-dismiss
  useEffect(() => {
    if (editingField) {
      pendingCommitRef.current = { field: editingField, value: editValue }
    }
  }, [editingField, editValue])

  // ── Auto-activate field when activeField changes (from Tab navigation) ──
  useEffect(() => {
    if (open && activeField) {
      startEdit(activeField)
    }
  // Only trigger on open/activeField change, not on startEdit identity
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeField])

  // ── Focus management ─────────────────────────────────────────────────
  useEffect(() => {
    if (!editingField) return
    requestAnimationFrame(() => {
      if (editingField === 'name' && nameInputRef.current) {
        nameInputRef.current.focus()
        nameInputRef.current.select()
      } else if (editingField === 'label' && labelInputRef.current) {
        labelInputRef.current.focus()
        labelInputRef.current.select()
      }
    })
  }, [editingField])

  // #575's precedence, not a hand-rolled one. The chain here read
  // `column_name || column_code || column_text`, which puts the MACHINE code
  // ahead of the label — so on any dataset whose columns carry no short name (an
  // ordinary CSV/Excel import: the header row lands in `column_text`) this
  // announced "Editing column 3 of 41, C003" instead of the variable's own name.
  // An accessible name is the one place the fallback matters most.
  //
  // ⚠️ Resolved at RENDER, not inside the effect below, and the effect then
  // depends on the resulting STRING. Calling the helper inside the effect makes
  // `column` — the whole object — a dependency, and that object gets a fresh
  // identity on every `listColumns` refetch: the effect would re-run and
  // re-announce with nothing having changed, which is #770's mechanism (a live
  // region firing for a reason that is not the user's action). A primitive dep
  // can only change when the announced words actually change.
  const announceLabel = columnDisplayLabel(column, { maxLength: 40 })

  // ── Announce column on open ──────────────────────────────────────────
  useEffect(() => {
    if (open) {
      setAnnouncement(`Editing column ${columnIndex + 1} of ${columnCount}, ${announceLabel}`)
    } else {
      setAnnouncement('')
    }
  }, [open, columnIndex, columnCount, announceLabel])

  // ── Reset on close ───────────────────────────────────────────────────
  useEffect(() => {
    if (!open) {
      setEditingField(null)
      setEditValue('')
      pendingCommitRef.current = null
    }
  }, [open])

  // ── Commit-on-dismiss ────────────────────────────────────────────────
  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen && pendingCommitRef.current) {
      const { field, value } = pendingCommitRef.current
      const trimmed = value.trim()
      if (field === 'name') {
        const oldName = column.column_name || ''
        if (trimmed !== oldName) {
          onColumnNameEdit(column.id, trimmed)
        }
      } else {
        if (trimmed && trimmed !== column.column_text) {
          onColumnTextEdit(column.id, trimmed)
        }
      }
      pendingCommitRef.current = null
    }
    onOpenChange(nextOpen)
  }, [column, onColumnNameEdit, onColumnTextEdit, onOpenChange])

  // ── Keyboard handler ─────────────────────────────────────────────────
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (editingField) {
      if (e.key === 'Tab') {
        e.preventDefault()
        e.stopPropagation()
        commitEdit()
        if (e.shiftKey) {
          onPrevColumn(editingField)
        } else {
          onNextColumn(editingField)
        }
      } else if (e.key === 'Enter' && !(editingField === 'label' && e.shiftKey)) {
        e.preventDefault()
        e.stopPropagation()
        commitEdit()
        if (editingField === 'name') {
          startEdit('label')
          onActiveFieldChange('label')
        }
        // If editing label, Enter just commits (exits edit mode)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancelEdit()
      }
    } else {
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        e.stopPropagation()
        onNextColumn(null)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        onPrevColumn(null)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        handleOpenChange(false)
      }
    }
  }, [editingField, commitEdit, cancelEdit, startEdit, onNextColumn, onPrevColumn, onActiveFieldChange, handleOpenChange])

  // ── Render ───────────────────────────────────────────────────────────
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {/* 🔴 **ANCHOR, not TRIGGER (#931).** Radix spreads `aria-haspopup` /
          `aria-expanded` / `aria-controls` / `type="button"` onto whatever child
          it is given — and the header it used to be given is a `<div>` holding
          the dnd-kit drag handle, the equivalence-group link button and N domain
          pills. So the attributes were illegal ARIA (Lighthouse `aria-allowed-attr`,
          five instances in both themes) AND there was no keyboard opener.
          **Promoting that wrapper to a `<button>` or `role="button"` is NOT the
          fix** — it would nest 1+N interactive elements inside an interactive
          element, which is the trap `frontend-a11y.md` records for the #560 drop
          zones. The caller supplies a REAL button as `PopoverTrigger` inside this
          subtree; the subtree stays the positioning anchor so the popover lands
          exactly where it always did. */}
      <PopoverAnchor asChild>
        {children}
      </PopoverAnchor>
      <PopoverContent
        // #929: at 640×360 this ran off the bottom with its delete button
        // below the fold and nothing to scroll. `avoidCollisions` was already
        // ON — Radix's default — and it does not help, because it FLIPS, and at
        // 360px with a sticky header near the top neither side has room. The
        // documented remedy is the available-height variable plus a scroller.
        // ⚠️ The height is VARIABLE (0..N recode definitions, plus conditional
        // delete / link-rows arms), so the filed 252px was one simple column,
        // not the worst case.
        className="w-72 p-3 max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain"
        align="start"
        collisionPadding={8}
        onKeyDown={handleKeyDown}
        // ⚠️ **Conditional on purpose (#931).** This was an unconditional
        // `preventDefault`, which is why the popover's whole keyboard model was
        // dead: `handleKeyDown` sits on the CONTENT, the content is PORTALLED to
        // the end of `<body>`, and focus stayed on the header — so Escape,
        // next/prev column and every click-to-edit field were unreachable
        // without tabbing to the end of the document. When `activeField` is set
        // the effect above calls `startEdit`, which focuses the field itself;
        // letting Radix also autofocus would race it.
        onOpenAutoFocus={(e) => { if (activeField) e.preventDefault() }}
        // As Radix does with a trigger: back to it, unless a press elsewhere is what closed this.
        onInteractOutside={() => { pressedElsewhere.current = true }}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (!pressedElsewhere.current) onReturnFocus()
          pressedElsewhere.current = false
        }}
        aria-roledescription="column editor"
        aria-label={`Column editor: ${announceLabel}`}
      >
        {/* SR announcement */}
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </span>

        {/* Column name (click-to-edit).
            ⚠️ These two captions are `<span>`, not `<label>`. Chrome reports
            "no label associated with a form field" for both, because the thing
            below is a BUTTON until you click it and only then an input — a
            `<label>` can associate with neither reliably, and one that
            associates with nothing is markup that promises a relationship it
            does not have. The accessible name comes from each input's own
            `aria-label`, which is what a reader actually announces. */}
        <div className="mb-1.5">
          <span className="block text-[10px] text-mm-text-muted uppercase tracking-wider">Short name</span>
          {editingField === 'name' ? (
            <input
              ref={nameInputRef}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={commitEdit}
              aria-label="Edit column name"
              className="w-full text-xs font-medium border border-mm-blue/50 rounded px-1.5 py-1 bg-mm-surface outline-none focus:ring-1 focus:ring-ring mt-0.5"
              maxLength={255}
              placeholder="Short display name"
            />
          ) : (
            <button
              type="button"
              onClick={() => { startEdit('name'); onActiveFieldChange('name') }}
              className="w-full text-left text-xs font-medium rounded px-1.5 py-1 mt-0.5 hover:bg-mm-surface-hover transition-colors cursor-text"
              title="Click to edit column name"
            >
              {column.column_name || <span className="italic text-mm-text-muted">Click to add short name</span>}
            </button>
          )}
        </div>

        {/* Column label (click-to-edit) */}
        <div className="mb-2">
          <span className="block text-[10px] text-mm-text-muted uppercase tracking-wider">Label</span>
          {editingField === 'label' ? (
            <textarea
              ref={labelInputRef}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={commitEdit}
              aria-label="Edit column label"
              className="w-full text-xs border border-mm-blue/50 rounded px-1.5 py-1 bg-mm-surface outline-none focus:ring-1 focus:ring-ring mt-0.5 resize-none"
              maxLength={500}
              rows={3}
              placeholder="Column label or description"
            />
          ) : (
            <button
              type="button"
              onClick={() => { startEdit('label'); onActiveFieldChange('label') }}
              className="w-full text-left text-xs text-mm-text-secondary rounded px-1.5 py-1 mt-0.5 hover:bg-mm-surface-hover transition-colors cursor-text"
              title="Click to edit column label"
            >
              {column.column_text}
            </button>
          )}
        </div>

        {/* Separator */}
        <div className="border-t my-2" />

        {/* Type dropdown */}
        <div className="mb-2">
          <select
            value={column.column_type}
            onChange={(e) => {
              const newType = e.target.value
              if (newType !== column.column_type) {
                onTypeChange(column.id, newType)
              }
            }}
            aria-label="Column type"
            /* #926 — this control is where the defect was MEASURED: a
               participant score column was retyped `numeric` → `open_text`
               here, it persisted, it survived a refresh, and the toolbar's
               *Code Text* button turned on. `bulk_type_update` refuses it now;
               offering a control the server 409s is #806's shape. Native
               `disabled` (see the sibling in the Variables view for why the
               aria form is wrong on a `<select>`), with the reason on screen. */
            disabled={isManaged}
            className={`px-1.5 py-0.5 rounded text-[11px] font-medium border-none ${
              isManaged ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
            } ${badgeClass}`}
          >
            {COLUMN_TYPES.map(t => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          {isManaged && (
            <p className="mt-1.5 text-[11px] text-mm-text-faint">
              {/* #1894 — the participant table's ID column is managed too, and is
                  not recomputed from anyone's coding. Same predicate as the
                  Variables view's note (`variableRulesRefusal`). */}
              {variableRulesRefusal(column) === 'managed_identifier'
                ? 'Maintained by the tool — it holds each participant’s ID, kept in step with the Participants page, so its type is part of what it is.'
                : 'Maintained by the tool — its values are recomputed from your coding, so its type is part of what it is.'}
            </p>
          )}

          {/* The demographic-subtype select moved to the Variables view
              (design note E — the popover thinning). It is a property of the
              variable, and this popover is the DATA view's quick editor. */}

          {column.scale_labels && (
            <p className="text-[11px] text-mm-text-faint mt-1">
              {column.scale_points}-point: {column.scale_labels.join(', ')}
            </p>
          )}
        </div>

        {/* Recode definitions */}
        {defs.length > 0 && (
          <div className="border-t pt-2 space-y-1">
            <button
              onClick={() => onSelectDef(null)}
              className={`w-full text-left px-2 py-1 rounded text-xs flex items-center gap-1 ${
                !activeDef ? SELECTED_SEGMENT : 'hover:bg-mm-surface-hover text-mm-text-secondary'
              }`}
            >
              {!activeDef && <span className="text-mm-blue">*</span>}
              Show raw values
            </button>
            {defs.map(d => (
              <button
                key={d.id}
                onClick={() => onSelectDef(d.id)}
                className={`w-full text-left px-2 py-1 rounded text-xs flex items-center gap-1 ${
                  activeDef?.id === d.id ? SELECTED_SEGMENT : 'hover:bg-mm-surface-hover text-mm-text-secondary'
                }`}
              >
                {activeDef?.id === d.id && <span className="text-mm-blue">*</span>}
                {d.name}
                {d.is_primary && <span className="text-amber-500 text-[11px]">primary</span>}
                <span className="text-[11px] text-mm-text-faint ml-auto">{d.recode_type}</span>
              </button>
            ))}
          </div>
        )}

        {/* Recode workbench link */}
        <div className="border-t pt-2 mt-2">
          <Link
            to={variableViewPath(projectId, datasetId, column.id, keepView)}
            className="text-xs text-mm-blue-text hover:underline"
          >
            Edit in the Variables view
          </Link>
        </div>

        {/* Manual/imported column actions */}
        {(isManual || column.source === 'imported') && (
          <>
            <div className="border-t my-2" />
            <div className="space-y-1">
              {column.column_type === 'identifier' && onLinkByColumn && (
                <button
                  onClick={() => onLinkByColumn(column)}
                  className="w-full text-left px-2 py-1.5 rounded text-xs hover:bg-mm-surface-hover text-mm-text-secondary flex items-center gap-1.5"
                >
                  <Users className="w-3 h-3" />
                  Link rows to participants
                </button>
              )}
              {/* The "Value labels & missing…" modal that used to sit here is
                  GONE (design note E, slab 3), and so are "Swap name ↔ label"
                  and "Column details…" (the thinning). All three are property
                  FORMS — they change what the variable IS — and they now have
                  one home, the Variables view, reachable by the link above.
                  What stays here is what belongs to the DATA view: the quick
                  name/label/type edit you make while reading the grid, the
                  display lens, and the actions on this column's cells. */}
            </div>
          </>
        )}

        {/* Computed column actions */}
        {isComputed && (
          <>
            <div className="border-t my-2" />
            {column.expression && (
              <p className="text-[10px] text-mm-text-muted font-mono mb-2 break-all">{column.expression}</p>
            )}
            <div className="space-y-1">
              {/* "Edit formula…" moved to the Variables view with the other
                  property forms. `Recompute` deliberately did NOT: it is a VERB
                  acting on state this view RENDERS — the amber pulse marking a
                  stale computed column sits a few pixels away — so sending the
                  researcher to another screen to act on what is in front of
                  them would be worse than having it in both places. */}
              {column.stale && onRecompute && (
                <button
                  onClick={() => onRecompute(column)}
                  className="w-full text-left px-2 py-1.5 rounded text-xs hover:bg-mm-surface-hover text-amber-600 flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3 h-3" />
                  Recompute
                </button>
              )}
            </div>
          </>
        )}

        {/* 🔴 ONE delete, gated by the ONE predicate (#812).
            There were two buttons here, and the gates they inherited from their
            surrounding branches disagreed: the first sat inside
            `isManual || imported`, so it offered to delete an IMPORTED column —
            which `delete_manual_column` 403s ("Only manual columns can be
            deleted") — while the second, inside `isComputed`, was correct. With
            the column-header context menu offering it ungated as well, that is
            three triggers and three different gates for one destructive verb:
            #807's shape, on the operation where getting it wrong is worst.
            The endpoint choice now lives in `useDeleteVariable`. */}
        {variableDeleteEndpoint(column) !== null && (
          <>
            <div className="border-t my-2" />
            <button
              onClick={() => onDeleteColumn(column)}
              className="w-full text-left px-2 py-1.5 rounded text-xs hover:bg-red-50 dark:hover:bg-red-900/20 text-red-600 flex items-center gap-1.5"
            >
              <Trash2 className="w-3 h-3" />
              Delete variable…
            </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
