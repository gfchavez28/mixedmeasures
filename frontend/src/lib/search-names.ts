/**
 * Row 64 — what a found person or variable is called on its result line, and what goes under it.
 *
 * The server matches several names of one thing (`backend/app/services/name_search.py`) and the line
 * shows it by one, so the name that matched may be another: it goes underneath. A line on which
 * nothing is marked reads as a wrong result.
 */
import type { ParticipantSearchResult, VariableSearchResult } from '@/lib/api'
import { UNNAMED_LABEL, isUnnamedLabel } from '@/lib/conversation-import-utils'
import { columnDisplayLabel } from '@/lib/dataset-column-label'
import { highlightParts } from '@/lib/search-text'

export interface FoundName {
  title: string
  /** Under the title, in order; each is marked where it holds the term. */
  details: string[]
}

/** The name the Participants page uses, then their ID where it is another word, then their role. */
export function foundPerson(person: ParticipantSearchResult): FoundName {
  const name = person.display_name || person.identifier
  return {
    title: isUnnamedLabel(name) ? UNNAMED_LABEL : name,
    details: [person.identifier !== name ? person.identifier : null, person.role]
      .filter((detail): detail is string => !!detail),
  }
}

/**
 * The name every variable list uses (`columnDisplayLabel`), its question where that is something
 * else, and its code only when the code is what matched: most codes are the importer's own numbering.
 */
export function foundVariable(variable: VariableSearchResult, term: string): FoundName {
  const title = columnDisplayLabel(variable)
  const question = variable.column_text.trim()
  const code = variable.column_code?.trim() ?? ''
  const details = question && question !== title ? [question] : []
  const marked = (text: string) => highlightParts(text, term).some(part => part.match)
  if (code && code !== title && ![title, ...details].some(marked) && marked(code)) details.push(code)
  return { title, details }
}
