import { useEffect } from 'react'

/**
 * #1770 — set the window's title (the browser tab, and the desktop window, which
 * takes `document.title`). Build the string with `lib/page-title.ts::documentTitle`.
 * Each top-level surface calls it — `ProjectLayout` for every project page, the
 * project list and Settings for theirs — so the last one mounted names the window.
 */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = title
  }, [title])
}
