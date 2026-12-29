/**
 * A heading's menu on the Data grid, drawn ONCE for its two doors: the arrow in the heading, and a
 * right click on it (#1627, D437). Radix has a set of parts for each, so the items take theirs from
 * `PARTS`; a second list of items is how one door would come to offer what the other does not.
 *
 * *Filter…* and *Edit name, label and type…* only REPORT. Each opens a popover, once this menu has
 * closed and let go of the keyboard (`onCloseAutoFocus` in `DatasetGridComponents`).
 */
import { Check, Filter, Pencil, RefreshCw, Settings2, Trash2 } from 'lucide-react'
import {
  ContextMenuItem, ContextMenuRadioGroup, ContextMenuRadioItem, ContextMenuSeparator,
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import type { DatasetColumn } from '@/lib/api'
import { PARTICIPANT_PROFILE_TYPES, variableDeleteEndpoint } from '@/lib/dataset-constants'
import { isManagedColumn } from '@/lib/magnitude-rollup-basis'

const PARTS = {
  arrow: {
    Item: DropdownMenuItem, Radios: DropdownMenuRadioGroup, Radio: DropdownMenuRadioItem,
    Line: DropdownMenuSeparator,
  },
  rightClick: {
    Item: ContextMenuItem, Radios: ContextMenuRadioGroup, Radio: ContextMenuRadioItem,
    Line: ContextMenuSeparator,
  },
} as const

/** How the grid is sorted, seen from one variable: by it, or in the dataset's own order, or by another ('') . */
export type HeadingOrder = 'ascending' | 'descending' | 'original' | ''

export default function HeadingMenuItems({
  door, column, order, onOrder, onFilter, onEdit, onEditInVariables, onRecompute, onToggleParticipantVisibility,
  onDeleteColumn,
}: {
  door: keyof typeof PARTS
  column: DatasetColumn
  order: HeadingOrder
  onOrder: (order: 'ascending' | 'descending' | 'original') => void
  onFilter: () => void
  onEdit: () => void
  onEditInVariables: () => void
  onRecompute?: (column: DatasetColumn) => void
  onToggleParticipantVisibility?: (column: DatasetColumn) => void
  onDeleteColumn: (column: DatasetColumn) => void
}) {
  const { Item, Radios, Radio, Line } = PARTS[door]
  return (
    <>
      {/* `onSelect`, not `onValueChange`: a press on the order already chosen makes the list again. */}
      <Radios value={order} aria-label="Order of the records">
        <Radio value="ascending" onSelect={() => onOrder('ascending')}>Sort ascending</Radio>
        <Radio value="descending" onSelect={() => onOrder('descending')}>Sort descending</Radio>
        <Radio value="original" onSelect={() => onOrder('original')}>Original order</Radio>
      </Radios>
      <Line />
      <Item onSelect={onFilter}>
        <Filter className="w-4 h-4 mr-2" aria-hidden="true" />
        Filter…
      </Item>
      <Line />
      <Item onSelect={onEdit}>
        <Pencil className="w-4 h-4 mr-2" aria-hidden="true" />
        Edit name, label and type…
      </Item>
      {/* "Column details…" and "Edit formula…" have one home, the Variables view (design note E). */}
      <Item onSelect={onEditInVariables}>
        <Settings2 className="w-4 h-4 mr-2" aria-hidden="true" />
        Edit in the Variables view
      </Item>
      {/* 🔴 TWO kinds of recomputable column, told apart by WHAT is stale. A computed column carries
          its own `stale` flag, set when a column it depends on changes. A score column depends on
          CODING, not on columns, so its freshness lives on the DATASET, and the verb is offered whether
          or not anything is known to have changed: `managed_stale=false` means "nothing told us
          otherwise", never "up to date". */}
      {onRecompute && (isManagedColumn(column) || (column.source === 'computed' && column.stale)) && (
        <Item onSelect={() => onRecompute(column)}>
          <RefreshCw className="w-4 h-4 mr-2" aria-hidden="true" />
          {isManagedColumn(column) ? 'Refresh the table' : 'Recompute'}
        </Item>
      )}
      {/* #353: offered only for the types a profile SHOWS — the one set the server reads (#1762 DW-2:
          an IDENTIFIER column was offered it, ticked, and no profile shows one). */}
      {onToggleParticipantVisibility && PARTICIPANT_PROFILE_TYPES.includes(column.column_type) && (
        <Item
          onSelect={() => onToggleParticipantVisibility(column)}
          title="When this column's row is linked to a participant, the value shows in their profile panel."
        >
          <Check
            className={`w-4 h-4 mr-2 ${column.show_in_participant_profile === false ? 'opacity-0' : ''}`}
            aria-hidden="true"
          />
          Show in participant profile
        </Item>
      )}
      {/* 🔴 Gated on the ONE question "has this a delete?" (#812): `delete_manual_column` 403s an
          imported column, and an ungated item promised a deletion the server then refused. */}
      {variableDeleteEndpoint(column) !== null && (
        <>
          <Line />
          <Item onSelect={() => onDeleteColumn(column)} className="text-red-600">
            <Trash2 className="w-4 h-4 mr-2" aria-hidden="true" />
            Delete variable…
          </Item>
        </>
      )}
    </>
  )
}
