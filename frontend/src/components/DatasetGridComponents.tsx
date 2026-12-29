import { useState, useMemo, useCallback, useId, useRef, memo, type ComponentProps, type ReactNode } from 'react'
import { useListKeyboardNav } from '@/hooks/useListKeyboardNav'
import {
  NO_PARTICIPANTS_YET, PARTICIPANT_LIST_LIMIT, PARTICIPANT_SEARCH_LABEL, PARTICIPANT_SEARCH_PLACEHOLDER,
  noParticipantsMatch, pickerLimitNote, searchParticipants,
} from '@/lib/participant-search'
import { FOUND_TABLE_CELL, SELECTED_ROW } from '@/lib/selection'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Link2, X, Pencil, Trash2, Settings2, GripVertical, FunctionSquare, Check, UserPlus, LoaderCircle, CornerDownRight, Gauge, Hash, ChevronDown, Tags, Filter } from 'lucide-react'
import { MODE_DISABLED_CLASS, modeDisabledProps } from '@/lib/mode-disabled'
import { MANAGED_SPEC_KIND_RATED_TARGETS, blankCodeCells, describeManagedColumn, isCodeColumn, isManagedColumn } from '@/lib/magnitude-rollup-basis'
import { useSortable } from '@dnd-kit/sortable'
import { columnDisplayLabel } from '@/lib/dataset-column-label'
import {
  participantsApi,
  type DatasetColumn,
  type DatasetDataRow,
  type RecodeDefinitionSummary,
  type Participant,
  type DomainScoreColumn,
  retryUnanswered,
} from '@/lib/api'
import { useListLoad } from '@/hooks/useListLoad'
import { useWithdrawnIdentifierConfirm } from '@/hooks/useWithdrawnIdentifierConfirm'
import { createConfirmingWithdrawn } from '@/lib/withdrawn-identifier'
import { LoadState } from '@/components/LoadStatus'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { SortButton } from '@/components/ui/sortable-column-header'
import HeadingMenuItems, { type HeadingOrder } from '@/components/dataset-grid/HeadingMenu'
import { recordLabel as recordLabelOf } from '@/lib/cell-not-saved'
import EditableCell from '@/components/EditableCell'
import { OutOfDateDot } from '@/components/OutOfDateDot'
import { TYPE_BADGE_CLASSES } from '@/lib/dataset-constants'
import { ColumnEditorPopover, type EditorField } from '@/components/ColumnEditorPopover'
import { formatFocusRow } from '@/components/crosswalk/navigation'
import { variableViewPath } from '@/lib/dataset-routes'
import { personPagePath } from '@/lib/person-page'
import { PASSAGE_LINK } from '@/components/participant-page/passage-link'

// ── Resize handle ────────────────────────────────────────────────────────────

export function ResizeHandle({
  onResizeStart,
  onResize,
  onResizeEnd,
  onDoubleClick,
}: {
  onResizeStart: () => void
  onResize: (delta: number) => void
  onResizeEnd: () => void
  onDoubleClick: () => void
}) {
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    onResizeStart()

    const onMouseMove = (ev: MouseEvent) => {
      onResize(ev.clientX - startX)
    }
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      onResizeEnd()
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [onResizeStart, onResize, onResizeEnd])

  return (
    <div
      onMouseDown={handleMouseDown}
      onDoubleClick={(e) => { e.stopPropagation(); onDoubleClick() }}
      className="absolute right-0 top-0 bottom-0 w-[5px] cursor-col-resize hover:bg-mm-blue/40 transition-colors z-10"
      style={{ touchAction: 'none' }}
    />
  )
}

// ── Column header content (display-only) ────────────────────────────────────

export function ColumnHeaderContent({
  column,
  activeDef,
  domainPills,
  projectId,
  onRemoveFromGroup,
  marks,
}: {
  column: DatasetColumn
  activeDef: RecodeDefinitionSummary | null
  /** #1627 — the sorted column's arrow and the filtered one's mark, beside the name and outside what truncates. */
  marks?: ReactNode
  /** Phase 4.6: domain_id added so pill clicks can navigate to the crosswalk
   * with `?focusDomainId=N`. Right-click menu offers "View in crosswalk"
   * + "Remove from group" (destructive). */
  domainPills?: Array<{ domain_id: number; name: string; color: string | null }>
  /** Phase 4.6: required for crosswalk navigation. When omitted, pills
   * render non-interactively (legacy display-only mode). */
  projectId?: number
  /** Phase 4.6: handler for "Remove from group" — calls
   * crosswalkApi.moveMembers with target_mode='strip' for this column.
   * Lifted to the parent so DatasetView can wire the mutation + cache
   * invalidation in one place. */
  onRemoveFromGroup?: (columnId: number, domainId: number) => void
}) {
  const navigate = useNavigate()
  const hasName = !!column.column_name
  const textDisplay = column.column_text.length > 40
    ? column.column_text.slice(0, 40) + '\u2026'
    : column.column_text
  const badgeClass = TYPE_BADGE_CLASSES[column.column_type] || 'bg-mm-bg text-mm-text-muted'
  const isManual = column.source === 'manual'
  const isComputed = column.source === 'computed'
  const groupLabel = column.group_label || column.group_code

  return (
    <div className="flex flex-col items-center gap-0.5 w-full">
      {/* Row 0: Group label (if present) */}
      {groupLabel && (
        <span
          className="text-[9px] font-medium truncate max-w-full px-1 rounded"
          style={{
            backgroundColor: `hsl(${Math.abs([...groupLabel].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0)) % 360}, 35%, 92%)`,
            color: `hsl(${Math.abs([...groupLabel].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0)) % 360}, 30%, 40%)`,
          }}
          title={groupLabel}
        >
          {groupLabel}
        </span>
      )}
      {/* Row 1: Column short name — hidden when unset (#527: a full header row of
          italic "name" placeholders on every fresh import read as a rendering bug;
          the short name is added via the header editor, which keeps its own hint). */}
      {hasName && (
        <span className="flex items-center justify-center max-w-full">
          <span
            className="text-xs truncate min-w-0 rounded px-1 py-0.5 font-medium text-mm-text"
            title={column.column_name!}
          >
            {column.column_name}
          </span>
          {marks}
        </span>
      )}
      {/* Row 2: Question text */}
      <span className="flex items-center justify-center max-w-full">
        <span
          className="text-[11px] text-mm-text-secondary truncate min-w-0 rounded px-0.5"
          title={column.column_text}
        >
          {textDisplay}
        </span>
        {!hasName && marks}
      </span>
      {/* Row 3: Type badge + icons */}
      <div className="flex items-center justify-center gap-1 px-1 py-0.5">
        <span
          className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-medium ${badgeClass}`}
          title={column.column_type === 'demographic' && column.demographic_subtype
            ? `Demographic \u00b7 ${column.demographic_subtype.charAt(0).toUpperCase() + column.demographic_subtype.slice(1)}`
            : column.column_type}
        >
          {column.column_type === 'demographic' && column.demographic_subtype
            ? column.demographic_subtype.charAt(0).toUpperCase() + column.demographic_subtype.slice(1)
            : column.column_type}
          {/* An unset subtype is worth flagging, but a bare "?" announces as
              the character — a screen reader read "demographic ?" and nothing
              else. The words ARE the accessible name here, so `role="img"`
              would suppress them (#698); `sr-only` text beside the glyph is
              what names it without changing the visual. Setting it now lives
              in the Variables view (design note E). */}
          {column.column_type === 'demographic' && !column.demographic_subtype && (
            <>
              <span className="ml-0.5 text-amber-500" aria-hidden="true">?</span>
              <span className="sr-only"> — no subtype set</span>
            </>
          )}
        </span>
        {/* 🔴 A derived variable is `source="manual"` (Decision B — it must be,
            because a COMPUTED column is refused value labels, missing rules and
            recode definitions, #806). But "Manual column" then reads as
            "somebody typed this by hand", which is the OPPOSITE of what it is.
            Found by driving the real corpus, and it is #795's rule restated:
            ask of any status label whether the sentence it implies is true of
            THIS thing.

            ⚠️ The `sr-only` text is not decoration. `lucide-react` sets
            `aria-hidden` on its icons by default and a `title` on a `<span>` is
            not a reliable name, so before this the marker was announced as
            nothing at all — the same shape as the demographic-subtype marker
            just above, which is why it takes the same remedy. */}
        {isManual && (column.derived_via ? (
          <span title={`Derived using ${column.derived_via}`} className="flex items-center gap-0.5">
            <CornerDownRight className="w-3 h-3 text-mm-text-faint" />
            <span className="sr-only"> — derived using {column.derived_via}</span>
          </span>
        ) : (
          <span title="Manual column">
            <Pencil className="w-3 h-3 text-mm-text-faint" />
            <span className="sr-only"> — manual column</span>
          </span>
        ))}
        {isComputed && (
          <span title={column.expression || 'Computed column'} className="flex items-center gap-0.5">
            <FunctionSquare className="w-3 h-3 text-violet-500" />
            {/* #1174 / #1261 — the dot carries its name AND its own hover title (it
                wins over the formula's on the dot); the column menu's Recompute is the fix. */}
            {column.stale && <OutOfDateDot />}
          </span>
        )}
        {/* Row 45 (i) — a column the TOOL maintains. The marker is deliberately
            NOT the computed column's amber "stale" dot: this column's freshness
            is a property of the whole table (one rollup produces every score),
            and `managed_stale=false` means "nothing told us otherwise", never
            "up to date" — so a dot that appears only when stale would read as a
            freshness guarantee the rest of the time. The dataset-level line in
            the toolbar carries WHEN instead, which is the honest half.

            ⚠️ The `sr-only` span is what NAMES this for a reader — a `title` is
            not a name (#559), and the icon is decorative. */}
        {isManagedColumn(column) && (
          <span title={describeManagedColumn(column.managed_spec) ?? undefined}
                className="flex items-center gap-0.5">
            {/* 🔴 The icon DIFFERS BY KIND, and that is not decoration.
                MEASURED live at 1280x800: the two columns a rated code produces
                are named `{code} (score)` and `{code} (rated passages)`, the
                distinguishing suffix is at the END, and the header truncates —
                so both read "Professional de…" and were indistinguishable at the
                default width. The sr-only text already differed; sighted users
                had nothing. A gauge means "a measurement", a hash means "a
                count", and tags mean "which codes" — the icon *Add ▾ → Code
                variables…* wears. */}
            {(isCodeColumn(column)
              ? <Tags className="w-3 h-3 text-mm-text-faint" aria-hidden="true" />
              : column.managed_spec?.kind === MANAGED_SPEC_KIND_RATED_TARGETS
              ? <Hash className="w-3 h-3 text-mm-text-faint" aria-hidden="true" />
              : <Gauge className="w-3 h-3 text-mm-text-faint" aria-hidden="true" />)}
            <span className="sr-only">
              {' — '}{describeManagedColumn(column.managed_spec)}
            </span>
          </span>
        )}
        {column.equivalence_group_id && (
          projectId != null ? (
            // Phase 4.6: clickable Link2 — navigate to the crosswalk EG row.
            // Tagged-form URL `?focusRow=eg:N` (Phase 4.9 wires the parser;
            // until then this falls through to navigation that silently
            // no-ops, mirroring today's broken-since-Path-A behavior).
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                navigate(
                  `/projects/${projectId}/datasets/variable-groups?focusRow=${formatFocusRow('eg', column.equivalence_group_id!)}`,
                )
              }}
              title={`${column.equivalence_group_label || 'Linked'} — open in crosswalk`}
              aria-label={`Open ${column.equivalence_group_label || 'equivalence row'} in crosswalk`}
              className="inline-flex items-center text-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-300 focus-visible:ring-2 focus-visible:ring-ring focus:outline-none rounded"
            >
              <Link2 className="w-3 h-3" />
            </button>
          ) : (
            <span title={column.equivalence_group_label || 'Linked'}>
              <Link2 className="w-3 h-3 text-indigo-400" />
            </span>
          )
        )}
        {activeDef && (
          <Settings2 className="w-3 h-3 text-mm-blue" />
        )}
      </div>
      {domainPills && domainPills.length > 0 && (
        <div className="flex flex-wrap justify-center gap-0.5 mt-0.5">
          {domainPills.map((d) => {
            const pillContent = (
              <span
                className="inline-block px-1 py-0 rounded text-[9px] font-medium text-white truncate max-w-[80px]"
                style={{ backgroundColor: d.color || '#6b7280' }}
                title={d.name}
              >
                {d.name}
              </span>
            )
            // Phase 4.6: clickable pill navigates to the crosswalk bracket.
            // Right-click → context menu with View / Remove. When projectId
            // isn't supplied (legacy display-only callers), render the
            // static pill exactly as before.
            if (projectId == null) {
              return <span key={`${d.domain_id}-static`}>{pillContent}</span>
            }
            return (
              <ContextMenu key={d.domain_id}>
                <ContextMenuTrigger asChild>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      navigate(
                        `/projects/${projectId}/datasets/variable-groups?focusDomainId=${d.domain_id}`,
                      )
                    }}
                    aria-label={`Open variable group "${d.name}" in crosswalk — right-click for more options`}
                    className="inline-flex rounded focus-visible:ring-2 focus-visible:ring-ring focus:outline-none"
                  >
                    {pillContent}
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem
                    onSelect={() =>
                      navigate(
                        `/projects/${projectId}/datasets/variable-groups?focusDomainId=${d.domain_id}`,
                      )
                    }
                  >
                    View in crosswalk
                  </ContextMenuItem>
                  {onRemoveFromGroup && (
                    <>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        onSelect={() => onRemoveFromGroup(column.id, d.domain_id)}
                        className="text-red-600 focus:text-red-600"
                      >
                        Remove from "{d.name}"
                      </ContextMenuItem>
                    </>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** #1627 (D443) — the heading of a column the grid is filtered by. Its menu's *Filter…* changes it. */
export function FilterMark() {
  return (
    <span title="Filtered" className="ml-0.5 inline-block shrink-0 align-middle">
      <Filter className="w-3 h-3 text-mm-blue-text" aria-hidden="true" />
      <span className="sr-only">Filtered</span>
    </span>
  )
}

// ── Sortable column header (wraps content with drag handle + popover + resize) ──

export const SortableColumnHeader = memo(function SortableColumnHeader({
  column,
  activeDef,
  onSelectDef,
  projectId,
  datasetId,
  onDeleteColumn,
  onTypeChange,
  onColumnNameEdit,
  onColumnTextEdit,
  onColumnResizeStart,
  onColumnResize,
  onColumnResizeEnd,
  onColumnResetWidth,
  domainPills,
  onRemoveFromGroup,
  onToggleParticipantVisibility,
  onRecompute,
  onLinkByColumn,
  isPopoverOpen,
  onPopoverOpenChange,
  activeField,
  onActiveFieldChange,
  onNextColumn,
  onPrevColumn,
  columnIndex,
  columnCount,
  order,
  onOrder,
  filtered,
  onFilter,
  isAnyEditorOpen,
  keepView,
}: {
  column: DatasetColumn
  activeDef: RecodeDefinitionSummary | null
  onSelectDef: (columnId: number, defId: number | null) => void
  projectId: number
  datasetId: number
  onDeleteColumn: (column: DatasetColumn) => void
  onTypeChange: (columnId: number, newType: string) => void
  onColumnNameEdit: (columnId: number, newName: string) => void
  onColumnTextEdit: (columnId: number, newText: string) => void
  onColumnResizeStart: (columnId: number) => void
  onColumnResize: (columnId: number, delta: number) => void
  onColumnResizeEnd: (columnId: number) => void
  onColumnResetWidth: (columnId: number) => void
  domainPills?: Array<{ domain_id: number; name: string; color: string | null }>
  /** Phase 4.6: lifted from DatasetView so the ContextMenu inside
   * ColumnHeaderContent can fire the strip mutation without DatasetView
   * having to know about the menu's internals. */
  onRemoveFromGroup?: (columnId: number, domainId: number) => void
  /** #353: toggle whether this column surfaces in linked-participant
   * profile panels. DatasetView owns the mutation + query invalidation;
   * this menu item just dispatches. */
  onToggleParticipantVisibility?: (column: DatasetColumn) => void
  /** A stale computed column is recomputed from here; the FORMULA is edited in
   * the Variables view (design note E — the popover thinning). */
  onRecompute?: (column: DatasetColumn) => void
  /** #414 (DEC-8): retro bulk-link by an identifier column. */
  onLinkByColumn?: (column: DatasetColumn) => void
  isPopoverOpen: boolean
  onPopoverOpenChange: (columnId: number, open: boolean) => void
  activeField: EditorField
  onActiveFieldChange: (field: EditorField) => void
  onNextColumn: (field: EditorField) => void
  onPrevColumn: (field: EditorField) => void
  columnIndex: number
  columnCount: number
  /** #1627 — how the records are ordered, seen from this column. */
  order: HeadingOrder
  onOrder: (columnId: number, order: 'ascending' | 'descending' | 'original') => void
  /** The records on screen are filtered by this column. */
  filtered: boolean
  /** Opens the filter's panel at this column; the keyboard comes back to `from`. */
  onFilter: (columnId: number, from: HTMLElement | null) => void
  isAnyEditorOpen: () => boolean
  /** The address's query: links to the Variables view keep its sort and search (D444). */
  keepView: string
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    isDragging,
  } = useSortable({
    id: column.id,
    // #776: dnd-kit's default `roleDescription` is the literal string
    // "sortable", which it means as *drag-reorderable*. On a TABLE COLUMN
    // HEADER that word already has a specific, different meaning — sort by
    // value — and that is another control of this heading's (#1627: its menu,
    // and the arrow of the sorted one). So the handle says what IT does.
    attributes: { roleDescription: 'draggable column header' },
  })
  const navigate = useNavigate()

  const handleResizeStart = useCallback(() => {
    onColumnResizeStart(column.id)
  }, [column.id, onColumnResizeStart])

  const handleResize = useCallback((delta: number) => {
    onColumnResize(column.id, delta)
  }, [column.id, onColumnResize])

  const handleResizeEnd = useCallback(() => {
    onColumnResizeEnd(column.id)
  }, [column.id, onColumnResizeEnd])

  // Adapt stable parent callbacks to popover's per-column signatures
  const handleSelectDef = useCallback((defId: number | null) => {
    onSelectDef(column.id, defId)
  }, [column.id, onSelectDef])

  const handleOpenChange = useCallback((open: boolean) => {
    onPopoverOpenChange(column.id, open)
  }, [column.id, onPopoverOpenChange])

  // ONE handler, because the endpoint choice moved into `useDeleteVariable`
  // (#812). The `onDeleteComputed` twin it replaces was vestigial: both props
  // resolved to the same `setDeleteColumnTarget`, so the branch decided nothing
  // and existed only to be got wrong on a fourth surface.
  const handleDelete = useCallback((q: DatasetColumn) => {
    onDeleteColumn(q)
  }, [onDeleteColumn])

  const handleResetWidth = useCallback(() => {
    onColumnResetWidth(column.id)
  }, [column.id, onColumnResetWidth])

  const openInVariables = () => navigate(variableViewPath(projectId, datasetId, column.id, keepView))
  const sorted = order === 'ascending' || order === 'descending' ? order : undefined

  // 🔴 The menu's *Filter…* and *Edit name…* open a popover as the menu closes, and both want the
  // keyboard: a popover opened from the item loses it to the menu's own hand-back a moment later, and
  // closes. So the item only says so, and the popover opens where the hand-back would have been.
  const arrowRef = useRef<HTMLButtonElement>(null)
  const next = useRef<'filter' | 'edit' | null>(null)
  const afterMenu = (e: Event) => {
    const opens = next.current
    if (!opens) return
    next.current = null
    e.preventDefault()
    if (opens === 'edit') onPopoverOpenChange(column.id, true)
    else onFilter(column.id, arrowRef.current)
  }
  // Not while another heading's editor is open: Tab goes from one to the next, and this one closes last.
  const returnToArrow = () => { if (!isAnyEditorOpen()) arrowRef.current?.focus() }
  const menu: Omit<ComponentProps<typeof HeadingMenuItems>, 'door'> = {
    column, order, onRecompute, onToggleParticipantVisibility,
    onOrder: chosen => onOrder(column.id, chosen),
    onFilter: () => { next.current = 'filter' },
    onEdit: () => { next.current = 'edit' },
    onEditInVariables: openInVariables,
    onDeleteColumn: handleDelete,
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <th
          ref={setNodeRef}
          // #772: `<th>` alone does not tell a screen reader which way it
          // heads. Without `scope`, cell navigation across a 120×11 grid
          // announces values with nothing to attach them to.
          scope="col"
          /* 🔴 **AN EXPLICIT NAME, AND #931 IS WHY IT LANDED HERE (#915).**
             `columnheader` is a name-from-content role, so the header's name was
             everything inside it concatenated — measured:
             `"Reorder column Department Department ordinal — manual column"`,
             read out for every cell in that column. The keyboard opener this
             change adds is a FOURTH contributor, so shipping #931 without this
             would have made a filed ⚪ defect measurably worse. An explicit
             `aria-label` wins over content, which fixes the pre-existing noise
             and makes the new button free at the same time.
             ⚠️ The type and basis are not lost — they stay visible, and the
             editor announces them. A column's NAME should be its name. */
          aria-label={columnDisplayLabel(column)}
          /**
           * Double-click opens this variable in the Variables view — jamovi's
           * gesture for the same surface (design note §11), and it was free:
           * `ResizeHandle` stops propagation on its own double-click, so the
           * width-reset keeps working (verified, not assumed).
           *
           * ⚠️ Single-click already opens the editor popover, so a double-click
           * necessarily toggles it open-then-shut first. Closing it explicitly
           * is what stops that landing us on the next page with a stale open
           * state. Form controls are excluded because the popover's own inline
           * editors would otherwise navigate away mid-edit — Radix PORTALS the
           * popover content, so this only guards the trigger's own children.
           *
           * ⚠️ This is a mouse-only affordance by nature. The keyboard path is
           * the popover's "Edit in the Variables view" link, which is why that
           * item stays even though this gesture exists.
           */
          onDoubleClick={(e) => {
            // ⚠️ Buttons too (#1627): turning the order round twice, quickly, is a double click.
            if ((e.target as HTMLElement).closest('input, textarea, select, button, a, [role="button"]')) return
            onPopoverOpenChange(column.id, false)
            openInVariables()
          }}
          // On the sorted column alone, and on the cell: the arrow below names the act, not the state.
          aria-sort={sorted}
          className="px-3 py-2 text-center text-xs font-medium text-mm-text border-l sticky top-0 z-20 bg-mm-bg group/col"
          style={{ opacity: isDragging ? 0.4 : 1 }}
        >
          <ColumnEditorPopover
            column={column}
            open={isPopoverOpen && !isDragging}
            onOpenChange={handleOpenChange}
            activeField={activeField}
            onActiveFieldChange={onActiveFieldChange}
            onColumnNameEdit={onColumnNameEdit}
            onColumnTextEdit={onColumnTextEdit}
            onTypeChange={onTypeChange}
            onSelectDef={handleSelectDef}
            activeDef={activeDef}
            onNextColumn={onNextColumn}
            onPrevColumn={onPrevColumn}
            onDeleteColumn={handleDelete}
            onRecompute={onRecompute}
            onLinkByColumn={onLinkByColumn}
            onReturnFocus={returnToArrow}
            keepView={keepView}
            projectId={projectId}
            datasetId={datasetId}
            columnIndex={columnIndex}
            columnCount={columnCount}
          >
            <div
              className="cursor-pointer"
              /* Mouse convenience only — clicking anywhere on the header still
                 opens the editor, as it always has. It carries NO role and NO
                 tabIndex: the keyboard opener is the real button below, and
                 giving this div a role would nest the drag handle, the
                 equivalence link and the domain pills inside an interactive
                 element (#560's trap). ⚠️ The guard is the same one the import
                 drop zones need — ignore clicks that originate on an
                 interactive descendant, or the pill's own button opens the
                 popover as well as navigating.
                 🔴 And ignore clicks from OUTSIDE it (#1111's rule): the arrow's
                 menu is drawn elsewhere, but React hands its clicks up to this
                 div. Every item flashed the editor open, and *Delete variable…*
                 lost the keyboard to it, from its dialog to the arrow (#2230). */
              onClick={(e) => {
                if (!e.currentTarget.contains(e.target as Node)) return
                if ((e.target as HTMLElement).closest('button, a, input, textarea, select, [role="button"]')) return
                onPopoverOpenChange(column.id, true)
              }}
            >
              {/* Drag handle — visible on hover */}
              {/* #776/#559: the handle is a real (keyboard-draggable) control,
                  so it needs a name that says WHAT it moves — "Drag to reorder"
                  eleven times over says nothing about which column you are on.
                  `focus-visible:opacity-100` because it is reachable by Tab and
                  was revealed on hover only. */}
              <div
                {...attributes}
                {...listeners}
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-0 bottom-0 w-4 flex items-center justify-center opacity-0 group-hover/col:opacity-100 focus-visible:opacity-100 cursor-grab active:cursor-grabbing z-10"
                aria-label={`Reorder column ${columnDisplayLabel(column)}`}
                title="Drag to reorder"
              >
                <GripVertical aria-hidden className="w-3 h-3 text-mm-text-faint" />
              </div>
              <ColumnHeaderContent
                column={column}
                activeDef={activeDef}
                domainPills={domainPills}
                projectId={projectId}
                onRemoveFromGroup={onRemoveFromGroup}
                marks={(sorted || filtered) && (
                  <>
                    {sorted && (
                      <SortButton
                        arrowOnly
                        label={`Turn the order round: ${columnDisplayLabel(column)}`}
                        sort={sorted}
                        onSort={() => onOrder(column.id, sorted === 'ascending' ? 'descending' : 'ascending')}
                      />
                    )}
                    {filtered && <FilterMark />}
                  </>
                )}
              />
              {/* 🔴 THE KEYBOARD'S WAY IN (#931). A real `<button>`, a sibling of
                  the drag handle rather than its ancestor, so nothing is nested.
                  It opens the heading's MENU since #1627 (D437), whose *Edit name…*
                  opens the editor this button used to.
                  ⚠️ Revealed on hover, on focus AND while its menu is open — a
                  focusable control at `opacity: 0` is WCAG 2.4.7, the #777
                  asymmetry. ⚠️ Named per COLUMN: eleven buttons all called "Column
                  options" say nothing about which one you are on (#559/#891). */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    ref={arrowRef}
                    type="button"
                    aria-label={`Sort or edit ${columnDisplayLabel(column)}`}
                    className="absolute right-0 top-0 bottom-0 w-4 flex items-center justify-center opacity-0 group-hover/col:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 focus-visible:ring-2 focus-visible:ring-ring rounded outline-none z-10"
                  >
                    <ChevronDown aria-hidden className="w-3 h-3 text-mm-text-faint" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" onCloseAutoFocus={afterMenu}>
                  <HeadingMenuItems door="arrow" {...menu} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </ColumnEditorPopover>
          <ResizeHandle
            onResizeStart={handleResizeStart}
            onResize={handleResize}
            onResizeEnd={handleResizeEnd}
            onDoubleClick={handleResetWidth}
          />
        </th>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={afterMenu}>
        <HeadingMenuItems door="rightClick" {...menu} />
      </ContextMenuContent>
    </ContextMenu>
  )
})

// ── Participant cell with link popover ───────────────────────────────────────

export function ParticipantCell({
  row,
  projectId,
  linkedParticipantMap,
  onLink,
  suggestedIdentifier = null,
  linkRefusal = null,
}: {
  row: DatasetDataRow
  projectId: number
  linkedParticipantMap: Map<number, string>
  onLink: (rowId: number, participantId: number | null, participantName: string | null) => void
  /** #532: this row's identifier-column value (falling back to row_identifier),
   *  trimmed — drives the "New participant from this row" affordance. */
  suggestedIdentifier?: string | null
  /** Row 45 (i) — the sentence refusing a re-link on a tool-maintained table.
   *  Every record there ALREADY IS one participant, and re-pointing a row at a
   *  different person would break the one-row-per-person invariant the whole
   *  design rests on — which is why the server refuses it at THREE endpoints. */
  linkRefusal?: string | null
}) {
  const [open, setOpen] = useState(false)
  const isLinked = row.participant_id != null

  const handleUnlink = (e: React.MouseEvent) => {
    e.stopPropagation()
    onLink(row.id, null, null)
  }

  return (
    <td className={`px-3 py-2 text-sm whitespace-nowrap sticky left-[96px] z-10 bg-mm-surface group-hover:bg-mm-surface-hover border-r w-[160px] min-w-[160px] ${row.found?.participant ? FOUND_TABLE_CELL : ''}`}>
      {/* Row 45 (i) — on a tool-maintained table the link is NOT editable: the
          record IS the participant. The cell says so in its title, rather than
          offering a control that opens a picker whose every choice the server
          would 409. Not a "disabled control" either — there is nothing here to
          disable, so showing one would invent an affordance that never existed.
          The name itself opens their page (row 63, D422). */}
      {linkRefusal ? (
        <span className="text-sm font-medium text-mm-text" title={linkRefusal}>
          {row.participant_id != null && row.participant_display_name ? (
            <Link to={personPagePath(projectId, row.participant_id)} className={PASSAGE_LINK}>
              {row.participant_display_name}
            </Link>
          ) : (row.participant_display_name ?? '—')}
          <span className="sr-only"> — {linkRefusal}</span>
        </span>
      ) : (
      <Popover open={open} onOpenChange={setOpen}>
        {/* The linked shape needs an ANCHOR rather than a trigger-as-wrapper,
            for #931's reason one cell over: the Unlink button must stay a
            SIBLING of the opener, never nested inside it. The unlinked shape is
            already a single real button and is left exactly as it was. */}
        <PopoverAnchor asChild>
          <div className="relative group/cell inline-flex items-center">
            {isLinked ? (
            /* 🔴 THE SAME DEFECT AS #931, AND IT WAS NOT FILED — because
               Lighthouse ran on the PARTICIPANT table, where `linkRefusal` is
               set and this Popover never mounts at all. On an ordinary dataset
               every LINKED row rendered a bare `<div>` here, so Radix's
               `aria-haspopup`/`aria-expanded`/`aria-controls` were just as
               illegal and there was just as little keyboard opener — with an
               interactive Unlink button nested inside for good measure.
               ⚠️ *A measurement tool reports what was RENDERED.* Fixing only
               the filed half would have left the next Lighthouse run on a
               different corpus re-reporting the same rule. */
            <>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={`Change linked participant: ${row.participant_display_name}`}
                  className="cursor-pointer text-left rounded focus-visible:ring-2 focus-visible:ring-ring outline-none"
                >
                  <span className="text-sm font-medium text-mm-text hover:text-mm-blue-text">
                    {row.participant_display_name}
                  </span>
                </button>
              </PopoverTrigger>
              {/* ⚠️ Reveals on FOCUS as well as hover (#777) — it is focusable,
                  and a focusable control at `opacity: 0` is WCAG 2.4.7. It was
                  `hidden group-hover/cell:flex`, which cannot be focused into at
                  all: `display: none` removes it from the tab order outright, so
                  unlinking was mouse-only even before this. */}
              <button
                type="button"
                onClick={handleUnlink}
                aria-label={`Unlink participant ${row.participant_display_name}`}
                className="ml-1 opacity-0 group-hover/cell:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring outline-none inline-flex items-center justify-center w-4 h-4 rounded-full bg-muted hover:bg-red-100 text-mm-text-muted hover:text-red-700"
              >
                <X aria-hidden className="w-3 h-3" />
              </button>
            </>
          ) : (
            <PopoverTrigger asChild>
              <button className="flex items-center gap-1 text-sm text-mm-text-faint hover:text-mm-blue-text">
                <Link2 aria-hidden className="w-3 h-3" />
                <span>Link...</span>
              </button>
            </PopoverTrigger>
          )}
          </div>
        </PopoverAnchor>
        <PopoverContent
          // #929's remedy, for the reason #929 found it: at 640×360 (a 1280×720
          // window at 200% zoom) this ran 265px off the top of the viewport
          // with its search box out of reach — MEASURED at 436px tall, and it
          // was ~370px before #1045's note joined it, so over already.
          // `avoidCollisions` only FLIPS. So: cap it at the space Radix
          // reports, make it a column in which the option list is the one
          // child that shrinks, and let the whole popover scroll as the last
          // resort when even its fixed parts do not fit.
          className="w-64 p-0 flex flex-col max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain"
          align="start"
          collisionPadding={8}
          aria-label="Link a participant"
        >
          {/* 🔴 #1045 — EVERYTHING the picker needs lives in a component that
              exists only while the picker is open. The option list used to be
              written inline here, and JSX children are evaluated when the PARENT
              renders — whether or not a closed popover ever mounts them — so all
              200 cells of a page built one button per participant while every
              picker was shut. The query it read was `enabled: open`, but a
              disabled observer still RETURNS what another surface cached (the
              import page, the Participants page, one opened picker), so the full
              list was in hand on every row: 1,817 MB and 8.4 s to open a page of
              a 20,000-participant dataset, and a renderer out of memory — a
              white window — at 122,382. Closed cells now hold no query observer
              at all, which is what `ParticipantCell.test.tsx` asserts. */}
          <ParticipantPicker
            row={row}
            projectId={projectId}
            linkedParticipantMap={linkedParticipantMap}
            onLink={onLink}
            suggestedIdentifier={suggestedIdentifier}
            onClose={() => setOpen(false)}
          />
        </PopoverContent>
      </Popover>
      )}
    </td>
  )
}

/**
 * The open link picker — mounted by `ParticipantCell`'s popover only while it
 * is open, so its query, its search and its list cost nothing on a closed row.
 * Closing unmounts it, which is also what clears the search.
 */
function ParticipantPicker({
  row,
  projectId,
  linkedParticipantMap,
  onLink,
  suggestedIdentifier,
  onClose,
}: {
  row: DatasetDataRow
  projectId: number
  linkedParticipantMap: Map<number, string>
  onLink: (rowId: number, participantId: number | null, participantName: string | null) => void
  suggestedIdentifier: string | null
  onClose: () => void
}) {
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const queryClient = useQueryClient()
  const limitNoteId = useId()
  // #1190 (D12) — rendered INSIDE the popover's content, so the dialog is a React
  // descendant of it: Radix's layers keep the picker open beneath it, and Cancel hands
  // focus back to the create button it was pressed from.
  const { ask: askWithdrawn, dialog: withdrawnDialog } = useWithdrawnIdentifierConfirm()

  const participantsQuery = useQuery({
    queryKey: ['participants', projectId],
    queryFn: () => participantsApi.list(projectId),
    retry: retryUnanswered,
  })

  const participants = useMemo(() => participantsQuery.data?.participants ?? [], [participantsQuery.data?.participants])
  /**
   * #963 — whether the participant list is an ANSWER.
   *
   * Fetched on OPEN, so EVERY cold open of this picker showed "No participants
   * found" beside an enabled *New participant "R00001"* — driven on the running
   * app against a project with 30 participants.
   *
   * ⚠️ Unlike the code/category pickers, the SERVER refuses a duplicate
   * identifier (409, `routers/participants.py`), so no twin can be created.
   * What the unanswered list breaks is the RECOVERY below: `handleCreateFromRow`
   * resolves that 409 by finding the existing participant and linking to it,
   * and over an empty list it falls to the last arm — "already exists — pick it
   * from the list" — pointing at a list with nothing in it. Hence this is about
   * the words and the wasted round trip, not about data.
   *
   * ✅ The disabled-query trap (§1 of the internal design notes) cannot
   * arise here: this component mounts only while the picker is open, so its
   * query is never disabled (#1045 moved it out of the always-mounted cell).
   */
  const participantsLoad = useListLoad(participantsQuery)
  const participantsKnown = participantsLoad.status === 'ready'

  // #1045 — ranked (exact → prefix → contains) and BOUNDED: one open picker
  // rendering 122,382 buttons is itself a freeze. The note below says the list
  // stops early; search is what reaches the rest (`lib/participant-search.ts`).
  const searching = search.trim() !== ''
  const matches = useMemo(() => searchParticipants(participants, search), [participants, search])
  const shown = useMemo(() => matches.slice(0, PARTICIPANT_LIST_LIMIT), [matches])
  const limitNote = participantsKnown ? pickerLimitNote(shown.length, matches.length, searching) : null

  const isLinked = row.participant_id != null

  const handleSelect = (participant: Participant) => {
    const name = participant.display_name || participant.identifier
    onLink(row.id, participant.id, name)
    onClose()
  }

  // #532: create a participant FROM this row (identifier = the row's
  // identifier-column value, falling back to row_identifier) and link it in one
  // gesture. The backend's 409-on-duplicate-identifier becomes "link to that
  // existing participant instead" — unless it is already linked to another row
  // in this dataset (one row per participant per dataset).
  const handleCreateFromRow = async () => {
    // #963 — `participantsKnown` is checked here as well as on the button
    // because the 409 recovery reads `participants`, and this is the one place
    // that can state WHY it is refusing rather than silently doing nothing.
    if (!suggestedIdentifier || creating || !participantsKnown) return
    setCreating(true)
    try {
      // #1190 (D12) — an ID that belongs to someone who withdrew is refused with its
      // own 409; the researcher is asked, and only "Create anyway" sends the override.
      // Every OTHER 409 (the duplicate below) is rethrown as it came.
      const created = await createConfirmingWithdrawn(
        (confirm) => participantsApi.create(projectId, confirm
          ? { identifier: suggestedIdentifier, confirm_withdrawn: true }
          : { identifier: suggestedIdentifier }),
        askWithdrawn,
      )
      if (created === null) return // declined — nothing created, the picker stays as it was
      queryClient.invalidateQueries({ queryKey: ['participants', projectId] })
      toast.success(`Created participant "${created.display_name || created.identifier}"`)
      handleSelect(created)
    } catch (err) {
      if ((err as { status?: number })?.status === 409) {
        const existing = participants.find(p => p.identifier === suggestedIdentifier)
        const linkedElsewhere = existing
          && linkedParticipantMap.has(existing.id)
          && existing.id !== row.participant_id
        if (existing && !linkedElsewhere) {
          toast.success(
            `"${suggestedIdentifier}" already existed — linked to that participant`,
          )
          handleSelect(existing)
        } else if (existing) {
          toast.error(
            `Participant "${suggestedIdentifier}" is already linked to record ${linkedParticipantMap.get(existing.id)}.`,
          )
        } else {
          // Popover list is stale (created elsewhere) — refresh so it appears.
          queryClient.invalidateQueries({ queryKey: ['participants', projectId] })
          toast.error(
            `A participant with ID "${suggestedIdentifier}" already exists — pick it from the list.`,
          )
        }
      } else {
        toast.error('Could not create participant.')
      }
    } finally {
      setCreating(false)
    }
  }

  const { focusedIndex, getItemProps, listProps } = useListKeyboardNav({
    itemCount: shown.length,
    onSelect: (i) => {
      const p = shown[i]
      if (p && (!linkedParticipantMap.has(p.id) || p.id === row.participant_id)) handleSelect(p)
    },
  })

  return (
    <>
      {/* In `ParticipantCell`'s capped column only the option list shrinks
          (down to `min-h-20`, so a few options always show); every other part
          is `shrink-0`, so a short viewport scrolls the popover rather than
          squeezing the search box or the create button to nothing. */}
      <div className="p-2 border-b shrink-0">
        {/* #1092 — the wording all three participant pickers share. This box
            had no name of its own, so its placeholder was its name. */}
        <Input
          placeholder={PARTICIPANT_SEARCH_PLACEHOLDER}
          aria-label={PARTICIPANT_SEARCH_LABEL}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={listProps.onKeyDown}
          aria-describedby={limitNote ? limitNoteId : undefined}
          className="h-8 text-sm"
          autoFocus
        />
      </div>

      {isLinked && (
        <div className="px-3 py-2 border-b bg-mm-bg shrink-0 space-y-1">
          <p className="text-xs text-mm-text-muted [overflow-wrap:anywhere]">
            Current: <span className="font-medium text-mm-text">{row.participant_display_name}</span>
          </p>
          <div className="flex items-center justify-between gap-3 text-xs">
            {row.participant_id != null && (
              <Link to={personPagePath(projectId, row.participant_id)} className={PASSAGE_LINK}>
                Open their page
              </Link>
            )}
            {/* #1092 — red-500 on this band measured 3.2:1; the darker pair is
                the one the app uses for destructive text elsewhere. */}
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onLink(row.id, null, null); onClose() }}
              className="text-red-700 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300"
            >
              Remove link
            </button>
          </div>
        </div>
      )}

      {/* #963 — the load state is not a participant, so it sits outside the
          scroller the keyboard nav owns. */}
      {!participantsKnown && (
        <LoadState
          load={participantsLoad}
          size="panel"
          loadingLabel="Loading participants…"
          failedTitle="The participants could not be loaded."
        />
      )}
      {/* A floor of ~2½ options only when there are more than that to show; a
          shorter list is its own size and never shrinks, so one result is not
          padded out with an empty band. */}
      <div ref={listProps.ref} className={`max-h-[240px] overflow-y-auto ${shown.length > 2 ? 'min-h-20' : 'shrink-0'}`}>
        {!participantsKnown ? null : shown.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-mm-text-muted">
            {searching ? noParticipantsMatch(search) : NO_PARTICIPANTS_YET}
          </div>
        ) : (
          shown.map((p, i) => {
            const name = p.display_name || p.identifier
            const alreadyLinkedTo = linkedParticipantMap.get(p.id)
            const isCurrentRow = p.id === row.participant_id
            const isDisabled = !!alreadyLinkedTo && !isCurrentRow
            const itemProps = getItemProps(i)

            return (
              <button
                key={p.id}
                onClick={() => !isDisabled && handleSelect(p)}
                disabled={isDisabled}
                // The linked participant was marked by its tint alone, so the
                // tree could not say which one is this record's (a11y-name-sweep
                // run 9). A STATE, so `aria-current` — never folded into the name.
                aria-current={isCurrentRow ? 'true' : undefined}
                data-focused={itemProps['data-focused']}
                onMouseEnter={itemProps.onMouseEnter}
                // #1092 — the current link takes the house selected-row recipe
                // and a check, as "Who is this document about?" does; it was a
                // hand-written tint, the one participant picker that did not.
                className={`w-full text-left px-3 py-2 text-sm border-b last:border-b-0 ${
                  isCurrentRow
                    ? SELECTED_ROW
                    : isDisabled
                      ? 'opacity-50 cursor-not-allowed bg-mm-bg'
                      : focusedIndex === i
                        ? 'bg-accent text-accent-foreground'
                        : 'hover:bg-mm-surface-hover'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium min-w-0 truncate">{name}</span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {p.role && <span className="text-xs text-mm-text-faint">{p.role}</span>}
                    {isCurrentRow && <Check className="w-3.5 h-3.5 text-mm-blue-text" aria-hidden="true" />}
                  </span>
                </div>
                {p.linked_speakers.length > 0 && (
                  <div className="text-[11px] text-mm-text-faint">
                    {p.linked_speakers.length} conversation{p.linked_speakers.length !== 1 ? 's' : ''}
                  </div>
                )}
                {isDisabled && alreadyLinkedTo && (
                  <div className="text-[11px] text-amber-600">Already linked to {alreadyLinkedTo}</div>
                )}
              </button>
            )
          })
        )}
      </div>

      {/* #1045 — the bounded list says it is bounded. Outside the scroller so
          it is not taken for an option, and tied to the search box as its
          description so a keyboard user hears it where they type. */}
      {limitNote && (
        <p id={limitNoteId} className="px-3 py-2 border-t text-[11px] text-mm-text-muted shrink-0">
          {limitNote}
        </p>
      )}

      {suggestedIdentifier && (
        <div className="p-1.5 border-t shrink-0">
          <button
            onClick={() => void handleCreateFromRow()}
            // #963 — a transient precondition, so native `disabled`
            // (`lib/mode-disabled.ts`): the 409 recovery this button relies
            // on cannot work against an unanswered list.
            disabled={!participantsKnown}
            // #1190 (D12) — BUSY is `aria-disabled` + the handler's `creating`
            // guard, never `disabled` (#959/#965): a withdrawn ID's confirm opens
            // while the request is in flight, and a button Chrome had blurred left
            // the dialog no opener to hand focus back to on Cancel.
            aria-disabled={creating || undefined}
            aria-busy={creating || undefined}
            title={
              !participantsKnown
                ? (participantsLoad.status === 'failed'
                  ? 'The participants could not be loaded'
                  : 'Still loading the participants')
                : undefined
            }
            className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-sm text-mm-green-text hover:bg-mm-surface-hover disabled:opacity-50 aria-disabled:opacity-50"
          >
            {creating ? (
              <LoaderCircle className="w-3.5 h-3.5 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <UserPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              New participant &ldquo;{suggestedIdentifier}&rdquo;
            </span>
          </button>
        </div>
      )}
      {withdrawnDialog}
    </>
  )
}

// ── Data row ─────────────────────────────────────────────────────────────────

export const DataRow = memo(function DataRow({
  row,
  rowIndex,
  columns,
  activeDefinitions,
  onOpenText,
  projectId,
  linkedParticipantMap,
  onLink,
  selectedCell,
  rovingCell,
  onCellSelect,
  editingCell,
  onStartEdit,
  onCellSave,
  onCellCancel,
  onTabNav,
  onEnterNav,
  onDeleteRow,
  deleteRowRefusal,
  linkRefusal,
  domainScoreCols,
  declareRowPosition,
}: {
  row: DatasetDataRow
  rowIndex: number
  columns: DatasetColumn[]
  activeDefinitions: Record<number, number | null>
  onOpenText: (questionText: string, fullText: string) => void
  projectId: number
  linkedParticipantMap: Map<number, string>
  onLink: (rowId: number, participantId: number | null, participantName: string | null) => void
  selectedCell: { rowId: number; columnId: number } | null
  /** The grid's single tab stop (#946). Usually the selection; the FIRST cell
   *  when nothing is selected, because a grid with no tab stop cannot be
   *  reached at all — see `lib/dataset-grid-nav.ts::rovingStop`. */
  rovingCell?: { rowId: number; columnId: number } | null
  onCellSelect: (rowId: number, columnId: number) => void
  editingCell: { rowId: number; columnId: number } | null
  onStartEdit: (rowId: number, columnId: number) => void
  onCellSave: (answerId: number, value: string | null, goingTo?: Element | null) => void
  onCellCancel: (goingTo?: Element | null) => void
  onTabNav: (rowId: number, columnId: number, direction: 'next' | 'prev') => void
  onEnterNav: (rowId: number, columnId: number) => void
  onDeleteRow: (rowId: number, recordLabel: string) => void
  /** The sentence refusing a row delete on a tool-maintained table, or null on
   *  an ordinary one. Threaded rather than derived here: the ONE predicate lives
   *  in `lib/managed-dataset.ts` and this component never sees the dataset. */
  deleteRowRefusal?: string | null
  /** Row 45 (i) — refuses re-linking a row on a tool-maintained table. */
  linkRefusal?: string | null
  domainScoreCols?: DomainScoreColumn[]
  /** 10-19 row 19 — true when the grid shows one PAGE of a larger dataset, so
   *  the row says where it sits in the whole set (`aria-rowindex`). */
  declareRowPosition?: boolean
}) {
  // ⚠️ `rowIndex` is DATASET-scoped, not page-scoped — the caller adds the
  // page offset. Page-scoped it restarted at "R1" on every page, so on a
  // dataset with no identifier column two different records carried the same
  // label 200 rows apart. Latent rather than live (measured 2026-08-25: 0 of
  // 75,699 GSS rows and 0 of 48 Ferncrest rows lack an identifier), but record
  // identity is exactly what the #834 deep link makes load-bearing.
  // ⚠️ And since #1627 it is not the label at all: a sorted, searched or filtered grid would give a record
  // without an ID the name of whichever stood in its place, so the server sends the record's own number.
  const recordLabel = recordLabelOf(row)

  // #532: the row's identity for create-from-row — the identifier column's
  // value when the dataset has one (trim-then-exact, the linking seam's rule),
  // else the row_identifier.
  const idCol = columns.find(c => c.column_type === 'identifier')
  const suggestedIdentifier =
    (idCol ? row.values[String(idCol.id)]?.value_text?.trim() : undefined)
    || row.row_identifier?.trim()
    || null
  // Row 62 — a blank code cell says why, where the reason is the coding.
  const whyBlank = blankCodeCells(columns, id => row.values[String(id)]?.value_text)

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {/* `data-row-id` is the deep-link's only DOM contract (#834). A search
            hit scrolls to `tr[data-row-id="N"]` and then indexes into
            `tr.cells` using the position of the matching `<col data-col-id>` in
            the table's colgroup — which is why the marker lives HERE and not on
            each cell: `EditableCell` returns ten different `<td>` branches by
            type and edit state, so a per-cell attribute would be ten places to
            keep in step. Renaming this attribute breaks `useRecordFocus`. */}
        {/* `aria-rowindex` is 1-based and counts the header row, so record N
            of the dataset is row N + 1 (`DatasetView`'s `aria-rowcount`). */}
        <tr
          className="group border-b"
          data-row-id={row.id}
          aria-rowindex={declareRowPosition ? rowIndex + 2 : undefined}
        >
          {/* #772 — the record id is this row's HEADER, not a value.
            *
            * It was a `<td>`, so every body cell in a 120×11 grid had a column
            * to name it and nothing to say WHICH RECORD it belonged to: cell
            * navigation announced "Post_Score, 14" with no way to learn whose
            * 14 that was. `scope="row"` is what makes the identifier travel
            * with each cell.
            *
            * ⚠️ `text-left` is load-bearing, not tidying — a `<th>` centres by
            * UA default where a `<td>` does not, so dropping it silently
            * re-aligns the sticky identity column. `font-medium` already
            * overrides the bold. */}
          <th
            scope="row"
            className={`px-3 py-2 text-left text-sm font-medium font-mono whitespace-nowrap sticky left-0 z-10 bg-mm-surface group-hover:bg-mm-surface-hover w-[96px] min-w-[96px] ${row.found?.record ? FOUND_TABLE_CELL : ''}`}
            title={recordLabel}
          >
            {recordLabel}
          </th>
          <ParticipantCell
            row={row}
            projectId={projectId}
            linkedParticipantMap={linkedParticipantMap}
            onLink={onLink}
            suggestedIdentifier={suggestedIdentifier}
            linkRefusal={linkRefusal}
          />
          {columns.map((q) => {
            const activeDefId = activeDefinitions[q.id]
            const activeDef = activeDefId != null
              ? (q.recode_definitions || []).find(d => d.id === activeDefId) || null
              : null
            const isEditing = editingCell?.rowId === row.id && editingCell?.columnId === q.id
            const isSelected = selectedCell?.rowId === row.id && selectedCell?.columnId === q.id
            const isRovingStop = rovingCell?.rowId === row.id && rovingCell?.columnId === q.id
            return (
              <EditableCell
                key={q.id}
                answer={row.values[String(q.id)]}
                column={q}
                activeDef={activeDef}
                isSelected={isSelected}
                isRovingStop={isRovingStop}
                isEditing={isEditing}
                onSelect={() => onCellSelect(row.id, q.id)}
                onStartEdit={() => onStartEdit(row.id, q.id)}
                onSave={onCellSave}
                onCancel={onCellCancel}
                onTabNav={(dir) => onTabNav(row.id, q.id, dir)}
                onEnterNav={() => onEnterNav(row.id, q.id)}
                onOpenText={onOpenText}
                emptyText={whyBlank.get(q.id)}
                isFound={row.found?.column_ids.includes(q.id)}
              />
            )
          })}
          {domainScoreCols?.map(ds => {
            const score = ds.scores[String(row.id)]
            return (
              <td
                key={`ds-${ds.domain_id}`}
                className="px-2 py-2 text-sm text-center font-mono text-mm-text-secondary border-l"
                style={{ borderLeftColor: ds.domain_color || undefined, borderLeftWidth: ds.domain_color ? 3 : 1 }}
              >
                {score != null ? score.toFixed(2) : <span className="text-mm-text-faint italic">--</span>}
              </td>
            )
          })}
        </tr>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {/* Row 45 (i) — on a tool-maintained table the row set is DERIVED from
            `Participant`, so the server 409s this. The item takes the
            PERSISTENT-MODE arm (#754) rather than vanishing: a researcher who
            simply cannot find Delete learns nothing, while one who reads "this
            record is a participant" learns where it actually goes away. The
            click guard inside `modeDisabledProps` is the load-bearing half —
            `aria-disabled` changes what a control announces and nothing about
            what it does. */}
        <ContextMenuItem
          {...modeDisabledProps<HTMLDivElement>({
            label: `Delete Record (${recordLabel})`,
            blockedReason: deleteRowRefusal ?? null,
            onActivate: () => onDeleteRow(row.id, recordLabel),
          })}
          title={deleteRowRefusal ?? undefined}
          className={`text-red-600 ${MODE_DISABLED_CLASS}`}
        >
          <Trash2 className="w-4 h-4 mr-2" />
          Delete Record ({recordLabel})
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}, (prev, next) => {
  // Custom comparator: compare selectedCell/editingCell only for this row
  if (prev.row !== next.row) return false
  if (prev.rowIndex !== next.rowIndex) return false
  if (prev.columns !== next.columns) return false
  if (prev.activeDefinitions !== next.activeDefinitions) return false
  if (prev.onOpenText !== next.onOpenText) return false
  if (prev.projectId !== next.projectId) return false
  if (prev.linkedParticipantMap !== next.linkedParticipantMap) return false
  if (prev.onLink !== next.onLink) return false
  if (prev.onCellSelect !== next.onCellSelect) return false
  if (prev.onStartEdit !== next.onStartEdit) return false
  if (prev.onCellSave !== next.onCellSave) return false
  if (prev.onCellCancel !== next.onCellCancel) return false
  if (prev.onTabNav !== next.onTabNav) return false
  if (prev.onEnterNav !== next.onEnterNav) return false
  if (prev.onDeleteRow !== next.onDeleteRow) return false
  if (prev.deleteRowRefusal !== next.deleteRowRefusal) return false
  if (prev.linkRefusal !== next.linkRefusal) return false
  if (prev.domainScoreCols !== next.domainScoreCols) return false
  if (prev.declareRowPosition !== next.declareRowPosition) return false
  // Only re-render if selectedCell/editingCell relevance to THIS row changed
  const prevHasSelected = prev.selectedCell?.rowId === prev.row.id
  const nextHasSelected = next.selectedCell?.rowId === next.row.id
  if (prevHasSelected !== nextHasSelected) return false
  if (prevHasSelected && nextHasSelected && prev.selectedCell!.columnId !== next.selectedCell!.columnId) return false
  // #946 — the roving tab stop is compared per-row for the same reason the
  // selection is: an arrow press moves it between two rows, and re-rendering
  // every row of a 200-row page for that would undo this comparator's whole
  // purpose.
  const prevHasRoving = prev.rovingCell?.rowId === prev.row.id
  const nextHasRoving = next.rovingCell?.rowId === next.row.id
  if (prevHasRoving !== nextHasRoving) return false
  if (prevHasRoving && nextHasRoving && prev.rovingCell!.columnId !== next.rovingCell!.columnId) return false
  const prevHasEditing = prev.editingCell?.rowId === prev.row.id
  const nextHasEditing = next.editingCell?.rowId === next.row.id
  if (prevHasEditing !== nextHasEditing) return false
  if (prevHasEditing && nextHasEditing && prev.editingCell!.columnId !== next.editingCell!.columnId) return false
  return true
})
