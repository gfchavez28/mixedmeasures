/**
 * A search match as the researcher SEES it, spacing aside (#1920).
 *
 * The server's searches over survey answers (`backend/app/services/text_search.py`)
 * compare a term with an answer after folding every run of spacing to one space,
 * because the screen draws a line break, a tab, a run of spaces or a non-breaking
 * space as one space and a phrase copied from it carries one plain space. A snippet
 * that then looks for the match in the RAW answer cannot find it, and shows the
 * answer's opening words with nothing marked. So the snippet and the highlight fold
 * the same way, over the same set: Python's `str.isspace`, which is Unicode's
 * `White_Space` property plus U+001C–U+001F (`search-text.test.ts` pins the list;
 * the backend's test holds the same written ranges).
 *
 * Folding what is displayed changes nothing the reader can see: the result lines
 * render in normal white-space, where each of those runs already shows as one space.
 *
 * Quote marks (#1941): the server also reads the typographic marks a word processor or
 * a phone writes (’ “ ” and their look-alikes, `QUOTE_MARKS`) as the keyboard's ' and ",
 * so a typed `didn't` finds `didn’t`. Those ARE visible, and the line shows the
 * respondent's words, so the snippet and the highlight FIND the match through the fold
 * but DRAW the answer's own marks. Each mark is one UTF-16 unit, so an index found in
 * the folded text is the same index in the shown text.
 */

/**
 * The marks a search reads as the keyboard's ' or " — the server's
 * `text_search.QUOTE_MARKS`; `search-text.test.ts` and the backend's test hold one
 * written list of thirteen. Code points, because the marks look alike on the page.
 */
export const QUOTE_MARKS: Readonly<Record<"'" | '"', string>> = {
  // grave accent, acute accent, modifier letter apostrophe, the four single
  // quotation marks (left, right, low, reversed), prime
  "'": String.fromCodePoint(0x0060, 0x00b4, 0x02bc, 0x2018, 0x2019, 0x201a, 0x201b, 0x2032),
  // the four double quotation marks (left, right, low, reversed), double prime
  '"': String.fromCodePoint(0x201c, 0x201d, 0x201e, 0x201f, 0x2033),
}

const QUOTE_FOLD = new Map<string, string>(
  (Object.entries(QUOTE_MARKS) as Array<[string, string]>).flatMap(([keyboard, marks]) =>
    Array.from(marks, mark => [mark, keyboard] as [string, string])),
)

/** `text` with every mark in `QUOTE_MARKS` as the keyboard's; the same length. */
export function foldQuotes(text: string): string {
  let out = ''
  for (const ch of text) out += QUOTE_FOLD.get(ch) ?? ch
  return out
}

const WHITE_SPACE_RUN = /\p{White_Space}+/gu

/**
 * U+001C–U+001F (the information separators) as spaces: Python counts them as
 * spacing and `\p{White_Space}` does not. A code-point map rather than a character
 * class, because a control character in a pattern trips `no-control-regex` — the
 * rule is right in general, and here the control characters are the point
 * (`lib/filename.ts`'s reasoning), so the intent needs no directive to quiet it.
 */
function separatorsAsSpaces(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    out += code >= 0x1c && code <= 0x1f ? ' ' : ch
  }
  return out
}

/** `text` with every run of spacing as one space, none at either end. */
export function foldSpacing(text: string): string {
  // Not `.trim()`: it also strips U+FEFF, which the server does not count as spacing.
  return separatorsAsSpaces(text).replace(WHITE_SPACE_RUN, ' ').replace(/^ /, '').replace(/ $/, '')
}

/**
 * Up to `before` characters ahead of the first match and `after` past it, cut at a
 * word, with `...` where the answer goes on — of the spacing-folded text, its own
 * quote marks kept. No match: the answer's opening (the server may match where the
 * client cannot, e.g. a case the browser folds differently).
 */
export function searchSnippet(text: string, term: string, before = 35, after = 70): string {
  const shown = foldSpacing(text)
  const needle = foldQuotes(foldSpacing(term))
  const matchIndex = needle ? foldQuotes(shown).toLowerCase().indexOf(needle.toLowerCase()) : -1

  if (matchIndex === -1) {
    const maxLen = before + after
    if (shown.length <= maxLen) return shown
    return shown.slice(0, maxLen) + '...'
  }

  let start = Math.max(0, matchIndex - before)
  let end = Math.min(shown.length, matchIndex + needle.length + after)

  if (start > 0) {
    const spaceIndex = shown.indexOf(' ', start)
    if (spaceIndex !== -1 && spaceIndex < matchIndex) start = spaceIndex + 1
  }
  if (end < shown.length) {
    const spaceIndex = shown.lastIndexOf(' ', end)
    if (spaceIndex > matchIndex + needle.length) end = spaceIndex
  }

  let snippet = shown.slice(start, end)
  if (start > 0) snippet = '...' + snippet
  if (end < shown.length) snippet = snippet + '...'
  return snippet
}

/** One piece of a highlighted line: `match` pieces are drawn marked. */
export interface HighlightPart {
  text: string
  match: boolean
}

/** A keyboard mark in a pattern: itself or any mark that folds to it. */
const MARK_CLASS: Readonly<Record<string, string>> = {
  "'": `['${QUOTE_MARKS["'"]}]`,
  '"': `["${QUOTE_MARKS['"']}]`,
}

/**
 * `text` (spacing folded, its own quote marks kept) cut into the pieces that match
 * `term` (folded, case-insensitive, a quote mark matching any of its look-alikes) and
 * the pieces between. A term under two characters marks nothing — the search runs
 * from two.
 */
export function highlightParts(text: string, term: string): HighlightPart[] {
  const shown = foldSpacing(text)
  const needle = foldQuotes(foldSpacing(term))
  if (needle.length < 2) return [{ text: shown, match: false }]
  const pattern = Array.from(needle, ch =>
    MARK_CLASS[ch] ?? ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')
  // One capturing group, so `split` alternates: a piece between, then a match.
  return shown
    .split(new RegExp(`(${pattern})`, 'gi'))
    .map((part, i) => ({ text: part, match: i % 2 === 1 }))
    .filter(part => part.text !== '')
}
