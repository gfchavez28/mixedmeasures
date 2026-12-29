/**
 * useSuggestGroups — Phase 4 Suggest Groups state + handlers (#297, #295).
 *
 *   - The suggestion query (`['domain-suggestions', pid]`) runs only when the
 *     researcher presses Suggest Groups, and every press asks again: a group
 *     deleted a moment ago has freed its variables.
 *   - A press always ends in something to see (#2130): the suggestions, the
 *     page's "No suggestions to show" (no groups yet), or a message.
 *   - `visibleSuggestions` filters out dismissed suggestions, those that
 *     dropped below 2 members, AND any suggestion with a member the
 *     Unassigned panel does not list. It takes the panel's own list
 *     (`computeUnassignedColumns`), so the two cannot disagree.
 *   - Accept handlers mutate via `mutationsRef.current.bulkCreateDomainsMutation`
 *     so the parent's Bracket / Cell memos don't lose stable identity
 *     (#332 perf). Focus moves to the first new bracket (`useLandOnGroup`).
 *
 * `isAccepting` is read by the page off the mutation itself (rather than the
 * mutationsRef) because it must be reactive — refs don't trigger
 * re-renders, but the suggestion banner needs to disable accept buttons
 * while the bulk-create call is in flight.
 *
 * Audit Batch C, P4 step 7 (bonus extraction).
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { MutableRefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  domainsApi,
  type DomainSuggestion,
  type ProjectColumnInfo,
} from '@/lib/api'
import { canAccept } from './ghost-state'
import type { useCrosswalkMutations } from './useCrosswalkMutations'

type CrosswalkMutations = ReturnType<typeof useCrosswalkMutations>
type VisibleSuggestion = { s: DomainSuggestion; originalIndex: number }

export interface SuggestGroups {
  suggestActive: boolean
  suggestLoading: boolean
  visibleSuggestions: ReadonlyArray<VisibleSuggestion>
  handleSuggestClick: () => void
  handleDismissSuggestion: (originalIndex: number) => void
  handleDismissAllSuggestions: () => void
  handleAcceptSuggestion: (suggestion: DomainSuggestion) => void
  handleAcceptAllSuggestions: () => void
}

interface UseSuggestGroupsOptions {
  projectId: number
  /** What the Unassigned panel lists. */
  unassigned: ProjectColumnInfo[]
  hasGroups: boolean
  /** `useLandOnGroup`'s. */
  landOnGroup: (groupId: number) => void
  mutationsRef: MutableRefObject<CrosswalkMutations>
}

function offered(
  suggestions: DomainSuggestion[],
  unassigned: ProjectColumnInfo[],
  dismissed: Set<number>,
): VisibleSuggestion[] {
  const free = new Set(unassigned.map((c) => c.id))
  return suggestions
    .map((s, originalIndex) => ({ s, originalIndex }))
    .filter(({ s, originalIndex }) =>
      !dismissed.has(originalIndex) &&
      s.members.length >= 2 &&
      s.members.every((m) => free.has(m.member_id)))
}

export function useSuggestGroups({
  projectId,
  unassigned,
  hasGroups,
  landOnGroup,
  mutationsRef,
}: UseSuggestGroupsOptions): SuggestGroups {
  const [suggestActive, setSuggestActive] = useState(false)
  const [dismissedSuggestionIndices, setDismissedSuggestionIndices] = useState<Set<number>>(
    () => new Set(),
  )
  /** The list was just asked for, or just lost a row: bring it into view. */
  const [showList, setShowList] = useState<'asked' | 'shorter' | null>(null)

  const { data: suggestData, isFetching: suggestLoading, refetch } = useQuery({
    queryKey: ['domain-suggestions', projectId],
    queryFn: () => domainsApi.suggest(projectId),
    enabled: false,
  })

  const visibleSuggestions = useMemo(
    () => suggestActive
      ? offered(suggestData?.suggestions ?? [], unassigned, dismissedSuggestionIndices)
      : [],
    [suggestActive, suggestData?.suggestions, unassigned, dismissedSuggestionIndices],
  )

  const handleSuggestClick = useCallback(async () => {
    const { data, isError } = await refetch()
    if (isError || !data) {
      toast.error('Could not look for groups. Please try again.')
      return
    }
    setDismissedSuggestionIndices(new Set())
    setSuggestActive(true)
    if (offered(data.suggestions, unassigned, new Set()).length > 0) setShowList('asked')
    else if (hasGroups) {
      toast.info('No groups to suggest', {
        description: 'No unassigned variables look alike enough to group.',
      })
    }
  }, [refetch, unassigned, hasGroups])

  // The list is drawn under every group there is, so an answer to a press at the
  // top of a long page was out of sight. In a project with no groups it replaces
  // the button that was pressed, which left the keyboard nowhere.
  // Dismissing the last one takes the list away: back to the button that asks.
  const listDrawn = visibleSuggestions.length > 0
  useEffect(() => {
    if (!showList || (showList === 'asked' && !listDrawn)) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one landing per request; the flag is consumed by the commit that drew the list
    setShowList(null)
    const target = document.querySelector<HTMLElement>(
      `[data-testid="${listDrawn ? 'suggestion-ghost-list' : 'suggest-groups-button'}"]`,
    )
    if (showList === 'asked') target?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
    if (document.activeElement === document.body) target?.focus({ preventScroll: true })
  }, [showList, listDrawn])

  const handleDismissSuggestion = useCallback((originalIndex: number) => {
    setDismissedSuggestionIndices((prev) => new Set(prev).add(originalIndex))
    setShowList('shorter')
  }, [])

  const handleDismissAllSuggestions = useCallback(() => {
    setSuggestActive(false)
    setDismissedSuggestionIndices(new Set())
    setShowList('shorter')
  }, [])

  // Build the bulkCreate payload for one or more accepted suggestions.
  // Inline `equivalence_groups` are populated only for confident cross-
  // dataset pairings — the backend creates them in the same transaction,
  // and names each for its first variable (#2131). A single-dataset one has none.
  const accept = useCallback(
    (accepted: ReadonlyArray<VisibleSuggestion>, remaining: number) => {
      mutationsRef.current.bulkCreateDomainsMutation.mutate(
        {
          items: accepted.map(({ s }) => ({
            name: s.name,
            members: s.members.map((m) => ({
              member_type: 'column' as const,
              member_id: m.member_id,
            })),
            equivalence_groups: s.members_paired.map((slot) => ({ column_ids: slot })),
          })),
        },
        {
          onSuccess: (result) => {
            setDismissedSuggestionIndices((prev) => {
              const next = new Set(prev)
              for (const { originalIndex } of accepted) next.add(originalIndex)
              return next
            })
            if (remaining === 0) setSuggestActive(false)
            if (result.domains[0]) landOnGroup(result.domains[0].id)
          },
        },
      )
    },
    [mutationsRef, landOnGroup],
  )

  const handleAcceptSuggestion = useCallback(
    (suggestion: DomainSuggestion) => {
      const wrapper = visibleSuggestions.find((v) => v.s === suggestion)
      if (wrapper) accept([wrapper], visibleSuggestions.length - 1)
    },
    [visibleSuggestions, accept],
  )

  // One request, all or none: a suggestion the server refuses would refuse the rest (#2192).
  const handleAcceptAllSuggestions = useCallback(() => {
    const ready = visibleSuggestions.filter(({ s }) => canAccept(s))
    if (ready.length > 0) accept(ready, visibleSuggestions.length - ready.length)
  }, [visibleSuggestions, accept])

  return {
    suggestActive,
    suggestLoading,
    visibleSuggestions,
    handleSuggestClick,
    handleDismissSuggestion,
    handleDismissAllSuggestions,
    handleAcceptSuggestion,
    handleAcceptAllSuggestions,
  }
}
