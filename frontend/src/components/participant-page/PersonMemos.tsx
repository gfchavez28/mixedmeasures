import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Pencil, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { memosApi, type Memo } from '@/lib/api'
import { LoadState } from '@/components/LoadStatus'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useListLoad } from '@/hooks/useListLoad'
import { formatDate } from '@/lib/memo-constants'
import { memoPreview } from '@/lib/memo-preview'
import { FOCUS_RING } from '@/lib/selection'

/** Words typed and not saved, by person, then by the memo they change (#2231) or `new`: reading somebody else's
 *  page must not lose them. By person first, so that all of them go with a person who does. */
export type MemoDrafts = Map<number, Map<number | 'new', string>>

/**
 * Row 63 (D421) — the researcher's memos about this person.
 *
 * ⚠️ Never "your memo": a memo records no author (#2062), so a colleague's is listed too,
 * blind or not. What a withdrawal and a delete do with one: `services/participant_memos.py`.
 */
export function PersonMemos({ projectId, participantId, name, drafts }: {
  projectId: number
  participantId: number
  name: string
  drafts: MemoDrafts
}) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['memos', projectId, 'participant', participantId],
    queryFn: () => memosApi.list(projectId, 'participant', participantId),
  })
  const load = useListLoad(query)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const [draft, setDraftState] = useState(() => drafts.get(participantId)?.get('new') ?? '')
  const [composing, setComposing] = useState(draft !== '')
  const keep = (memo: number | 'new', text: string | null) => {
    const words = drafts.get(participantId) ?? new Map<number | 'new', string>()
    if (text === null) words.delete(memo)
    else words.set(memo, text)
    drafts.set(participantId, words)
  }
  const setDraft = (text: string) => {
    setDraftState(text)
    keep('new', text || null)
  }

  // The withdrawal's list says how many memos go with them.
  const memosChanged = () => {
    void queryClient.invalidateQueries({ queryKey: ['memos', projectId] })
    void queryClient.invalidateQueries({ queryKey: ['withdrawal-report', projectId] })
  }
  const create = useMutation({
    mutationFn: (content: string) =>
      memosApi.create(projectId, { entity_type: 'participant', entity_id: participantId, content }),
    onSuccess: () => {
      memosChanged()
      setDraft('')
      setComposing(false)
      addRef.current?.focus()
      toast.success('Memo created')
    },
    onError: () => toast.error('Failed to create memo'),
  })
  const restore = useMutation({
    mutationFn: (memoId: number) => memosApi.restore(projectId, memoId),
    onSuccess: memosChanged,
    onError: () => toast.error('Failed to restore memo'),
  })
  const archive = useMutation({
    mutationFn: (memoId: number) => memosApi.archive(projectId, memoId),
    onSuccess: (_data, memoId) => {
      memosChanged()
      headingRef.current?.focus()
      toast.success('Memo archived', { action: { label: 'Undo', onClick: () => restore.mutate(memoId) } })
    },
    onError: () => toast.error('Failed to archive memo'),
  })
  const save = () => {
    if (!draft.trim() || create.isPending) return
    create.mutate(draft)
  }
  const memos = query.data?.memos

  return (
    <div className="p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 ref={headingRef} tabIndex={-1} className={`text-sm font-semibold text-mm-text rounded-sm ${FOCUS_RING}`}>
          Memos
        </h3>
        <Button ref={addRef} size="sm" variant="outline" className="h-7 text-xs" aria-expanded={composing}
          onClick={() => setComposing(v => !v)}>
          <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />Add memo
        </Button>
      </div>
      {composing && (
        <div className="mt-2 space-y-1.5">
          <Textarea autoFocus value={draft} rows={4} aria-label={`New memo about ${name}`}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Escape') return
              // Taken here, or the page about them would close under a half-written memo.
              e.preventDefault()
              if (!draft) { setComposing(false); addRef.current?.focus() }
            }} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" className="h-7 text-xs"
              onClick={() => { setDraft(''); setComposing(false); addRef.current?.focus() }}>
              Cancel
            </Button>
            <Button size="sm" className="h-7 text-xs" onClick={save} disabled={!draft.trim()}
              aria-disabled={create.isPending || undefined}>
              {create.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      )}
      {!memos ? (
        <LoadState load={load} size="panel" landingRef={headingRef} loadingLabel="Loading memos…"
          failedTitle="The memos could not be loaded." />
      ) : memos.length === 0 ? (
        !composing && <p className="mt-1.5 text-sm text-mm-text-muted">No memo about them yet.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {memos.map(memo => (
            <MemoItem key={memo.id} projectId={projectId} memo={memo} onSaved={memosChanged}
              kept={drafts.get(participantId)?.get(memo.id) ?? null} onKeep={text => keep(memo.id, text)}
              onArchive={() => { if (!archive.isPending) archive.mutate(memo.id) }} />
          ))}
        </ul>
      )}
    </div>
  )
}

function MemoItem({ projectId, memo, kept, onKeep, onSaved, onArchive }: {
  projectId: number
  memo: Memo
  /** An edit of it that was typed here and not saved. */
  kept: string | null
  /** The words to come back to, or null for none. */
  onKeep: (text: string | null) => void
  onSaved: () => void
  onArchive: () => void
}) {
  const [text, setTextState] = useState(kept)
  // A box that comes back with its words takes no focus: the page has just put it on the person's name.
  const [pressed, setPressed] = useState(false)
  const setText = (next: string | null) => {
    setTextState(next)
    onKeep(next === memo.content ? null : next)
  }
  const editing = text !== null
  const editRef = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(false)
  useEffect(() => {
    // *Edit* comes back as the box goes: focus goes with it.
    if (editing || !returnFocus.current) return
    returnFocus.current = false
    editRef.current?.focus()
  }, [editing])
  const close = () => { returnFocus.current = true; setText(null) }
  const update = useMutation({
    mutationFn: (content: string) => memosApi.update(projectId, memo.id, { content }),
    onSuccess: () => { onSaved(); close() },
    onError: () => toast.error('Failed to update memo'),
  })
  const which = memoPreview(memo.content)

  return (
    <li className="rounded-md border border-mm-border-subtle bg-mm-bg px-3 py-2 text-sm text-mm-text">
      {editing ? (
        <div className="space-y-1.5">
          <Textarea autoFocus={pressed} value={text} rows={4} aria-label={`Memo M-${memo.numeric_id}`}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Escape') return
              e.preventDefault()
              if (text === memo.content) close()
            }} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={close}>Cancel</Button>
            <Button size="sm" className="h-7 text-xs" disabled={!text.trim()} aria-disabled={update.isPending || undefined}
              onClick={() => { if (!update.isPending) update.mutate(text) }}>
              {update.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{memo.content}</p>
          <div className="mt-1 flex items-center gap-1 text-xs text-mm-text-muted">
            <span className="mr-auto">M-{memo.numeric_id}, {formatDate(memo.updated_at)}</span>
            <Button ref={editRef} size="icon" variant="ghost" className="h-6 w-6" title="Edit memo"
              aria-label={`Edit memo: ${which}`} onClick={() => { setPressed(true); setText(memo.content) }}>
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
            <Button size="icon" variant="ghost" className="h-6 w-6" title="Archive memo"
              aria-label={`Archive memo: ${which}`} onClick={onArchive}>
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
        </>
      )}
    </li>
  )
}
