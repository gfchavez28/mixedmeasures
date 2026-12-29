import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Search, TrendingUp, BookOpen, Gauge, Palette, FileInput, type LucideIcon } from 'lucide-react'
import { projectsApi, type ProjectSummary } from '@/lib/api'
import { useProjectLayout } from '@/layouts/ProjectLayout'

const ACCENT = {
  green: {
    text: 'text-mm-green-text',
    bg: 'bg-[hsl(var(--mm-green)/0.12)]',
    icon: 'text-mm-green',
    border: 'hover:border-[hsl(var(--mm-green)/0.5)]',
    iconBorder: 'border-[hsl(var(--mm-green)/0.18)]',
    pillBg: 'bg-[hsl(var(--mm-green)/0.08)]',
    pillBorder: 'border-[hsl(var(--mm-green)/0.15)]',
  },
  orange: {
    text: 'text-mm-orange-text',
    bg: 'bg-[hsl(var(--mm-orange)/0.12)]',
    icon: 'text-mm-orange',
    border: 'hover:border-[hsl(var(--mm-orange)/0.5)]',
    iconBorder: 'border-[hsl(var(--mm-orange)/0.18)]',
    pillBg: 'bg-[hsl(var(--mm-orange)/0.08)]',
    pillBorder: 'border-[hsl(var(--mm-orange)/0.15)]',
  },
  canvas: {
    text: 'text-mm-canvas-text',
    bg: 'bg-[hsl(var(--mm-canvas)/0.12)]',
    icon: 'text-mm-canvas',
    border: 'hover:border-[hsl(var(--mm-canvas)/0.5)]',
    iconBorder: 'border-[hsl(var(--mm-canvas)/0.18)]',
    pillBg: 'bg-[hsl(var(--mm-canvas)/0.08)]',
    pillBorder: 'border-[hsl(var(--mm-canvas)/0.15)]',
  },
  blue: {
    text: 'text-mm-blue-text',
    bg: 'bg-[hsl(var(--mm-blue)/0.12)]',
    icon: 'text-mm-blue',
    border: 'hover:border-[hsl(var(--mm-blue)/0.5)]',
    iconBorder: 'border-[hsl(var(--mm-blue)/0.18)]',
    pillBg: 'bg-[hsl(var(--mm-blue)/0.08)]',
    pillBorder: 'border-[hsl(var(--mm-blue)/0.15)]',
  },
} as const

interface HubCard {
  title: string
  description: string
  /** Under the project. */
  path: string
  icon: LucideIcon
  /** Blue is what is done to the codes themselves. */
  accent: keyof typeof ACCENT
  /** What the page writes to `mm-last-analysis-<project>`. An act has none: it is not a view to go back to. */
  lastViewedAs?: string
  counts?: (summary: ProjectSummary) => string
  countsTitle?: string
}

/**
 * Every destination of the top bar's Analysis menu, in its order (#1509 c: Ratings and Import
 * codings were in the menu alone). `AnalysisHubPage.test.tsx` holds the two lists together.
 */
const CARDS: HubCard[] = [
  {
    title: 'Qualitative', path: 'analysis/qualitative', icon: Search, accent: 'green', lastViewedAs: 'qualitative',
    description: 'Code frequency dashboards, segment viewer, co-occurrence analysis.',
    counts: s => `${s.coded_segments} participant coded segments · ${s.codes} codes`,
    // #351/#352: the count is participants' only; the title says so, the label stays terse.
    countsTitle: 'Coded segments shown here exclude facilitator turns.',
  },
  {
    title: 'Quantitative', path: 'analysis/quantitative', icon: TrendingUp, accent: 'orange', lastViewedAs: 'quantitative',
    description: 'Charts, metrics, variable groups, and statistical testing.',
    counts: s => `${s.materials} saved · ${s.statistical_tests} stat tests`,
  },
  {
    title: 'Codebook', path: 'analysis/codebook', icon: BookOpen, accent: 'blue', lastViewedAs: 'codebook',
    description: 'Visualize and organize your coding system. Tree hierarchy, co-occurrence network, source filtering.',
    counts: s => `${s.codes} codes · ${s.categories} categories`,
  },
  {
    title: 'Ratings', path: 'analysis/ratings', icon: Gauge, accent: 'blue', lastViewedAs: 'ratings',
    description: 'For codes with a rating scale: rate what you have coded, and find and change the ratings you gave.',
  },
  {
    title: 'Canvas', path: 'analysis/canvas', icon: Palette, accent: 'canvas', lastViewedAs: 'canvas',
    description: 'Compose findings into an integrated analytical narrative.',
    counts: s => `${s.canvas_count} ${s.canvas_count === 1 ? 'canvas' : 'canvases'}`,
  },
  {
    title: 'Import codings', path: 'coding-import', icon: FileInput, accent: 'blue',
    description: 'Bring in coding done elsewhere, by a person or by a model, from a CSV file.',
  },
]

export default function AnalysisHubPage() {
  const { projectId } = useProjectLayout()
  const navigate = useNavigate()

  const { data: summary } = useQuery({
    queryKey: ['project-summary', projectId],
    queryFn: () => projectsApi.summary(projectId),
    staleTime: 30_000,
    enabled: !isNaN(projectId),
  })

  const [lastUsed, setLastUsed] = useState<string | null>(null)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read localStorage on mount/project change
    setLastUsed(localStorage.getItem(`mm-last-analysis-${projectId}`))
  }, [projectId])

  return (
    <div className="max-w-4xl mx-auto px-3.5 py-3.5">
      <div className="mb-3.5">
        <h1 className="text-lg font-bold text-mm-text">Analysis</h1>
        <p className="text-sm text-mm-text-secondary mt-1">
          Explore qualitative patterns, visualize quantitative results, and run statistical tests.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {CARDS.map(card => {
          const accent = ACCENT[card.accent]
          const Icon = card.icon
          return (
            <button
              key={card.path}
              onClick={() => navigate(`/projects/${projectId}/${card.path}`)}
              className={`text-left rounded-lg border border-mm-surface-border bg-mm-surface shadow-mm-card p-4 transition-colors cursor-pointer h-full flex flex-col ${accent.border}`}
            >
              <div className={`w-9 h-9 rounded-lg ${accent.bg} border ${accent.iconBorder} flex items-center justify-center mb-3`}>
                <Icon className={`w-[18px] h-[18px] ${accent.icon}`} aria-hidden="true" />
              </div>
              <div className="font-semibold text-mm-text mb-1">{card.title}</div>
              <p className="text-[13px] text-mm-text-muted leading-relaxed mb-3">{card.description}</p>
              <div className="mt-auto">
                {summary && card.counts && (
                  <span
                    className={`inline-block text-[12px] font-medium ${accent.text} ${accent.pillBg} border ${accent.pillBorder} px-2.5 py-1 rounded-md`}
                    title={card.countsTitle}
                  >
                    {card.counts(summary)}
                  </span>
                )}
                {card.lastViewedAs !== undefined && lastUsed === card.lastViewedAs && (
                  <span className={`inline-block text-[11px] font-medium text-mm-text-muted bg-mm-bg px-2 py-0.5 rounded ${card.counts ? 'ml-2' : ''}`}>
                    Last viewed
                  </span>
                )}
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}
