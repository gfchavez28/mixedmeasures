import { TriangleAlert } from 'lucide-react'
import type { RatingQueueEntry } from '@/lib/api/coding'
import { secondLookSentences } from '@/lib/rating-words'

/**
 * Why an entry needs a second look (D432). The words are in the text colour and the icon carries the amber:
 * `mm-orange-text` is 4.08:1 on the entry being rated, under AA. Spans, because a closed entry is a button.
 */
export default function SecondLookNote({ entry }: { entry: RatingQueueEntry }) {
  return secondLookSentences(entry).map(sentence => (
    <span key={sentence} className="mt-0.5 flex items-start gap-1 text-xs font-medium text-mm-text">
      <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0 text-mm-orange-text" aria-hidden="true" />
      {sentence}
    </span>
  ))
}
