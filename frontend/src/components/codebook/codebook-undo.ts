import type { UndoEntry } from './CodebookPeekPanel'

/** The map without one code, or null when nothing is left in it. */
function dropped<V>(map: Map<number, V>, codeId: number): Map<number, V> | null {
  const rest = new Map([...map].filter(([id]) => id !== codeId))
  return rest.size > 0 ? rest : null
}

/**
 * What undoing `entry` still means once a code is deleted (#2061): the same act without it, or
 * null when it was about that code alone. Left in, the undo asked for a code that is gone, and
 * said *Failed to undo* after putting the others back.
 */
export function withoutCode(entry: UndoEntry, codeId: number): UndoEntry | null {
  switch (entry.type) {
    case 'move-code':
      return entry.entityId === codeId ? null : entry
    case 'bulk-move': {
      const prevCategories = dropped(entry.prevCategories, codeId)
      return prevCategories && { ...entry, prevCategories }
    }
    case 'merge': {
      const sourceCodeIds = entry.sourceCodeIds.filter(id => id !== codeId)
      return sourceCodeIds.length > 0 ? { ...entry, sourceCodeIds } : null
    }
    case 'group-into':
      return entry.originalCodeCategories
        ? { ...entry, originalCodeCategories: dropped(entry.originalCodeCategories, codeId) ?? undefined }
        : entry
    default:
      return entry
  }
}
