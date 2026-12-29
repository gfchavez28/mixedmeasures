import { findCodeByName } from './code-name'

/**
 * The code a name typed in a search-or-add box means, or `undefined` when it is a new one.
 *
 * `listed` is what the box is showing for `typed`, in the order shown. The code of exactly
 * that name wins wherever it sits (*Trust* under *Distrust*); otherwise the first one.
 *
 * #2061: Enter made a new code while a match was listed, in all three places that apply a code
 * from a box (`CodePanel`, `TextCodePanel`, `InlineCodeActions`), so a search finished with
 * Enter left a stray code behind. Each now asks this, and creating beside a match is a button.
 */
export function typedCodeMatch<T extends { name: string }>(
  listed: readonly T[],
  typed: string,
): T | undefined {
  if (!typed.trim()) return undefined
  return findCodeByName(listed, typed) ?? listed[0]
}
