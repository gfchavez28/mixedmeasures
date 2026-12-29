import { NodeViewWrapper } from '@tiptap/react'
import type { NodeViewProps } from '@tiptap/core'
import { Link, useNavigate } from 'react-router'
import { Trash2, ExternalLink } from 'lucide-react'
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useProjectLayout } from '@/layouts/ProjectLayout'
import MaterialsTagInline from '../MaterialsTagInline'

export default function ExcerptEmbedView({ node, updateAttributes, deleteNode, selected, editor }: NodeViewProps) {
  const { projectId } = useProjectLayout()
  const navigate = useNavigate()
  const { displayText, sourceContext, conversationId, observationId, materialTag, tagNote } = node.attrs
  // #893 — see ChartEmbedView for why `editable: false` does not stop these.
  const isEditable = editor?.isEditable ?? true
  // The words and the source line are a stored copy, which the server keeps up to
  // date (#2128, #2133). A clip embed carries observationId.
  const sourceHref = conversationId
    ? `/projects/${projectId}/conversations/${conversationId}`
    : observationId
      ? `/projects/${projectId}/observations/${observationId}`
      : null
  // See ChartEmbedView (#2271 b).
  const embedName = `Excerpt: ${displayText ? String(displayText).slice(0, 60) : 'empty'}`

  return (
    <NodeViewWrapper
      className={`group/material relative my-3 ${selected ? 'ring-2 ring-mm-blue/30' : ''}`}
      data-type="excerpt-embed"
      role="figure"
      aria-label={`${embedName}${materialTag ? ` (${materialTag})` : ''}`}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="bg-white dark:bg-mm-surface shadow-sm rounded-md px-4 py-3 border-l-4 border-l-emerald-500">
            {/* Action zone — trash + tag, no overlap */}
            <div className="absolute top-2 right-2 flex items-center gap-1" onMouseDown={e => e.stopPropagation()}>
              {isEditable && (
                <button
                  type="button"
                  onClick={deleteNode}
                  className="opacity-0 group-hover/material:opacity-100 focus:opacity-100 transition-opacity p-0.5 rounded text-mm-text-faint hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30"
                  aria-label={`Remove from canvas, ${embedName}`}
                  title="Remove from canvas"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <MaterialsTagInline
                embedName={embedName}
                tag={materialTag ?? null}
                tagNote={tagNote ?? null}
                onTagChange={tag => updateAttributes({ materialTag: tag })}
                onTagNoteChange={note => updateAttributes({ tagNote: note })}
                inline
                readOnly={!isEditable}
              />
            </div>

            <p className={`text-[13.5px] leading-[1.75] text-mm-text italic ${isEditable || materialTag ? 'pr-20' : ''}`}>
              {displayText || 'Empty excerpt'}
            </p>

            {sourceContext && (
              sourceHref ? (
                <Link
                  to={sourceHref}
                  className="text-xs text-mm-blue-text hover:underline mt-1.5 block"
                >
                  {sourceContext}
                </Link>
              ) : (
                <p className="text-xs text-mm-text-muted mt-1.5">{sourceContext}</p>
              )
            )}
          </div>
        </ContextMenuTrigger>
        {/* Only mount the menu when it has something in it — a read-only
            excerpt with no source link would otherwise open an empty popup. */}
        {(sourceHref || isEditable) && (
        <ContextMenuContent>
          {sourceHref && (
            <>
              <ContextMenuItem onSelect={() => navigate(sourceHref)}>
                <ExternalLink className="w-4 h-4 mr-2" />View Source
              </ContextMenuItem>
              {isEditable && <ContextMenuSeparator />}
            </>
          )}
          {/* #893 — the second door; see ChartEmbedView. */}
          {isEditable && (
            <ContextMenuItem onSelect={() => deleteNode()} className="text-red-600 dark:text-red-400">
              <Trash2 className="w-4 h-4 mr-2" />Remove from Theme
            </ContextMenuItem>
          )}
        </ContextMenuContent>
        )}
      </ContextMenu>
    </NodeViewWrapper>
  )
}
