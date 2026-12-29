import api from './client'

/** Mirrors `backend/app/schemas/audit_trail.py`. */
export type TrailThingType =
  | 'conversation' | 'document' | 'observation' | 'dataset' | 'dataset_column' | 'code' | 'participant' | 'excerpt'

export interface TrailThing {
  type: TrailThingType
  id: number
  /** What the app calls it now. Null for a quote. */
  name: string | null
}

/** One act, or a run of like acts. A thing that is not in `things` is not certain: never link one. */
export interface AuditTrailLine {
  newest_id: number
  oldest_id: number
  at: string
  since: string
  count: number
  codings: number | null
  user_id: number | null
  user_name: string | null
  kind: AuditTrailKind | null
  entity_type: string
  action: string
  /** Which of an action's several acts it was, on a run too (`audit_trail_page.ACTS`). Null = its plain one. */
  act: string | null
  things: Partial<Record<string, TrailThing>>
  details: Record<string, unknown> | null
}

/** `services/audit_trail_page.py::KINDS`. */
export const AUDIT_TRAIL_KINDS = [
  'coding', 'codebook', 'sources', 'datasets', 'participants', 'writing', 'analysis', 'canvas', 'project',
] as const
export type AuditTrailKind = (typeof AUDIT_TRAIL_KINDS)[number]

export interface AuditTrailStart {
  at: string
  how: 'created' | 'imported' | 'duplicated' | 'unknown'
}

export interface AuditTrailPage {
  lines: AuditTrailLine[]
  next_before: number | null
  start: AuditTrailStart | null
}

export interface AuditTrailPerson {
  id: number
  name: string
}

export interface AuditTrailFilters {
  /** 🔴 The viewer's own id while colleagues' work is hidden (D424). Absent = everyone. */
  coder_ids?: string
  kind?: AuditTrailKind
  date_from?: string
  date_to?: string
}

export const auditTrailApi = {
  page: (projectId: number, params: AuditTrailFilters & { before?: number }) =>
    api.get<AuditTrailPage>(`/projects/${projectId}/audit-trail`, { params }).then(res => res.data),

  /** The entries of one run, under the filters it was read with. */
  run: (projectId: number, line: Pick<AuditTrailLine, 'newest_id' | 'oldest_id'>, params: AuditTrailFilters & { before?: number }) =>
    api.get<AuditTrailPage>(`/projects/${projectId}/audit-trail`, {
      params: { ...params, fold: false, before: params.before ?? line.newest_id + 1, since_id: line.oldest_id, lines: 100 },
    }).then(res => res.data),

  people: (projectId: number, params: { coder_ids?: string }) =>
    api.get<AuditTrailPerson[]>(`/projects/${projectId}/audit-trail/people`, { params }).then(res => res.data),
}
