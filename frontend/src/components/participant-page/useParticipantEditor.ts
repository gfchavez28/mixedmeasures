import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Participant } from '@/lib/api'

export interface ParticipantEdit { identifier?: string; display_name?: string; role?: string }

/** Saves; resolves false when the researcher declined the server's question (#1190). */
export type SaveParticipant = (data: ParticipantEdit) => Promise<boolean>

/**
 * Renaming somebody, or changing their role: the table's row and the header of their page.
 *
 * 🔴 #1401 — the editor stays until the server ANSWERS. It closed as the request left, so focus
 * fell to `<body>` after every rename by Enter; a withdrawn person's ID opened its question with
 * no control to return to; and its *Cancel* lost the ID that was typed. Declined or refused, the
 * box is still there with the words in it.
 */
export function useParticipantEditor(
  participant: Pick<Participant, 'identifier' | 'display_name' | 'role'>, save: SaveParticipant,
) {
  const currentName = participant.display_name || participant.identifier
  const [isEditing, setIsEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const editRef = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(false)

  useEffect(() => {
    // *Edit* is back in the commit that removes the boxes; focus goes to it only if it was lost.
    if (isEditing || !returnFocus.current) return
    returnFocus.current = false
    const active = document.activeElement
    if (!active || active === document.body) editRef.current?.focus()
  }, [isEditing])

  const start = () => {
    setName(currentName)
    setRole(participant.role || '')
    setIsEditing(true)
  }
  const close = () => {
    returnFocus.current = true
    setIsEditing(false)
  }
  const submit = async () => {
    if (busy) return
    const data: ParticipantEdit = {}
    const trimmed = name.trim()
    if (trimmed && trimmed !== currentName) {
      data.display_name = trimmed
      data.identifier = trimmed
    }
    if (role.trim() !== (participant.role || '')) data.role = role.trim() || undefined
    if (Object.keys(data).length === 0) return close()
    setBusy(true)
    try {
      if (await save(data)) close()
    } catch {
      // The mutation has said why; the boxes keep what was typed.
    } finally {
      setBusy(false)
    }
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); void submit() }
    // Marked handled, so the open page (which closes on an unhandled Escape) stays (#1091).
    else if (e.key === 'Escape') { e.preventDefault(); if (!busy) close() }
  }

  return { isEditing, busy, name, setName, role, setRole, start, cancel: close, submit, onKeyDown, editRef }
}
