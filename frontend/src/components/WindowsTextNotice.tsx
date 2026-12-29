import { Info } from 'lucide-react'
import { plural } from '@/lib/format'

/**
 * #1233 — a file read as Windows text, what Excel on Windows writes for its plain "CSV".
 *
 * That reading is a guess that cannot fail loudly: a file from a Mac, or in another alphabet,
 * comes in with wrong letters and no error. The words are how the researcher sees which it is.
 * Not amber: nearly every such file is read right, and there is nothing to fix.
 *
 * ⚠️ The document and observation pages show the server's sentence
 * (`services/uploaded_text.py::windows_text_note`). `backend/tests/test_uploaded_text_1233.py`
 * reads the two constants below and holds them to it.
 */
const READ_AS = 'read as Windows text'
const CHECK_THESE = 'Check these words'

export function WindowsTextNotice({ files, resaveAs = 'CSV UTF-8' }: {
  files: { name: string; words: string[] | undefined }[]
  /** What the original is saved as again: Excel's name for it, or plain UTF-8 for subtitles. */
  resaveAs?: 'CSV UTF-8' | 'UTF-8 text'
}) {
  const read = files.flatMap(f => (f.words?.length ? [{ name: f.name, words: f.words }] : []))
  if (read.length === 0) return null
  const subject = files.length === 1 ? 'This file was'
    : read.length === 1 ? `“${read[0].name}” was`
      : `${read.length.toLocaleString()} of these files were`
  return (
    <div role="note" className="flex items-start gap-2 p-3 border rounded-lg text-sm bg-mm-surface">
      <Info className="w-4 h-4 shrink-0 mt-0.5 text-mm-text-muted" aria-hidden="true" />
      <div className="space-y-1 min-w-0 break-words">
        <p>
          {subject} {READ_AS}. {CHECK_THESE}:
          {read.length === 1 && <> <strong className="font-medium">{read[0].words.join(' · ')}</strong></>}
        </p>
        {read.length > 1 && (
          <ul className="space-y-0.5 max-h-40 overflow-y-auto">
            {read.map(({ name, words }, i) => (
              <li key={i}>
                {name}: <strong className="font-medium">{words.join(' · ')}</strong>
              </li>
            ))}
          </ul>
        )}
        <p>
          If any are wrong, save the {plural(read.length, 'original', 'originals')} as {resaveAs} and
          choose {plural(read.length, 'that file', 'those files')}.
        </p>
      </div>
    </div>
  )
}
