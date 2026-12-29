import { useState, useRef, useCallback, useEffect } from 'react'
import { metricsApi, QuickComputeRequest, MetricDefinitionResponse } from '../lib/api'
import { coderIdsField } from '../lib/analysis-scope'
import { metricTypeTakesGrouping } from '../lib/chart-data'

const DEBOUNCE_MS = 300

interface UseQuickComputeReturn {
  /** Computed metrics from the latest successful quick-compute call */
  metrics: MetricDefinitionResponse[]
  /** Whether a compute request is in flight */
  isComputing: boolean
  /** Error message from the last failed request, if any */
  error: string | null
  /** #2036 — the latest answer's `participant_table_out_of_date`: the charts read a participant
   *  table marked out of date. False before an answer, and after `clear`. */
  participantTableOutOfDate: boolean
  /** #2188 — the parameters `metrics` is the answer to, as JSON; null before an answer. `metrics` stays
   *  the last answer until the next one lands, so whoever judges a setting by it asks this first. */
  answeredFor: string | null
  /** Trigger a quick-compute with the given parameters */
  compute: (params: QuickComputeParams) => void
  /** Clear all metrics and reset state */
  clear: () => void
}

export interface QuickComputeParams {
  columnIds: number[]
  domainIds: number[]
  metricType: string
  config?: Record<string, unknown>
  groupingColumnId?: number | null
  groupingColumnId2?: number | null
  groupingMode?: 'column' | 'dataset' | null
  excludeValues?: string[] | null
  decompose?: boolean
  /** #1615 — `AnalysisScope.coderIds`: the viewer alone while blind, null for every coder. */
  coderIds?: number[] | null
}

export function useQuickCompute(projectId: number): UseQuickComputeReturn {
  const [metrics, setMetrics] = useState<MetricDefinitionResponse[]>([])
  const [isComputing, setIsComputing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [participantTableOutOfDate, setParticipantTableOutOfDate] = useState(false)
  const [answeredFor, setAnsweredFor] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Track the latest request ID to ignore stale responses
  const requestIdRef = useRef(0)

  const clear = useCallback(() => {
    // Cancel any pending debounce or in-flight request
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    setMetrics([])
    setAnsweredFor(null)
    setIsComputing(false)
    setError(null)
    setParticipantTableOutOfDate(false)
  }, [])

  const compute = useCallback((params: QuickComputeParams) => {
    const { columnIds, domainIds, metricType, config, groupingColumnId, groupingColumnId2, groupingMode, excludeValues, decompose, coderIds } = params

    // Nothing selected — clear
    if (columnIds.length === 0 && domainIds.length === 0) {
      clear()
      return
    }

    // Clear any pending debounce timer
    if (timerRef.current) {
      clearTimeout(timerRef.current)
    }

    // Show computing state immediately
    setIsComputing(true)
    setError(null)

    timerRef.current = setTimeout(async () => {
      // Abort previous in-flight request
      if (abortRef.current) {
        abortRef.current.abort()
      }
      const controller = new AbortController()
      abortRef.current = controller

      const currentRequestId = ++requestIdRef.current

      // Build sources
      const sources = [
        ...columnIds.map(id => ({ source_type: 'dataset_column' as const, source_id: id })),
        ...domainIds.map(id => ({ source_type: 'dataset_domain' as const, source_id: id })),
      ]

      // #1757 AQ-15: a metric type that cannot be grouped is never SENT a grouping —
      // the server refuses it, and with no chart the page could not clear it.
      const grouped = metricTypeTakesGrouping(metricType)
      const request: QuickComputeRequest = {
        sources,
        metric_type: metricType,
        config: config || {},
        grouping_column_id: grouped ? (groupingColumnId ?? null) : null,
        grouping_column_id_2: grouped ? (groupingColumnId2 ?? null) : null,
        grouping_mode: grouped ? (groupingMode ?? null) : null,
        exclude_values: excludeValues ?? null,
        decompose: decompose || undefined,
        ...coderIdsField(coderIds ?? null),
      }

      try {
        const response = await metricsApi.quickCompute(projectId, request, controller.signal)

        // Only apply if this is still the latest request
        if (currentRequestId === requestIdRef.current) {
          setMetrics(response.metrics)
          setAnsweredFor(JSON.stringify(params))
          setParticipantTableOutOfDate(!!response.participant_table_out_of_date)
          setIsComputing(false)
          setError(null)
        }
      } catch (err: unknown) {
        // Ignore abort errors (user clicked again)
        const errObj = err as { name?: string; response?: { data?: { detail?: string } }; message?: string }
        if (errObj?.name === 'AbortError') {
          return
        }
        // Only apply if this is still the latest request
        if (currentRequestId === requestIdRef.current) {
          setIsComputing(false)
          setError(errObj?.response?.data?.detail || errObj?.message || 'Computation failed')
        }
      }
    }, DEBOUNCE_MS)
  }, [projectId, clear])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (abortRef.current) abortRef.current.abort()
    }
  }, [])

  return { metrics, isComputing, error, participantTableOutOfDate, answeredFor, compute, clear }
}
