import React, { useState, useRef, useCallback, useEffect, isValidElement, cloneElement } from 'react'
import { FOCUS_RING } from '@/lib/selection'
import { keepKeyInOverlay, keepKeyInOverlayExcept, overlayKeyDown } from '@/lib/keyboard-scope'
import { Link, useNavigate, useLocation, matchPath } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Sun,
  Moon,
  ChevronRight,
  FileInput,
  Video,
  Settings,
} from 'lucide-react'
import { ChevronDown, Clock, Users, UserPlus } from 'lucide-react'
import { jotAccessibleName } from '@/lib/rail-labels'
// #409: chrome icons are lucide SVGs, not emoji — emoji render as tofu on
// systems without an emoji font (Linux/WSL) and as inconsistent OS art elsewhere.
import {
  Search,
  Gauge,
  PenLine,
  StickyNote,
  FileOutput,
  MessageSquare,
  MessageSquareText,
  Table2,
  FileText,
  BarChart3,
  TrendingUp,
  BookOpen,
  Palette,
  Package,
  CircleDot,
  HelpCircle,
  type LucideIcon,
} from 'lucide-react'
import { backupApi } from '@/lib/api'
import { backupFreshness, CHECK_FAILURE_BADGE, nextBackupPhrase } from '@/lib/backup-history'
import { formatRelativeTime } from '@/lib/format'
import { useTheme } from '@/lib/theme-context'
import { useAuth } from '@/lib/auth-context'
import MMLogo from '@/components/MMLogo'
import UpdateStatusBadge from '@/components/UpdateStatusBadge'
import { projectsApi } from '@/lib/api'
import type { Project, ProjectSummary } from '@/lib/api'
import { coderColor } from '@/lib/coder-color'
import { useCoders } from '@/hooks/useCoders'
import { readRevealed } from '@/hooks/useBlindMode'
import { useCoderCoverage } from '@/hooks/useCoderCoverage'
import { useCoderSwitch } from '@/hooks/useCoderSwitch'
import { useCreateCoder } from '@/hooks/useCreateCoder'
import { useOpenExampleProject } from '@/hooks/useOpenExampleProject'
import type { BreadcrumbSegment } from '@/layouts/ProjectLayout'
import { compactLeafLabel } from '@/layouts/breadcrumbs'
import { SECTION_TAG } from '@/lib/section-colors'

interface TopRailProps {
  project: Project | undefined
  activeWorkspace: string
  isCompact: boolean
  breadcrumbs: BreadcrumbSegment[]
  onSearchOpen: () => void
  onMemosOpen: () => void
  onExportOpen: () => void
  onScratchpadToggle: () => void
  scratchpadCount?: number
}

interface WorkspaceTab {
  id: string
  label: string
  icon: LucideIcon
  path: string
  accent: string
  count?: number
}

/**
 * #718 — how the rail gives up width, stated ONCE for both layouts.
 *
 * The rail has two independent branches (compact single-row, full two-row) with
 * separately-written tabs and action clusters. Measured at a 625px viewport the
 * full layout wanted 1064px and the compact one 1017px, so BOTH overflow and the
 * document scrolls sideways on every route. A rule applied to one branch and not
 * the other just relocates that asymmetry, so it lives here and both branches
 * import it.
 *
 * ⚠️ `sr-only`, NOT `hidden` — and this is a bug fix, not a preference. The
 * previous compact tabs used `hidden sm:inline`, which removes the label from the
 * accessibility tree; the icons beside them are `aria-hidden`, so below 640px
 * every workspace tab was a link with NO ACCESSIBLE NAME (WCAG 2.4.4 / 4.1.2).
 * `sr-only` keeps the text in the tree and merely stops it painting, so the name
 * is identical at every width and only the pixels collapse. It also keeps WCAG
 * 2.5.3 label-in-name true: when the text IS visible it is exactly the name.
 *
 * ⚠️ `min-width: 0` was tried first and does NOT fix this — measured, the document
 * stayed at 1064px, because the flex boxes shrink while their content spills out
 * of them. Only reducing the CONTENT reduces the document.
 *
 * Breakpoints are chosen so nothing changes at the 1280px minimum window (#706):
 * at xl the rail renders exactly as it does today.
 */
const RAIL_LABEL = 'sr-only xl:not-sr-only'
/**
 * Tab text survives further down than the pill labels — the tabs are the nav.
 *
 * No `title` on the tabs, deliberately: five of the six are wrapped in
 * `TabDropdown`, which opens on HOVER, so a native tooltip would surface on top of
 * an open menu at every width — including the wide ones where the label is already
 * visible. The action controls below take titles instead, because they have no
 * hover menu to collide with. If icon-only tabs need naming for sighted users at
 * narrow widths, the answer is the overflow menu #718 left undecided, not a tooltip.
 */
const TAB_LABEL = 'sr-only lg:not-sr-only'
/**
 * The rail rows are CONTAINERS, so their labels measure the space they actually
 * have (#899, 2026-09-09).
 *
 * 🔴 **A media query reads the VIEWPORT; a rail only ever has the CLIENT width.**
 * A vertical scrollbar takes ~15px of client width and changes no media query, so
 * at a 640px viewport `sm:` fired, the coder name un-collapsed, and the compact
 * rail needed 635px inside 625 — 10px of horizontal document scroll. Measured on
 * the Data view, 2026-09-09.
 *
 * Named (`/rail`) rather than bare: the coder button sits several levels down, and
 * a bare container variant binds to the NEAREST container ancestor, so any
 * `@container` added between the row and the button would silently re-point it.
 *
 * ⚠️ **Both rail rows carry it**, because `CODER_LABEL` is one constant used by
 * one button rendered inside both. A container variant with no container ancestor
 * NEVER matches, so putting it on the compact row alone would collapse the name
 * permanently on every full-rail page.
 *
 * ⚠️ `container-type: inline-size` also applies layout containment, which makes
 * the row a containing block for absolutely positioned descendants. The rail's
 * menus are `absolute` inside their own `relative` wrappers, so they still anchor
 * to those — verified live at 640 and 1280, both rails, menu open.
 */
const RAIL_CONTAINER = '@container/rail'
/**
 * The coder name, which collapses LAST (#830a) — but not until it FITS (#899).
 *
 * 🔴 Measured at the 625x345 CSS viewport a 1280x720 window has at 200% zoom:
 * `scrollWidth` 667 against `clientWidth` 610, so the page scrolled
 * horizontally — WCAG 1.4.10 reflow.
 *
 * ⚠️ **#718's "designate one flexible child" was ALREADY satisfied and is not
 * the fix.** The breadcrumb carries `truncate min-w-0` and had already
 * collapsed to 0px; the row still overflowed because everything else is fixed
 * (22 logo + 178 tabs + 12 chevron + 400 right group = 612 > 610 before
 * padding). The only honest lever was to shrink fixed content, and this label —
 * capped at 80px inside a 128px button, the single widest item in the group —
 * is the one that costs nothing to hide.
 *
 * 🔴 **656px, not `sm` (640), and the number is the LABEL'S CAP rather than a
 * screen size.** #830(a) picked 640 against a measurement taken with a SHORT
 * username; the span is capped at `max-w-[80px]`, so a long name adds ~32px that
 * nothing absorbs once the breadcrumb is at 0. Re-measured 2026-09-09 on the
 * compact rail with the label at its cap: the row needs **673px of client width**,
 * so at a 640px viewport it overflowed by 33px with NO scrollbar involved — the
 * filed scrollbar case (10px) was simply the shortest name that could trigger it.
 *
 * 🔴 **A container query measures the CONTENT box, so this number is 24px below
 * the row widths quoted everywhere else in this file** — the row carries `px-3`,
 * and 673 − 24 = 649 is the same requirement stated the way `@container` asks it.
 * 656 is that plus a small margin. **Measured, not derived:** the first attempt
 * used 688 against `clientWidth` and the label stayed collapsed at a 700px
 * viewport, because the container was only 676 wide by the query's reckoning.
 *
 * 🔴 **696px since #1764 OT-17 (2026-11-22e): the compact rail gained an Export
 * button** (30px + a 4px gap). Re-measured on a workbench with the label at its
 * 80px cap: **679px of client width before, 713px with Export** — so 713 − 24 = 689
 * content-box pixels, and 696 is that plus the same margin. At 656 the rail ran to
 * the window's edge between ~680 and ~713px. The full rail shares the constant, so
 * its name now also collapses below a 696px container; the pills (`xl`) and tabs
 * (`lg`) still go first.
 *
 * ⚠️ **The container is what makes this exact rather than a platform guess.** A
 * viewport breakpoint would have to assume a scrollbar width, and that is 15px
 * here, 17 on Windows and 0 with macOS overlay scrollbars.
 *
 * ⚠️ It still collapses LATER than the pills (`xl`) and the tabs (`lg`), which is
 * the #830(a) ordering decision: at a narrow width, which coder you are
 * attributing work to matters more than a search label. The identity survives the
 * collapse — the colour dot stays and the button's own `aria-label` names the
 * coder.
 *
 * ⚠️ Those two constants stay VIEWPORT-keyed on purpose. Measured at 1280 with a
 * forced scrollbar: `railOverflowPx` 0, i.e. they have slack where this one had
 * none. Converting them would change behaviour at 1024/1280 for no defect — the
 * negative is recorded so the inconsistency does not read as an oversight.
 *
 * 🔴 **THE #721 RIDER DOES BITE HERE, and this file said it did not.** That note
 * checked for `px-*`/`m-*` and found none — but `not-sr-only` also declares
 * `overflow: visible` and `white-space: normal`, which is exactly what `truncate`
 * sets to `hidden`/`nowrap`. Same element, later block, so truncation LOSES in the
 * visible state. **Measured 2026-09-09 at 1280 with the label at its 80px cap: the
 * name wrapped to two lines (span 16px → 32px) and the button grew 24px → 40px,
 * inside a row that is 38px tall.** Never observed because the dev corpus's coder
 * name is short. So `truncate` is re-asserted on the SAME variant, and it lives in
 * this constant rather than at the call site so the pair cannot be separated.
 *
 * ⚠️ **`RESET_BY_NOT_SR_ONLY` in the guard could not see this**: it matches
 * `overflow-*` and `whitespace-*` by prefix, and `truncate` is a COMPOUND utility
 * that sets both under a name that looks like neither. A guard scoped by token
 * spelling misses a utility that spells the same mechanism differently.
 */
const CODER_LABEL =
  'sr-only @min-[696px]/rail:not-sr-only @min-[696px]/rail:truncate'
/**
 * Counts are the first thing to go; they stay in the a11y tree regardless.
 *
 * ⚠️ **The padding belongs to this constant and carries the SAME `xl:` prefix as
 * `not-sr-only`. Do not move it back onto the element unprefixed.** `not-sr-only`
 * declares `padding: 0; margin: 0`, and Tailwind emits the `xl` variant block AFTER
 * the base utilities — so a bare `px-1.5 py-0.5` LOSES to it at every width ≥1280px.
 * Measured in the shipped bundle: this pill rendered 14.41×14 at `padding: 0px`
 * instead of 26.41×18, which is how #718 shipped claiming "1280px renders exactly as
 * before". The skip link in `ProjectLayout` is safe for the mirror-image reason — its
 * padding carries the same `focus:` prefix as its `focus:not-sr-only`, so it is
 * emitted after and wins. The rule is *same variant, or it loses*, and it is guarded
 * fail-closed in `lib/responsive-chrome.test.ts`.
 */
const TAB_COUNT_LABEL = 'sr-only xl:not-sr-only xl:px-1.5 xl:py-0.5'

/** #1764 OT-17 — both rails' Export button, named for the dialog it opens ("Export
 *  Project Data"); the full rail's visible word "Export" begins it (WCAG 2.5.3). */
const EXPORT_PROJECT_DATA = 'Export project data'

// FOCUS_RING is single-sourced in lib/selection.ts (#823f).

// Tabs that have dropdown menus
const TABS_WITH_DROPDOWNS = new Set(['conversations', 'datasets', 'documents', 'observations', 'analysis'])

export default function TopRail({
  project,
  activeWorkspace,
  isCompact,
  breadcrumbs,
  onSearchOpen,
  onMemosOpen,
  onExportOpen,
  onScratchpadToggle,
  scratchpadCount,
}: TopRailProps) {
  const { isDark, toggleTheme } = useTheme()
  const projectBase = project ? `/projects/${project.id}` : ''
  const projectId = project?.id

  const jotCount = scratchpadCount ?? 0
  const jotLabel = jotAccessibleName(scratchpadCount)
  // #1903 — the compact rail's one crumb; a dataset's Variables view names its dataset.
  const compactLeaf = compactLeafLabel(breadcrumbs)

  // Query project summary for dropdown content (shares cache with OverviewPage)
  const { data: summary } = useQuery({
    queryKey: ['project-summary', projectId],
    queryFn: () => projectsApi.summary(projectId!),
    staleTime: 30_000,
    enabled: !!projectId,
  })

  const tabs: WorkspaceTab[] = [
    { id: 'overview', label: 'Overview', icon: CircleDot, path: 'overview', accent: 'text-mm-text' },
    // #1902 (d) — the workspace colours come from `lib/section-colors.ts`, which
    // the Memos and Notes chips read too, so the two cannot drift apart again.
    { id: 'conversations', label: 'Conversations', icon: MessageSquare, path: 'conversations', accent: SECTION_TAG.conversations.text, count: project?.conversation_count },
    { id: 'datasets', label: 'Datasets', icon: Table2, path: 'datasets', accent: SECTION_TAG.datasets.text, count: project?.dataset_count },
    { id: 'documents', label: 'Documents', icon: FileText, path: 'documents', accent: SECTION_TAG.documents.text, count: project?.document_count },
    { id: 'observations', label: 'Observations', icon: Video, path: 'observations', accent: SECTION_TAG.observations.text, count: project?.observation_count },
    { id: 'analysis', label: 'Analysis', icon: BarChart3, path: 'analysis', accent: SECTION_TAG.analysis.text },
  ]

  if (isCompact) {
    return (
      <nav
        role="navigation"
        aria-label="Project workspaces"
        className={`bg-[hsl(var(--mm-chrome))] border-b border-white/[0.07] flex items-center h-11 px-3 gap-1 shrink-0 ${RAIL_CONTAINER}`}
      >
        <Link to="/" className={`shrink-0 rounded ${FOCUS_RING}`}>
          <MMLogo size={22} />
        </Link>
        <span className="text-white/20 mx-1 shrink-0">/</span>

        {/* Compact tabs */}
        <div className="flex items-center gap-0.5 shrink-0">
          {tabs.map(tab => {
            const isActive = tab.id === activeWorkspace
            const hasDropdown = TABS_WITH_DROPDOWNS.has(tab.id)
            const tabLink = (
              <Link
                to={`${projectBase}/${tab.path}`}
                className={`flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors ${FOCUS_RING} ${
                  isActive
                    ? `bg-[hsl(var(--mm-bg))] ${tab.accent} font-medium`
                    : 'text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))]'
                }`}
                aria-current={isActive ? 'page' : undefined}
              >
                <tab.icon className="w-3 h-3" aria-hidden="true" />
                <span className={TAB_LABEL}>{tab.label}</span>
              </Link>
            )

            if (hasDropdown && projectBase) {
              return (
                <TabDropdown key={tab.id} tabId={tab.id} projectBase={projectBase} summary={summary}>
                  {tabLink}
                </TabDropdown>
              )
            }

            return <span key={tab.id}>{tabLink}</span>
          })}
        </div>

        {/* Current item name from last breadcrumb (skip if empty/unresolved) */}
        {compactLeaf && (
          <>
            <ChevronRight className="w-3 h-3 text-white/20 mx-1 shrink-0" />
            <span className="text-[hsl(var(--mm-chrome-text))] text-xs truncate min-w-0" title={compactLeaf}>
              {compactLeaf}
            </span>
          </>
        )}

        <div className="ml-auto shrink-0 flex items-center gap-1">
          <button
            onClick={onSearchOpen}
            className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label="Search"
            title="Search"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            onClick={onScratchpadToggle}
            className={`relative p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label={jotLabel}
            title="Jot a thought"
          >
            <PenLine className="w-3.5 h-3.5" aria-hidden="true" />
            {jotCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] flex items-center justify-center rounded-full bg-amber-500 text-white text-[9px] font-bold leading-none px-0.5">
                {jotCount}
              </span>
            )}
          </button>
          <button
            onClick={onMemosOpen}
            className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label="Memos"
            title="Memos"
          >
            <StickyNote className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          {/* #1764 OT-17: the Export dialog was reachable only from the full rail, so every
              route on this one — the conversation and document workbenches (the observation
              workbench uses the full rail), a dataset's Data and Variables views, Text Coding,
              the Codebook page and the Canvas — had no way to it (no shortcut either).
              Icon-only, like its peers.
              Named for the dialog it opens, not a bare "Export": Text Coding's own *Export*
              (that view's CSV) and the Canvas's *Export* menu sit on these same routes, and
              two same-named buttons doing different things read as duplicates (the review). */}
          <button
            onClick={onExportOpen}
            className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label={EXPORT_PROJECT_DATA}
            title={EXPORT_PROJECT_DATA}
          >
            <FileOutput className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          {/* #407: compact-layout Participants entry (icon-only, like its peers) */}
          {projectBase && (
            <Link
              to={`${projectBase}/participants`}
              className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
              aria-label="Participants"
              title="Participants"
            >
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          )}
          <button
            onClick={toggleTheme}
            className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
          <UpdateStatusBadge />
          <BackupStatusBadge />
          <HelpMenu />
          <Link
            to="/settings"
            className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label="Settings"
            title="Settings"
          >
            <Settings className="w-3.5 h-3.5" />
          </Link>
          <UserMenu />
        </div>
      </nav>
    )
  }

  return (
    <nav
      role="navigation"
      aria-label="Project workspaces"
      className="bg-[hsl(var(--mm-chrome))] shrink-0"
    >
      {/* Row 1: Breadcrumbs + utilities */}
      <div className={`flex items-center h-[38px] px-4 border-b border-white/[0.07] ${RAIL_CONTAINER}`}>
        <Link to="/" className={`shrink-0 rounded ${FOCUS_RING}`}>
          <MMLogo size={28} />
        </Link>
        <span className="text-white/20 mx-2 shrink-0">/</span>
        {/* #718: ONE element absorbs the pressure. Without a designated flexible
            child every item is rigid, so the row cannot shrink and the DOCUMENT
            grows instead — measured at 653px against a 625px viewport even after
            the labels collapsed. The breadcrumb is the right one to give: it is
            already truncating, and losing characters from a path is cheaper than
            losing a control. */}
        {/* 🔴 **`overflow-hidden` IS HALF THE FIX AND `min-w-0` ON THE CRUMBS IS THE
            OTHER (#937).** This container was already `min-w-0 flex-1` — #830(a)'s
            designated flexible child, doing its job — but each crumb below sat in a
            wrapper with flexbox's default `min-width: auto`, so the CONTENT refused to
            shrink below its intrinsic width and spilled out of a parent that did not
            clip. Measured at 640×360: the crumb *Documents* ran 274–347 while the
            action cluster starts at 276, painting over *Search* and *Participants*.
            🔴 **This is why #830(a)/#899's `scrollWidth` read ZERO here.** The row does
            not overflow, because the two children OVERLAP — the crumb spills past its
            own parent into a sibling that begins exactly where that parent ends. **An
            overflow metric cannot see an overlap** (#894's lesson on the other axis),
            so verify this one with element BOXES, never `scrollWidth`.
            ⚠️ **Both halves are load-bearing, and #894 refuted each alone:** granting
            the collapse without an overflow turns a spill into an overlap, which reads
            as corrupted text rather than as clipped text; clipping without granting the
            collapse just amputates the crumb instead of ellipsizing it. */}
        <div className="flex items-center min-w-0 flex-1 overflow-hidden">
        <Link
          to="/"
          className={`shrink-0 text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] text-sm transition-colors rounded ${FOCUS_RING}`}
        >
          Projects
        </Link>

        {breadcrumbs.filter(c => c.label).map((crumb) => (
          <span key={crumb.to || crumb.label} className="flex items-center min-w-0">
            {/* `shrink-0` so the path structure survives the squeeze — the
                CHARACTERS are what should be spent, not the separators that say
                this is a path at all. */}
            <span className="text-white/20 mx-2 shrink-0">/</span>
            {crumb.to ? (
              <Link
                to={crumb.to}
                title={crumb.label}
                className={`text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] text-sm transition-colors truncate max-w-[110px] xl:max-w-[200px] rounded ${FOCUS_RING}`}
              >
                {crumb.label}
              </Link>
            ) : (
              <span className="text-[hsl(var(--mm-chrome-text))] text-sm font-medium truncate max-w-[110px] xl:max-w-[200px]" title={crumb.label}>
                {crumb.label}
              </span>
            )}
          </span>
        ))}
        </div>

        <div className="ml-auto shrink-0 flex items-center gap-1 xl:gap-1.5">
          <button
            onClick={onSearchOpen}
            className={`inline-flex items-center gap-1.5 bg-white/[0.06] border border-white/[0.07] rounded-[5px] px-2 xl:px-3 py-1 text-xs text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] hover:bg-white/[0.1] transition-colors ${FOCUS_RING}`}
            title="Search (Ctrl+K)"
          >
            {/* #394: no aria-label — the accessible name comes from the visible text
                so it can't mismatch (WCAG 2.5.3 label-in-name). ⚠️ That name is now
                "Search", not "Search Ctrl+K": #718 made the shortcut hint aria-hidden
                (it is decoration, and `hidden` is right for decoration) and put the
                word behind RAIL_LABEL, which is `sr-only` — so the name survives at
                every width while only the pixels collapse. */}
            <Search className="w-3 h-3" aria-hidden="true" />
            <span className={RAIL_LABEL}>Search</span>
            <kbd className="ml-1 text-[10px] hidden xl:inline" aria-hidden="true">Ctrl+K</kbd>
          </button>
          {/* #407: the participant spine needs a global nav entry — it was
              reachable only from the Overview button or by URL. */}
          {projectBase && (
            <Link
              to={`${projectBase}/participants`}
              className={`inline-flex items-center gap-1.5 bg-white/[0.06] border border-white/[0.07] rounded-[5px] px-2 xl:px-3 py-1 text-xs text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] hover:bg-white/[0.1] transition-colors ${FOCUS_RING}`}
              title="Participants"
            >
              <Users className="w-3 h-3" aria-hidden="true" />
              <span className={RAIL_LABEL}>Participants</span>
            </Link>
          )}
          <button
            onClick={onMemosOpen}
            className={`inline-flex items-center gap-1.5 bg-white/[0.06] border border-white/[0.07] rounded-[5px] px-2 xl:px-3 py-1 text-xs text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] hover:bg-white/[0.1] transition-colors ${FOCUS_RING}`}
            aria-label="Memos"
            title="Memos"
          >
            <StickyNote className="w-3 h-3" aria-hidden="true" />
            <span className={RAIL_LABEL}>Memos</span>
          </button>
          <button
            onClick={onScratchpadToggle}
            className={`relative inline-flex items-center gap-1.5 bg-white/[0.06] border border-white/[0.07] rounded-[5px] px-2 xl:px-3 py-1 text-xs text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] hover:bg-white/[0.1] transition-colors ${FOCUS_RING}`}
            aria-label={jotLabel}
            title="Jot a thought"
          >
            <PenLine className="w-3 h-3" aria-hidden="true" />
            <span className={RAIL_LABEL}>Jot</span>
            {jotCount > 0 && (
              <span className="min-w-[16px] h-[16px] flex items-center justify-center rounded-full bg-amber-500 text-white text-[10px] font-bold leading-none px-1">
                {jotCount}
              </span>
            )}
          </button>
          <button
            onClick={onExportOpen}
            className={`inline-flex items-center gap-1.5 bg-white/[0.06] border border-white/[0.07] rounded-[5px] px-2 xl:px-3 py-1 text-xs text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] hover:bg-white/[0.1] transition-colors ${FOCUS_RING}`}
            aria-label={EXPORT_PROJECT_DATA}
            title={EXPORT_PROJECT_DATA}
          >
            <FileOutput className="w-3 h-3" aria-hidden="true" />
            <span className={RAIL_LABEL}>Export</span>
          </button>
          <button
            onClick={toggleTheme}
            className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
          <UpdateStatusBadge />
          <BackupStatusBadge />
          <HelpMenu />
          <Link
            to="/settings"
            className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
            aria-label="Settings"
            title="Settings"
          >
            <Settings className="w-3.5 h-3.5" />
          </Link>
          <UserMenu />
        </div>
      </div>

      {/* Row 2: Workspace tabs */}
      <div className="flex items-end h-10 px-4 gap-1">
        {tabs.map(tab => {
          const isActive = tab.id === activeWorkspace
          const hasDropdown = TABS_WITH_DROPDOWNS.has(tab.id)
          const tabLink = (
            <Link
              to={`${projectBase}/${tab.path}`}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-t-lg text-sm transition-colors ${FOCUS_RING} ${
                isActive
                  ? `bg-[hsl(var(--mm-bg))] ${tab.accent} font-medium`
                  : 'text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))]'
              }`}
              aria-current={isActive ? 'page' : undefined}
            >
              <tab.icon className="w-3.5 h-3.5" aria-hidden="true" />
              <span className={TAB_LABEL}>{tab.label}</span>
              {tab.count !== undefined && tab.count > 0 && (
                <span className={`text-xs font-mono tabular-nums rounded-full ${TAB_COUNT_LABEL} ${
                  isActive ? `bg-white/20 ${tab.accent}` : 'bg-white/10 text-[hsl(var(--mm-chrome-text-muted))]'
                }`}>
                  {tab.count}
                </span>
              )}
            </Link>
          )

          if (hasDropdown && projectBase) {
            return (
              <TabDropdown key={tab.id} tabId={tab.id} projectBase={projectBase} summary={summary}>
                {tabLink}
              </TabDropdown>
            )
          }

          return <span key={tab.id}>{tabLink}</span>
        })}
      </div>
    </nav>
  )
}


// ── Tab Dropdown ─────────────────────────────────────────────────────────────

const DROPDOWN_ITEM = 'flex items-center gap-2 w-full px-3 py-1.5 text-[13px] rounded-sm text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] hover:bg-white/[0.08] transition-colors cursor-pointer text-left'
const DROPDOWN_SEPARATOR = 'my-1 border-t border-white/[0.07]' // used with role="separator"

function TabDropdown({
  tabId,
  projectBase,
  summary,
  children,
}: {
  tabId: string
  projectBase: string
  summary: ProjectSummary | undefined
  children: React.ReactNode
}) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const openTimerRef = useRef<number>(undefined)
  const closeTimerRef = useRef<number>(undefined)
  const containerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Check for pointer device support (hover-capable)
  const supportsHover = useRef(
    typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches
  )

  const handleEnter = useCallback(() => {
    if (!supportsHover.current) return
    clearTimeout(closeTimerRef.current)
    openTimerRef.current = window.setTimeout(() => setOpen(true), 200)
  }, [])

  const handleLeave = useCallback(() => {
    if (!supportsHover.current) return
    clearTimeout(openTimerRef.current)
    closeTimerRef.current = window.setTimeout(() => setOpen(false), 300)
  }, [])

  // Close on Escape (scoped to container to avoid interfering with other listeners)
  // Close on outside click
  useEffect(() => {
    if (!open) return
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handleClick)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handleClick)
    }
  }, [open])

  // Focus first menu item when dropdown opens
  useEffect(() => {
    if (!open) return
    requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')
      first?.focus()
    })
  }, [open])

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      clearTimeout(openTimerRef.current)
      clearTimeout(closeTimerRef.current)
    }
  }, [])

  const go = useCallback((path: string) => {
    setOpen(false)
    navigate(path)
  }, [navigate])

  // Keyboard navigation within the menu
  const handleMenuKeyDown = useCallback((e: React.KeyboardEvent) => {
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')
    if (!items?.length) return

    const currentIndex = Array.from(items).indexOf(e.target as HTMLElement)

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = currentIndex < items.length - 1 ? currentIndex + 1 : 0
      items[next].focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const prev = currentIndex > 0 ? currentIndex - 1 : items.length - 1
      items[prev].focus()
    } else if (e.key === 'Home') {
      e.preventDefault()
      items[0].focus()
    } else if (e.key === 'End') {
      e.preventDefault()
      items[items.length - 1].focus()
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }, [])

  // Inject aria-haspopup and aria-expanded onto the trigger element
  const trigger = isValidElement(children)
    ? cloneElement(children as React.ReactElement<Record<string, unknown>>, {
        'aria-haspopup': 'menu' as const,
        'aria-expanded': open,
      })
    : children

  return (
    <div
      ref={containerRef}
      className="relative"
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      {trigger}
      {open && (
        <div
          ref={menuRef}
          className="absolute top-full left-0 z-[100] pt-0.5"
          onMouseEnter={handleEnter}
          onMouseLeave={handleLeave}
        >
          {/* #2042: the menu's own arrows, Home, End and Tab first, then every other bare key
            * stays in the menu — a digit pressed on an item coded the passage behind it. Escape
            * still reaches the `document` listener above, which closes the menu. */}
          <div
            className="min-w-[200px] rounded-md border border-white/[0.12] bg-[hsl(var(--mm-chrome))] shadow-lg py-1"
            role="menu"
            tabIndex={-1}
            aria-label={`${tabId} quick navigation`}
            onKeyDown={overlayKeyDown(handleMenuKeyDown)}
          >
            {tabId === 'conversations' && (
              <ConversationsDropdown projectBase={projectBase} summary={summary} go={go} />
            )}
            {tabId === 'datasets' && (
              <DatasetsDropdown projectBase={projectBase} summary={summary} go={go} />
            )}
            {tabId === 'documents' && (
              <DocumentsDropdown projectBase={projectBase} summary={summary} go={go} />
            )}
            {tabId === 'observations' && (
              <ObservationsDropdown projectBase={projectBase} summary={summary} go={go} />
            )}
            {tabId === 'analysis' && (
              <AnalysisDropdown projectBase={projectBase} go={go} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function ConversationsDropdown({
  projectBase,
  summary,
  go,
}: {
  projectBase: string
  summary: ProjectSummary | undefined
  go: (path: string) => void
}) {
  return (
    <>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/conversations`)}>
        <MessageSquare className="w-3 h-3" /> All Conversations
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/conversations/import`)}>
        <FileInput className="w-3 h-3" /> Import
      </button>
      {summary && summary.recent_conversations.length > 0 && (
        <>
          <div className={DROPDOWN_SEPARATOR} role="separator" />
          <div className="px-3 py-1 text-[11px] font-medium text-white/30 uppercase tracking-wider" role="presentation">
            Recent
          </div>
          {summary.recent_conversations.map(c => (
            <button
              key={c.id}
              role="menuitem"
              className={DROPDOWN_ITEM}
              onClick={() => go(`${projectBase}/conversations/${c.id}`)}
              /* #351/#352: counts now exclude facilitator turns. aria-label
               * carries the participant qualifier so screen readers don't
               * announce a bare ratio without context. */
              aria-label={`${c.name}: ${c.coded_segment_count} of ${c.segment_count} participant segments coded`}
              title="Facilitator segments are excluded from coding progress."
            >
              <span className="truncate flex-1">{c.name}</span>
              <span className="text-[11px] text-white/30 font-mono tabular-nums shrink-0">
                {c.coded_segment_count}/{c.segment_count}
              </span>
            </button>
          ))}
        </>
      )}
    </>
  )
}

function DatasetsDropdown({
  projectBase,
  summary,
  go,
}: {
  projectBase: string
  summary: ProjectSummary | undefined
  go: (path: string) => void
}) {
  return (
    <>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/datasets`)}>
        <Table2 className="w-3 h-3" /> All Datasets
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/datasets/import`)}>
        <FileInput className="w-3 h-3" /> Import
      </button>
      <div className={DROPDOWN_SEPARATOR} role="separator" />
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/datasets/variable-groups`)}>
        <Package className="w-3 h-3" /> Variable Groups
      </button>
      {summary && (summary.open_ended_columns ?? 0) > 0 && (
        <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/datasets/text-coding`)}>
          <MessageSquareText className="w-3 h-3" /> Code Text
        </button>
      )}
      {summary && summary.recent_datasets.length > 0 && (
        <>
          <div className={DROPDOWN_SEPARATOR} role="separator" />
          <div className="px-3 py-1 text-[11px] font-medium text-white/30 uppercase tracking-wider" role="presentation">
            Recent
          </div>
          {summary.recent_datasets.map(d => (
            <button
              key={d.id}
              role="menuitem"
              className={DROPDOWN_ITEM}
              onClick={() => go(`${projectBase}/datasets/${d.id}`)}
            >
              <span className="truncate flex-1">{d.name}</span>
              <span className="text-[11px] text-white/30 font-mono tabular-nums shrink-0">
                {d.row_count} rows
              </span>
            </button>
          ))}
        </>
      )}
    </>
  )
}

function DocumentsDropdown({
  projectBase,
  summary,
  go,
}: {
  projectBase: string
  summary: ProjectSummary | undefined
  go: (path: string) => void
}) {
  return (
    <>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/documents`)}>
        <FileText className="w-3 h-3" /> All Documents
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/documents/import`)}>
        <FileInput className="w-3 h-3" /> Import
      </button>
      {summary && summary.recent_documents && summary.recent_documents.length > 0 && (
        <>
          <div className={DROPDOWN_SEPARATOR} role="separator" />
          <div className="px-3 py-1 text-[11px] font-medium text-white/30 uppercase tracking-wider" role="presentation">
            Recent
          </div>
          {summary.recent_documents.map(d => (
            <button
              key={d.id}
              role="menuitem"
              className={DROPDOWN_ITEM}
              onClick={() => go(`${projectBase}/documents/${d.id}`)}
            >
              <span className="truncate flex-1">{d.name}</span>
              <span className="text-[11px] text-white/30 font-mono tabular-nums shrink-0">
                {d.coded_segment_count}/{d.segment_count}
              </span>
            </button>
          ))}
        </>
      )}
    </>
  )
}

function ObservationsDropdown({
  projectBase,
  summary,
  go,
}: {
  projectBase: string
  summary: ProjectSummary | undefined
  go: (path: string) => void
}) {
  return (
    <>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/observations`)}>
        <Video className="w-3 h-3" /> All Observations
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/observations/import`)}>
        <FileInput className="w-3 h-3" /> Import
      </button>
      {summary && summary.recent_observations && summary.recent_observations.length > 0 && (
        <>
          <div className={DROPDOWN_SEPARATOR} role="separator" />
          <div className="px-3 py-1 text-[11px] font-medium text-white/30 uppercase tracking-wider" role="presentation">
            Recent
          </div>
          {summary.recent_observations.map(o => (
            <button
              key={o.id}
              role="menuitem"
              className={DROPDOWN_ITEM}
              onClick={() => go(`${projectBase}/observations/${o.id}`)}
            >
              <span className="truncate flex-1">{o.name}</span>
              <span className="text-[11px] text-white/30 font-mono tabular-nums shrink-0">
                {o.coded_segment_count}/{o.segment_count}
              </span>
            </button>
          ))}
        </>
      )}
    </>
  )
}

/** Exported for `AnalysisHubPage.test.tsx`: the Analysis page has a card for each of these. */
export function AnalysisDropdown({
  projectBase,
  go,
}: {
  projectBase: string
  go: (path: string) => void
}) {
  return (
    <>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/analysis/qualitative`)}>
        <Search className="w-3 h-3" /> Qualitative
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/analysis/quantitative`)}>
        <TrendingUp className="w-3 h-3" /> Quantitative
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/analysis/codebook`)}>
        <BookOpen className="w-3 h-3" /> Codebook
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/analysis/ratings`)}>
        <Gauge className="w-3 h-3" /> Ratings
      </button>
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/analysis/canvas`)}>
        <Palette className="w-3 h-3" /> Canvas
      </button>
      <div className={DROPDOWN_SEPARATOR} role="separator" />
      {/* Queue row 49. In the ANALYSIS menu rather than under a source tab,
          because a coding import is about CODES and CODERS rather than about
          one kind of material — it reaches transcripts, documents, clips and
          survey responses from a single screen. The other four Import items
          each add MATERIAL; this one adds judgements about material already
          here, which is why it is separated rather than listed beside them. */}
      <button role="menuitem" className={DROPDOWN_ITEM} onClick={() => go(`${projectBase}/coding-import`)}>
        <FileInput className="w-3 h-3" /> Import codings…
      </button>
    </>
  )
}


/** Exported for its test. */
export function HelpMenu() {
  // #411: the one global help affordance — a quiet popover, not a tour.
  // Content is in-app (the desktop posture must not depend on the network), the
  // worked example included: it sent people to the website for it (#1868 a).
  const [open, setOpen] = useState(false)
  const { openExample, openingExample } = useOpenExampleProject()
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false)
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  return (
    // #2223: the stop is on the element that holds the BUTTON too. Opened by mouse, the keyboard is still on
    // the button, and a digit coded the passage behind the open panel. `tabIndex={-1}` on the panel is the
    // other half: without it a click on its words leaves the keyboard on the page.
    <div ref={menuRef} className="relative" onKeyDown={open ? keepKeyInOverlayExcept('?') : undefined}>
      <button
        onClick={() => setOpen(v => !v)}
        className={`p-2 rounded text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Help and getting started"
        title="Help & getting started"
      >
        <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      {open && (
        // #2042: a bare key pressed in the panel stays in it — a digit on its link coded the
        // passage behind it — except `?`, which the panel's last line tells the reader to press.
        // Escape still reaches the `document` listener above, which closes the panel.
        <div
          role="dialog"
          tabIndex={-1}
          aria-label="Getting started"
          onKeyDown={keepKeyInOverlayExcept('?')}
          // Capped to a short window, where its last lines ran off the bottom (640×360: 390 px tall).
          className="absolute right-0 top-full mt-1 w-80 max-h-[calc(100dvh-4rem)] overflow-y-auto rounded-md border border-white/[0.1] bg-[hsl(var(--mm-chrome))] shadow-lg z-50 p-3 text-left"
        >
          <div className="text-xs font-semibold text-[hsl(var(--mm-chrome-text))] mb-1.5">
            Getting started
          </div>
          <p className="text-[11px] leading-relaxed text-[hsl(var(--mm-chrome-text-muted))] mb-2">
            Mixed Measures keeps qualitative and quantitative work in one project.
            A typical flow:
          </p>
          <ol className="text-[11px] leading-relaxed text-[hsl(var(--mm-chrome-text-muted))] list-decimal pl-4 space-y-0.5 mb-2">
            <li>Import transcripts, documents, or survey CSVs from each workspace tab</li>
            <li>Build a codebook and code your conversations and documents</li>
            <li>Link speakers and dataset records to participants — one person, all their data</li>
            <li>Analyze: charts, statistics, and qualitative patterns</li>
            <li>Compose findings on the Canvas and export</li>
          </ol>
          <p className="text-[11px] leading-relaxed text-[hsl(var(--mm-chrome-text-muted))] mb-2">
            Prefer to explore first? The Ferncrest example is a finished study, with invented
            data. It opens as a project of its own.{' '}
            <button
              type="button"
              onClick={() => { void openExample().then(opened => { if (opened) setOpen(false) }) }}
              aria-disabled={openingExample || undefined}
              aria-busy={openingExample || undefined}
              className={`rounded-sm text-[hsl(var(--mm-chrome-text))] underline underline-offset-2 hover:opacity-80 aria-busy:cursor-wait aria-busy:opacity-50 ${FOCUS_RING}`}
            >
              {openingExample ? 'Opening the example…' : 'Open the example project'}
            </button>
          </p>
          <p className="text-[11px] leading-relaxed text-[hsl(var(--mm-chrome-text-muted))] mb-2">
            Publishing with Mixed Measures? Copy a citation for the version you analyzed
            with from{' '}
            <Link
              to="/settings"
              onClick={() => setOpen(false)}
              className="text-[hsl(var(--mm-chrome-text))] underline underline-offset-2 hover:opacity-80"
            >
              Settings → About &amp; citation
            </Link>
            .
          </p>
          <p className="text-[11px] text-[hsl(var(--mm-chrome-text-muted))]">
            Press <kbd className="px-1 rounded bg-white/[0.08] text-[10px]">?</kbd> for keyboard
            shortcuts, <kbd className="px-1 rounded bg-white/[0.08] text-[10px]">Ctrl+K</kbd> to search.
          </p>
        </div>
      )}
    </div>
  )
}


export function UserMenu() {
  // Track J · J1: a passwordless coder roster. The menu surfaces the active coder,
  // lets you switch to (or create) another, and links to Settings. Attribution /
  // who-coded-what reads the active coder; switching re-points it server-side.
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)

  const closeMenu = useCallback(() => {
    setOpen(false)
    setCreating(false)
    setNewName('')
  }, [])

  const { coders, selectableCoders, multiCoder, multiHumanCoder } = useCoders()

  // #3 — per-source "coded here" markers in the switcher. The TopRail is global,
  // so this only scopes to a single conversation/document we can read from the
  // route (on Overview/Analysis there's no source). Dataset/text-coding is deferred:
  // its coverage keys on text columns, which aren't in the URL.
  const location = useLocation()
  const convMatch = matchPath('/projects/:projectId/conversations/:conversationId', location.pathname)
  const docMatch = matchPath('/projects/:projectId/documents/:documentId', location.pathname)
  const conversationId = convMatch && /^\d+$/.test(convMatch.params.conversationId ?? '')
    ? Number(convMatch.params.conversationId) : undefined
  const documentId = docMatch && /^\d+$/.test(docMatch.params.documentId ?? '')
    ? Number(docMatch.params.documentId) : undefined
  const projMatch = matchPath('/projects/:projectId/*', location.pathname)
  const sourceProjectId = projMatch ? Number(projMatch.params.projectId) : undefined
  const inSource = conversationId != null || documentId != null

  // Blind mode hides colleague coding-presence (DEC-G). Mirror the #457 picklist:
  // the whole coverage UI is hidden while blind and returns on reveal — never leak
  // which colleagues coded a source while you're coding independently. Read the
  // flag fresh each render (not a useBlindMode instance) so a reveal/blind toggle
  // in the workbench is reflected the next time this transient menu opens.
  const revealed = sourceProjectId != null && user ? readRevealed(sourceProjectId, user.id) : false
  // 🔴 `multiHumanCoder`, mirroring `useBlindMode` exactly (#989). This is the
  // one place blindness is re-derived rather than read from the hook, so the two
  // must agree: gating on `multiCoder` would make the coverage menu believe it
  // was blind because a MACHINE coder exists, and silently withhold the
  // "coded here" markers on a single-researcher project.
  const blind = multiHumanCoder && !revealed
  const coverage = useCoderCoverage(
    sourceProjectId ?? 0,
    { conversationId, documentId },
    { enabled: open && inSource && multiCoder && !blind, rosterCoderIds: coders.map(c => c.id) },
  )
  const showCoverage = !blind && inSource && multiCoder && coverage.isLoaded
  // SLAB 3 OBLIGATION (Observations workbench): this is a TWO-way ternary, and an
  // observation route would fall through it and announce "this document". It
  // cannot lie today only because no observation DETAIL route exists yet — the
  // matchPath above simply never fires. When the workbench lands, this needs a
  // third arm AND `useCoderCoverage` needs an `observationId` (the service
  // `source_coder_coverage` already accepts one; the code-analysis ROUTER does
  // not expose it, so the arg is unreachable today). The query key must take it
  // too, or observations 5 and 9 collide on `[…, null, null, '']` and serve each
  // other's coverage (#454 family).
  const sourceNoun = conversationId != null ? 'this conversation' : 'this document'
  const rosterCodedCount = coders.filter(c => coverage.activeCoderIds.has(c.id)).length

  // #459/#460 — shared switch-with-confirm flow (also used by Settings + Dashboard).
  const { requestSwitch, dialog: switchDialog, switching } = useCoderSwitch({ onSwitched: closeMenu })

  // #530 — shared create flow (also used by Settings + the Dashboard switcher).
  const createMutation = useCreateCoder({
    onCreated: (coder) => {
      setNewName('')
      setCreating(false)
      // Creating a coder is already an explicit choice — skip the switch confirm.
      requestSwitch({ id: coder.id, username: coder.username }, { skipConfirm: true })
    },
  })

  useEffect(() => {
    if (!open) return
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) closeMenu()
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open, closeMenu])

  if (!user) return null

  // #989 — `selectableCoders`, never `coders`: the roster includes MACHINE coders
  // (their codings must be attributable) and `switch-coder` refuses them, so a
  // list built from the full roster offers an act the server 404s.
  const others = selectableCoders.filter(c => c.id !== user.id)
  const itemClass =
    'flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] hover:bg-white/[0.06] transition-colors'

  return (
    // #2223: as the *Help* panel's, above.
    <div ref={menuRef} className="relative" onKeyDown={open ? keepKeyInOverlay : undefined}>
      <button
        onClick={() => (open ? closeMenu() : setOpen(true))}
        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-xs text-[hsl(var(--mm-chrome-text-muted))] hover:text-[hsl(var(--mm-chrome-text))] transition-colors ${FOCUS_RING}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${user.username} — Coder menu`}
      >
        <span
          className="w-2 h-2 rounded-full flex-none"
          style={{ backgroundColor: coderColor({ id: user.id, display_color: user.display_color }) }}
          aria-hidden="true"
        />
        {/* 🔴 The name collapses below `sm`, and it is `sr-only` — NEVER
          * `hidden` (#717). Measured at the 625x345 CSS viewport a 1280x720
          * window has at 200% zoom: `scrollWidth` 667 against `clientWidth`
          * 610, so the page scrolled horizontally (WCAG 1.4.10 reflow).
          *
          * ⚠️ The obvious reading of #718 — "designate one flexible child" —
          * was ALREADY SATISFIED and is not the fix. The breadcrumb beside the
          * tabs carries `truncate min-w-0` and had already collapsed to 0px;
          * the row still overflowed because everything ELSE is fixed
          * (22 logo + 178 tabs + 12 chevron + 400 right group = 612 > 610
          * before padding). The only honest lever was to make some fixed
          * content smaller, and this label — capped at 80px inside a 128px
          * button — was the largest single item that costs nothing to hide.
          *
          * ⚠️ `sr-only` keeps it in the accessibility tree. The button also
          * carries an `aria-label`, so it would survive `hidden` too — but
          * `hidden` is the habit that leaves the NEXT such control nameless,
          * which is exactly what #717 was. */}
        {/* `truncate` lives in CODER_LABEL, on the same variant as `not-sr-only`
          * that would otherwise undo it (#899). `max-w-[80px]` stays here: it is a
          * cap `not-sr-only` does not touch. */}
        <span className={`max-w-[80px] ${CODER_LABEL}`}>{user.username}</span>
        <ChevronDown className="w-3 h-3" />
      </button>
      {open && (
        // #2042: a bare key pressed in the menu stays in it — a digit on *New coder* coded the
        // passage behind it. Escape still reaches the `document` listener above.
        <div
          role="menu"
          tabIndex={-1}
          onKeyDown={keepKeyInOverlay}
          className="absolute right-0 top-full mt-1 w-56 rounded-md border border-white/[0.1] bg-[hsl(var(--mm-chrome))] shadow-lg z-50 py-1"
        >
          <div className="px-3 py-1.5 text-[10px] text-[hsl(var(--mm-chrome-text-muted))]">
            Coding as <span className="font-medium text-[hsl(var(--mm-chrome-text))]">{user.username}</span>
          </div>
          {others.length > 0 && (
            <>
              <div role="separator" className="my-1 border-t border-white/[0.07]" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wide text-[hsl(var(--mm-chrome-text-muted))]/70">
                Switch coder
              </div>
              {showCoverage && (
                <div className="px-3 pb-1 -mt-0.5 text-[10px] text-[hsl(var(--mm-chrome-text-muted))]/70">
                  {rosterCodedCount} of {coders.length} coded {sourceNoun}
                  {coverage.extraCoders.length > 0 && ` · +${coverage.extraCoders.length} archived`}
                </div>
              )}
              {others.map(c => (
                <button
                  key={c.id}
                  role="menuitem"
                  onClick={() => requestSwitch({ id: c.id, username: c.username })}
                  disabled={switching}
                  className={itemClass}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full flex-none"
                    style={{ backgroundColor: coderColor(c) }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{c.username}</span>
                  {showCoverage && coverage.activeCoderIds.has(c.id) && (
                    <span
                      className="ml-auto text-[10px] text-emerald-400 whitespace-nowrap"
                      title={`${c.username} has coded ${sourceNoun}`}
                    >
                      coded here
                    </span>
                  )}
                </button>
              ))}
            </>
          )}
          <div role="separator" className="my-1 border-t border-white/[0.07]" />
          {creating ? (
            <form
              onSubmit={e => {
                e.preventDefault()
                const n = newName.trim()
                if (n) createMutation.mutate(n)
              }}
              className="px-3 py-1.5"
            >
              <input
                autoFocus
                value={newName}
                onChange={e => setNewName(e.target.value)}
                placeholder="New coder name…"
                maxLength={50}
                aria-label="New coder name"
                className={`w-full rounded bg-white/[0.06] px-2 py-1 text-xs text-[hsl(var(--mm-chrome-text))] placeholder:text-[hsl(var(--mm-chrome-text-muted))]/60 outline-none ${FOCUS_RING}`}
              />
            </form>
          ) : (
            <button role="menuitem" onClick={() => setCreating(true)} className={itemClass}>
              <UserPlus className="w-3 h-3" />
              New coder
            </button>
          )}
          <div role="separator" className="my-1 border-t border-white/[0.07]" />
          <Link role="menuitem" to="/settings" onClick={closeMenu} className={itemClass}>
            <Settings className="w-3 h-3" />
            Coder settings
          </Link>
        </div>
      )}
      {switchDialog}
    </div>
  )
}


/** Exported for its test (`BackupStatusBadge.test.tsx`); the rail is its only mount. */
export function BackupStatusBadge() {
  // #357: replace the amber-only-when-stale dot with an always-visible
  // Clock icon. Gray when fresh, amber when stale (>24h preserved).
  // Tooltip carries the full freshness text so researchers don't have to
  // visit Settings to know how recent their last backup is.
  const { data } = useQuery({
    queryKey: ['backup-status'],
    queryFn: backupApi.status,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  })
  if (!data) return null

  // #1186: `at 4:30 PM`, or `on Oct 16 at 4:30 PM` when not today — a bare time
  // read a projection days old (or past midnight) as a time today. Settings'
  // status line uses the same builder, so the two cannot disagree on the day.
  const next = data.next_backup_at ? nextBackupPhrase(data.next_backup_at) : null
  // #1738: a backup refused because the database failed its check outranks every
  // freshness answer — the backups shown as recent are the ones to restore, and an
  // automatic refusal reaches the screen only here and in Settings.
  const checkFailed = !!data.last_check_failure
  let tooltipText: string
  if (checkFailed) {
    tooltipText = CHECK_FAILURE_BADGE
  } else if (data.last_backup_at) {
    const rel = formatRelativeTime(data.last_backup_at)
    tooltipText = next
      ? `Last backup ${rel} · Next auto ${next}`
      : `Last backup ${rel}`
  } else if (backupFreshness(data) === 'none') {
    // #1210: with no backups yet the first automatic one is still due (#1186), and
    // Settings says when — the badge said only "No backups yet".
    tooltipText = next ? `No backups yet · First auto ${next}` : 'No backups yet'
  } else {
    // #1199: there ARE backups, all dated later than this computer's clock, so the
    // server gives no time — and "No backups yet", keyed on that null, was false.
    // Settings says the rest; the icon stays amber (`is_stale`).
    const ahead = 'Backup dates are ahead of this computer’s clock'
    tooltipText = next ? `${ahead} · Next auto ${next}` : ahead
  }

  const attention = data.is_stale || checkFailed
  const iconColorClass = attention
    ? 'text-amber-400'
    : 'text-[hsl(var(--mm-chrome-text-muted))]'

  return (
    <Link
      to="/settings"
      className={`p-2 rounded transition-colors ${FOCUS_RING}`}
      title={tooltipText}
      aria-label={tooltipText}
    >
      <Clock className={`w-3.5 h-3.5 ${iconColorClass}${attention ? ' animate-pulse' : ''}`} aria-hidden />
    </Link>
  )
}
