/**
 * #1906 — the words and the way on for a page whose address names nothing; drawn by
 * `components/NotFoundState.tsx`. Two reasons, two sentences:
 *   - `address` — the id is not a number (`lib/route-id.ts::parseRouteId`);
 *   - `missing` — the server answered that the record is not there (a 404,
 *     `lib/api/error-utils.ts::isNotFoundAnswer`).
 */

export type NotFoundKind = 'project' | 'conversation' | 'document' | 'observation' | 'dataset'
export type NotFoundReason = 'address' | 'missing'

const LIST: Record<Exclude<NotFoundKind, 'project'>, { segment: string; label: string }> = {
  conversation: { segment: 'conversations', label: 'Conversations' },
  document: { segment: 'documents', label: 'Documents' },
  observation: { segment: 'observations', label: 'Observations' },
  dataset: { segment: 'datasets', label: 'Datasets' },
}

export function notFoundSentence(kind: NotFoundKind, reason: NotFoundReason): string {
  const article = kind === 'observation' ? 'an' : 'a'
  return reason === 'address'
    ? `This address does not name ${article} ${kind}.`
    : `This ${kind} could not be found. It may have been deleted.`
}

/** Where the way on goes: the project list for a project, else the record's own list. */
export function notFoundWayBack(kind: NotFoundKind, projectId: number | null): { to: string; label: string } {
  if (kind === 'project' || projectId === null) return { to: '/', label: 'Back to all projects' }
  const { segment, label } = LIST[kind]
  return { to: `/projects/${projectId}/${segment}`, label: `Back to ${label}` }
}
