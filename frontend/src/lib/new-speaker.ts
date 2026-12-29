import type { CreatedSpeaker } from '@/lib/api/speakers'

/**
 * What *New speaker…* did, said once it is done (#2053): the name typed decides WHO the
 * speaker is, and a mistyped ID makes a new participant where the researcher meant an old one.
 */
export function newSpeakerMessage(speaker: CreatedSpeaker): string {
  if (speaker.participant_id === null) return `Added ${speaker.name} as a facilitator.`
  return speaker.participant_created
    ? `Added ${speaker.name} as a new participant.`
    : `Added ${speaker.name}, linked to the participant with that ID.`
}
