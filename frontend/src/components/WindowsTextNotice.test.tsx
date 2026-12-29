/** #1233 — the words to check in a file read as Windows text, once for all the files on the page. */
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { WindowsTextNotice } from './WindowsTextNotice'

afterEach(cleanup)

const said = () => screen.getByRole('note').textContent!.replace(/\s+/g, ' ')

describe('WindowsTextNotice', () => {
  it('says nothing for a file that was not a guess', () => {
    render(<WindowsTextNotice files={[{ name: 'a.csv', words: [] }, { name: 'b.csv', words: undefined }]} />)
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('one file: its words, and the way out', () => {
    render(<WindowsTextNotice files={[{ name: 'a.csv', words: ['café', 'José'] }]} />)
    expect(said()).toBe(
      'This file was read as Windows text. Check these words: café · José'
      + 'If any are wrong, save the original as CSV UTF-8 and choose that file.')
  })

  it('one of several is NAMED — "this file" would not say which', () => {
    render(<WindowsTextNotice files={[{ name: 'a.csv', words: [] }, { name: 'b.csv', words: ['café'] }]} />)
    expect(said()).toMatch(/^“b\.csv” was read as Windows text\. Check these words: café/)
  })

  it('several: the sentence once, each file with its own words', () => {
    render(<WindowsTextNotice files={[
      { name: 'a.csv', words: ['café'] }, { name: 'plain.csv', words: [] }, { name: 'b.csv', words: ['Zoë'] },
    ]} />)
    expect(said().match(/Windows text/g)).toHaveLength(1)
    expect(said()).toMatch(/^2 of these files were read as Windows text/)
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual(['a.csv: café', 'b.csv: Zoë'])
    expect(said()).toContain('save the originals as CSV UTF-8 and choose those files.')
  })

  it('a subtitle file is saved again as text, not as a CSV', () => {
    render(<WindowsTextNotice files={[{ name: 'a.srt', words: ['café'] }]} resaveAs="UTF-8 text" />)
    expect(said()).toContain('save the original as UTF-8 text and')
  })
})
