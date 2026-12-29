import api from './client'

// Speaker types
export interface Speaker {
  id: number
  name: string
  is_facilitator: boolean
  color_index: number
  color: string | null
  /** Who they are (row 63, D422); `null` for a facilitator, a joined speaker, or nobody linked. */
  participant: { id: number; identifier: string; display_name: string | null } | null
}

export interface NewSpeaker {
  name: string
  is_facilitator?: boolean
  /** #1190 D12 — sent only after the researcher answered the withdrawn-name question. */
  confirm_withdrawn?: boolean
}

export interface CreatedSpeaker extends Speaker {
  /** `null` for a facilitator, who is nobody's participant. */
  participant_id: number | null
  /** `false` when the name was already a participant's ID: the speaker is linked to them. */
  participant_created: boolean
}

// API functions - Speakers
export const speakersApi = {
  list: (projectId: number) =>
    api.get<Speaker[]>(`/projects/${projectId}/speakers`).then(res => res.data),

  create: (projectId: number, speaker: NewSpeaker) =>
    api.post<CreatedSpeaker>(`/projects/${projectId}/speakers`, speaker).then(res => res.data),

  updateColor: (projectId: number, speakerId: number, color: string | null) =>
    api.patch<Speaker>(`/projects/${projectId}/speakers/${speakerId}`, { color }).then(res => res.data),
}
