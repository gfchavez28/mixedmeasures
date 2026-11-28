import { Link } from 'react-router'
import { FOCUS_RING } from '@/lib/selection'
import { CircleArrowUp } from 'lucide-react'
import { useDesktopUpdates } from '@/hooks/useDesktopUpdates'

// FOCUS_RING is single-sourced in lib/selection.ts (#823f).

/**
 * TopRail auto-update indicator (#29 S3, D3 "notify, never force").
 *
 * Passive by design: it appears only while an update is downloading or staged —
 * or, on a notify-only Linux AppImage (#1446), while a new version is available to
 * download by hand — never interrupts, and clicking it just goes to Settings → Software update
 * where the actual controls live. Renders nothing in the browser / on servers /
 * on pre-updater desktop builds (no bridge) and in every quiet state — idle,
 * checking, error, unsupported all stay invisible here (Settings is where those
 * are explained).
 *
 * Dual-encoded like its BackupStatusBadge sibling: the title/aria-label text
 * carries the state; the icon color (muted while downloading, green when ready)
 * is a redundant cue only.
 */
export default function UpdateStatusBadge() {
  const { state } = useDesktopUpdates()
  if (!state) return null
  const available = state.notifyOnly === true && state.status === 'available'
  if (state.status !== 'downloading' && state.status !== 'downloaded' && !available) return null

  const ready = state.status === 'downloaded' || available
  const versionPart = state.version ? ` ${state.version}` : ''
  const label = available
    ? `Version${versionPart} available — open Settings for the download link`
    : ready
      ? `Update${versionPart} ready — open Settings to restart and install`
      : `Downloading update${versionPart}… ${state.percent}%`

  return (
    <Link
      to="/settings"
      className={`p-2 rounded transition-colors ${FOCUS_RING}`}
      title={label}
      aria-label={label}
    >
      <CircleArrowUp
        className={`w-3.5 h-3.5 ${
          ready ? 'text-emerald-400' : 'text-[hsl(var(--mm-chrome-text-muted))]'
        }`}
        aria-hidden
      />
    </Link>
  )
}
