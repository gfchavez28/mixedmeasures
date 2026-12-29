import { useQuery } from '@tanstack/react-query'
import { participantsApi } from '@/lib/api'
import { useBlindScope } from '@/hooks/useBlindScope'

/**
 * Row 63 (D420) — how many people each code was applied to: everyone, and each role.
 *
 * 🔴 The PAGE holds this, never one person's page: it reads everybody's passages (9.5 s on
 * 600,300 turns), and a query inside a page keyed on the person would ask it again at every
 * name. Asked once somebody is open.
 */
export function useParticipantCodeCounts(projectId: number, enabled: boolean) {
  const { coderScope, scopeReady } = useBlindScope(projectId)
  return useQuery({
    queryKey: ['participant-code-counts', projectId, coderScope ?? 'every-coder'],
    queryFn: () => participantsApi.codeCounts(projectId, coderScope),
    enabled: enabled && scopeReady,
  })
}

export type ParticipantCodeCountsQuery = ReturnType<typeof useParticipantCodeCounts>
