import OutOfDateLine from '@/components/analysis/OutOfDateLine'
import { useRefreshParticipantTable } from '@/hooks/useRefreshParticipantTable'

/** #2036 — the line's words, one place for every result that says them. "Coding" covers ratings
 *  and "fully coded" marks; "links", who a record or a speaker is (`code-variables.md` §6). */
export const PARTICIPANT_TABLE_OUT_OF_DATE_SENTENCE =
  'Out of date: this uses the participant table, and coding or links have changed since it was last refreshed.'
export const REFRESH_PARTICIPANT_TABLE = 'Refresh the participant table'

interface ParticipantTableOutOfDateNoticeProps {
  pid: number
  /** The result's own `participant_table_out_of_date`, as the server sent it. */
  outOfDate: boolean | undefined
  /** For a result no query holds (the Quantitative page's charts): asked again after the refresh. */
  onRefreshed?: () => void
}

/**
 * #2036 — a result worked out from the participant table while it is marked out of date.
 *
 * The table's codes, *Fully coded* and rating scores are written only by its refresh (about a
 * minute on a very large project), so a comparison, correlation, chart or cross-tab reads them as
 * the last refresh left them. One more passage coded changed nothing on this page and said nothing;
 * only the Data view said the table was out of date. The server now says it of what each result
 * READ (`participant_table_freshness.py`), and this offers the Data view's own refresh.
 *
 * Absent when the result does not say so — absence is no claim (`managed_stale` is a positive
 * signal only), and the caller renders it only beside a result the server has answered.
 */
export default function ParticipantTableOutOfDateNotice(props: ParticipantTableOutOfDateNoticeProps) {
  if (!props.outOfDate) return null
  return <NoticeBody {...props} />
}

function NoticeBody({ pid, onRefreshed }: ParticipantTableOutOfDateNoticeProps) {
  const refresh = useRefreshParticipantTable(pid, onRefreshed)
  return (
    <OutOfDateLine
      sentence={PARTICIPANT_TABLE_OUT_OF_DATE_SENTENCE}
      action={REFRESH_PARTICIPANT_TABLE}
      busyAction="Refreshing…"
      busy={refresh.isPending}
      onAction={() => refresh.mutate()}
    />
  )
}
