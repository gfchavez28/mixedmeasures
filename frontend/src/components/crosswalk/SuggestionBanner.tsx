/**
 * SuggestionBanner — top-of-ghost-list summary + bulk actions.
 *
 * Renders above the SuggestionGhostRow stack. Shows N suggestions found
 * with bulk-accept and dismiss-all controls. The bulk-accept submits the
 * suggestions that can be accepted in one bulkCreateDomainsMutation call
 * (atomic — either every domain is created or none are).
 *
 * One that is still to be paired by hand cannot be accepted (#2192): the
 * server makes no group across datasets with a variable that has no pair,
 * and it refused every other suggestion along with it. The button leaves
 * those out, and says so.
 */

import { Button } from '@/components/ui/button'
import { Sparkles, X } from 'lucide-react'

interface SuggestionBannerProps {
  suggestionCount: number
  /** How many of them can be accepted (`ghost-state.ts::canAccept`). */
  acceptableCount: number
  isAccepting?: boolean
  onAcceptAll: () => void
  onDismissAll: () => void
}

function whatToDo(count: number, acceptable: number): string {
  if (acceptable === count) return 'Review each one below or accept all at once.'
  if (acceptable === 0) return count === 1 ? 'It has to be paired by hand.' : 'They have to be paired by hand.'
  const byHand = count - acceptable
  return `${byHand} ${byHand === 1 ? 'has' : 'have'} to be paired by hand.`
}

export function SuggestionBanner({
  suggestionCount,
  acceptableCount,
  isAccepting = false,
  onAcceptAll,
  onDismissAll,
}: SuggestionBannerProps) {
  if (suggestionCount === 0) return null
  const all = acceptableCount === suggestionCount
  return (
    <div
      data-testid="suggestion-banner"
      className="mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-md border border-amber-200 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/30"
      role="region"
      aria-label="Suggested variable groups"
    >
      <div className="flex items-center gap-2 min-w-0">
        <Sparkles className="w-4 h-4 flex-none text-amber-600 dark:text-amber-400" aria-hidden />
        <p className="text-sm text-mm-text">
          <span className="font-medium">{suggestionCount}</span>{' '}
          {suggestionCount === 1 ? 'suggestion' : 'suggestions'} found.{' '}
          <span className="text-mm-text-muted">
            {whatToDo(suggestionCount, acceptableCount)}
          </span>
        </p>
      </div>
      <div className="flex items-center gap-2 flex-none">
        <Button
          variant="ghost"
          size="sm"
          onClick={onDismissAll}
          disabled={isAccepting}
          aria-label="Dismiss all suggestions"
        >
          <X className="w-3.5 h-3.5 mr-1" aria-hidden />
          Dismiss all
        </Button>
        {acceptableCount > 0 && (
          <Button
            variant="default"
            size="sm"
            onClick={onAcceptAll}
            disabled={isAccepting}
            aria-label={all ? 'Accept all suggestions' : undefined}
          >
            {all ? 'Accept all' : `Accept the other ${acceptableCount === 1 ? 'one' : acceptableCount}`}
          </Button>
        )}
      </div>
    </div>
  )
}
