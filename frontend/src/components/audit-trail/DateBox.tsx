import { useState } from 'react'

/**
 * A date the address holds. 🔴 It keeps its own text (#2229, `url-state.md` §2): typed by keyboard, each digit
 * of a year is a finished date to the browser (0002, 0020, 0202, 2026), and a box redrawn from the address at
 * the first one starts the year again. The address follows once the year can be meant, on Enter, and on leaving
 * the box; and it is read INTO the box only when something else wrote it (*Clear filters*, a link, Back).
 */
export default function DateBox({ value, onDate }: { value: string; onDate: (date: string) => void }) {
  // `sent`: what the box wrote and the address has not shown yet.
  const [box, setBox] = useState({ text: value, shown: value, sent: [] as string[] })
  if (value !== box.shown) {
    const own = box.sent.indexOf(value)
    setBox(own === -1 ? { text: value, shown: value, sent: [] } : { ...box, shown: value, sent: box.sent.slice(own + 1) })
  }
  const write = (text: string) => {
    const same = text === (box.sent[box.sent.length - 1] ?? box.shown)
    setBox({ ...box, text, sent: same ? box.sent : [...box.sent, text] })
    if (!same) onDate(text)
  }
  return (
    <input
      type="date"
      max="9999-12-31"   // or the browser takes six digits for a year, and "2026" is not yet one
      value={box.text}
      onChange={e => {
        const text = e.target.value
        // Empty while a part of it is missing, which is not a date taken out.
        const unfinished = text === '' ? e.target.validity.badInput : text < '1900'
        if (unfinished) setBox({ ...box, text })
        else write(text)
      }}
      onBlur={() => write(box.text)}
      onKeyDown={e => { if (e.key === 'Enter') write(box.text) }}
      className="bg-transparent text-mm-text outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs dark:[color-scheme:dark]"
    />
  )
}
