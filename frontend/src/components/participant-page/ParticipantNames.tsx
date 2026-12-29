import type { Participant } from '@/lib/api'
import { UNNAMED_LABEL, isUnnamedLabel } from '@/lib/conversation-import-utils'
import { SELECTED_ROW } from '@/lib/selection'
import { ParticipantAvatar } from './ParticipantAvatar'

/**
 * Row 63 (D419) — the table as a column of names, while somebody's page is open beside it.
 * No tick boxes: an act on people nobody can see ticked is #1072's fault.
 */
export function ParticipantNames({ participants, openId, onOpen }: {
  participants: Participant[]
  openId: number
  /** `viaKeyboard`: the page takes focus; a click leaves it on the name (#1091). */
  onOpen: (id: number, viaKeyboard: boolean) => void
}) {
  return (
    <ul className="divide-y divide-mm-border-subtle">
      {participants.map(p => {
        const name = p.display_name || p.identifier
        const unnamed = isUnnamedLabel(name)
        const open = p.id === openId
        return (
          <li key={p.id}>
            <button
              type="button"
              data-participant-row=""
              data-participant-id={p.id}
              aria-current={open ? 'true' : undefined}
              // A click made by Enter or Space has no pointer behind it (`detail` is 0).
              onClick={e => { if (!open) onOpen(p.id, e.detail === 0) }}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
                open ? `font-medium ${SELECTED_ROW}` : 'text-mm-text hover:bg-mm-surface-hover'}`}
            >
              <ParticipantAvatar participant={p} />
              <span className="min-w-0">
                <span className={`block [overflow-wrap:anywhere] ${unnamed ? 'italic text-mm-text-faint' : ''}`}>
                  {unnamed ? UNNAMED_LABEL : name}
                </span>
                {p.role && (
                  <span className="block text-xs font-normal text-mm-text-muted [overflow-wrap:anywhere]">{p.role}</span>
                )}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
