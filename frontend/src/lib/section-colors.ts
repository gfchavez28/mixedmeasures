/**
 * #1902 (d) — the five WORKSPACE colours, in one place.
 *
 * The rail names each workspace in its colour (Conversations green, Datasets
 * orange, Documents purple, Observations teal, Analysis blue), and the list pages
 * fill their *Import* buttons with it. The Memos and Notes filter chips and their
 * per-memo tags had a palette of their own — Conversations teal, Datasets sky,
 * Observations rose, Analysis orange — held in three maps that disagreed with
 * each other too (canvas amber in one, indigo in another). Decided on pictures
 * 2026-12-11d (the internal design notes): a chip that names a
 * workspace takes that workspace's colour; every other chip (Project, Codes,
 * Categories, Canvas) is NEUTRAL, so the colour always means "which workspace".
 *
 * Every class is written out whole so Tailwind emits it. A SELECTED chip is the
 * fill token with `text-mm-on-fill` (§3c, #1009: white on a mid-tone measured
 * below 4.5:1 for most of the old chips, and every one in dark mode); an
 * unselected one is the list pages' title-chip recipe, an 8% tint under the
 * workspace's `-text` token.
 */

export type Section = 'conversations' | 'datasets' | 'documents' | 'observations' | 'analysis'

export interface ChipColors { active: string; inactive: string }
export interface TagColors { bg: string; text: string }

export const SECTION_CHIP: Record<Section, ChipColors> = {
  conversations: {
    active: 'bg-mm-green-fill text-mm-on-fill',
    inactive: 'bg-[hsl(var(--mm-green)/0.08)] text-mm-green-text hover:bg-[hsl(var(--mm-green)/0.16)]',
  },
  datasets: {
    active: 'bg-mm-orange-fill text-mm-on-fill',
    inactive: 'bg-[hsl(var(--mm-orange)/0.08)] text-mm-orange-text hover:bg-[hsl(var(--mm-orange)/0.16)]',
  },
  documents: {
    active: 'bg-mm-purple-fill text-mm-on-fill',
    inactive: 'bg-[hsl(var(--mm-purple)/0.08)] text-mm-purple-text hover:bg-[hsl(var(--mm-purple)/0.16)]',
  },
  observations: {
    active: 'bg-mm-teal-fill text-mm-on-fill',
    inactive: 'bg-[hsl(var(--mm-teal)/0.08)] text-mm-teal-text hover:bg-[hsl(var(--mm-teal)/0.16)]',
  },
  analysis: {
    active: 'bg-mm-blue-fill text-mm-on-fill',
    inactive: 'bg-[hsl(var(--mm-blue)/0.08)] text-mm-blue-text hover:bg-[hsl(var(--mm-blue)/0.16)]',
  },
}

/** A chip naming no workspace — the *All* chip's recipe, outlined when not chosen. */
export const NEUTRAL_CHIP: ChipColors = {
  active: 'bg-mm-text text-mm-bg',
  inactive: 'bg-mm-bg text-mm-text-muted ring-1 ring-inset ring-mm-border-subtle hover:bg-mm-surface-hover',
}

/** A small tag beside a memo or a note (not a control), in its workspace's colour. */
export const SECTION_TAG: Record<Section, TagColors> = {
  conversations: { bg: 'bg-[hsl(var(--mm-green)/0.08)]', text: 'text-mm-green-text' },
  datasets: { bg: 'bg-[hsl(var(--mm-orange)/0.08)]', text: 'text-mm-orange-text' },
  documents: { bg: 'bg-[hsl(var(--mm-purple)/0.08)]', text: 'text-mm-purple-text' },
  observations: { bg: 'bg-[hsl(var(--mm-teal)/0.08)]', text: 'text-mm-teal-text' },
  analysis: { bg: 'bg-[hsl(var(--mm-blue)/0.08)]', text: 'text-mm-blue-text' },
}

export const NEUTRAL_TAG: TagColors = { bg: 'bg-mm-bg', text: 'text-mm-text-muted' }

/**
 * The same hues as HEX, for the one consumer that needs a literal colour:
 * `FocusPill` appends an alpha byte to it (`${color}18`), which a
 * `hsl(var(--…))` string cannot take. The light theme's accent tokens
 * (`index.css`: green 152 56% 42%, orange 28 80% 56%, purple 262 50% 58%,
 * teal 174 60% 42%, blue 210 70% 52%), converted.
 */
export const SECTION_HEX: Record<Section, string> = {
  conversations: '#2fa76f',
  datasets: '#e98935',
  documents: '#865ec9',
  observations: '#2bab9f',
  analysis: '#2f85da',
}

export const NEUTRAL_HEX = '#6b7280'

/**
 * Which workspace each memo entity type and note source belongs to; `null` names
 * none. Every key of `ENTITY_TYPE_LABELS` must appear (`section-colors.test.ts`).
 */
export const ENTITY_SECTION: Record<string, Section | null> = {
  project: null,
  conversation: 'conversations',
  document: 'documents',
  observation: 'observations',
  code: null,
  code_category: null,
  analysis: 'analysis',
  dataset: 'datasets',
  dataset_row: 'datasets',
  dataset_column: 'datasets',
  canvas: null,
  participant: null,  // people run through every workspace, so no one workspace's colour
  // A note on a survey answer (Text Coding) — the Datasets workspace's.
  comment: 'datasets',
}

export function entityChipColors(type: string): ChipColors {
  const section = ENTITY_SECTION[type]
  return section ? SECTION_CHIP[section] : NEUTRAL_CHIP
}

export function entityTagColors(type: string): TagColors {
  const section = ENTITY_SECTION[type]
  return section ? SECTION_TAG[section] : NEUTRAL_TAG
}

export function entityHexColor(type: string): string {
  const section = ENTITY_SECTION[type]
  return section ? SECTION_HEX[section] : NEUTRAL_HEX
}
