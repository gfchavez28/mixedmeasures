/**
 * #1907 — a door INSIDE a dialog that closes it and navigates (*Create Project*, the
 * import preview's *Import* and *Merge…*). The dialog's own return ran against the
 * page being left: focus went back to *New Project*, which left with its page, and
 * the watch on a removed element (rule 2) then took the next page's first control
 * — the skip link. While `landOnMainContentAfterNavigate` is pending, a closing
 * dialog stands down and the landing puts focus on the next page's main content.
 *
 * Each case leaves no landing pending (`stop()` in `finally`), because the count is
 * module state and a pending one would make a LATER test's ladder stand down — the
 * leak #1828's first build was masked by.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  captureFocusTarget,
  landOnMainContentAfterNavigate,
  returnFocusAfterDialog,
  RESTORED_FOCUS_WATCH_MS,
} from './dialog-focus-return'

const flush = () => new Promise(r => setTimeout(r, 0))

/** The project list: its root holds the *New Project* button, and a dialog is open over it. */
function projectList() {
  const root = document.createElement('div')
  root.id = 'root'
  const page = document.createElement('div')
  const opener = document.createElement('button')
  opener.textContent = 'New Project'
  page.appendChild(opener)
  root.appendChild(page)
  document.body.appendChild(root)
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  const create = document.createElement('button')
  create.textContent = 'Create Project'
  dialog.appendChild(create)
  document.body.appendChild(dialog)
  create.focus()
  return { root, page, opener: captureFocusTarget(opener)!, openerEl: opener, dialog, create }
}

/** The next page: a skip link first, then the main content (ProjectLayout's order). */
function nextPage(root: HTMLElement) {
  const layout = document.createElement('div')
  const skip = document.createElement('a')
  skip.href = '#main-content'
  skip.textContent = 'Skip to main content'
  const main = document.createElement('main')
  main.id = 'main-content'
  main.tabIndex = -1
  layout.append(skip, main)
  root.appendChild(layout)
  return { skip, main }
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('#1907 — a closing dialog stands down while the next page’s landing is pending', () => {
  it('the dialog closes, the ladder stands down, and focus lands on the next page’s main', async () => {
    const { root, page, opener, openerEl, dialog } = projectList()
    const stop = landOnMainContentAfterNavigate()
    try {
      dialog.remove()                                     // the dialog closes…
      expect(returnFocusAfterDialog([opener])).toBeNull()  // …and does not return focus
      expect(document.activeElement).not.toBe(openerEl)
      page.remove()                                        // the navigation commits
      const { main } = nextPage(root)
      await flush()
      expect(document.activeElement).toBe(main)
    } finally {
      stop()
    }
  })

  it('without a pending landing the ladder returns focus to the opener (the positive control)', () => {
    const { opener, openerEl, dialog } = projectList()
    dialog.remove()
    expect(returnFocusAfterDialog([opener])).toBe(openerEl)
    expect(document.activeElement).toBe(openerEl)
  })

  it('once the landing has landed, a later dialog runs its ladder again', async () => {
    const { root, page } = projectList()
    const stop = landOnMainContentAfterNavigate()
    try {
      page.remove()
      document.querySelector('[role="dialog"]')!.remove()
      nextPage(root)
      await flush()
    } finally {
      stop()
    }
    // A dialog on the new page: opened from a button there, closed with focus lost.
    const button = document.createElement('button')
    root.appendChild(button)
    const target = captureFocusTarget(button)!
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(returnFocusAfterDialog([target])).toBe(button)
    stop()                                                 // a second stop changes nothing
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(returnFocusAfterDialog([target])).toBe(button)
  })

  it('a landing that never finds a main content stops standing down after the watch', () => {
    vi.useFakeTimers()
    const { opener, openerEl, dialog } = projectList()
    landOnMainContentAfterNavigate()
    dialog.remove()
    expect(returnFocusAfterDialog([opener])).toBeNull()
    vi.advanceTimersByTime(RESTORED_FOCUS_WATCH_MS)
    expect(returnFocusAfterDialog([opener])).toBe(openerEl)
  })
})
