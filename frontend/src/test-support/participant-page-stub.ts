/**
 * Row 63 — stands in for `@/components/participant-page` in a test of the Participants page's
 * OWN rules (the list, focus, links, the two confirms): its codes, quotes and memos each make
 * requests that have nothing to do with those, and have their own tests.
 *
 *   vi.mock('@/components/participant-page', async () => await import('@/test-support/participant-page-stub'))
 */
export const PersonCodes = () => null
export const PersonQuotes = () => null
export const PersonMemos = () => null
export const useParticipantCodeCounts = () => ({ data: undefined })
