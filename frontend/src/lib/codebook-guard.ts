import { createContext, useContext } from 'react'

/**
 * The frozen-codebook warning, for every door that changes which codes there are.
 *
 * `ProjectLayout` mounts ONE warning (`components/codebook/CodebookGuardProvider.tsx`) and a
 * door asks this hook. It was wired by hand on the Codebook page and in the side panel, and
 * the four coding pages, where most codes are made, added a code to a frozen codebook without
 * a word. `codebook-guard-doors.test.ts` finds the doors by what they call.
 *
 * ⚠️ A door calls it where the typed name is HELD, before clearing it: *Cancel* on the warning
 * must leave the name in the box.
 */
export type CodebookChange = 'add' | 'rename' | 'remove'

/** Runs `proceed` now, or after *Proceed anyway* when the codebook is frozen. */
export type CodebookGuard = (change: CodebookChange, proceed: () => void) => void

/** Outside a project layout nothing is known to be frozen, so nothing is asked. */
export const CodebookGuardContext = createContext<CodebookGuard>((_change, proceed) => proceed())

/** Apart from the guard, so opening the warning does not re-render every row that holds one. */
export const CodebookWarningContext = createContext(false)

export const useCodebookGuard = (): CodebookGuard => useContext(CodebookGuardContext)

/** Whether the warning is on screen — for a floating box that closes on a press outside it. */
export const useCodebookWarningOpen = (): boolean => useContext(CodebookWarningContext)
