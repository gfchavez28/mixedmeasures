/**
 * Row 63 — the address of one person's page, and what a link to it says. Every way in (a turn's
 * right-click, a quote's name, a dataset's *Participant* cell, D422) builds its link here, and the
 * Participants page reads the address back here: spelled by hand in each, one rename breaks a link
 * without a word.
 */

/** `?person=<id>` on the Participants page: a link and the browser's Back both reach them. */
export const PERSON_PARAM = 'person'

export function personInUrl(params: URLSearchParams): number | null {
  const raw = params.get(PERSON_PARAM)
  return raw !== null && /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : null
}

export function personPagePath(projectId: number, participantId: number): string {
  return `/projects/${projectId}/participants?${PERSON_PARAM}=${participantId}`
}

/** What a way in is called, wherever it is a menu item or a name's description. */
export const aboutPerson = (name: string): string => `About ${name}`
