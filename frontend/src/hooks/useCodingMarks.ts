import { useEffect, useMemo, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  codingMarksApi,
  type CodingMark, type CodingMarkSourceType, type CodingMarksResponse,
} from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { invalidateAfterCodingMark } from '@/lib/coding-cache'
import { useListLoad } from '@/hooks/useListLoad'

const LIST_PARAM = {
  conversation: ids => ({ conversation_id: ids[0] }),
  document: ids => ({ document_id: ids[0] }),
  dataset_column: ids => ({ text_column_ids: ids.join(',') }),
} satisfies Record<CodingMarkSourceType, (ids: readonly number[]) => Parameters<typeof codingMarksApi.list>[1]>

interface Press {
  id: number
  marked: boolean
  /** The list this press belongs to — the page may show another by the time it answers. */
  key: readonly unknown[]
}

/**
 * The signed-in coder's "fully coded" marks on the sources a page has open, and the press
 * that changes one (#1629).
 *
 * `codes` is the page's own list of codes in use. A mark says which of them it does not
 * cover, so any change to that list — from this page, the Codebook slide-out or a merge —
 * re-reads the marks. Watching the list reaches every door that edits a code without naming
 * one.
 */
export function useCodingMarks(
  projectId: number,
  type: CodingMarkSourceType,
  ids: readonly number[],
  codes: readonly { id: number; name: string; is_universal: boolean }[] | undefined,
) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  // The coder is in the key: a mark is one person's, and the page outlives a coder switch.
  const queryKey = ['coding-marks', projectId, user?.id ?? null, type, ids.join(',')] as const
  const query = useQuery({
    queryKey,
    queryFn: () => codingMarksApi.list(projectId, LIST_PARAM[type](ids)),
    enabled: user != null && ids.length > 0,
    // Other pages move it (a record added to the survey, a merge), and it costs one small read.
    staleTime: 0,
  })
  const load = useListLoad(query)

  const codesKey = codes?.filter(c => !c.is_universal).map(c => `${c.id}:${c.name}`).sort().join('\n')
  const seenCodes = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (codesKey === undefined) return
    if (seenCodes.current !== undefined && seenCodes.current !== codesKey) {
      queryClient.invalidateQueries({ queryKey: ['coding-marks', projectId] })
    }
    seenCodes.current = codesKey
  }, [codesKey, projectId, queryClient])

  // No `onError`: a refused press is said by the app-wide message, in the server's words
  // (`lib/query-client.ts`). It can land after the panel was closed, where a line in the panel
  // would be read by nobody.
  const mutation = useMutation({
    mutationFn: ({ id, marked }: Press) =>
      codingMarksApi.set(projectId, [{ source_type: type, source_id: id }], marked),
    onSuccess: (answer, { id, key }) => {
      queryClient.setQueryData<CodingMarksResponse>(key, old => old && {
        ...old, marks: [...old.marks.filter(m => m.source_id !== id), ...answer.marks],
      })
      invalidateAfterCodingMark(queryClient, projectId)
    },
  })

  const marks = query.data?.marks
  const markById = useMemo(() => new Map<number, CodingMark>((marks ?? []).map(m => [m.source_id, m])), [marks])

  return {
    /** Whether the marks are known. Until they are, say nothing about them. */
    load,
    markOf: (id: number) => markById.get(id),
    press: (id: number, marked: boolean, onDone?: () => void) => {
      if (mutation.isPending) return
      mutation.mutate({ id, marked, key: queryKey }, { onSuccess: onDone })
    },
    /** The source a press is out for, or null. */
    busyId: mutation.isPending ? mutation.variables.id : null,
  }
}
