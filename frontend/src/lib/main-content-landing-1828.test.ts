/**
 * #1828 (a) — `landOnMainContentAfterNavigate`, the landing for a door that navigates from the
 * button it was pressed on. The first build checked for `<body>` alone, and at the call focus is
 * still ON that button (the old page is mounted until the navigation's transition commits), so
 * it stopped at once; its page test passed only on a watcher an earlier test left behind (the
 * fresh review's probe, 2026-11-27i). Each case here starts from focus on the pressed button.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { landOnMainContentAfterNavigate } from './dialog-focus-return'

const flush = () => new Promise(r => setTimeout(r, 0))

function page() {
  const old = document.createElement('div')
  const button = document.createElement('button')
  button.textContent = 'Open the example project'
  old.appendChild(button)
  document.body.appendChild(old)
  button.focus()
  return { old, button }
}

function mountMain() {
  const main = document.createElement('main')
  main.id = 'main-content'
  main.tabIndex = -1
  document.body.appendChild(main)
  return main
}

afterEach(() => { document.body.innerHTML = '' })

describe('#1828 (a) — landing on the next page’s main content', () => {
  it('focus still on the pressed button counts as lost: it lands once the old page goes and main mounts', async () => {
    const { old, button } = page()
    expect(document.activeElement).toBe(button)
    const stop = landOnMainContentAfterNavigate()
    old.remove()                      // the navigation commits: the old page leaves…
    const main = mountMain()          // …and the new page's main content arrives
    await flush()
    expect(document.activeElement).toBe(main)
    stop()
  })

  it('never steals: focus moved somewhere else meanwhile stays there', async () => {
    const { old } = page()
    const stop = landOnMainContentAfterNavigate()
    const other = document.createElement('input')
    document.body.appendChild(other)
    other.focus()
    await flush()
    old.remove()
    mountMain()
    await flush()
    expect(document.activeElement).toBe(other)
    stop()
  })

  it('positive control for the never-steal arm: focus lost to <body> before main mounts still lands', async () => {
    const { old, button } = page()
    const stop = landOnMainContentAfterNavigate()
    button.blur()
    old.remove()
    const main = mountMain()
    await flush()
    expect(document.activeElement).toBe(main)
    stop()
  })
})
