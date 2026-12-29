import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { conversationsApi, documentsApi, textCodingApi } from '@/lib/api'
import type { SourceKey } from '@/lib/code-variables'
import type { CodedCount } from '@/lib/fully-coded'

/** What the two windows over *What have you finished coding?* share (`FinishedSourcesList`). */

/** A run of ticks asks the server once. */
const SETTLE_MS = 300

/** `value`, once it has stopped changing. The first one is at once. */
export function useSettled<T>(value: T): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [value])
  return settled
}

/**
 * "26 of 27" beside each source, from the lists the project's own pages show. They count
 * everybody's coding, so a blind viewer's window shows none; and nothing waits on them.
 */
export function useCodedCounts(projectId: number, includeTeam: boolean): ReadonlyMap<SourceKey, CodedCount> {
  const conversations = useQuery({
    queryKey: ['conversations', projectId], queryFn: () => conversationsApi.list(projectId), enabled: includeTeam,
  })
  const documents = useQuery({
    queryKey: ['documents', projectId], queryFn: () => documentsApi.list(projectId), enabled: includeTeam,
  })
  const questions = useQuery({
    queryKey: ['text-columns', projectId], queryFn: () => textCodingApi.columns(projectId), enabled: includeTeam,
  })
  return useMemo(() => {
    const out = new Map<SourceKey, CodedCount>()
    if (!includeTeam) return out
    const put = (key: SourceKey, coded: number, total: number) => {
      if (total > 0) out.set(key, { coded, total, scope: 'all' })
    }
    for (const c of conversations.data?.conversations ?? []) put(`conversation:${c.id}`, c.coded_segment_count, c.segment_count)
    for (const d of documents.data ?? []) put(`document:${d.id}`, d.coded_segment_count, d.segment_count)
    for (const q of questions.data?.columns ?? []) put(`dataset_column:${q.column_id}`, q.coded_rows, q.non_empty_rows)
    return out
  }, [includeTeam, conversations.data, documents.data, questions.data])
}
