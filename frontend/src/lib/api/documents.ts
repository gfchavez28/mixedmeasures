import api from './client'
import type { TextEditAnswer, TextEditPlan } from './segments'

export interface DocumentListItem {
  id: number
  name: string
  description: string | null
  source_format: string
  segmentation_mode: string
  segment_count: number
  coded_segment_count: number
  page_count: number | null
  created_at: string
  updated_at: string
  /** Row 46 — the participant this document is ABOUT, or null. */
  participant_id: number | null
  /** The subject's display name. Travels WITH the id: the id is what an edit
   *  sends back and the label is the only half that can be rendered, so a
   *  consumer given one of them has to fetch or guess the other. */
  participant_label: string | null
}

export interface SegmentCodeResponse {
  id: number
  name: string
  color: string | null
  is_universal: boolean
  user_id: number | null  // coder who applied this code (Track J · J1)
  /**
   * #35 / #868 (a) — this coder's rating (null = UNRATED, never 0) and the merge
   * disagreement flag. REQUIRED, not optional: the document workbench once
   * projected `appliedCodeDetails` from this type without them, and the chip
   * then announced "not rated" over a rating it could not see. A required field
   * makes a projection that drops it a compile error.
   */
  magnitude: number | null
  magnitude_conflict: number | null
}

export interface ExcerptInfo {
  has_whole_segment: boolean
  sub_segment_count: number
}

export interface DocumentSegmentResponse {
  id: number
  sequence_order: number
  text: string
  word_count: number | null
  page_number: number | null
  heading_level: number | null
  codes: SegmentCodeResponse[]
  has_note: boolean
  attached_notes: { id: number; sequence_number: number }[]
  excerpt_info: ExcerptInfo | null
  merged_into_id: number | null
  is_merge_result: number
  split_into_id: number | null
  is_split_result: number
}

export interface DocumentImagePosition {
  index: number
  after_sequence_order: number
}

export interface DocumentDetailResponse {
  id: number
  name: string
  description: string | null
  // #895: no `summary` — the field was declared here and never populated by
  // the server, so it read `null` on every response for five months.
  source_format: string
  segmentation_mode: string
  segment_count: number
  coded_segment_count: number
  page_count: number | null
  created_at: string
  updated_at: string
  /** Row 46 — see `DocumentListItem`. */
  participant_id: number | null
  participant_label: string | null
  segments: DocumentSegmentResponse[]
  image_positions: DocumentImagePosition[]
}

export interface DocumentImportResultItem {
  document_id: number | null
  name: string
  segment_count: number
  warnings: string[]
  error: string | null
}

export interface SegmentationPreviewSegment {
  sequence_order: number
  text: string
  page_number: number | null
  heading_level: number | null
  word_count: number
}

export interface SegmentationPreviewResponse {
  total_segments: number
  segments: SegmentationPreviewSegment[]
  warnings: string[]
}

export interface DocumentNote {
  id: number
  document_id: number
  segment_id: number | null
  /** #2242 — see `notes.ts::ListedNote`. */
  shown_segment_id: number | null
  content: string
  segment_sequence_order: number | null
  segment_text_snippet: string | null
  created_at: string
  updated_at: string
}

export const documentsApi = {
  list: (projectId: number) =>
    api.get<DocumentListItem[]>(`/projects/${projectId}/documents`).then(res => res.data),

  getDetail: (projectId: number, documentId: number) =>
    api.get<DocumentDetailResponse>(`/projects/${projectId}/documents/${documentId}`).then(res => res.data),

  uploadPreview: (projectId: number, file: File, segmentationMode: string) => {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('segmentation_mode', segmentationMode)
    return api.post<SegmentationPreviewResponse>(
      `/projects/${projectId}/documents/upload-preview`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' } },
    ).then(res => res.data)
  },

  importDocument: (projectId: number, file: File, segmentationMode: string, name?: string) => {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('segmentation_mode', segmentationMode)
    if (name) formData.append('name', name)
    return api.post<DocumentImportResultItem>(
      `/projects/${projectId}/documents/import`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' } },
    ).then(res => res.data)
  },

  /** A rename or a description. The subject is NOT sent here — see `setSubject`. */
  update: (projectId: number, documentId: number, data: { name?: string; description?: string }) =>
    api.patch<DocumentListItem>(`/projects/${projectId}/documents/${documentId}`, data).then(res => res.data),

  /** Row 46 — who the document is about; `null` unlinks.
   *
   *  ⚠️ `participant_id: null` is a MEANINGFUL value — it unlinks. The backend
   *  applies `model_dump(exclude_unset=True)`, so OMITTING the key leaves the
   *  link alone while sending an explicit `null` clears it. Do not "clean" a
   *  null out of this payload.
   *
   *  #1152 — its own NAMED request, because it is a participant-link door: a
   *  caller must refresh through `invalidateAfterParticipantLinkChange`, and
   *  `participant-link-cache.test.ts` finds the doors by the request they send.
   *  `update` no longer takes the field, so a subject cannot travel unnoticed. */
  setSubject: (projectId: number, documentId: number, participantId: number | null) =>
    api.patch<DocumentListItem>(
      `/projects/${projectId}/documents/${documentId}`,
      { participant_id: participantId },
    ).then(res => res.data),

  remove: (projectId: number, documentId: number) =>
    api.delete(`/projects/${projectId}/documents/${documentId}`).then(res => res.data),

  /** A TEXT edit carries the paragraph's quotes (#1319) — see `segmentsApi.updateSegment`. */
  updateSegment: (
    projectId: number,
    documentId: number,
    segmentId: number,
    data: { text: string } & TextEditAnswer,
  ) =>
    api.patch<{ id: number; text: string; word_count: number; quote_rebase: TextEditPlan }>(
      `/projects/${projectId}/documents/${documentId}/segments/${segmentId}`, data,
    ).then(res => res.data),

  /** #1319 — what saving `text` would do to the paragraph's quotes. Writes nothing. */
  previewSegmentEdit: (projectId: number, documentId: number, segmentId: number, text: string) =>
    api.post<TextEditPlan>(
      `/projects/${projectId}/documents/${documentId}/segments/${segmentId}/edit-preview`, { text },
    ).then(res => res.data),

  createNote: (projectId: number, documentId: number, data: { segment_id: number; content: string }) =>
    api.post<DocumentNote>(`/projects/${projectId}/documents/${documentId}/notes`, data).then(res => res.data),

  listNotes: (projectId: number, documentId: number) =>
    api.get<DocumentNote[]>(`/projects/${projectId}/documents/${documentId}/notes`).then(res => res.data),

  getOriginalUrl: (projectId: number, documentId: number) =>
    `/api/projects/${projectId}/documents/${documentId}/original`,

  fetchOriginalText: (projectId: number, documentId: number) =>
    api.get<string>(`/projects/${projectId}/documents/${documentId}/original`, {
      responseType: 'text',
      transformResponse: [(data: string) => data],
    }).then(res => res.data),

  getImageUrl: (projectId: number, documentId: number, imageIndex: number) =>
    `/api/projects/${projectId}/documents/${documentId}/images/${imageIndex}`,

  deleteImage: (projectId: number, documentId: number, imageIndex: number) =>
    api.delete(`/projects/${projectId}/documents/${documentId}/images/${imageIndex}`).then(res => res.data),

  updateImagePosition: (projectId: number, documentId: number, imageIndex: number, afterSequenceOrder: number) =>
    api.patch(`/projects/${projectId}/documents/${documentId}/images/${imageIndex}`, {
      after_sequence_order: afterSequenceOrder,
    }).then(res => res.data),

  merge: (projectId: number, documentId: number, segmentIds: number[]) =>
    api.post<{ merged_segment: DocumentSegmentResponse; deleted_count: number }>(
      `/projects/${projectId}/documents/${documentId}/segments/merge`,
      { segment_ids: segmentIds },
    ).then(res => res.data),

  unmerge: (projectId: number, documentId: number, segmentId: number) =>
    api.post<{ restored_segments: DocumentSegmentResponse[]; restored_count: number }>(
      `/projects/${projectId}/documents/${documentId}/segments/${segmentId}/unmerge`,
    ).then(res => res.data),

  split: (projectId: number, documentId: number, ranges: { segment_id: number; start_offset: number; end_offset: number }[]) =>
    api.post<{ new_segments: DocumentSegmentResponse[]; deleted_segment_ids: number[] ; quote_notes_stayed?: number }>(
      `/projects/${projectId}/documents/${documentId}/segments/split`,
      { ranges },
    ).then(res => res.data),

  unsplit: (projectId: number, documentId: number, segmentId: number) =>
    api.post<{ restored_segment: DocumentSegmentResponse; deleted_count: number }>(
      `/projects/${projectId}/documents/${documentId}/segments/${segmentId}/unsplit`,
    ).then(res => res.data),
}
