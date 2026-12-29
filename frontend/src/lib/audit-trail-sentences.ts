/**
 * What the audit-trail page SAYS of an entry (ROADMAP row 65, D423): one sentence for each kind, as
 * parts, so a thing that is certain can be a link.
 *
 * 🔴 **A sentence must read without its details.** An entry written by an older version misses keys a
 * later one added, a withdrawal nulls the words, and a thing whose number may have changed hands is not
 * in `things` (D425). So every name stands in brackets with another way to say it.
 *
 * 🔴 **Nothing here prints `details` as it came.** Each key shown is named below: an entry can hold prose
 * (a project's description), and a new key must not appear because somebody logged it.
 *
 * A template's marks:
 * - `{code}` a thing, linked · `{name}` a word from the details, in bold · `{subject,name}` the first of
 *   the two that is there · `{n}` how many times · `{passages}` *a turn*, *12 answers* · `{where}` the
 *   dataset and variable, or the dataset · `{variable}` the two, or *a variable* · `{given}` a rename's name ·
 *   `{#rows_created record records}` a count and its noun · `{@segment_count}` the same, in turns.
 * - `[ in {source}]` said only when what it names is there · `[A|B]` the first that can be said.
 *
 * Guard: `backend/tests/test_audit_trail_sentences.py` holds these keys to the entries the server
 * writes, both ways. A kind an older version wrote and this one does not is said by `plainWords`.
 */
import type { AuditTrailLine, TrailThing } from '@/lib/api/audit-trail'
import { listNames, plural } from '@/lib/format'
import { formatMagnitude } from '@/lib/magnitude'
import { TEST_TYPE_LABELS } from '@/lib/saved-test-label'

export type SentencePart = string | { thing: TrailThing } | { name: string }

type Details = Record<string, unknown>
type Template = string | ((d: Details) => string)
type Note = string | false | null | undefined
/** One act · a run of them · what stands under one act. */
type Say = readonly [one: Template, many: string, notes?: (d: Details) => Note[]]

const num = (d: Details, key: string): number | null => (typeof d[key] === 'number' ? d[key] : null)
const str = (d: Details, key: string): string | null => (typeof d[key] === 'string' && d[key] !== '' ? d[key] : null)
const shown = (n: number) => n.toLocaleString()
const spaced = (key: string) => key.replace(/_/g, ' ')
/** `160 records`; null for none and for a count the entry does not hold. */
const count = (d: Details, key: string, one: string, many: string): string | null => {
  const n = num(d, key)
  return n ? `${shown(n)} ${plural(n, one, many)}` : null
}
const list = (...parts: (string | null)[]): string | null => parts.filter(Boolean).join(', ') || null
const file = (d: Details): string | null => str(d, 'filename') ?? str(d, 'source_filename') ?? str(d, 'file_name')

const FIELD: Record<string, string> = {
  name: 'name', label: 'name', display_name: 'name', identifier: 'ID', role: 'role', description: 'description',
  color: 'color', is_active: 'whether it is in use', numeric_id: 'number', status: 'status', exhaustive: 'whether one value must be chosen',
  conversation_date: 'date', subject_id: 'subject', media_offset_seconds: 'recording’s timing', notes: 'notes',
  category_level_names: 'names of the category levels', title: 'title', content: 'text', display_order: 'order',
}
/** Which fields an edit sent, by the words above. A field with none is left out, never spelled as a key. */
const changed = (d: Details): string | null => {
  const keys = Array.isArray(d.changed) ? d.changed.map(String) : Object.keys(d)
  const words = [...new Set(keys.map(key => FIELD[key]).filter(Boolean))]
  return words.length ? `Changed: ${listNames(words, 6)}.` : null
}
const swapped = (d: Details): Note[] => [
  num(d, 'replaced_code_count') ? 'In place of another code of the same set.' : null,
  ...['replaced_code_ids_by_segment_count', 'replaced_code_ids_by_value_count'].map(key => {
    const n = num(d, key)
    return n ? `In place of another code of the same set on ${shown(n)} of them.` : null
  }),
]
const AT = '[ in {source}| in {where}]'
const testNote = (d: Details): Note[] => [TEST_TYPE_LABELS[str(d, 'test_type') ?? '']]
const cells = (d: Details): Note[] => [
  count(d, 'nulled_rows', 'cell no longer counts as an answer', 'cells no longer count as answers'),
  count(d, 'recovered_rows', 'cell counts as an answer again', 'cells count as answers again')]
const ran = (d: Details): Note[] => [
  list(count(d, 'computed', 'worked out', 'worked out'), count(d, 'error_count', 'failed', 'failed'))]
const AUTOMATIC = 'back to Automatic', VARIABLES = '[{#columns variable variables}|variables]', MOVED = '[{#column_count variable variables}|variables]'

/**
 * #2235 — what an action's several ACTS are called, where it has several: a merge and an overwrite are one
 * action. The server says which (`line.act`), because the ids that tell do not travel, and joins only like
 * ones, so a run has its own words too. An act with none here is said by the action's plain sentence below.
 * 🔴 These words are the server's `audit_trail_page.ACTS`; `test_audit_trail_sentences.py` holds them equal.
 */
export const ACTS: Record<string, Record<string, Say>> = {
  'code.updated': { renamed: ['Renamed a code[ to {given}|, now {subject}]', 'Renamed [the code {subject}|codes] {n} times'] },
  'code_category.updated': { renamed: ['Renamed a category[ to {name}]', 'Renamed categories {n} times'] },
  'conversation.updated': { renamed: ['Renamed a conversation[ to {given}|, now {subject}]', 'Renamed [{subject}|conversations] {n} times'] },
  'document.updated': {
    renamed: ['Renamed a document[ to {given}|, now {subject}]', 'Renamed [{subject}|documents] {n} times'],
    linked: ['Linked [{subject}|a document] to [{participant}|a participant]', 'Linked [{subject}|documents] to [{participant}|participants] {n} times'],
    unlinked: ['Unlinked [{subject}|a document] from its participant', 'Unlinked [{subject}|documents] from participants {n} times'],
  },
  'observation.observation_update': { renamed: ['Renamed an observation[ to {given}|, now {subject}]', 'Renamed [{subject}|observations] {n} times'] },
  'segment.segment_updated': { speaker: ['Changed who said {passages}[ in {source}]', 'Changed who said {n} {units}[ in {source}]'] },
  'speaker.speaker_role_updated': {
    facilitator: ['Marked a speaker as a facilitator', 'Marked {n} speakers as facilitators'],
    participant: ['Marked a speaker as a participant', 'Marked {n} speakers as participants'],
  },
  'memo.updated': { restored: ['Restored a memo', 'Restored {n} memos'] },
  'metric_definition.computed': { every: ['Ran every calculation', 'Ran every calculation {n} times', ran] },
  'dataset_column.set_missing_values': {
    automatic: [`Set the missing values of {variable} ${AUTOMATIC}`, `Set missing values ${AUTOMATIC} {n} times[ in {dataset}]`, cells],
    none: ['Declared nothing missing for {variable}', 'Declared nothing missing {n} times[ in {dataset}]', cells],
  },
  'dataset.bulk_set_missing_values': {
    automatic: [`Set the missing values of ${VARIABLES}[ in {subject}] ${AUTOMATIC}`, `Set missing values ${AUTOMATIC} {n} times[ in {subject}]`],
    none: [`Declared nothing missing for ${VARIABLES}[ in {subject}]`, 'Declared nothing missing {n} times[ in {subject}]'],
  },
  'analysis_domain.moved_members': {
    added: [`Added ${MOVED} to a variable group`, 'Added variables to variable groups {n} times'],
    removed: [`Took ${MOVED} out of a variable group`, 'Took variables out of variable groups {n} times'],
    matching: [`Changed the matching of ${MOVED}`, 'Changed the matching of variables {n} times'],
  },
  'project.project_import': {
    merged: ['Merged a copy of the project into this one', 'Merged copies of the project into this one {n} times', d => [file(d)]],
    replaced: ['Replaced the project with a project file', 'Replaced the project with a project file {n} times', d => [file(d)]],
  },
}

/** `<entity type>.<action>` → what to say. */
export const SENTENCES: Record<string, Say> = {
  // Coding
  'code_application.code_applied': [`Applied [{code}|a code] to {passages}${AT}`, `Applied [{code}|codes] {n} times${AT}`, swapped],
  'code_application.code_removed': [`Removed [{code}|a code] from {passages}${AT}`, `Removed [{code}|codes] {n} times${AT}`],
  'code_application.code_set_selection': [`[Chose {code}|Changed the choice] in a code set for {passages}${AT}`, `Chose codes in a code set {n} times${AT}`, swapped],
  'code_application.code_magnitude_set': [`Rated [{code}|a code] on {passages}${AT}`, `Rated [{code}|codes] {n} times${AT}`, d => {
    const rating = num(d, 'magnitude')
    return [rating !== null && `Rating: ${formatMagnitude(rating)}.`]
  }],
  'code_application.code_magnitude_cleared': [`Removed the rating of [{code}|a code] on {passages}${AT}`, `Removed {n} ratings${AT}`],
  'code_application.coding_imported': ['Imported codings from a file[ for {where}]', 'Imported codings from {n} files', d => [
    list(count(d, 'rows_read', 'row read', 'rows read'), count(d, 'applied', 'coding added', 'codings added'),
      count(d, 'selections', 'choice in a code set', 'choices in a code set'))]],
  'blind_mode.reveal_codes': ['Showed colleagues’ coding, ending blind mode for this visit', 'Showed colleagues’ coding {n} times'],
  'conversation.marked_fully_coded': ['Marked [{subject}|a conversation] as fully coded', 'Marked {n} conversations as fully coded'],
  'conversation.unmarked_fully_coded': ['Took back the fully coded mark of [{subject}|a conversation]', 'Took back the fully coded marks of {n} conversations'],
  'document.marked_fully_coded': ['Marked [{subject}|a document] as fully coded', 'Marked {n} documents as fully coded'],
  'document.unmarked_fully_coded': ['Took back the fully coded mark of [{subject}|a document]', 'Took back the fully coded marks of {n} documents'],
  'dataset_column.marked_fully_coded': ['Marked {variable} as fully coded', 'Marked {n} questions as fully coded[ in {dataset}]'],
  'dataset_column.unmarked_fully_coded': ['Took back the fully coded mark of {variable}', 'Took back the fully coded marks of {n} questions[ in {dataset}]'],

  // Codebook
  'code.created': ['Created [the code {subject,name}|a code]', 'Created {n} codes'],
  'code.updated': ['Edited [the code {subject}|a code]', 'Edited [the code {subject}|codes], {n} times', d => [changed(d)]],
  'code.deleted': ['Deleted [the code {name}|a code]', 'Deleted {n} codes'],
  'code.merged': ['Merged [the code {source_name}|a code] into [{subject,target_name}|another]', 'Merged {n} codes into [{subject}|others]', d => [
    list(count(d, 'merged', 'coding moved', 'codings moved'), num(d, 'skipped') ? `${shown(num(d, 'skipped')!)} already there` : null)]],
  'code.bulk_moved': ['Moved [{#code_count code codes}|codes] to another category', 'Moved codes to another category {n} times'],
  'code.magnitude_scale_set': ['Set the rating scale of [{subject}|a code]', 'Set rating scales {n} times[ for {subject}]', d => {
    const [min, max] = [num(d, 'min'), num(d, 'max')]
    return [min !== null && max !== null && `From ${formatMagnitude(min)} to ${formatMagnitude(max)}.`]
  }],
  'code.magnitude_scale_cleared': ['Removed the rating scale of [{subject}|a code]', 'Removed {n} rating scales'],
  'code_category.created': ['Created [the category {name}|a category]', 'Created {n} categories'],
  'code_category.updated': ['Edited [the category {name}|a category]', 'Edited categories {n} times', d => [changed(d)]],
  'code_category.deleted': ['Deleted [the category {name}|a category]', 'Deleted {n} categories'],
  'code_category.category_merged': ['Merged [{#source_count category categories}|categories] into [{target_name}|another]', 'Merged categories {n} times', d => [
    list(Array.isArray(d.source_names) ? listNames(d.source_names.filter(v => typeof v === 'string')) : null, count(d, 'merged_codes', 'code moved', 'codes moved'))]],
  'code_category.category_grouped': ['Grouped codes into [the category {name}|a new category]', 'Grouped codes into {n} new categories', d => [
    list(count(d, 'code_count', 'code', 'codes'), count(d, 'category_count', 'category', 'categories'))]],
  'code_category.category_bulk_moved': ['Moved [{#category_count category categories}|categories]', 'Moved categories {n} times'],
  'code_equivalence_group.created': ['Grouped [{#code_count code codes}|codes] to count as one[, {label}]', 'Made {n} groups of codes that count as one'],
  'code_equivalence_group.updated': ['Renamed a group of codes that count as one[ to {label}]', 'Renamed groups of codes that count as one {n} times'],
  'code_equivalence_group.deleted': ['Took apart [{label}, |]a group of codes that counted as one', 'Took apart {n} groups of codes that counted as one'],
  'code_equivalence_group.codes_added': ['Added [{#code_count code codes}|codes] to a group that counts as one', 'Added codes to groups that count as one {n} times'],
  'code_equivalence_group.codes_removed': ['Took [{#code_count code codes}|codes] out of a group that counts as one', 'Took codes out of groups that count as one {n} times', d => [d.dissolved === true && 'The group ended with it.']],
  'code_equivalence_group.merged': ['Joined two groups of codes that count as one', 'Joined groups of codes that count as one {n} times', d => [count(d, 'codes_moved', 'code moved', 'codes moved')]],
  'code_set.code_set_created': ['Created [the code set {label}|a code set]', 'Created {n} code sets', d => [count(d, 'members', 'code', 'codes')]],
  'code_set.code_set_updated': ['Edited [the code set {label}|a code set]', 'Edited code sets {n} times', d => [changed(d)]],
  'code_set.code_set_deleted': ['Deleted [the code set {label}|a code set]', 'Deleted {n} code sets', d => [count(d, 'members', 'code', 'codes')]],
  'code_set.code_set_codes_added': ['Added [{#code_count code codes}|codes] to a code set', 'Added codes to code sets {n} times'],
  'code_set.code_set_codes_removed': ['Took [{#code_count code codes}|codes] out of a code set', 'Took codes out of code sets {n} times', d => [d.dissolved === true && 'The set ended with it.']],
  'codebook.codebook_froze': ['Froze the codebook', 'Froze the codebook {n} times'],
  'codebook.codebook_unfroze': ['Unfroze the codebook', 'Unfroze the codebook {n} times'],

  // Conversations, documents, observations
  'conversation.imported': ['Imported [the conversation {subject,name}|a conversation]', 'Imported {n} conversations', d => [count(d, 'segment_count', 'turn', 'turns')]],
  'conversation.updated': ['Edited the details of [{subject}|a conversation]', 'Edited the details of [{subject}|conversations], {n} times', d => [changed(d)]],
  'conversation.deleted': ['Deleted [the conversation {name}|a conversation]', 'Deleted {n} conversations'],
  'conversation.media_upload': ['Added a recording to [{subject}|a conversation]', 'Added {n} recordings to conversations', d => [file(d)]],
  'conversation.media_copy': ['Used another source’s recording for [{subject}|a conversation]', 'Used other sources’ recordings for {n} conversations', d => [file(d)]],
  'conversation.media_delete': ['Removed the recording of [{subject}|a conversation]', 'Removed the recordings of {n} conversations', d => [file(d)]],
  'conversation.media_offset_change': ['Adjusted the timing of the recording of [{subject}|a conversation]', 'Adjusted the timing of recordings {n} times'],
  'document.imported': ['Imported [the document {subject,name}|a document]', 'Imported {n} documents', d => [count(d, 'segments', 'paragraph', 'paragraphs')]],
  'document.updated': ['Edited the details of [{subject}|a document]', 'Edited the details of [{subject}|documents], {n} times', d => [changed(d)]],
  'document.deleted': ['Deleted [the document {name}|a document]', 'Deleted {n} documents'],
  'observation.observation_create': ['Created [the observation {subject,name}|an observation]', 'Created {n} observations'],
  'observation.observation_update': ['Edited the details of [{subject}|an observation]', 'Edited the details of [{subject}|observations], {n} times', d => [changed(d)]],
  'observation.observation_delete': ['Deleted [the observation {name}|an observation]', 'Deleted {n} observations'],
  'observation.media_upload': ['Added a recording to [{subject}|an observation]', 'Added {n} recordings to observations', d => [file(d)]],
  'observation.media_copy': ['Used another source’s recording for [{subject}|an observation]', 'Used other sources’ recordings for {n} observations', d => [file(d)]],
  'observation.media_delete': ['Removed the recording of [{subject}|an observation]', 'Removed the recordings of {n} observations', d => [file(d)]],
  'observation.segmentation_cut': ['Cut [{subject}|an observation] into [{#clips clip clips}|clips]', 'Cut observations into clips {n} times'],
  'observation.segmentation_freeze': ['Froze the clips of [{subject,name}|an observation]', 'Froze the clips of {n} observations', d => [count(d, 'clips', 'clip', 'clips')]],
  'observation.segmentation_unfreeze': ['Unfroze the clips of [{subject,name}|an observation]', 'Unfroze the clips of {n} observations'],
  'segment.segment_updated': ['Edited {passages}[ in {source}]', 'Edited {n} {units}[ in {source}]', d => {
    const [from, to] = [num(d, 'old_length'), num(d, 'new_length')]
    return [from !== null && to !== null && `From ${shown(from)} to ${shown(to)} characters. The earlier wording is not shown.`]
  }],
  'segment.merged': ['Merged [{@merged_segment_count}|{units}][ in {source}]', 'Merged {units} {n} times[ in {source}]'],
  'segment.unmerged': ['Undid a merge of [{@restored_segment_count}|{units}][ in {source}]', 'Undid {n} merges[ in {source}]'],
  'segment.split': ['Split {passages}[ in {source}]', 'Split {n} {units}[ in {source}]', d => {
    const parts = num(d, 'part_count') ?? num(d, 'new_segment_count')
    return [parts !== null && `Into ${shown(parts)} parts.`]
  }],
  'segment.unsplit': ['Undid the split of {passages}[ in {source}]', 'Undid {n} splits[ in {source}]'],
  'segment.clip_create': ['Added a clip[ to {source}]', 'Added {n} clips[ to {source}]'],
  'segment.clip_update': ['Changed a clip[ in {source}]', 'Changed clips {n} times[ in {source}]'],
  'segment.clip_delete': ['Deleted a clip[ from {source}]', 'Deleted {n} clips[ from {source}]', d => {
    const codes = count(d, 'codes_removed', 'coding', 'codings')
    return [codes && `With its ${codes}.`]
  }],
  'segment.clip_merge': ['Merged [{#merged_segment_count clip clips}|clips][ in {source}]', 'Merged clips {n} times[ in {source}]'],
  'segment.clip_split': ['Split a clip[ in {source}]', 'Split {n} clips[ in {source}]'],
  'segment.clip_unsplit': ['Undid the split of a clip[ in {source}]', 'Undid {n} splits[ in {source}]'],
  'segment_group.grouped': ['Grouped [{@segment_count}|{units}][ in {source}]', 'Grouped {units} {n} times[ in {source}]'],
  'segment_group.ungrouped': ['Took apart a group of {units}[ in {source}]', 'Took apart {n} groups of {units}[ in {source}]'],
  'speaker.created': ['Added a speaker[ for {participant}]', 'Added {n} speakers'],
  'speaker.speaker_role_updated': ['Changed a speaker’s part', 'Changed the parts of speakers {n} times'],

  // Datasets
  'dataset.imported': ['Imported [the dataset {subject,name}|a dataset]', 'Imported {n} datasets', d => [
    list(count(d, 'rows_created', 'record', 'records'), count(d, 'columns_created', 'variable', 'variables'), linked(d))]],
  'dataset.dataset_created': ['Created [the dataset {subject,name}|a dataset]', 'Created {n} datasets'],
  'dataset.participant_dataset_created': ['Created the participant table', 'Created the participant table {n} times'],
  'dataset.dataset_updated': ['Edited the details of [{subject}|a dataset]', 'Edited the details of [{subject}|datasets], {n} times'],
  'dataset.deleted': ['Deleted [the dataset {name}|a dataset]', 'Deleted {n} datasets'],
  'dataset.dataset_append_imported': ['Added records from a file to [{subject}|a dataset]', 'Added records from {n} files[ to {subject}]', d => [
    list(count(d, 'rows_created', 'record', 'records'), count(d, 'duplicates_skipped', 'duplicate left out', 'duplicates left out'), linked(d)), file(d)]],
  'dataset.bulk_linked_participants': ['Linked records of [{subject}|a dataset] to participants', 'Linked records to participants {n} times[ in {subject}]', d => [
    list(count(d, 'linked', 'linked', 'linked'), count(d, 'unlinked', 'unlinked', 'unlinked'), count(d, 'skipped', 'skipped', 'skipped'))]],
  'dataset.participants_linked_by_column': ['Linked records of [{subject}|a dataset] to participants[ by {column}]', 'Linked records to participants {n} times[ in {subject}]', d => [
    list(count(d, 'linked', 'linked', 'linked'), count(d, 'created', 'participant added', 'participants added')), d.stopped === true && 'It stopped before the end.']],
  'dataset.bulk_set_missing_values': ['Declared missing values for [{#columns variable variables}|variables][ in {subject}]', 'Declared missing values {n} times[ in {subject}]'],
  'dataset.code_variables_set': ['Chose the code variables of [{subject}|the participant table]', 'Chose the code variables {n} times', d => [count(d, 'code_count', 'code', 'codes')]],
  'dataset_column.manual_column_created': ['Added [the variable {subject,column_text}|a variable][ to {dataset}]', 'Added {n} variables[ to {dataset}]'],
  'dataset_column.manual_column_updated': ['Edited {variable}', 'Edited variables {n} times[ in {dataset}]'],
  'dataset_column.manual_column_deleted': ['Deleted [the variable {column_text}|a variable][ from {dataset}]', 'Deleted {n} variables[ from {dataset}]'],
  'dataset_column.computed_column_created': ['Added [the calculated variable {subject,column_text}|a calculated variable][ to {dataset}]', 'Added {n} calculated variables[ to {dataset}]', d => [formula(d, 'expression')]],
  'dataset_column.computed_column_updated': ['Changed the formula of {variable}', 'Changed formulas {n} times[ in {dataset}]', d => [
    formula(d, 'new_expression'), formula(d, 'old_expression', 'Before')]],
  'dataset_column.computed_column_deleted': ['Deleted [the calculated variable {column_text}|a calculated variable]', 'Deleted {n} calculated variables', d => [formula(d, 'expression')]],
  'dataset_column.dataset_column_derived': ['Made [the variable {subject}|a variable] from [the rule {derived_via}|a rule][ in {dataset}]', 'Made {n} variables from rules[ in {dataset}]', d => [
    list(count(d, 'values_written', 'value', 'values'), num(d, 'unmapped_count') ? `${shown(num(d, 'unmapped_count')!)} the rule says nothing about` : null)]],
  'dataset_column.updated_header': ['Edited the name or wording of {variable}', 'Edited the names or wording of variables {n} times[ in {dataset}]'],
  'dataset_column.updated_subtype': ['Changed what kind of demographic {variable} is', 'Changed kinds of demographics {n} times[ in {dataset}]'],
  'dataset_column.bulk_type_update': ['Changed the type of [{#updated variable variables}|variables][ in {dataset}]', 'Changed types of variables {n} times[ in {dataset}]', d => [
    str(d, 'new_type') && `To ${spaced(str(d, 'new_type')!)}.`]],
  'dataset_column.applied_value_labels': ['Labeled the values of {variable}', 'Labeled values {n} times[ in {dataset}]', d => [count(d, 'count', 'label', 'labels')]],
  'dataset_column.set_missing_values': ['Declared missing values for {variable}', 'Declared missing values {n} times[ in {dataset}]', cells],
  'dataset_column.rekeyed': ['Matched the rules of {variable} to its labels', 'Matched rules to labels {n} times[ in {dataset}]'],
  'dataset_row.dataset_row_created': ['Added a record[ to {dataset}]', 'Added {n} records[ to {dataset}]'],
  'dataset_row.deleted': ['Deleted a record[ from {dataset}]', 'Deleted {n} records[ from {dataset}]'],
  'dataset_row.linked_participant': ['Linked a record[ of {dataset}] to [{participant}|a participant]', 'Linked {n} records[ of {dataset}] to participants'],
  'dataset_row.unlinked_participant': ['Unlinked a record[ of {dataset}] from [{participant}|a participant]', 'Unlinked {n} records[ of {dataset}] from participants'],
  'dataset_value.value_updated': ['Edited a value[ in {where}]', 'Edited {n} values[ in {where}]', () => ['The values are not shown.']],
  'recode_definition.created': ['Created [the rule {name}|a rule][ for {where}]', 'Created {n} rules[ for {where}]'],
  'recode_definition.updated': ['Edited [the rule {name}|a rule][ for {where}]', 'Edited rules {n} times[ for {where}]'],
  'recode_definition.deleted': ['Deleted [the rule {name}|a rule][ for {where}]', 'Deleted {n} rules[ for {where}]'],
  'recode_definition.rederived': ['Updated the variables made from [the rule {source_name}|a rule][ for {where}]', 'Updated variables made from rules {n} times', d => [
    count(d, 'changed_values', 'value changed', 'values changed')]],

  // Participants
  'participant.created': ['Added [the participant {subject}|a participant]', 'Added {n} participants', d => [
    d.reinstated_withdrawn_identifier === true && 'The ID belonged to a withdrawn participant.']],
  'participant.updated': ['Edited the details of [{subject}|a participant]', 'Edited the details of [{subject}|participants], {n} times', d => [changed(d)]],
  'participant.deleted': ['Deleted the record of [{identifier}|a participant]', 'Deleted the records of {n} participants', d => [
    count(d, 'memos_moved_to_project', 'memo kept with the project', 'memos kept with the project')]],
  'participant.withdrawn': ['Withdrew [{identifier}|a participant] from the project', 'Withdrew {n} participants from the project'],

  // Memos, notes, quotes
  'memo.created': ['Wrote a memo[ about {about}]', 'Wrote {n} memos[ about {about}]', aboutWhat],
  'memo.updated': ['Edited a memo', 'Edited memos {n} times'],
  'memo.archived': ['Archived a memo', 'Archived {n} memos'],
  'memo.deleted': ['Deleted a memo for good', 'Deleted {n} memos for good'],
  'note.created': [`Wrote a note${AT}`, `Wrote {n} notes${AT}`],
  'note.updated': [`Edited a note${AT}`, `Edited notes {n} times${AT}`],
  'note.archived': [`Archived a note${AT}`, `Archived {n} notes${AT}`],
  'note.deleted': [`Deleted a note for good${AT}`, `Deleted {n} notes for good${AT}`],
  // The one sentence worked out here: a whole turn and a part of one are the same act, and are joined.
  'excerpt.created': [d => `Quoted ${num(d, 'start_offset') !== null || num(d, 'start_time') !== null ? 'part of ' : ''}{passages}${AT}`, `Quoted {n} {units}${AT}`],
  'excerpt.deleted': [`Removed a quote${AT}`, `Removed {n} quotes${AT}`],

  // Analysis. A variable group is an `analysis_domain` in the code, and a row of one an `equivalence_group`.
  'analysis_domain.created': ['Created [the variable group {name}|a variable group]', 'Created {n} variable groups', d => [count(d, 'member_count', 'variable', 'variables')]],
  'analysis_domain.updated': ['Edited [the variable group {name}|a variable group]', 'Edited variable groups {n} times'],
  'analysis_domain.deleted': ['Deleted [the variable group {name}|a variable group]', 'Deleted {n} variable groups'],
  'analysis_domain.members_added': ['Added [{#added variable variables}|variables] to a variable group', 'Added variables to variable groups {n} times'],
  'analysis_domain.members_removed': ['Took [{#removed_count variable variables}|variables] out of a variable group', 'Took variables out of variable groups {n} times'],
  'analysis_domain.members_reordered': ['Reordered a variable group', 'Reordered variable groups {n} times'],
  'analysis_domain.moved_members': ['Moved [{#column_count variable variables}|variables] to another variable group', 'Moved variables between variable groups {n} times'],
  'equivalence_group.created': ['Matched [{#column_count variable variables}|variables] in one row[, {label}]', 'Matched variables in {n} rows'],
  'equivalence_group.updated': ['Renamed a row of matched variables[ to {label}]', 'Renamed rows of matched variables {n} times'],
  'equivalence_group.deleted': ['Deleted [{label}, |]a row of matched variables', 'Deleted {n} rows of matched variables'],
  'equivalence_group.columns_added': ['Added [{#column_count variable variables}|variables] to a row of matched variables', 'Added variables to rows of matched variables {n} times'],
  'equivalence_group.columns_removed': ['Took [{#column_count variable variables}|variables] out of a row of matched variables', 'Took variables out of rows of matched variables {n} times', d => [d.dissolved === true && 'The row ended with it.']],
  'equivalence_group.merged': ['Joined two rows of matched variables', 'Joined rows of matched variables {n} times', d => [count(d, 'columns_moved', 'variable moved', 'variables moved')]],
  'equivalence_group.swapped': ['Swapped variables between rows', 'Swapped variables between rows {n} times', d => [count(d, 'pair_count', 'pair', 'pairs')]],
  'metric_definition.created': ['Set up [the calculation {name}|a calculation]', 'Set up {n} calculations'],
  'metric_definition.updated': ['Edited [the calculation {name}|a calculation]', 'Edited calculations {n} times'],
  'metric_definition.deleted': ['Deleted [the calculation {name}|a calculation]', 'Deleted {n} calculations'],
  'metric_definition.computed': ['Ran [the calculation {name}|a calculation]', 'Ran calculations {n} times'],
  'metric_definition.auto_created': ['Created [the scale score {name}|a scale score] for a variable group', 'Created {n} scale scores for variable groups'],
  'metric_definition.auto_created_stale': ['Created [the scale score {name}|a scale score] for a variable group', 'Created {n} scale scores for variable groups', () => ['It could not be worked out then.']],
  'statistical_test.created': ['Set up a statistical test', 'Set up {n} statistical tests', testNote],
  'statistical_test.updated': ['Edited a statistical test', 'Edited statistical tests {n} times', testNote],
  'statistical_test.deleted': ['Deleted a statistical test', 'Deleted {n} statistical tests', testNote],
  'statistical_test.computed': ['Ran a statistical test', 'Ran statistical tests {n} times', testNote],
  'statistical_test.computed_all': ['Ran every statistical test', 'Ran every statistical test {n} times', d => [
    list(count(d, 'computed', 'worked out', 'worked out'), count(d, 'errors', 'failed', 'failed'))]],

  // Canvas
  'canvas.canvas_create': ['Created [the canvas {name}|a canvas]', 'Created {n} canvases'],
  'canvas.canvas_update': ['Edited the details of a canvas', 'Edited the details of canvases {n} times'],
  'canvas.canvas_archive': ['Archived [the canvas {name}|a canvas]', 'Archived {n} canvases'],
  'canvas.canvas_delete': ['Deleted [the canvas {name}|a canvas]', 'Deleted {n} canvases'],
  'canvas.canvas_duplicate': ['Copied a canvas[ as {name}]', 'Copied canvases {n} times'],
  'canvas.canvas_export_docx': ['Exported [the canvas {name}|a canvas] to Word', 'Exported canvases to Word {n} times'],
  'canvas.canvas_image_upload': ['Added an image to a canvas', 'Added {n} images to a canvas', d => [file(d)]],
  'canvas.canvas_pending_item_add': ['Sent something to a canvas', 'Sent {n} things to a canvas', d => [SENT[str(d, 'item_type') ?? '']]],
  'canvas.canvas_pending_item_remove': ['Cleared something sent to a canvas', 'Cleared {n} things sent to a canvas'],
  'canvas.canvas_theme_reorder': ['Reordered the themes of a canvas', 'Reordered the themes of a canvas {n} times'],
  'canvas.snapshot_create': ['Saved [the snapshot {snapshot_name}|a snapshot] of a canvas', 'Saved {n} snapshots of a canvas'],
  'canvas.snapshot_restore': ['Restored a canvas from [the snapshot {snapshot_name}|a snapshot]', 'Restored a canvas from a snapshot {n} times'],
  'canvas.snapshot_delete': ['Deleted [the snapshot {snapshot_name}|a snapshot] of a canvas', 'Deleted {n} snapshots of a canvas'],
  'canvas_theme.canvas_theme_create': ['Added [the theme {name}|a theme] to a canvas', 'Added {n} themes to a canvas'],
  'canvas_theme.canvas_theme_update': ['Edited [the theme {name}|a theme] on a canvas', 'Edited themes on a canvas {n} times'],
  'canvas_theme.canvas_theme_delete': ['Deleted [the theme {name}|a theme] from a canvas', 'Deleted {n} themes from a canvas'],
  'canvas_theme.canvas_theme_restore': ['Brought back [the theme {name}|a theme] on a canvas', 'Brought back {n} themes on a canvas'],
  'canvas_theme_relationship.canvas_relationship_create': ['Related two themes on a canvas', 'Related themes on a canvas {n} times'],
  'canvas_theme_relationship.canvas_relationship_update': ['Changed how two themes on a canvas are related', 'Changed how themes on a canvas are related {n} times'],
  'canvas_theme_relationship.canvas_relationship_delete': ['Removed the relationship between two themes on a canvas', 'Removed {n} relationships between themes on a canvas'],

  // The project
  'project.created': ['Created the project', 'Created the project'],
  'project.updated': ['Edited the project’s details', 'Edited the project’s details {n} times', d => [changed(d)]],
  'project.project_export': ['Exported the project to a file', 'Exported the project to a file {n} times', d => [file(d), d.include_media === false && 'Without its recordings.']],
  'project.project_import': ['Imported the project from a file', 'Imported project files {n} times', d => [file(d)]],
  'project.project_duplicate': ['Made this project as a copy of another', 'Made this project as a copy of another'],
  'project.codebook_export': ['Exported the codebook', 'Exported the codebook {n} times', d => [file(d)]],
  'project.codebook_import': ['Imported a codebook', 'Imported {n} codebooks', d => [file(d)]],
}

// Function declarations: `SENTENCES` above names them before they are read.
function linked(d: Details): string | null {
  return list(count(d, 'participants_linked', 'linked to a participant', 'linked to participants'),
    count(d, 'participants_created', 'participant added', 'participants added'))
}
function formula(d: Details, key: string, label = 'Formula'): string | null {
  const text = str(d, key)
  return text && `${label}: ${text}`
}
/** A memo about something that is not a link says at least what kind of thing. */
function aboutWhat(d: Details): Note[] {
  return [ABOUT[str(d, 'entity_type') ?? '']]
}
const ABOUT: Record<string, string> = {
  project: 'About the project.', code_category: 'About a category.', analysis: 'About an analysis.',
  dataset_row: 'About a record.', canvas: 'About a canvas.',
}
const SENT: Record<string, string> = { excerpt: 'A quote.', material: 'A saved chart or table.', memo: 'A memo.' }

const REMOVED: Record<string, string> = {
  withdrawal: 'The words were removed when a participant was withdrawn.',
  source_deleted: 'The words were removed when their source was deleted.',
}
const NOT_SHOWN: Record<string, string> = {
  name: 'What it was called then is not shown.',
  subject_id: 'The subject given then is not shown.',
  filename: 'The file’s name is not shown.',
  description: 'The description is not shown.',
}

/** What one passage is called, by what holds it. */
function unit(line: AuditTrailLine): readonly [string, string, string] {
  const source = line.things.source?.type ?? (line.things.subject?.type === 'observation' ? 'observation' : undefined)
  if (source === 'conversation') return ['a turn', 'turn', 'turns']
  if (source === 'document') return ['a paragraph', 'paragraph', 'paragraphs']
  if (source === 'observation') return ['a clip', 'clip', 'clips']
  if (line.things.column || line.things.dataset || num(line.details ?? {}, 'dataset_value_count') !== null) {
    return ['an answer', 'answer', 'answers']
  }
  return ['a passage', 'passage', 'passages']
}

function resolve(token: string, line: AuditTrailLine): SentencePart[] | null {
  const d = line.details ?? {}
  const [a, one, many] = unit(line)
  if (token === 'n') return [shown(line.codings ?? line.count)]
  if (token === 'units') return [many]
  if (token === 'given') {
    // What THIS rename gave. The thing's name is what it is called now, which a later rename changed.
    const name = str(d, 'name'), { subject } = line.things
    return name === null ? null : [subject?.name === name ? { thing: subject } : { name }]
  }
  if (token === 'passages') {
    const n = num(d, 'segment_count') ?? num(d, 'dataset_value_count')
    return [n === null || n === 1 ? a : `${shown(n)} ${many}`]
  }
  if (token === 'where' || token === 'variable') {
    const { dataset, subject } = line.things
    const column = line.things.column ?? (subject?.type === 'dataset_column' ? subject : undefined)
    if (column) return dataset ? [{ thing: dataset }, ' › ', { thing: column }] : [{ thing: column }]
    // A place can be the dataset alone; a variable cannot, or a dataset would be called one.
    if (token === 'variable') return dataset ? ['a variable in ', { thing: dataset }] : ['a variable']
    return dataset ? [{ thing: dataset }] : null
  }
  if (token[0] === '#') {
    const [key, singular, plural_] = token.slice(1).split(' ')
    const n = num(d, key)
    return n ? [`${shown(n)} ${plural(n, singular, plural_)}`] : null
  }
  if (token[0] === '@') {
    const n = num(d, token.slice(1))
    return n ? [`${shown(n)} ${plural(n, one, many)}`] : null
  }
  for (const key of token.split(',')) {
    const thing = line.things[key]
    if (thing?.name) return [{ thing }]
    const word = str(d, key)
    if (word) return [{ name: word }]
  }
  return null
}

/** One alternative's parts, or null when something it names is not there. */
function fill(text: string, line: AuditTrailLine): SentencePart[] | null {
  const parts: SentencePart[] = []
  for (const piece of text.split(/(\{[^}]*\})/)) {
    if (piece[0] !== '{') {
      if (piece) parts.push(piece)
      continue
    }
    const found = resolve(piece.slice(1, -1), line)
    if (!found) return null
    parts.push(...found)
  }
  return parts
}

function render(template: string, line: AuditTrailLine): SentencePart[] {
  const parts: SentencePart[] = []
  for (const piece of template.split(/(\[[^\]]*\])/)) {
    const options = piece[0] === '[' ? piece.slice(1, -1).split('|') : [piece]
    parts.push(...(options.map(option => fill(option, line)).find(Boolean) ?? []))
  }
  // Neighbouring words become one string, so a sentence is as few pieces as it has links.
  return parts.reduce<SentencePart[]>((out, part) => {
    const last = out[out.length - 1]
    if (typeof part === 'string' && typeof last === 'string') out[out.length - 1] = last + part
    else out.push(part)
    return out
  }, [])
}

/** A kind this version has no sentence for: an older version's, or a new one nobody wrote yet. */
function plainWords(line: AuditTrailLine): string {
  const act = spaced(line.action)
  const times = line.count > 1 ? `, ${shown(line.count)} times` : ''
  return `${act[0]?.toUpperCase() ?? ''}${act.slice(1)} (${spaced(line.entity_type)})${times}`
}

export interface TrailSentence {
  parts: SentencePart[]
  notes: string[]
}

export function trailSentence(line: AuditTrailLine): TrailSentence {
  const kind = `${line.entity_type}.${line.action}`
  const say = ACTS[kind]?.[line.act ?? ''] ?? SENTENCES[kind]
  if (!say) return { parts: [plainWords(line)], notes: [] }
  const [one, many, notes] = say
  if (line.count > 1) return { parts: render(many, line), notes: [] }
  const d = line.details ?? {}
  const hidden = Array.isArray(d.not_shown) ? d.not_shown.map(key => NOT_SHOWN[String(key)]) : []
  const said = [...(notes?.(d) ?? []), ...hidden, REMOVED[str(d, 'redacted') ?? '']]
  return {
    parts: render(typeof one === 'string' ? one : one(d), line),
    notes: said.filter((note): note is string => Boolean(note)),
  }
}

/** The sentence as plain words, for a name or a test. */
export const sentenceText = (parts: readonly SentencePart[]): string =>
  parts.map(part => (typeof part === 'string' ? part : 'thing' in part ? part.thing.name ?? '' : part.name)).join('')
