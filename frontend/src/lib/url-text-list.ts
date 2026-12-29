/**
 * A list of the researcher's own WORDS in the page's link (#2023): group names and answer
 * labels. `join(',')` is safe for a list of ids and breaks here, because a name can hold a
 * comma: "Lee, A" came back as "Lee" and " A", so excluding that group excluded nothing and
 * its box would not stay ticked.
 *
 * Each item escapes the comma and the percent sign it needs for that, and nothing else, so
 * a link made before this reads as it did. Ids keep `join(',')`.
 */

export function joinTextList(items: readonly string[]): string {
  return items.map(i => i.replace(/%/g, '%25').replace(/,/g, '%2C')).join(',')
}

export function splitTextList(raw: string): string[] {
  return raw.split(',').filter(Boolean).map(i => i.replace(/%2C/g, ',').replace(/%25/g, '%'))
}
