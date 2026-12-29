import { useState, useMemo, useCallback, useRef, useEffect, forwardRef, useImperativeHandle } from 'react'
import { findCodeByName } from '@/lib/code-name'
import { SELECTED_TINT } from '@/lib/selection'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Search, Plus, Ellipsis, Pencil, PencilLine, Check, X, Power, PowerOff, StickyNote, FolderInput, ChevronLeft, Gauge, Trash2 } from 'lucide-react'
import MagnitudeScaleDialog from '@/components/MagnitudeScaleDialog'
import MagnitudeScaleMarker from '@/components/MagnitudeScaleMarker'
import { type Code, codesApi, categoriesApi, retryUnanswered } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn, getCodeColor } from '@/lib/utils'
import { useCodeShortcutLabels } from '@/hooks/useCodeShortcutLabels'
import { categoryShortcutPrefixes } from '@/lib/codeShortcuts'
import { ColorSwatchPicker, CATEGORY_COLORS } from '@/components/ColorSwatchPicker'
import { ColorDotButton } from '@/components/ColorDotButton'
import { CreatableComboList } from '@/components/ui/creatable-combobox'
import { buildCategoryOptions } from '@/lib/category-options'
import { LoadState } from '@/components/LoadStatus'
import { useListLoad } from '@/hooks/useListLoad'
import type { ListLoad } from '@/lib/list-status'
import { focusedElementOwnsKey } from '@/lib/keyboard-scope'
import { PANEL_SCROLLER } from '@/components/CollapsiblePanel'
import { toast } from 'sonner'
import { useCodeSets } from '@/hooks/useCodeSets'
import { useDialogFromMenu } from '@/hooks/useDialogFromSelectItem'
import { buildCodeSetIndex, conflictingSetValues, describeSetConflict } from '@/lib/code-sets'
import { useCodebookGuard } from '@/lib/codebook-guard'
import { offersDelete, offersRename } from '@/lib/code-edit-doors'
import { typedCodeMatch } from '@/lib/typed-code'
import { TypedCodeHint, type TypedCodeAct } from '@/components/TypedCodeHint'
import DeleteCodeDialog from '@/components/codebook/DeleteCodeDialog'
import RenameCodeDialog from '@/components/codebook/RenameCodeDialog'

export interface CodePanelHandle {
  focus: () => void
  focusInput: () => void
  focusLastItem: () => void
  focusCode: (codeId: number) => void
  focusCodeForApply: (codeId: number) => void
  getFocusedCodeIndex: () => number
  setFocusedCodeIndex: (index: number) => void
}

interface CodePanelProps {
  codes: Code[]
  /**
   * #961 — whether `codes` is an ANSWER. REQUIRED, so every workbench that mounts
   * this panel has to decide. All three passed `codesData?.codes ?? []`, which
   * is `[]` before the list answers: the panel read "No codes yet. Create one
   * above." and the duplicate-name check below read the same empty array, so
   * typing an existing code's name and pressing Enter created a second code of
   * that name.
   *
   * ⚠️ **The parenthetical here used to read "the server does not refuse
   * duplicate names"; since #963 it DOES** (`routers/codes.py::
   * _refuse_duplicate_code_name`, 409). The prop is still required — this panel
   * must not offer a create affordance against an unanswered list — but the
   * consequence of getting it wrong is now a refused request rather than a twin.
   */
  codesLoad: ListLoad
  projectId: number
  selectedCodesMap: Map<number, 'all' | 'some' | 'none'>
  onCodeToggle: (code: Code) => void
  onMultiCodeToggle?: (codes: Code[]) => void  // For batch applying multiple codes
  onCreateCode: (name: string) => void
  onAddCodeMemo?: (codeId: number, codeName: string) => void  // Opens memo panel for this code
  disabled: boolean
  /**
   * #752 — what the researcher must select before these codes do anything. Each
   * workbench names its own unit ("clip", "segment"), because "select a row"
   * describes nothing a researcher recognises.
   */
  disabledHint?: string
  categories?: { id: number; name: string; parent_id?: number | null }[]
  /**
   * Row 48 — the code-set pickers, rendered ABOVE the code list.
   *
   * A slot rather than props, because the strip fetches its own sets and owns
   * its own mutation: the three workbenches that mount this panel differ in the
   * shape of their applied-code payload and in whether they have a history
   * stack, and threading five props through each of them is the enumeration
   * debt a slot avoids. `CodebookView` mounts this panel too and passes none —
   * it is an analysis surface with no target to write a selection to.
   */
  codeSets?: React.ReactNode
  // Keyboard navigation props
  isFocused?: boolean
  onFocusChange?: (focused: boolean) => void
  onNavigateToTranscript?: () => void  // Left arrow
  onNavigateToPrevPanel?: () => void   // Up from search bar to Scratchpad (Item 58)
  onNavigateToNextPanel?: () => void   // Down from last code (Item 57)
}

const CodePanel = forwardRef<CodePanelHandle, CodePanelProps>(function CodePanel({
  codes,
  codesLoad,
  projectId,
  selectedCodesMap,
  onCodeToggle,
  onMultiCodeToggle,
  onCreateCode,
  onAddCodeMemo,
  disabled,
  disabledHint = 'Select a segment to apply codes.',
  categories: categoriesProp,
  codeSets,
  isFocused = false,
  onFocusChange,
  onNavigateToTranscript,
  onNavigateToPrevPanel,
  onNavigateToNextPanel,
}, ref) {
  const [searchQuery, setSearchQuery] = useState('')
  const [focusedIndex, setFocusedIndex] = useState(-1)
  const [selectedCodeIndices, setSelectedCodeIndices] = useState<Set<number>>(new Set())
  const [pendingApplyCodeId, setPendingApplyCodeId] = useState<number | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const shiftAnchorRef = useRef<number | null>(null)
  const skipFocusResetRef = useRef(false) // Prevents onFocus from resetting after focusLastItem
  // #1028: which codes are values of one set — read only to refuse a multi-code
  // apply of two of them.
  const codeSetsQuery = useCodeSets(projectId)
  const setIndex = useMemo(() => buildCodeSetIndex(codeSetsQuery.data?.sets), [codeSetsQuery.data])


  // Build abbreviated parent path map from categories prop
  const parentPathMap = useMemo(() => {
    const map = new Map<number, string>()
    if (!categoriesProp) return map
    const catById = new Map(categoriesProp.map(c => [c.id, c]))
    for (const cat of categoriesProp) {
      if (cat.parent_id != null) {
        const parent = catById.get(cat.parent_id)
        if (parent) {
          // Check for grandparent
          const gp = parent.parent_id != null ? catById.get(parent.parent_id) : undefined
          if (gp) {
            map.set(cat.id, `${gp.name} › … › ${cat.name}`)
          } else {
            map.set(cat.id, `${parent.name} › ${cat.name}`)
          }
        }
      }
    }
    return map
  }, [categoriesProp])

  // #663/#664: the panel's own labels come from the SAME map the row menus and
  // the chord resolver use. Built from the UNFILTERED codes on purpose — a
  // search narrows what's listed, not which keys exist, and deriving
  // "are there categories?" from the filtered set would flip the digit rule
  // mid-search.
  const shortcutLabels = useCodeShortcutLabels(codes)
  // #824: the category `[2]` marker comes from the same source as the labels.
  // This panel used to re-derive it from `categoryList` — a THIRD derivation of
  // the chord space, agreeing with the resolver only because both happen to use
  // first-appearance order. The sibling panel's independent derivation did NOT
  // agree, which is the whole defect.
  const categoryPrefixes = useMemo(() => categoryShortcutPrefixes(codes), [codes])

  // Filter and separate codes into groups
  const { universalCodes, categorizedGroups, uncategorizedCodes, allDisplayedCodes } = useMemo(() => {
    const isSearching = !!searchQuery.trim()
    let filtered = codes
    if (isSearching) {
      const query = searchQuery.toLowerCase()
      filtered = codes.filter(
        (code) =>
          code.name.toLowerCase().includes(query) ||
          (code.numeric_id !== null && code.numeric_id !== undefined &&
           code.numeric_id.toString().includes(query))
      )
    }

    const universal: Code[] = []
    const catGroups: { catId: number; catName: string; catColor: string | null; codes: Code[] }[] = []
    const uncategorized: Code[] = []

    for (const code of filtered) {
      if (code.is_universal) {
        universal.push(code)
      } else if (code.category_id !== null && !isSearching) {
        let group = catGroups.find(g => g.catId === code.category_id)
        if (!group) {
          group = {
            catId: code.category_id,
            catName: code.category_name || 'Unknown',
            catColor: code.category_color || null,
            codes: [],
          }
          catGroups.push(group)
        }
        group.codes.push(code)
      } else {
        uncategorized.push(code)
      }
    }

    // Build flat array for keyboard navigation (category headers are skipped)
    const all: Code[] = [...universal]
    for (const g of catGroups) all.push(...g.codes)
    all.push(...uncategorized)

    return {
      universalCodes: universal,
      categorizedGroups: catGroups,
      uncategorizedCodes: uncategorized,
      allDisplayedCodes: all,
    }
  }, [codes, searchQuery])

  // Check if search query exactly matches an existing code name (case-insensitive).
  // #963 — the comparison is `lib/code-name.ts` now, shared with the five other
  // surfaces that ask it and with the server's own refusal. The empty-query arm
  // stays HERE: "nothing typed" is this panel's can't-create rule, not a match.
  const exactMatchExists = useMemo(() => {
    if (!searchQuery.trim()) return true // Empty query = can't create
    return !!findCodeByName(codes, searchQuery)
  }, [codes, searchQuery])

  // #961 — the check above is only a check once the list has answered.
  const codesKnown = codesLoad.status === 'ready'
  const canCreateTyped = codesKnown && !!searchQuery.trim() && !exactMatchExists

  const guardCodebook = useCodebookGuard()
  const handleCreateCode = useCallback(() => {
    if (!canCreateTyped) return
    guardCodebook('add', () => {
      onCreateCode(searchQuery.trim())
      setSearchQuery('')
    })
  }, [canCreateTyped, searchQuery, onCreateCode, guardCodebook])

  // #2061 — Enter applies the match; it creates only when nothing listed matches. A code already
  // on the whole selection is left alone: the list's own toggle would take it off.
  const typedMatch = codesKnown ? typedCodeMatch(allDisplayedCodes, searchQuery) : undefined
  const typedAct: TypedCodeAct = typedMatch
    ? disabled || !typedMatch.is_active
      ? { kind: 'none' }
      : { kind: selectedCodesMap.get(typedMatch.id) === 'all' ? 'applied' : 'apply', name: typedMatch.name }
    : canCreateTyped ? { kind: 'create', name: searchQuery.trim() } : { kind: 'none' }

  // Expose methods to parent
  useImperativeHandle(ref, () => ({
    focus: () => {
      containerRef.current?.focus()
    },
    focusInput: () => {
      inputRef.current?.focus()
    },
    focusLastItem: () => {
      if (allDisplayedCodes.length > 0) {
        const lastIndex = allDisplayedCodes.length - 1
        skipFocusResetRef.current = true
        setFocusedIndex(lastIndex)
        setSelectedCodeIndices(new Set([lastIndex]))
      }
      containerRef.current?.focus()
    },
    focusCode: (codeId: number) => {
      // Find the code in the displayed list
      const index = allDisplayedCodes.findIndex(c => c.id === codeId)
      if (index >= 0) {
        skipFocusResetRef.current = true
        setFocusedIndex(index)
        setSelectedCodeIndices(new Set([index]))
        containerRef.current?.focus()
        // Scroll the code into view
        setTimeout(() => {
          const items = listRef.current?.querySelectorAll('[data-code-item]')
          items?.[index]?.scrollIntoView({ block: 'nearest' })
        }, 0)
      } else {
        // Code might be filtered out - clear filter and try again
        if (searchQuery) {
          setSearchQuery('')
          // After clearing, find and focus the code.
          // The 0ms timeout defers until React re-renders with the cleared filter.
          // `codes` is captured from the useCallback closure (in deps at line 223),
          // so it reflects the current value at call time — safe since the
          // timeout fires synchronously after the microtask queue drains.
          setTimeout(() => {
            const allCodes = [...codes.filter(c => c.is_universal), ...codes.filter(c => !c.is_universal)]
            const codeIndex = allCodes.findIndex(c => c.id === codeId)
            if (codeIndex >= 0) {
              skipFocusResetRef.current = true
              setFocusedIndex(codeIndex)
              setSelectedCodeIndices(new Set([codeIndex]))
              containerRef.current?.focus()
            }
          }, 0)
        }
      }
    },
    focusCodeForApply: (codeId: number) => {
      // Clear any search filter so the new code is visible
      setSearchQuery('')
      // Set pending state — useEffect will focus when the code appears in the list
      setPendingApplyCodeId(codeId)
    },
    getFocusedCodeIndex: () => focusedIndex,
    setFocusedCodeIndex: (index: number) => setFocusedIndex(index),
  }), [focusedIndex, allDisplayedCodes, codes, searchQuery])

  // Reference to the search input for focus management
  const inputRef = useRef<HTMLInputElement>(null)

  // Handle keyboard navigation when focused
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Only handle if this panel is supposed to be focused (prevents stale focus issues)
    if (!isFocused) return
    // 🔴 #1041 — this listener sees keys aimed at every control INSIDE the panel,
    // so it stands down twice, like the workbench layer (#784): a key a control
    // already handled (the code-set picker's arrows and printable keys), and an
    // activation key on a real control. Without the second, Space and Enter were
    // cancelled on the code-set values, the colour dots and the Options buttons
    // alike — none of them could be operated from the keyboard. The container
    // itself holds focus while the code LIST is navigated, so that path is
    // untouched: its role is null and it owns no key.
    if (e.nativeEvent.defaultPrevented) return
    if (e.target !== e.currentTarget && focusedElementOwnsKey(e.key, e.target as Element)) return

    // In input: Tab/Enter to create code
    if (e.target === e.currentTarget || !(e.target instanceof HTMLInputElement)) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (e.ctrlKey || e.metaKey) {
          // Ctrl+ArrowDown: Jump to last code
          const newIndex = allDisplayedCodes.length - 1
          setFocusedIndex(newIndex)
          setSelectedCodeIndices(new Set([newIndex]))
          shiftAnchorRef.current = null
        } else if (e.shiftKey) {
          // Shift+ArrowDown: Extend selection (Item 47)
          const newIndex = Math.min(focusedIndex + 1, allDisplayedCodes.length - 1)
          if (shiftAnchorRef.current === null) {
            shiftAnchorRef.current = focusedIndex >= 0 ? focusedIndex : 0
          }
          setFocusedIndex(newIndex)
          // Select range from anchor to current
          const startIdx = Math.min(shiftAnchorRef.current, newIndex)
          const endIdx = Math.max(shiftAnchorRef.current, newIndex)
          const newSet = new Set<number>()
          for (let i = startIdx; i <= endIdx; i++) newSet.add(i)
          setSelectedCodeIndices(newSet)
        } else if (allDisplayedCodes.length > 0 && focusedIndex >= allDisplayedCodes.length - 1) {
          // At last code - navigate to next panel (Item 57)
          onNavigateToNextPanel?.()
        } else if (allDisplayedCodes.length === 0) {
          // No codes - navigate to next panel
          onNavigateToNextPanel?.()
        } else {
          const newIndex = Math.min(focusedIndex + 1, allDisplayedCodes.length - 1)
          setFocusedIndex(newIndex)
          setSelectedCodeIndices(new Set([newIndex]))
          shiftAnchorRef.current = null
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (e.ctrlKey || e.metaKey) {
          // Ctrl+ArrowUp: Jump to first code
          setFocusedIndex(0)
          setSelectedCodeIndices(new Set([0]))
          shiftAnchorRef.current = null
        } else if (e.shiftKey && focusedIndex > 0) {
          // Shift+ArrowUp: Extend selection (Item 47)
          const newIndex = focusedIndex - 1
          if (shiftAnchorRef.current === null) {
            shiftAnchorRef.current = focusedIndex
          }
          setFocusedIndex(newIndex)
          // Select range from anchor to current
          const startIdx = Math.min(shiftAnchorRef.current, newIndex)
          const endIdx = Math.max(shiftAnchorRef.current, newIndex)
          const newSet = new Set<number>()
          for (let i = startIdx; i <= endIdx; i++) newSet.add(i)
          setSelectedCodeIndices(newSet)
        } else if (focusedIndex <= 0) {
          // At top of list or no selection - move to search input
          setFocusedIndex(-1)
          setSelectedCodeIndices(new Set())
          shiftAnchorRef.current = null
          inputRef.current?.focus()
        } else {
          const newIndex = focusedIndex - 1
          setFocusedIndex(newIndex)
          setSelectedCodeIndices(new Set([newIndex]))
          shiftAnchorRef.current = null
        }
      } else if ((e.key === ' ' || e.key === 'Enter') && !disabled) {
        e.preventDefault()
        // Apply all selected codes (Item 47)
        if (selectedCodeIndices.size > 1 && onMultiCodeToggle) {
          const selectedCodes = Array.from(selectedCodeIndices)
            .map(idx => allDisplayedCodes[idx])
            .filter(code => code && code.is_active)
          // 🔴 #1028: two values of ONE code set cannot both apply — each goes
          // out as its own request, the server keeps whichever lands last, and
          // nothing in the gesture says which was meant. Refused with the set's
          // name here, the one door every multi-code apply comes through. ⚠️
          // With the sets not yet answered this lets the apply through: the
          // server still keeps the passage to one value, only not a chosen one.
          const conflicts = conflictingSetValues(setIndex, selectedCodes.map(c => c.id))
          if (conflicts.length > 0) {
            toast.error(describeSetConflict(conflicts, id => codes.find(c => c.id === id)?.name ?? 'code'))
          } else if (selectedCodes.length > 0) {
            onMultiCodeToggle(selectedCodes)
          }
        } else if (focusedIndex >= 0 && focusedIndex < allDisplayedCodes.length) {
          const code = allDisplayedCodes[focusedIndex]
          if (code.is_active) {
            onCodeToggle(code)
          }
          // If this was a pending-apply code, clear state and return to input
          if (pendingApplyCodeId === code.id) {
            setPendingApplyCodeId(null)
            setTimeout(() => inputRef.current?.focus(), 0)
          }
        }
      } else if (e.key === 'Escape' && pendingApplyCodeId !== null) {
        // Cancel pending apply and return to input
        e.preventDefault()
        setPendingApplyCodeId(null)
        setTimeout(() => inputRef.current?.focus(), 0)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setFocusedIndex(-1)
        setSelectedCodeIndices(new Set())
        shiftAnchorRef.current = null
        // Navigate to transcript (Item 57)
        onNavigateToTranscript?.()
        containerRef.current?.blur()
      }
    }
  }, [isFocused, allDisplayedCodes, focusedIndex, selectedCodeIndices, disabled, onCodeToggle, onMultiCodeToggle, pendingApplyCodeId, onNavigateToTranscript, onNavigateToNextPanel, setIndex, codes])

  const handleInputKeyDown = (e: React.KeyboardEvent) => {
    // Tab is not claimed: it moves on to the *Create* button, which is how the keyboard makes a
    // new code beside a match. An Enter that ends a composed character (Japanese, Chinese) is
    // the keyboard's own.
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing || typedAct.kind === 'none') return
      e.preventDefault()
      if (typedAct.kind === 'create') handleCreateCode()
      else if (typedAct.kind === 'apply' && typedMatch) {
        onCodeToggle(typedMatch)
        setSearchQuery('')
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setFocusedIndex(0)
      // Move focus to the list
      containerRef.current?.focus()
    } else if (e.key === 'ArrowUp') {
      // Navigate to previous panel (Scratchpad) from search bar (Item 58)
      e.preventDefault()
      onNavigateToPrevPanel?.()
    }
  }

  // Scroll focused item into view
  useEffect(() => {
    if (focusedIndex >= 0 && listRef.current) {
      const items = listRef.current.querySelectorAll('[data-code-item]')
      items[focusedIndex]?.scrollIntoView({ block: 'nearest' })
    }
  }, [focusedIndex])

  // Auto-focus pending-apply code when it appears in the displayed list
  /* eslint-disable react-hooks/set-state-in-effect -- sync focus to newly created code after apply */
  useEffect(() => {
    if (pendingApplyCodeId === null) return
    const index = allDisplayedCodes.findIndex(c => c.id === pendingApplyCodeId)
    if (index >= 0) {
      skipFocusResetRef.current = true
      setFocusedIndex(index)
      setSelectedCodeIndices(new Set([index]))
      containerRef.current?.focus()
      setTimeout(() => {
        const items = listRef.current?.querySelectorAll('[data-code-item]')
        items?.[index]?.scrollIntoView({ block: 'nearest' })
      }, 0)
    }
  }, [allDisplayedCodes, pendingApplyCodeId])
  /* eslint-enable react-hooks/set-state-in-effect */

  // Handle keyup for shift release (Item 47)
  const handleKeyUp = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Shift') {
      // Selection is "locked" when shift is released
      shiftAnchorRef.current = null
    }
  }, [])


  return (
    <div
      ref={containerRef}
      className={cn(
        "h-full flex flex-col outline-none",
        isFocused && "ring-2 ring-inset ring-ring"
      )}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onFocus={() => {
        onFocusChange?.(true)
        // Reset focusedIndex when gaining focus, unless focusLastItem was just called
        if (skipFocusResetRef.current) {
          skipFocusResetRef.current = false
        } else {
          setFocusedIndex(-1)
          setSelectedCodeIndices(new Set())
          shiftAnchorRef.current = null
        }
      }}
      onBlur={(e) => {
        // Only blur if focus is leaving the container entirely
        if (!containerRef.current?.contains(e.relatedTarget as Node)) {
          onFocusChange?.(false)
          setFocusedIndex(-1)
          setSelectedCodeIndices(new Set())
          shiftAnchorRef.current = null
          setPendingApplyCodeId(null)
        }
      }}
    >
      {/* Row 48 — the variables, above the tag list. A set answers "which ONE
          of these?" and the list below answers "which of these apply?"; putting
          the two in one list would make the exclusive one look optional. */}
      {codeSets}

      {/* Header */}
      <div className="px-4 pt-3 pb-3 border-b">
        {/* Search/Add row */}
        <div className="relative flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-2 top-2.5 w-4 h-4 text-mm-text-faint" />
            <Input
              ref={inputRef}
              id="new-code-input"
              aria-label="Search or add codes"
              placeholder="Search or add codes..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleInputKeyDown}
              className="pl-8 h-9"
            />
          </div>
          {selectedCodeIndices.size > 1 && (
            <span className="text-[10px] bg-mm-blue/12 text-mm-blue-text px-1.5 py-0.5 rounded self-center shrink-0">
              {selectedCodeIndices.size} sel
            </span>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={!canCreateTyped}
            onClick={handleCreateCode}
            aria-label="Add code"
            // #518: an empty query must not read "Code already exists" — the empty-string
            // short-circuit in exactMatchExists is a can't-create guard, not a name match.
            title={
              !codesKnown ? (codesLoad.status === 'failed' ? 'Codes could not be loaded' : 'Codes are still loading')
                : !searchQuery.trim() ? "Type a name to add a code"
                  : exactMatchExists ? "Code already exists" : "Add new code"
            }
          >
            <Plus className={cn("w-4 h-4", canCreateTyped && "text-mm-blue")} />
          </Button>
        </div>
        <TypedCodeHint
          act={typedAct}
          newName={canCreateTyped ? searchQuery.trim() : null}
          onCreate={handleCreateCode}
        />
        <div aria-live="polite">
          {pendingApplyCodeId !== null && (
            <p className="text-xs text-mm-blue-text mt-1 bg-mm-blue/12 p-1 rounded">
              <kbd className="px-1 py-0.5 bg-mm-bg border border-mm-border-medium rounded text-[10px] font-mono">Enter</kbd>
              {' to apply · '}
              <kbd className="px-1 py-0.5 bg-mm-bg border border-mm-border-medium rounded text-[10px] font-mono">Esc</kbd>
              {' to cancel'}
            </p>
          )}
        </div>
      </div>

      {/* #752 — say WHY the codes are dimmed, once.
          Every code row is faux-disabled when nothing is selected, so a screen
          reader previously met the state as N repetitions of "unavailable" with
          no cause given, and a sighted user met it as a panel that had simply
          gone pale. One polite live line replaces both. It is announced on the
          transition rather than per row, which is the whole point. */}
      {disabled && (
        <div aria-live="polite" className="px-4 py-2 border-b border-mm-border-subtle">
          <p className="text-xs text-mm-text-secondary">{disabledHint}</p>
        </div>
      )}

      {/* Code List */}
      <div ref={listRef} className={PANEL_SCROLLER}>
        {(() => {
          // Build a flat-index lookup: code.id → index in allDisplayedCodes
          const flatIndexMap = new Map<number, number>()
          allDisplayedCodes.forEach((c, i) => flatIndexMap.set(c.id, i))

          const renderCodeItem = (code: Code, shortcutLabel?: string) => {
            const fi = flatIndexMap.get(code.id) ?? -1
            return (
              <CodeItem
                key={code.id}
                code={code}
                projectId={projectId}
                state={selectedCodesMap.get(code.id) || 'none'}
                onToggle={() => onCodeToggle(code)}
                onAddMemo={onAddCodeMemo ? () => onAddCodeMemo(code.id, code.name) : undefined}
                disabled={disabled}
                isFocused={isFocused && focusedIndex === fi}
                isSelected={isFocused && selectedCodeIndices.has(fi)}
                isPendingApply={pendingApplyCodeId === code.id}
                shortcutLabel={shortcutLabel}
              />
            )
          }

          return (
            <>
              {/* Universal Codes */}
              {universalCodes.length > 0 && (
                <div className="border-b">
                  <div className="px-4 py-1.5 bg-mm-blue/12 text-xs font-medium text-mm-blue-text">
                    Universal Codes
                  </div>
                  {universalCodes.map(code => renderCodeItem(code, shortcutLabels.get(code.id)))}
                </div>
              )}

              {/* Categorized Groups */}
              {categorizedGroups.map(group => {
                const shortcutPrefix = categoryPrefixes.get(group.catId) ?? null
                const parentPath = parentPathMap.get(group.catId)
                return (
                  <div key={group.catId} className="border-b">
                    <div
                      className="px-4 py-1.5 bg-mm-bg text-xs font-medium text-mm-text-secondary flex items-center gap-2"
                      style={group.catColor ? { borderLeft: `3px solid ${group.catColor}` } : undefined}
                    >
                      {group.catColor && (
                        <span
                          className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                          style={{ backgroundColor: group.catColor }}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        {parentPath && (
                          <span className="block text-[10px] text-mm-text-faint truncate">{parentPath}</span>
                        )}
                        <span>{group.catName}</span>
                      </div>
                      {shortcutPrefix !== null && (
                        <span className="font-mono text-mm-text-faint">[{shortcutPrefix}]</span>
                      )}
                    </div>
                    {/* The label map decides here too (#824) — the old
                      * `${prefix}.${codeIdx + 1}` re-derived the position from
                      * the RENDERED order, which is a different list from the
                      * one the resolver numbers. */}
                    {group.codes.map(code => renderCodeItem(code, shortcutLabels.get(code.id)))}
                  </div>
                )
              })}

              {/* Uncategorized Codes */}
              {uncategorizedCodes.length > 0 && (
                <div className="border-b">
                  {(categorizedGroups.length > 0 || universalCodes.length > 0) && (
                    <div className="px-4 py-1.5 bg-mm-bg text-xs font-medium text-mm-text-muted">
                      {categorizedGroups.length > 0 ? 'Uncategorized' : 'Project Codes'}
                    </div>
                  )}
                  {uncategorizedCodes.length > 0 && (
                    <div className="px-4 py-0.5 text-[10px] text-mm-text-faint">
                      {/* #663: the old copy read "Organize into categories for
                        * keyboard shortcuts" even when these codes ALREADY had
                        * one — a single digit works while the project has no
                        * categories. It only becomes true once a category
                        * exists, which is exactly when the digit stops working
                        * (2–9 turn into the chord prefix space). */}
                      {categorizedGroups.length > 0
                        ? 'No shortcut — categorize to chord these'
                        : 'Press a code’s number to apply it'}
                    </div>
                  )}
                  {/* The label map decides — it mirrors the resolver, so a code
                    * with no reachable key shows nothing rather than a digit
                    * that does nothing (#664). */}
                  {uncategorizedCodes.map(code => renderCodeItem(code, shortcutLabels.get(code.id)))}
                </div>
              )}

              {/* Empty state — #961: said only of an ANSWERED list. And a search
                  that matches nothing is not an empty codebook: it used to read
                  "No codes yet" while every code was one backspace away. */}
              {!codesKnown ? (
                <LoadState load={codesLoad} size="panel" loadingLabel="Loading codes…" failedTitle="Codes could not be loaded." />
              ) : allDisplayedCodes.length === 0 && (
                <div className="p-4 text-sm text-mm-text-muted text-center">
                  {searchQuery.trim() ? 'No matching codes.' : 'No codes yet. Create one above.'}
                </div>
              )}
            </>
          )
        })()}
      </div>

    </div>
  )
})

export default CodePanel

function CodeItem({
  code,
  projectId,
  state,
  onToggle,
  onAddMemo,
  disabled,
  isFocused = false,
  isSelected = false,
  isPendingApply = false,
  shortcutLabel,
}: {
  code: Code
  projectId: number
  state: 'all' | 'some' | 'none'
  onToggle: () => void
  onAddMemo?: () => void
  disabled: boolean
  isFocused?: boolean
  isSelected?: boolean
  isPendingApply?: boolean
  shortcutLabel?: string
}) {
  const queryClient = useQueryClient()
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuView, setMenuView] = useState<'main' | 'category'>('main')
  const [colorPickerOpen, setColorPickerOpen] = useState(false)
  const [isEditingDescription, setIsEditingDescription] = useState(false)
  const [descriptionValue, setDescriptionValue] = useState(code.description || '')
  const [showDeactivateDialog, setShowDeactivateDialog] = useState(false)
  const [showScaleDialog, setShowScaleDialog] = useState(false)  // #35 rating scale
  const [editDialog, setEditDialog] = useState<'rename' | 'delete' | null>(null)
  const guardCodebook = useCodebookGuard()
  const dialogFromMenu = useDialogFromMenu()

  // #462: categories for the "Move to category" picker. Only fetched once the
  // user opens that view (React Query dedupes the shared key across rows).
  const categoriesQuery = useQuery({
    queryKey: ['categories', projectId],
    queryFn: () => categoriesApi.list(projectId),
    enabled: menuView === 'category',
    retry: retryUnanswered,
  })
  const categoriesData = categoriesQuery.data
  /**
   * #963 — fetched on OPEN, so *every* cold open of this picker shows an
   * unanswered list. `create_category` refuses no duplicate name, so the list
   * is the only duplicate guard; `CreatableComboList` withholds the create row
   * until this says `ready`.
   *
   * ⚠️ Asking `listStatus` of a DISABLED query would read `loading` forever
   * (§1 of the internal design notes) — safe here only because this
   * whole branch renders under `menuView === 'category'`, the same condition
   * that enables the query.
   */
  const categoriesLoad = useListLoad(categoriesQuery)
  const categoryOptions = useMemo(
    () => buildCategoryOptions(categoriesData?.categories ?? []),
    [categoriesData],
  )

  const updateMutation = useMutation({
    mutationFn: (description: string) =>
      codesApi.update(projectId, code.id, { description }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
      setIsEditingDescription(false)
      setMenuOpen(false)
    },
  })

  const toggleActiveMutation = useMutation({
    mutationFn: (isActive: boolean) =>
      codesApi.update(projectId, code.id, { is_active: isActive }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
      setShowDeactivateDialog(false)
      setMenuOpen(false)
    },
  })

  const updateColorMutation = useMutation({
    mutationFn: (color: string) =>
      codesApi.update(projectId, code.id, { color }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
      setColorPickerOpen(false)
    },
  })

  // #462: recategorize this code (null = uncategorized).
  const moveCategoryMutation = useMutation({
    mutationFn: (categoryId: number | null) =>
      codesApi.update(projectId, code.id, { category_id: categoryId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
      setMenuOpen(false)
      setMenuView('main')
    },
  })

  // #462: create a new category inline and move this code into it.
  const createCategoryAndAssignMutation = useMutation({
    mutationFn: async (name: string) => {
      const cat = await categoriesApi.create(projectId, {
        name,
        color: CATEGORY_COLORS[(categoriesData?.categories.length ?? 0) % CATEGORY_COLORS.length],
      })
      await codesApi.update(projectId, code.id, { category_id: cat.id })
      return cat
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
      queryClient.invalidateQueries({ queryKey: ['categories', projectId] })
      setMenuOpen(false)
      setMenuView('main')
    },
  })

  const handleSaveDescription = () => {
    updateMutation.mutate(descriptionValue)
  }

  const handleCancelEdit = () => {
    setDescriptionValue(code.description || '')
    setIsEditingDescription(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSaveDescription()
    } else if (e.key === 'Escape') {
      handleCancelEdit()
    }
    e.stopPropagation() // Prevent keyboard navigation while editing
  }

  if (isEditingDescription) {
    return (
      <div
        data-code-item
        className="px-4 py-2 border-b border-mm-border-subtle bg-mm-bg"
      >
        <div className="flex items-center gap-2 mb-2">
          <span className="text-sm font-medium">{code.name}</span>
          <span className="text-xs text-mm-text-muted">- Edit Description</span>
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={descriptionValue}
            onChange={(e) => setDescriptionValue(e.target.value)}
            onKeyDown={handleKeyDown}
            className="h-8 text-sm flex-1"
            placeholder="Add description..."
            autoFocus
            onClick={(e) => e.stopPropagation()}
          />
          {/* #888: both are icon-only, so `aria-label` is their ONLY naming route —
              a lucide icon is `aria-hidden` by default and contributes nothing.
              Measured in Chrome's tree: this editor announced `textbox`, `button`,
              `button`, with no way to tell the one that SAVES from the one that
              DISCARDS. Named after the object so they stand alone out of context. */}
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8 shrink-0"
            onClick={(e) => {
              e.stopPropagation()
              handleSaveDescription()
            }}
            disabled={updateMutation.isPending}
            aria-label="Save description"
          >
            <Check className="w-4 h-4 text-green-600" aria-hidden />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-8 w-8 shrink-0"
            onClick={(e) => {
              e.stopPropagation()
              handleCancelEdit()
            }}
            aria-label="Cancel editing description"
          >
            <X className="w-4 h-4 text-mm-text-muted" aria-hidden />
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div
      data-code-item
      className={cn(
        'px-4 py-2 flex items-center gap-3 hover:bg-mm-surface-hover cursor-pointer border-b border-mm-border-subtle group',
        disabled && 'opacity-50',
        !code.is_active && 'opacity-50',
        isSelected && SELECTED_TINT,
        isFocused && `ring-2 ring-inset ring-[hsl(var(--mm-blue)/0.6)] ${SELECTED_TINT}`,
        isPendingApply && `shadow-[inset_4px_0_0_0_hsl(var(--mm-blue)/0.7)] ${SELECTED_TINT}`,
      )}
      // #434: the dimmed (opacity-50) no-segment-selected / inactive-code state
      // is faux-disabled — convey it to AT so the low-contrast text falls under
      // WCAG 1.4.3's disabled-component exemption instead of failing contrast.
      aria-disabled={disabled || !code.is_active}
      onClick={(e) => {
        // 🔴 #1111: only a click ON THIS ROW toggles the code. React delivers a
        // PORTAL's events through its React ancestors, so an overlay this row
        // mounts reached this handler. Measured with a segment selected: two
        // clicks inside the rating-scale dialog removed the code (and its rating)
        // and re-applied it unrated across the group, and ONE click on the Options
        // menu's own padding removed it. (The Deactivate dialog's backdrop did
        // not: it unmounts on press, so the click lands elsewhere.) A portal's
        // content is not a DOM descendant of the row, so DOM containment covers
        // every overlay, present and future, in one place.
        if (!e.currentTarget.contains(e.target as Node)) return
        if (!disabled && code.is_active) onToggle()
      }}
    >
      <Popover open={colorPickerOpen} onOpenChange={setColorPickerOpen}>
        <PopoverTrigger asChild>
          <ColorDotButton
            color={getCodeColor(code)}
            onClick={(e) => { e.stopPropagation(); setColorPickerOpen(true) }}
            title="Change color"
            aria-label={`Change color for ${code.name}`}
            // #752 — LOAD-BEARING, do not delete as redundant. The ROW above
            // carries aria-disabled (the #434 contrast exemption) and Chrome
            // PROPAGATES that into the accessibility tree, so this button and the
            // menu below were both exposed as disabled while being fully
            // operable — NVDA announced "unavailable" for every code in the
            // panel. Recolouring a code has nothing to do with whether a segment
            // is selected. Measured in Chrome with a same-row control: with this
            // attribute the button reports enabled, without it "disableable
            // disabled".
            aria-disabled={false}
          />
        </PopoverTrigger>
        <PopoverContent className="w-auto p-3" align="start" onClick={(e) => e.stopPropagation()} aria-label="Code color">
          <ColorSwatchPicker
            value={code.color || ''}
            onChange={(color) => updateColorMutation.mutate(color)}
          />
        </PopoverContent>
      </Popover>
      <span className={cn("text-sm truncate flex-1 min-w-0", state !== 'none' && 'font-medium')}>{code.name}</span>
      {/* #1947: a scaled code says so in the list, not only on its chip */}
      <MagnitudeScaleMarker scale={code.magnitude_scale} />
      {shortcutLabel && (
        <span className="text-xs text-mm-text-secondary font-mono shrink-0">{shortcutLabel}</span>
      )}
      {state !== 'none' && (
        <span className={cn(
          "w-1.5 h-1.5 rounded-full shrink-0",
          state === 'all' ? 'bg-mm-blue' : 'bg-mm-blue/50'
        )} />
      )}

      {/* More options menu */}
      <Popover open={menuOpen} onOpenChange={(o) => { setMenuOpen(o); if (!o) setMenuView('main') }}>
        <PopoverTrigger asChild>
          <button
            ref={dialogFromMenu.triggerRef}
            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 hover:bg-mm-surface-hover rounded transition-opacity"
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen(true)
            }}
            aria-label={`Options for ${code.name}`}
            // #752 — LOAD-BEARING; see the ColorDotButton above. The row's
            // aria-disabled propagates here too, and this menu (rename, merge,
            // delete, category) is operable regardless of segment selection.
            aria-disabled={false}
          >
            <Ellipsis className="w-4 h-4 text-mm-text-muted" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          className={cn(menuView === 'category' ? 'w-64' : 'w-48', 'p-1')}
          align="end"
          aria-label="Code actions"
          onCloseAutoFocus={dialogFromMenu.onCloseAutoFocus}
        >
          {menuView === 'category' ? (
            <>
              <button
                type="button"
                className="w-full flex items-center gap-2 px-2 py-1.5 text-xs text-mm-text-muted hover:bg-mm-surface-hover rounded mb-1"
                onClick={(e) => { e.stopPropagation(); setMenuView('main') }}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Move to category
              </button>
              <div onClick={(e) => e.stopPropagation()}>
                <CreatableComboList
                  options={categoryOptions}
                  optionsLoad={categoriesLoad}
                  optionsNoun="categories"
                  value={code.category_id}
                  onSelect={(catId) => moveCategoryMutation.mutate(catId)}
                  onCreate={(label) => createCategoryAndAssignMutation.mutate(label)}
                  creating={createCategoryAndAssignMutation.isPending}
                  allowClear
                  clearLabel="No category"
                  createPrefix="New category"
                  searchPlaceholder="Search or create category…"
                  emptyText="No categories yet"
                  autoFocus
                  onDismiss={() => { setMenuOpen(false); setMenuView('main') }}
                />
              </div>
            </>
          ) : (
            <>
              {offersRename(code) && (
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-mm-surface-hover rounded"
                  onClick={(e) => {
                    e.stopPropagation()
                    dialogFromMenu.request(() => guardCodebook('rename', () => setEditDialog('rename')))
                    setMenuOpen(false)
                  }}
                >
                  <PencilLine className="w-4 h-4" />
                  Rename…
                </button>
              )}
              <button
                className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-mm-surface-hover rounded"
                onClick={(e) => {
                  e.stopPropagation()
                  setDescriptionValue(code.description || '')
                  setIsEditingDescription(true)
                  setMenuOpen(false)
                }}
              >
                <Pencil className="w-4 h-4" />
                {code.description ? 'Edit Description' : 'Add Description'}
              </button>
              <button
                className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-mm-surface-hover rounded"
                onClick={(e) => {
                  e.stopPropagation()
                  setMenuOpen(false)
                  onAddMemo?.()
                }}
              >
                <StickyNote className="w-4 h-4" />
                Add Memo
              </button>
              {/* #462: recategorize. Universal codes live in their own group, so skip them. */}
              {!code.is_universal && (
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-mm-surface-hover rounded"
                  onClick={(e) => { e.stopPropagation(); setMenuView('category') }}
                >
                  <FolderInput className="w-4 h-4" />
                  Move to category
                </button>
              )}
              {/* #35 — a rating scale is a per-code instrument. Gated on
                  `!is_universal` to match the SERVER's refusal exactly: the 0/1
                  row marks artifacts and is excluded from every coded-count and
                  reliability surface, so a rating there would never reach a
                  statistic. Offering a menu item that 400s is the #806 shape. */}
              {!code.is_universal && (
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-mm-surface-hover rounded"
                  onClick={(e) => { e.stopPropagation(); setMenuOpen(false); setShowScaleDialog(true) }}
                >
                  <Gauge className="w-4 h-4" />
                  {code.magnitude_scale ? 'Edit rating scale' : 'Add rating scale'}
                </button>
              )}
              {/* Don't show deactivate for universal codes */}
              {!code.is_universal && (
                <button
                  className={cn(
                    "w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-mm-surface-hover rounded",
                    code.is_active ? "text-orange-600" : "text-green-600"
                  )}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (code.is_active && code.usage_count > 0) {
                      // Show confirmation dialog for codes with associations
                      setShowDeactivateDialog(true)
                      setMenuOpen(false)
                    } else {
                      // Toggle directly for inactive codes or codes with no associations
                      toggleActiveMutation.mutate(!code.is_active)
                    }
                  }}
                >
                  {code.is_active ? (
                    <>
                      <PowerOff className="w-4 h-4" />
                      Deactivate Code
                    </>
                  ) : (
                    <>
                      <Power className="w-4 h-4" />
                      Reactivate Code
                    </>
                  )}
                </button>
              )}
              {offersDelete(code, code.usage_count) && (
                <button
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-mm-surface-hover rounded"
                  onClick={(e) => {
                    e.stopPropagation()
                    dialogFromMenu.request(() => guardCodebook('remove', () => setEditDialog('delete')))
                    setMenuOpen(false)
                  }}
                >
                  <Trash2 className="w-4 h-4" />
                  Delete…
                </button>
              )}
            </>
          )}
        </PopoverContent>
      </Popover>

      {/* Deactivate confirmation dialog */}
      {/* #35 — mounted only while open so a codebook of 32 codes does not
          carry 32 dialogs' worth of state. */}
      {showScaleDialog && (
        <MagnitudeScaleDialog
          projectId={projectId}
          code={code}
          open={showScaleDialog}
          onOpenChange={setShowScaleDialog}
        />
      )}
      {editDialog === 'rename' && (
        <RenameCodeDialog projectId={projectId} code={code} onClose={() => setEditDialog(null)} />
      )}
      {editDialog === 'delete' && (
        <DeleteCodeDialog projectId={projectId} code={code} onClose={() => setEditDialog(null)} />
      )}
      <Dialog open={showDeactivateDialog} onOpenChange={setShowDeactivateDialog}>
        <DialogContent onClick={(e: React.MouseEvent) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>Deactivate "{code.name}"?</DialogTitle>
            <DialogDescription>
              This code is applied in {code.usage_count} place{code.usage_count !== 1 ? 's' : ''} (segments or responses).
              Deactivating it will hide it from the code list, but existing associations will be preserved.
              You can reactivate it later from the codebook.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowDeactivateDialog(false)}
            >
              Cancel
            </Button>
            <Button
              className="bg-orange-600 hover:bg-orange-700"
              onClick={() => toggleActiveMutation.mutate(false)}
              disabled={toggleActiveMutation.isPending}
            >
              {toggleActiveMutation.isPending ? 'Deactivating...' : 'Deactivate'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
