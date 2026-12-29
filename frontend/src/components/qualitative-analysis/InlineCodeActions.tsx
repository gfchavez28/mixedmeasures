import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { X, Plus, Check } from 'lucide-react'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import CodeChip from './CodeChip'
import { findCodeByName } from '@/lib/code-name'
import { codingApi, textCodingApi, codesApi, type Code, type Coder } from '@/lib/api'
import { getCodeColor } from '@/lib/utils'
import {
  visibleCodeChipRows, distinctVisibleCodeIds, viewerMayRemoveChip, viewerHoldsCode,
  type AppliedCodeDetailLike, type CodeChipRow, type ChipViewer,
} from '@/lib/coding-progress'
import type { CoderLens } from '@/lib/coder-color'
import type { ListStatus } from '@/lib/list-status'
import { useCodebookGuard } from '@/lib/codebook-guard'
import { typedCodeMatch } from '@/lib/typed-code'

interface InlineCodeActionsProps {
  projectId: number
  itemType: 'segment' | 'text'
  itemId: number
  appliedCodeIds: number[]
  codeMap: Map<number, Code>
  allCodes: Code[]
  /**
   * #961 — whether `allCodes` is an ANSWER. REQUIRED, so every mount has to
   * decide. The popover's "Create “X”" row is offered when no code matches the
   * typed name — and against a list that has not answered, nothing matches, so
   * it offered to create a second code with an existing name (the server does
   * not refuse duplicate names). The analysis surfaces render below
   * `QualitativeAnalysisView`'s codes gate and pass what that gate read.
   */
  codesStatus: ListStatus
  /**
   * #1592 — whose codings these controls act on (`lib/coding-progress.ts::ChipViewer`).
   * REQUIRED, so every mount decides: a chip offers *Remove code* only when it is the
   * viewer's own application, and the `+ Add code` list marks a code applied only when
   * the viewer applied it. The remove doors delete only the caller's application, so a
   * remove on a colleague's chip removed nothing, silently (driven, run 16).
   */
  viewer: ChipViewer
  onCodeChange: () => void
  excludeCodeId?: number
  onFocusCode?: (codeId: number) => void
  // Track J · J1 attribution badges (only supplied in multi-coder mode).
  // Prefer per-application details (one chip per (code, coder) — #441/INV-3);
  // codeCoderIds is the legacy single-coder fallback (code_id → user_id).
  appliedCodeDetails?: AppliedCodeDetailLike[]
  codeCoderIds?: Map<number, number | null>
  coderMap?: Map<number, Coder>
  /** Track J · J1 visibility filter — coder ids whose chips are hidden (empty = show all). */
  hiddenCoderIds?: CoderLens
  /**
   * #475: keep the add-code popover open when focus leaves it. Needed inside the
   * reconciliation grid, whose roving-tabindex focus churn otherwise triggers a
   * Radix focus-outside dismiss the instant the popover opens (open→close loop).
   * Pointer-down-outside + Escape still dismiss, so behaviour is unchanged elsewhere.
   */
  keepOpenOnFocusOutside?: boolean
  /**
   * #771 — keep these controls OUT of the tab order while the row that owns
   * them is not the selected one. Presence is unchanged: a mouse user still
   * clicks any row's chips directly, and a browse-mode reader still meets them
   * by touring into the row.
   *
   * Opt-in (default `true`) because it is only correct where the row is a
   * `role="option"` in a list with a selection cursor — the three coding
   * workbenches. The analysis surfaces (quote cards, the code/source content
   * lists, the reconciliation grid) are ordinary content whose controls
   * legitimately earn a stop each, so they pass nothing and do not move.
   *
   * ⚠️ Gate the STOP, never the control: an `aria-disabled` or removed handler
   * would change what the control DOES, which is not the defect (#754's rule).
   */
  tabbable?: boolean
  /**
   * #875 — when supplied, the HOST owns this mutation and this component only
   * reports the gesture.
   *
   * 🔴 **Why this exists.** The chip's `×` ran its own mutation with a toast-level
   * Undo that re-applied BARE — measured at the database level: rate 7 → `×` →
   * press *Undo* → `magnitude` is NULL. That is #868 (f)'s exact defect in the one
   * removal door the fix did not enumerate, and it sits beside doors on the same
   * row that ARE undoable, so which recovery you get depended on which pixel you
   * clicked. A host with a `useHistory` stack takes both gestures now, captures the
   * rating before removing, and (on apply) opens the rating strip — closing the
   * `+ Add code` half of #868 (e) at the same time.
   *
   * ⚠️ **Opt-in, defaulting to today's behaviour**, exactly like `tabbable` above.
   * Four of the seven call sites are analysis surfaces (quote cards, the two
   * content lists, the reconciliation grid) with NO history stack; for them the
   * toast action is the only recovery there is, so do not remove it and do not
   * make these props required.
   *
   * ⚠️ **The host looks the rating up itself** (each workbench already owns a
   * `currentMagnitude`), so only the code id crosses this boundary — one source of
   * truth for "what was the rating", not two.
   *
   * ⚠️ **`createAndApplyMutation` deliberately still runs here.** It mints a NEW
   * code, which by construction declares no scale, so no rating is at stake; its
   * history gap is pre-existing and out of #875's scope.
   */
  onRemoveCode?: (codeId: number) => void
  onApplyCode?: (codeId: number) => void
}

export default function InlineCodeActions({
  projectId,
  itemType,
  itemId,
  appliedCodeIds,
  codeMap,
  allCodes,
  codesStatus,
  viewer,
  onCodeChange,
  excludeCodeId,
  onFocusCode,
  appliedCodeDetails,
  codeCoderIds,
  coderMap,
  hiddenCoderIds,
  keepOpenOnFocusOutside,
  tabbable = true,
  onRemoveCode,
  onApplyCode,
}: InlineCodeActionsProps) {
  const queryClient = useQueryClient()
  const [addCodeOpen, setAddCodeOpen] = useState(false)
  const [codeSearch, setCodeSearch] = useState('')

  const removeCodeMutation = useMutation({
    mutationFn: (codeId: number) => {
      if (itemType === 'segment') {
        return codingApi.removeCode(itemId, codeId)
      }
      return textCodingApi.removeCode(projectId, { dataset_value_id: itemId, code_id: codeId })
    },
    onSuccess: (_data, codeId) => {
      onCodeChange()
      toast('Code removed', {
        action: {
          label: 'Undo',
          onClick: () => {
            if (itemType === 'segment') {
              codingApi.applyCode(itemId, codeId).then(() => onCodeChange())
            } else {
              textCodingApi.applyCode(projectId, { dataset_value_id: itemId, code_id: codeId }).then(() => onCodeChange())
            }
          },
        },
      })
    },
    onError: () => { toast.error('Failed to remove code') },
  })

  const addCodeMutation = useMutation({
    mutationFn: (codeId: number): Promise<{ replaced_code_ids?: number[] }> => {
      if (itemType === 'segment') {
        return codingApi.applyCode(itemId, codeId)
      }
      return textCodingApi.applyCode(projectId, { dataset_value_id: itemId, code_id: codeId })
    },
    onSuccess: (result, codeId) => {
      setAddCodeOpen(false)
      setCodeSearch('')
      onCodeChange()
      // #1028: a value of a code set REPLACES this coder's other value of it,
      // and these surfaces show no set control to make that visible — so the
      // toast that already confirms the apply says what went.
      const replaced = (result?.replaced_code_ids ?? []).map(id => `“${codeMap.get(id)?.name ?? 'a code'}”`)
      toast(replaced.length > 0
        ? `Applied “${codeMap.get(codeId)?.name ?? 'code'}” in place of ${replaced.join(' and ')}`
        : 'Code applied')
    },
    onError: () => { toast.error('Failed to apply code') },
  })

  const createAndApplyMutation = useMutation({
    mutationFn: async (name: string) => {
      const newCode = await codesApi.create(projectId, { name })
      if (itemType === 'segment') {
        await codingApi.applyCode(itemId, newCode.id)
      } else {
        await textCodingApi.applyCode(projectId, { dataset_value_id: itemId, code_id: newCode.id })
      }
      return newCode
    },
    onSuccess: (newCode) => {
      setAddCodeOpen(false)
      setCodeSearch('')
      queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
      onCodeChange()
      toast(`Created and applied "${newCode.name}"`)
    },
    onError: () => { toast.error('Failed to create and apply code') },
  })

  // #1592 — the VIEWER's applied codes, never any coder's: a code only a colleague
  // applied is one the viewer can still add (the server keeps one application per
  // coder), and while blind a check on it showed a coding the chips hide.
  const viewerApplied = (codeId: number) => viewerHoldsCode(codeId, viewer, appliedCodeDetails, appliedCodeIds)
  const searchTrimmed = codeSearch.trim()
  const searchLower = searchTrimmed.toLowerCase()
  const filteredCodes = allCodes.filter(c =>
    c.is_active && c.name.toLowerCase().includes(searchLower)
  )
  // #963 — shared comparison (`lib/code-name.ts`). ⚠️ The ACTIVE-only scope is
  // this surface's own and is kept: it lists active codes, so an inactive twin is
  // one it could not offer. The server checks every code, so the worst case here
  // is a 409 naming the inactive code rather than an inline hint.
  const exactMatch = !!findCodeByName(
    allCodes.filter(c => c.is_active),
    searchTrimmed,
  )
  // #961 — `exactMatch` is only a check once the list has answered.
  const canCreateTyped = codesStatus === 'ready' && searchTrimmed.length > 0 && !exactMatch

  const guardCodebook = useCodebookGuard()
  const createTyped = () => guardCodebook('add', () => createAndApplyMutation.mutate(searchTrimmed))

  const pickCode = (codeId: number) => {
    if (viewerApplied(codeId)) return
    if (onApplyCode) {
      // The host records history and opens the rating strip; this component still owns its
      // own popover state.
      setAddCodeOpen(false)
      setCodeSearch('')
      onApplyCode(codeId)
    } else {
      addCodeMutation.mutate(codeId)
    }
  }

  // #2061 — the Codes panels' rule: Enter picks the match, and creates only when there is none.
  const typedMatch = codesStatus === 'ready' ? typedCodeMatch(filteredCodes, codeSearch) : undefined

  // Render one chip per (code, coder) via the single INV-3 chokepoint (#441) when
  // we have per-application details. Otherwise (no attribution to show) collapse
  // to distinct codes, so a per-coder bare array doesn't render the same code N
  // times — codeCoderIds still supplies the single-coder badge where present.
  const chipRows: CodeChipRow[] = (appliedCodeDetails
    ? visibleCodeChipRows(appliedCodeDetails, hiddenCoderIds)
    : distinctVisibleCodeIds(
        appliedCodeIds.map(id => ({ code_id: id, user_id: codeCoderIds?.get(id) ?? null })),
        hiddenCoderIds,
      ).map(id => {
        const userId = codeCoderIds?.get(id) ?? null
        // #35 — `null` here means "no per-application detail exists", which is
        // UNKNOWN rather than unrated. The distinction is load-bearing: this
        // branch passes the chip no `scale` (see `detailsKnown`), so it renders
        // no rating UI at all rather than asserting a dashed "not rated" over an
        // application that may well carry one.
        return { key: `${id}-${userId ?? 'na'}`, codeId: id, userId, magnitude: null, magnitudeConflict: null }
      })
  ).filter(r => !(excludeCodeId && r.codeId === excludeCodeId))

  // Only the details branch can speak to ratings at all.
  const detailsKnown = !!appliedCodeDetails

  return (
    <div className="group/actions flex flex-wrap items-center gap-1">
      {chipRows.map(row => {
        const c = codeMap.get(row.codeId)
        if (!c) return null
        const coder = (coderMap && row.userId != null) ? coderMap.get(row.userId) ?? null : null
        return (
          <span key={row.key} className="group/chip relative inline-flex min-w-0 max-w-full">
            <CodeChip
              code={c}
              size="xs"
              onClick={onFocusCode}
              coder={coder}
              truncate
              tabbable={tabbable}
              magnitude={row.magnitude}
              magnitudeConflict={row.magnitudeConflict}
              scale={detailsKnown ? c.magnitude_scale ?? null : null}
            />
            {/* #1592 — only the viewer's own chip carries a remove: the door deletes the
                caller's application alone. This also leaves ONE "Remove code X" on a row
                where the viewer and a colleague both hold X. */}
            {viewerMayRemoveChip(row, viewer, detailsKnown) && (
            /* The reveal carries `focus:` AND `group-focus-within/chip:` for
                the same reason the hover pair does: a keyboard user arriving by
                Tab must SEE this control (WCAG 2.4.7), and focusing the chip
                must reveal the remove button beside it just as hovering does.
                Without them the button was focusable at `opacity-0` — an
                invisible focus ring on an invisible control, which is what the
                sibling Add button's `focus:opacity-100` had always avoided. */
            <button
              type="button"
              className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-mm-surface border border-mm-border-subtle flex items-center justify-center opacity-0 group-hover/chip:opacity-100 group-focus-within/chip:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity hover:bg-red-100 dark:hover:bg-red-900/30"
              onClick={e => {
                e.stopPropagation()
                if (onRemoveCode) onRemoveCode(row.codeId)
                else removeCodeMutation.mutate(row.codeId)
              }}
              tabIndex={tabbable ? undefined : -1}
              title={`Remove ${c.name}`}
              aria-label={`Remove code ${c.name}`}
            >
              <X aria-hidden className="w-2.5 h-2.5 text-mm-text-muted" />
            </button>
            )}
          </span>
        )
      })}
      <Popover open={addCodeOpen} onOpenChange={v => { setAddCodeOpen(v); if (!v) setCodeSearch('') }}>
        <PopoverTrigger asChild>
          {/* #647: 20x20 -> 24x24, the WCAG 2.5.8 floor. Safe to grow because
              this control is standalone at the END of the chip row — unlike the
              chips and their remove buttons, which are packed at gap-1 and whose
              enlarged targets would overlap and steal each other's clicks (see
              the #647 entry). The icon stays 12px; only the hit area moves. */}
          <button
            type="button"
            className="w-6 h-6 rounded-full border border-dashed border-mm-border-subtle flex items-center justify-center opacity-0 group-hover/actions:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity hover:border-mm-blue hover:text-mm-blue-text"
            tabIndex={tabbable ? undefined : -1}
            title="Add code"
            aria-label="Add code"
          >
            <Plus aria-hidden className="w-3 h-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label="Add a code"
          className="w-56 p-2"
          align="start"
          // Stays open under the frozen-codebook warning, so *Cancel* returns to the typed name.
          onFocusOutside={(e) => {
            if (keepOpenOnFocusOutside || (e.target as Element).closest('[role="alertdialog"]')) e.preventDefault()
          }}
        >
          <Input
            value={codeSearch}
            onChange={e => setCodeSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              if (typedMatch) {
                e.preventDefault()
                pickCode(typedMatch.id)
              } else if (canCreateTyped) {
                e.preventDefault()
                createTyped()
              }
            }}
            placeholder="Search or create code…"
            className="h-7 text-xs mb-1"
            autoFocus
          />
          <div className="max-h-48 overflow-y-auto space-y-0.5">
            {filteredCodes.map(c => {
              const applied = viewerApplied(c.id)
              return (
                <button
                  key={c.id}
                  className={`w-full flex items-center gap-2 px-2 py-1 rounded text-xs text-left hover:bg-mm-surface-hover ${applied ? 'opacity-50 cursor-default' : ''} ${c === typedMatch ? 'bg-mm-surface-hover' : ''}`}
                  onClick={() => pickCode(c.id)}
                  disabled={applied}
                >
                  <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: getCodeColor(c) }} />
                  <span className="truncate flex-1">{c.name}</span>
                  {applied && <Check className="w-3 h-3 text-mm-text-muted flex-shrink-0" />}
                </button>
              )
            })}
            {canCreateTyped && (
              <button
                className="w-full flex items-center gap-2 px-2 py-1 rounded text-xs text-left hover:bg-mm-surface-hover text-mm-blue-text font-medium"
                onClick={createTyped}
                disabled={createAndApplyMutation.isPending}
              >
                <Plus className="w-3 h-3 flex-shrink-0" />
                <span className="truncate flex-1">Create &ldquo;{searchTrimmed}&rdquo;</span>
              </button>
            )}
            {codesStatus !== 'ready' ? (
              // A plain line, not `LoadState`: the popover has no Retry of its
              // own to offer, and the code panel beside it does.
              <p role="status" className="text-xs text-mm-text-muted py-2 text-center">
                {codesStatus === 'failed' ? 'Codes could not be loaded.' : 'Loading codes…'}
              </p>
            ) : filteredCodes.length === 0 && !searchTrimmed && (
              <p className="text-xs text-mm-text-muted py-2 text-center">No codes found</p>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
