import {
  Folder, MessageSquare, Tag, Tags, TrendingUp, Database,
  TableProperties, Columns3, Layers, FileText, Video, User,
} from 'lucide-react'
import { ENTITY_SECTION, entityHexColor, entityTagColors } from '@/lib/section-colors'

export type FilterType = 'all' | 'project' | 'conversation' | 'document' | 'observation' | 'code' | 'code_category' | 'analysis' | 'dataset' | 'canvas' | 'participant'

export const ENTITY_TYPE_LABELS: Record<string, string> = {
  project: 'Project',
  conversation: 'Conversation',
  // #681: `document` and `observation` are accepted by the backend's
  // MemoCreate.entity_type pattern but were missing from every map in this file,
  // so those memos rendered with the RAW lowercase type as their label, a
  // fallback icon, and project-purple. Keep all five maps below in step.
  document: 'Document',
  observation: 'Observation',
  code: 'Code',
  code_category: 'Category',
  analysis: 'Analysis',
  dataset: 'Dataset',
  dataset_row: 'Row',
  dataset_column: 'Column',
  canvas: 'Canvas',
  participant: 'Participant',
}

/**
 * #1902 (d) — a memo's or note's tag takes its WORKSPACE's colour, or none
 * (`lib/section-colors.ts`, decided on pictures 2026-12-11d). This map had its own
 * palette (Conversations teal, Datasets sky, Observations rose, Analysis orange),
 * which contradicted the rail, and disagreed with the filter chips' maps too.
 * Kept as a Record so its readers' `?? ENTITY_TYPE_COLORS.project` fallback holds.
 * #676's `comment` (a survey-answer note) is the Datasets workspace's.
 */
export const ENTITY_TYPE_COLORS: Record<string, { bg: string; text: string }> = Object.fromEntries(
  Object.keys(ENTITY_SECTION).map(type => [type, entityTagColors(type)]),
)

export const ENTITY_TYPE_ICONS: Record<string, React.ElementType> = {
  project: Folder,
  conversation: MessageSquare,
  code: Tag,
  code_category: Tags,
  analysis: TrendingUp,
  dataset: Database,
  dataset_row: TableProperties,
  dataset_column: Columns3,
  canvas: Layers,
  document: FileText,
  observation: Video,
  participant: User,
}

/** #1902 (d) — the focus pill's colour, in the same workspace hues (`section-colors.ts`). */
export function entityTypeHexColor(type: string): string {
  return entityHexColor(type)
}

export const FILTER_CHIPS: { value: FilterType; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'project', label: 'Project' },
  { value: 'participant', label: 'Participants' },
  { value: 'conversation', label: 'Conversations' },
  { value: 'document', label: 'Documents' },
  { value: 'observation', label: 'Observations' },
  { value: 'code', label: 'Codes' },
  { value: 'analysis', label: 'Analysis' },
  { value: 'dataset', label: 'Datasets' },
  { value: 'canvas', label: 'Canvas' },
]

export function formatDate(dateStr: string): string {
  const d = new Date(dateStr)
  const now = new Date()
  const diffMs = now.getTime() - d.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  if (diffMins < 1) return 'just now'
  if (diffMins < 60) return `${diffMins}m ago`
  const diffHours = Math.floor(diffMins / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 7) return `${diffDays}d ago`
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined })
}
