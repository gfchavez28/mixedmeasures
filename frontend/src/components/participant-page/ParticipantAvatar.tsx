import type { Participant } from '@/lib/api'
import { getInitialsBadgeColors, getSpeakerInitials } from '@/lib/conversation-import-utils'
import { getContrastColor } from '@/lib/utils'

/** Initials in the colour their turns have. Nothing for somebody who speaks nowhere. */
export function ParticipantAvatar({ participant, className = 'w-6 h-6 text-[10px]' }: {
  participant: Pick<Participant, 'identifier' | 'display_name' | 'linked_speakers'>
  className?: string
}) {
  const speaker = participant.linked_speakers[0]
  if (!speaker) return null
  return (
    <span
      className={`${className} rounded-full font-semibold flex items-center justify-center ring-1 shrink-0 ${
        speaker.color ? 'ring-black/10 dark:ring-white/20' : getInitialsBadgeColors(speaker.is_facilitator)
      }`}
      style={speaker.color ? { backgroundColor: speaker.color, color: getContrastColor(speaker.color) } : undefined}
      title={speaker.speaker_name}
      aria-hidden="true"
    >
      {getSpeakerInitials(participant.display_name || participant.identifier)}
    </span>
  )
}
