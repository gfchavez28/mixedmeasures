export type CodeEdit = 'rename' | 'delete'

/**
 * Which codes a *Rename* and a *Delete* are offered for, on every surface (#1774, #2061).
 *
 * The two universal codes are the app's own (they mark artifacts), so neither is offered: the
 * server refuses the delete, and their names are the ones the guide and every export use.
 */
export function offersRename(code: { is_universal: boolean }): boolean {
  return !code.is_universal
}

/**
 * `uses` is the count the surface shows for the code. Above 0 the code can only be switched
 * off; at 0 it may still be named by a memo, a set or a chart, which the server says.
 */
export function offersDelete(code: { is_universal: boolean }, uses: number): boolean {
  return !code.is_universal && uses === 0
}
