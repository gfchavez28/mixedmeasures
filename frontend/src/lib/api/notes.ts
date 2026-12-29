import api from './client'

// Note types (for segment-attached notes)
export interface Note {
  id: number
  conversation_id: number
  segment_id: number | null
  excerpt_id: number | null
  content: string
  sequence_number: number
  is_archived: boolean
  created_at: string
  updated_at: string
  /** #1802 — set only by a restore whose passage a merge or split has hidden since
   *  the note was archived: the note stays on it. */
  passage_hidden?: 'merged' | 'split' | null
}

/** A note as a list sends it. Read where to go through `lib/note-passage-hidden.ts::placeOfNote`. */
export interface ListedNote extends Note {
  /** #2242 — the passage on the screen that says this note's words: `segment_id`, or what a merge or
   *  split put in its place. Null with a `segment_id`: nothing did. Required on every list. */
  shown_segment_id: number | null
}

// All-Notes hierarchy types
export interface AllNotesConvNote {
  id: number
  content: string
  sequence_number: number
  segment_id: number | null
  /** #2242 — see `ListedNote`. */
  shown_segment_id: number | null
  segment_text: string | null
  created_at: string
  /** #1761 LP-7 — `include_archived` adds archived notes, so each says which it is. Required on all four kinds. */
  is_archived: boolean
}

export interface AllNotesSpeaker {
  speaker_id: number | null
  speaker_name: string
  notes: AllNotesConvNote[]
}

export interface AllNotesConversation {
  conversation_id: number
  conversation_name: string
  general_notes: AllNotesConvNote[]
  speakers: AllNotesSpeaker[]
}

export interface AllNotesCommentNote {
  id: number
  content: string
  sequence_number: number
  dataset_value_id: number
  source_text: string | null
  created_at: string
  is_archived: boolean
}

export interface AllNotesRow {
  dataset_row_id: number
  row_label: string
  notes: AllNotesCommentNote[]
}

export interface AllNotesColumn {
  column_id: number
  column_name: string | null
  column_text: string
  rows: AllNotesRow[]
}

export interface AllNotesDocNote {
  id: number
  content: string
  sequence_number: number
  segment_id: number | null
  /** #2242 — see `ListedNote`. */
  shown_segment_id: number | null
  segment_text: string | null
  created_at: string
  is_archived: boolean
}

export interface AllNotesDocument {
  document_id: number
  document_name: string
  notes: AllNotesDocNote[]
}

export interface AllNotesObservationNote {
  id: number
  content: string
  sequence_number: number
  segment_id: number | null
  /** #2242 — see `ListedNote`. */
  shown_segment_id: number | null
  /** The clip's LABEL (often ''), not transcript text. */
  segment_text: string | null
  created_at: string
  is_archived: boolean
}

export interface AllNotesObservation {
  observation_id: number
  observation_name: string
  notes: AllNotesObservationNote[]
}

export interface AllNotesResponse {
  conversations: AllNotesConversation[]
  texts: AllNotesColumn[]
  documents: AllNotesDocument[]
  observations: AllNotesObservation[]
}

/**
 * A note on an Observation (slab 4a wire) — observation-level, or anchored to a
 * clip via `segment_id`. Mirrors the document-note response shape; the clip's
 * timecode is resolved client-side from the workbench's clip list (the wire
 * carries the clip's sequence_order + label snippet only).
 */
export interface ObservationNote {
  id: number
  observation_id: number
  segment_id: number | null
  /** #2242 — see `ListedNote`. */
  shown_segment_id: number | null
  content: string
  segment_sequence_order: number | null
  segment_text_snippet: string | null
  created_at: string
  updated_at: string
}

// API functions - Notes
export const notesApi = {
  listForConversation: (conversationId: number, includeArchived = false) =>
    api.get<{ notes: ListedNote[]; total: number }>(`/conversations/${conversationId}/notes`, {
      params: { include_archived: includeArchived },
    }).then(res => res.data),
  create: (conversationId: number, data: { content: string; segment_id?: number; excerpt_id?: number }) =>
    api.post<Note>(`/conversations/${conversationId}/notes`, data).then(res => res.data),
  listForObservation: (projectId: number, observationId: number) =>
    api.get<ObservationNote[]>(`/projects/${projectId}/observations/${observationId}/notes`)
      .then(res => res.data),
  createForObservation: (
    projectId: number,
    observationId: number,
    data: { content: string; segment_id?: number },
  ) =>
    api.post<ObservationNote>(`/projects/${projectId}/observations/${observationId}/notes`, data)
      .then(res => res.data),
  update: (projectId: number, noteId: number, data: { content?: string; segment_id?: number }) =>
    api.patch<Note>(`/projects/${projectId}/notes/${noteId}`, data).then(res => res.data),
  archive: (projectId: number, noteId: number, permanent = false) =>
    api.delete(`/projects/${projectId}/notes/${noteId}`, { params: { permanent } }).then(res => res.data),

  restore: (projectId: number, noteId: number) =>
    api.patch<Note>(`/projects/${projectId}/notes/${noteId}`, { is_archived: false }).then(res => res.data),
}

// API functions - All Notes
export const allNotesApi = {
  list: (projectId: number, search?: string, includeArchived = false) =>
    api.get<AllNotesResponse>(`/projects/${projectId}/all-notes`, {
      params: { ...(search ? { search } : {}), include_archived: includeArchived },
    }).then(res => res.data),
}
