import { describe, expect, it } from 'vitest'
import { joinTextList, splitTextList } from './url-text-list'

/** #2023 — a list of the researcher's own words in the page's link. */
describe('a list of names in the link', () => {
  const back = (list: string[]) => {
    const url = new URLSearchParams()
    url.set('x', joinTextList(list))
    return splitTextList(new URLSearchParams(url.toString()).get('x') ?? '')
  }

  it.each([
    [['Lee, A', 'Moss']], [['1,000 to 4,999', '5,000 or more']], [['a,b,c']], [[',']],
    [['50% or less', '100%']], [['%2C', '%25', '%252C', '100%, all']], [['Moss & Co', 'a=b', 'é ü 日本']], [[]],
  ])('%j comes back as it went', list => {
    expect(back(list)).toEqual(list)
  })

  it('reads a link made before names were escaped', () => {
    expect(splitTextList('Moss,Okoro')).toEqual(['Moss', 'Okoro'])
    expect(splitTextList('50% or less,Over 50%')).toEqual(['50% or less', 'Over 50%'])
    expect(splitTextList('')).toEqual([])
  })

  it('writes an ordinary name as it always was, so an old link and a new one are the same', () => {
    expect(joinTextList(['Moss', 'Okoro & Lee'])).toBe('Moss,Okoro & Lee')
  })
})
