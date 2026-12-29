/** What a rule's card says of the responses it has no answer for (#2125). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { RecodeDefinition } from '@/lib/api'
import { DefinitionCard } from './RecodeWorkbench'

afterEach(cleanup)

function card(recode_type: 'category_group' | 'scale_map', mapping: Record<string, string | number>) {
  const definition = {
    id: 1, column_id: 1, name: 'One spelling', recode_type, output_type: 'categorical', mapping,
    exclude_values: null, ranges: null, is_primary: false, is_auto_detected: false, source_definition_id: null,
    sequence_order: 0, created_at: '2026-12-24T00:00:00Z', updated_at: '2026-12-24T00:00:00Z',
    unmapped_values: ['Adams', 'Baker'], reverse_offset: null,
  } as unknown as RecodeDefinition
  render(
    <DefinitionCard
      definition={definition} allDefinitions={[definition]} isExpanded isSaving={false}
      onToggleExpand={vi.fn()} onSave={vi.fn()} onDelete={vi.fn()} onApply={vi.fn()} onCopyTo={vi.fn()}
      onRederive={vi.fn()} onDerive={vi.fn()}
    />,
  )
}

describe('responses a rule has no answer for', () => {
  it('🔴 a category rule: they keep their own words, and their boxes stay to be filled in', () => {
    card('category_group', { Frankin: 'Franklin', Adams: '', Baker: '' })
    expect(screen.getByText('No group, so they keep their own words: Adams, Baker')).toBeInTheDocument()
    expect(screen.queryByText('Unmapped values:')).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Group for Adams' })).toHaveValue('')
  })

  it('a scale: still a warning, since they get no number', () => {
    card('scale_map', { Never: 1 })
    expect(screen.getByText('Unmapped values:')).toBeInTheDocument()
  })
})
