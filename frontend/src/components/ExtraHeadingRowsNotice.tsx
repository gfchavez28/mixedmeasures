import { useState } from 'react'
import { Info } from 'lucide-react'
import type { ExtraHeadingRows } from '@/lib/api'
import { countLabel } from '@/lib/format'

/**
 * #1235 — the heading rows a survey platform writes under the column names.
 *
 * They are left out of the records, and this says so and gives them back: SurveyMonkey's row is
 * recognised, not marked, so the researcher sees a few of its words and has the last say.
 * One component for the import and the append, so the words cannot drift apart.
 */
const PLATFORM = { qualtrics: 'Qualtrics', surveymonkey: 'SurveyMonkey' } as const

/** What became of the words, when they are in the column names. */
const NAMES = {
  qualtrics: 'The question wording is in the column names.',
  surveymonkey: 'The answer options are in the column names.',
} as const

/** Whole phrases, so a search for what the screen says finds this file. */
const KEEP = {
  import: { one: 'Import this row as a record', many: 'Import these rows as records' },
  append: { one: 'Append this row as a record', many: 'Append these rows as records' },
} as const

export function ExtraHeadingRowsNotice({ rows, act, busy, onKeep }: {
  rows: ExtraHeadingRows | null | undefined
  act: 'import' | 'append'
  /** The file is being read, so the box does nothing yet. */
  busy: boolean
  /** Read the file again with the rows as records, or without them. */
  onKeep: (keep: boolean) => Promise<void>
}) {
  // What was asked while the file is read again; the preview's answer otherwise, so a failed read undoes the tick.
  const [asked, setAsked] = useState<boolean | null>(null)
  if (!rows) return null

  const platform = PLATFORM[rows.source]
  const one = rows.count === 1
  const which = one ? 'Row 2 is' : `Rows 2 and ${rows.count + 1} are`
  const headings = one ? `a ${platform} heading` : `${platform} headings`

  return (
    <div role="note" className="flex items-start gap-2 p-3 border rounded-lg text-sm bg-mm-surface">
      <Info className="w-4 h-4 shrink-0 mt-0.5 text-mm-text-muted" aria-hidden="true" />
      <div className="space-y-1.5 min-w-0 break-words">
        <p>
          {rows.left_out ? (
            <>
              {which} {headings}, not {one ? 'an answer' : 'answers'}, so {one ? 'it is' : 'they are'} left out.
              {/* An append names nothing: its variables already have their names. */}
              {act === 'import' && rows.names_columns && <> {NAMES[rows.source]}</>}
            </>
          ) : (
            <>{which} {headings}, and will be {act}ed as {countLabel(rows.count, 'record', 'records')}.</>
          )}
        </p>
        {rows.sample.length > 0 && (
          <p className="text-mm-text-muted">Row 2: {rows.sample.join(' · ')} …</p>
        )}
        <label className="flex items-center gap-2 w-fit cursor-pointer">
          <input
            type="checkbox"
            checked={asked ?? !rows.left_out}
            // Never `disabled`: the box is focused when it is pressed, and disabling it would drop the focus (#965).
            aria-disabled={busy || undefined}
            onChange={async (e) => {
              if (busy) return
              setAsked(e.target.checked)
              await onKeep(e.target.checked)
              setAsked(null)
            }}
            className="rounded border-mm-border-medium text-primary"
          />
          {KEEP[act][one ? 'one' : 'many']}
        </label>
      </div>
    </div>
  )
}
