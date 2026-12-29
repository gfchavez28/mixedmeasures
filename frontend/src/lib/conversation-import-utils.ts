import type { OverlongRecords } from '@/lib/api'
import type { SubtitlePreview } from '@/lib/api/conversations'

export interface PreviewData {
  headers: string[]
  sample_rows: Record<string, string>[]
  total_rows: number
  unique_speakers: string[]
  detected_columns: Record<string, string>
  unique_values_by_column: Record<string, string[]>
  // #1127: rows with more values than headings — an unquoted comma in the text cuts
  // the turn there. Always sent by this build; optional for a stale server.
  overlong_records?: OverlongRecords
  // #1233: words to check, when the file was read as Windows text. Empty otherwise.
  words_to_check?: string[]
  // #1234: what a VTT/SRT file held; null for a CSV.
  subtitle?: SubtitlePreview | null
}

/** #1234 — the words this preview read as speakers' names on the researcher's say. The import
 *  sends the same ones, or it divides the file into other turns than the page showed. */
export function subtitleNames(preview: PreviewData | null | undefined): string[] {
  return (preview?.subtitle?.possible_names ?? []).filter(p => p.used).map(p => p.name)
}

/**
 * #1127 — a file the reader REFUSED, as a per-file warning on the Columns step. It
 * blocks Continue exactly as a missing column does, and the compatibility list names
 * the file and offers Remove; before, it was `Error: …`, did not block, and the file
 * went to the import anyway.
 */
export const UNREADABLE_FILE_PREFIX = 'Could not be read.'

/** A per-file warning that stops the wizard: a refused file, or a missing column. */
export function isBlockingFileWarning(warning: string | null | undefined): boolean {
  return !!warning && (warning.startsWith('Missing required') || warning.startsWith(UNREADABLE_FILE_PREFIX))
}

/**
 * A refusal, naming its file when several are on the page (#1127) — "Line 4 …" alone
 * does not say WHICH of five transcripts to open.
 */
export function namingTheFile(fileName: string, message: string, manyFiles: boolean): string {
  return manyFiles ? `“${fileName}”: ${message}` : message
}

/**
 * #1259 — the Columns step's refusal, from the per-file warnings of the files
 * still listed (index 0 is the file the mapping was read from, never checked here).
 *
 * The check and a Remove compose it through this one function, so removing the
 * refused file removes its sentence: the refusal was set once by the check and
 * nothing cleared it, so after the researcher did exactly what it asked it still
 * said "Remove that file below" — and the next step opened with it at the top.
 * Empty when nothing listed blocks.
 */
export function fileCheckRefusal(
  fileNames: readonly string[],
  warnings: readonly (string | null | undefined)[],
): string {
  const unreadable: string[] = []
  let missingColumns = false
  warnings.forEach((warning, i) => {
    if (i === 0 || !warning) return
    if (warning.startsWith(UNREADABLE_FILE_PREFIX)) {
      unreadable.push(namingTheFile(fileNames[i], warning.slice(UNREADABLE_FILE_PREFIX.length + 1), true))
    } else if (warning.startsWith('Missing required')) {
      missingColumns = true
    }
  })
  const one = unreadable.length === 1
  return [
    ...unreadable,
    missingColumns
      ? 'Some files are incompatible with the selected column mapping. Remove them or adjust your mapping.'
      : null,
    unreadable.length > 0 && !missingColumns
      ? `Remove ${one ? 'that file' : 'those files'} below, or correct ${one ? 'it' : 'them'} and add ${one ? 'it' : 'them'} again.`
      : null,
  ].filter(Boolean).join(' ')
}

export interface SpeakerMapping {
  original_label: string
  normalized_name: string
  is_facilitator: boolean
  color_index: number
  color?: string | null
}

// Threshold for warning about too many unique speaker values
export const SPEAKER_COUNT_WARNING_THRESHOLD = 25

// Colors for column mapping highlights
export const COLUMN_COLORS: Record<string, { bg: string; bgLight: string; text: string; label: string }> = {
  speaker: { bg: 'bg-orange-100 dark:bg-orange-900/40', bgLight: 'bg-orange-50 dark:bg-orange-900/20', text: 'text-orange-800 dark:text-orange-300', label: 'Speaker' },
  text: { bg: 'bg-emerald-100 dark:bg-emerald-900/40', bgLight: 'bg-emerald-50 dark:bg-emerald-900/20', text: 'text-emerald-800 dark:text-emerald-300', label: 'Text' },
  start_time: { bg: 'bg-sky-100 dark:bg-sky-900/40', bgLight: 'bg-sky-50 dark:bg-sky-900/20', text: 'text-sky-800 dark:text-sky-300', label: 'Start Time' },
  end_time: { bg: 'bg-violet-100 dark:bg-violet-900/40', bgLight: 'bg-violet-50 dark:bg-violet-900/20', text: 'text-violet-800 dark:text-violet-300', label: 'End Time' },
}

// Speaker color palettes for visual distinction (subtle tint — Issue 208)
export const PARTICIPANT_COLORS = [
  'bg-orange-50/50 border-orange-200 dark:bg-orange-950/20 dark:border-orange-800',
  'bg-orange-50/60 border-orange-200 dark:bg-orange-950/25 dark:border-orange-800',
  'bg-amber-50/50 border-amber-200 dark:bg-amber-950/20 dark:border-amber-800',
  'bg-amber-50/60 border-amber-200 dark:bg-amber-950/25 dark:border-amber-800',
  'bg-rose-50/50 border-rose-200 dark:bg-rose-950/20 dark:border-rose-800',
  'bg-rose-50/60 border-rose-200 dark:bg-rose-950/25 dark:border-rose-800',
  'bg-red-50/50 border-red-200 dark:bg-red-950/20 dark:border-red-800',
  'bg-orange-50/60 border-orange-200 dark:bg-orange-950/25 dark:border-orange-800',
  'bg-amber-50/60 border-amber-200 dark:bg-amber-950/25 dark:border-amber-800',
  'bg-rose-50/60 border-rose-200 dark:bg-rose-950/25 dark:border-rose-800',
]

export const FACILITATOR_COLORS = [
  'bg-purple-50/50 border-purple-200 dark:bg-purple-950/20 dark:border-purple-800',
  'bg-purple-50/60 border-purple-200 dark:bg-purple-950/25 dark:border-purple-800',
  'bg-violet-50/50 border-violet-200 dark:bg-violet-950/20 dark:border-violet-800',
  'bg-violet-50/60 border-violet-200 dark:bg-violet-950/25 dark:border-violet-800',
  'bg-fuchsia-50/50 border-fuchsia-200 dark:bg-fuchsia-950/20 dark:border-fuchsia-800',
]

// Get speaker color class based on color_index and is_facilitator status
export function getSpeakerColorClass(colorIndex: number, isFacilitator: boolean): string {
  const palette = isFacilitator ? FACILITATOR_COLORS : PARTICIPANT_COLORS
  return palette[colorIndex % palette.length]
}

/** Placeholder shown for a participant/speaker that has no real name. */
export const UNNAMED_LABEL = '(Unnamed)'

/**
 * A name that is empty, whitespace-only, or made entirely of punctuation
 * (e.g. an unnamed focus-group speaker imported as "...") is treated as
 * "no name". Used to swap dots/blanks for a clear placeholder + neutral
 * avatar glyph instead of rendering literal "..." / "..".  (#396)
 */
export function isUnnamedLabel(name: string | null | undefined): boolean {
  if (!name) return true
  return !/[\p{L}\p{N}]/u.test(name)
}

// Generate initials from speaker name (e.g., "John Doe" → "JD", "Alice" → "AL").
// Unnamed names (empty / whitespace / punctuation-only) yield a neutral "–".
export function getSpeakerInitials(name: string | null | undefined): string {
  if (isUnnamedLabel(name)) return '–'

  const words = name!.trim().split(/\s+/).filter(w => w.length > 0)
  if (words.length === 0) return '–'

  if (words.length >= 2) {
    return (words[0][0] + words[words.length - 1][0]).toUpperCase()
  } else if (words[0].length >= 2) {
    return words[0].slice(0, 2).toUpperCase()
  } else {
    return words[0].toUpperCase().padEnd(2, '?')
  }
}

// Get initials badge colors based on speaker role
export function getInitialsBadgeColors(isFacilitator: boolean): string {
  return isFacilitator
    ? 'bg-purple-200 text-purple-800 ring-purple-300 dark:bg-purple-800 dark:text-purple-200 dark:ring-purple-700'
    : 'bg-orange-200 text-orange-800 ring-orange-300 dark:bg-orange-800 dark:text-orange-200 dark:ring-orange-700'
}

// A participant is "orphaned" when no live source references it — every
// conversation, dataset record and document it was linked to has gone.
// Participants are project-scoped and intentionally survive source deletion
// (shared cross-source identity), so these accumulate until manually removed.
// Structurally typed so this stays import-cycle-free.
//
// 🔴 #1110 — a DOCUMENT can say who it is about (row 46, `Document.participant_id`),
// and this predicate counted only speakers and dataset rows. So the subject of a
// workplan was listed under "No linked sources" — the filter a researcher uses to
// pick people to delete — and deleting them silently cleared the document's
// subject. The THREE links are the three FKs to `participants.id`; a fourth fails
// `test_withdrawal_report.py::TestEveryParticipantFkHasAnArm`, and must land here
// too.
export function isOrphanedParticipant(
  p: { linked_speakers: unknown[]; dataset_rows: unknown[]; linked_documents: unknown[] }
): boolean {
  return p.linked_speakers.length === 0
    && p.dataset_rows.length === 0
    && p.linked_documents.length === 0
}

// Generate conversation name from participant (non-facilitator) names
export function generateParticipantName(
  mappings: SpeakerMapping[],
  existingNames: string[]
): string {
  const participants = mappings
    .filter(m => !m.is_facilitator)
    .map(m => m.normalized_name.trim())
    .filter(n => n.length > 0)

  if (participants.length === 0) return ''

  let baseName: string
  if (participants.length === 1) {
    baseName = participants[0]
  } else if (participants.length === 2) {
    baseName = `${participants[0]} & ${participants[1]}`
  } else {
    const last = participants[participants.length - 1]
    const rest = participants.slice(0, -1)
    baseName = `Group (${rest.join(', ')}, & ${last})`
  }

  // Handle duplicate names with (1), (2) suffixes
  const lowerNames = existingNames.map(n => n.toLowerCase())
  if (!lowerNames.includes(baseName.toLowerCase())) return baseName

  let counter = 1
  while (lowerNames.includes(`${baseName} (${counter})`.toLowerCase())) {
    counter++
  }
  return `${baseName} (${counter})`
}

// #410: sync participant-derived auto-names into the VISIBLE name fields.
// Called live while the user is on the Speakers step so the field always
// shows exactly the name that will be imported — names the user has manually
// edited (userEditedIndices) are never touched, and a file with no derivable
// participant name keeps its current (filename-derived) value. Returns the
// input array identity when nothing changed so React state stays stable.
export function syncAutoNames(
  names: string[],
  mappingsPerFile: SpeakerMapping[][],
  existingNames: string[],
  userEditedIndices: Set<number>,
): string[] {
  const next = [...names]
  const taken = [...existingNames]
  let changed = false
  for (let i = 0; i < next.length; i++) {
    if (!userEditedIndices.has(i)) {
      const autoName = generateParticipantName(mappingsPerFile[i] ?? [], taken)
      if (autoName && autoName !== next[i]) {
        next[i] = autoName
        changed = true
      }
    }
    taken.push(next[i])
  }
  return changed ? next : names
}

/**
 * The speakers of one file, from its reading. `before` is that file's list so far: a speaker still
 * in the file keeps the name, the facilitator mark and the colour already given (#1234). It is
 * REQUIRED, `[]` included: while it was a second step, four of the five callers left it out, and
 * the real names came back over the IDs typed to replace them (#2222).
 */
export function extractSpeakerMappings(
  preview: PreviewData,
  speakerCol: string,
  before: SpeakerMapping[],
): SpeakerMapping[] {
  const speakerValues = speakerCol && preview.unique_values_by_column
    ? preview.unique_values_by_column[speakerCol] || []
    : preview.unique_speakers

  return speakerValues.map((speaker: string, index: number) => {
    const kept = before.find(b => b.original_label === speaker)
    if (kept) return { ...kept, color_index: index }
    return {
      original_label: speaker,
      normalized_name: speaker,
      is_facilitator: speaker.toLowerCase().includes('interviewer') || speaker.toLowerCase().includes('facilitator'),
      color_index: index,
    }
  })
}
