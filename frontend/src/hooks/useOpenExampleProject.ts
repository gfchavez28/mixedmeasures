import { useCallback, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { projectPortabilityApi } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { resetCoderRoster } from '@/hooks/useCoders'
import { revealColleaguesWork } from '@/hooks/useBlindMode'
import { landOnMainContentAfterNavigate } from '@/lib/dialog-focus-return'
import { fetchExampleProject, EXAMPLE_UNAVAILABLE_TEXT, EXAMPLE_REVEALED_TEXT } from '@/lib/example-project'
import { forgetCachedProjectPages } from '@/lib/project-cache'
import { importFailureSentence } from '@/lib/project-lifecycle-copy'
import { staleResultsNote } from '@/lib/stale-results'

/**
 * #1771 — open the worked example the app ships with. Two doors: the empty project list, and the
 * top bar's *Help* panel (#1868 a), which sent people to the website for the file the app holds.
 *
 * It comes in through the SAME import a picked file takes, as an independent project ('new' — the
 * file's coders are fictional people, so they are matched or created, never mapped onto you), and
 * so it takes that door's steps: forget the cached pages before the navigate (#1206), reset the
 * coder roster (#964). No preview dialog: the file is the app's own. The guard is a REF — busy is
 * `aria-disabled`, never `disabled` (#965).
 */
export function useOpenExampleProject(): {
  /** True once the example is open and the page is on its way there; false if it could not be. */
  openExample: () => Promise<boolean>
  openingExample: boolean
} {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { user } = useAuth()
  const [openingExample, setOpeningExample] = useState(false)
  const openingRef = useRef(false)

  const openExample = useCallback(async () => {
    if (openingRef.current) return false
    openingRef.current = true
    setOpeningExample(true)
    try {
      let file: File
      try {
        file = await fetchExampleProject()
      } catch {
        toast.error(EXAMPLE_UNAVAILABLE_TEXT, { duration: 10_000 })
        return false
      }
      try {
        const result = await projectPortabilityApi.importProject(file, { mode: 'new' })
        forgetCachedProjectPages(queryClient)
        queryClient.invalidateQueries({ queryKey: ['projects'] })
        void resetCoderRoster(queryClient)
        // Decided 2026-11-23b: the example's coding is two fictional coders', so the two
        // join the roster and blind mode would withhold all of it from the person who
        // opened it. Revealed for this project only — logged, as every reveal is.
        revealColleaguesWork(result.project_id, user?.id ?? null, 'example_project')
        const stale = staleResultsNote(result.metrics_marked_stale, result.tests_marked_stale)
        toast.success(`Opened "${result.project_name}"`, {
          description: [EXAMPLE_REVEALED_TEXT, stale].filter(Boolean).join(' '),
        })
        navigate(`/projects/${result.project_id}/overview`)
        // #1828 (a): the pressed button leaves with this page, so focus fell to <body> on the
        // Overview — land on its main content once it mounts, as a closing dialog's ladder does.
        landOnMainContentAfterNavigate()
        return true
      } catch (err) {
        // As the import's own catch: the server's reason, and an import the client stopped
        // waiting for may still have finished — so its coders may be on the install too
        // (Merge resets the roster on a non-answer for the same reason). Not revealed: no
        // project id came back, so that copy opens blind (#1771's review, stated).
        toast.error(importFailureSentence(err), { duration: 10_000 })
        forgetCachedProjectPages(queryClient)
        queryClient.invalidateQueries({ queryKey: ['projects'] })
        void resetCoderRoster(queryClient)
        return false
      }
    } finally {
      openingRef.current = false
      setOpeningExample(false)
    }
  }, [queryClient, navigate, user?.id])

  return { openExample, openingExample }
}
