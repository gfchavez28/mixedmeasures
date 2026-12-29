import { useId } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import type { SubtitlePreview } from '@/lib/api/conversations'
import { plural } from '@/lib/format'

/**
 * #1234 — what became of a subtitle file, on the import's Speakers step.
 *
 * - A file that names nobody: its lines were divided into turns, all by one speaker. Said,
 *   because the way on (a turn's own list of speakers) is after the import.
 * - A few lines that open with words and a colon: "Maria: …" is a name and "So basically: …" is
 *   speech, and only the researcher knows. Unticked is the safe answer (the words stay in the
 *   text), so nothing waits for one.
 *
 * Ticking one reads the file again: which words are names decides where its turns divide.
 */
export function SubtitleReadNotice({ report, turns, speaker, busy, onToggle }: {
  report: SubtitlePreview
  turns: number
  /** Who the unnamed lines are given to, as the file's speaker list has them. */
  speaker: string
  busy: boolean
  onToggle: (name: string, used: boolean) => void
}) {
  const id = useId()
  const unnamed = report.unnamed_lines === report.lines
  const asks = report.possible_names.length > 0
  if (!unnamed && !asks && report.warnings.length === 0) return null
  const became = `${report.lines.toLocaleString()} ${plural(report.lines, 'line', 'lines')} became `
    + `${turns.toLocaleString()} ${plural(turns, 'turn', 'turns')}`

  return (
    <div className="space-y-3 p-3 border rounded-lg text-sm">
      {report.warnings.map(w => (
        <p key={w} className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
          <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          {w}
        </p>
      ))}
      <p role="status">
        {unnamed
          ? `This file names no speakers. Its ${became}, all by ${speaker}. After the import, `
            + 'select the name on a turn to change its speaker.'
          : asks ? `This file’s ${became}.` : ''}
      </p>
      {asks && (
        <fieldset aria-describedby={`${id}-help`} className="space-y-2 min-w-0">
          <legend className="font-medium">Are any of these speakers’ names?</legend>
          <p id={`${id}-help`} className="text-mm-text-muted">
            Tick a name to make it a speaker. The lines after it are theirs until the next name.
            Words you leave unticked stay in the text.
          </p>
          <ul className="space-y-1.5 max-h-56 overflow-y-auto">
            {report.possible_names.map((p, i) => (
              <li key={p.name} className="flex items-start gap-2">
                <Checkbox
                  id={`${id}-${i}`}
                  className="mt-0.5"
                  checked={p.used}
                  aria-disabled={busy || undefined}
                  aria-describedby={`${id}-${i}-example`}
                  onCheckedChange={(checked) => { if (!busy) onToggle(p.name, checked === true) }}
                />
                <div className="min-w-0">
                  <Label htmlFor={`${id}-${i}`}>
                    {p.name} <span className="font-normal text-mm-text-muted">
                      ({p.lines.toLocaleString()} {plural(p.lines, 'line', 'lines')})
                    </span>
                  </Label>
                  <p id={`${id}-${i}-example`} className="text-mm-text-muted break-words">“{p.example}”</p>
                </div>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </div>
  )
}
