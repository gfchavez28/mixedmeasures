import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CircleArrowUp, ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import { OutboundLink } from '@/components/OutboundLink'
import { toast } from 'sonner'
import { backupApi } from '@/lib/api'
import { serverDetailMessage } from '@/lib/api/error-utils'
import { CITATION_REPO_URL } from '@/lib/citation'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useDesktopUpdates } from '@/hooks/useDesktopUpdates'

// `as const` keeps the literal type, which `OutboundLink`'s https-only href requires (#1625).
const RELEASES_URL = `${CITATION_REPO_URL}/releases` as const

/**
 * Settings → "Software update" (#29 S3). Desktop-only: renders nothing without
 * the updater bridge (browser, server deploys, pre-1.2 desktop builds).
 *
 * Encodes the locked decisions:
 * - D3  notify-never-force — this section and the TopRail badge are the whole
 *   surface; downloads happen in the background and install on request or quit.
 * - D4  "Restart to update" takes a FRESH backup before asking main to install:
 *   a Windows quit hard-kills the backend (no shutdown backup), so the backup
 *   must land first — and it fails CLOSED (backup error ⇒ no install; the
 *   natural-quit install path remains as the fallback).
 * - D9  unsupported installs (dev run, Linux not started from its AppImage) get a
 *   link to the releases page instead of dead controls.
 * - #1446 a Linux AppImage is NOTIFY-ONLY: it checks, and a new version reads
 *   "available — download it from the releases page"; nothing downloads, and there
 *   is no restart to offer.
 * - D10 auto-check is a visible toggle, default ON, with the honest privacy
 *   sentence; "Check now" works even when the toggle is off.
 */
export default function SoftwareUpdateSection() {
  const { state, check, setAutoCheck, install } = useDesktopUpdates()
  const queryClient = useQueryClient()
  const [installing, setInstalling] = useState(false)

  if (!state) return null

  const handleInstall = async () => {
    // The refusal behind the button's `aria-disabled` (#1025).
    if (installing) return
    setInstalling(true)
    try {
      await backupApi.now()
      queryClient.invalidateQueries({ queryKey: ['backup-status'] })
      queryClient.invalidateQueries({ queryKey: ['backup-list'] })
    } catch (err) {
      toast.error(
        'Could not take a pre-update backup, so the update was not installed. Try again, or use Backup now above.',
        // #1025: the server says WHY, and the next step differs — a busy database
        // ("try again when that task has finished") is not a full disk.
        { description: serverDetailMessage(err) ?? undefined, duration: 10_000 },
      )
      setInstalling(false)
      return
    }
    const ok = await install()
    if (!ok) {
      // Nothing staged anymore (or main went away) — never restart into nothing.
      toast.error('The update is no longer ready to install. Check for updates again.')
      setInstalling(false)
    }
    // On success the app quits and installs — no state to reset.
  }

  const checking = state.status === 'checking'
  const downloading = state.status === 'downloading'
  const downloaded = state.status === 'downloaded'
  const notifyOnly = state.notifyOnly === true
  const available = notifyOnly && state.status === 'available'

  return (
    <section className="rounded-lg border border-mm-surface-border bg-mm-surface shadow-mm-card p-4">
      <h2 className="text-base font-semibold text-mm-text mb-1">Software update</h2>
      <p className="text-sm text-mm-text-muted">
        You're on version {__APP_VERSION__}.
      </p>

      {!state.supported ? (
        <p className="text-sm text-mm-text-muted mt-2">
          This installation can't update itself
          {' '}(for example, one not started from its AppImage file).
          Download new versions from the{' '}
          <OutboundLink
            href={RELEASES_URL}
            className="text-mm-green-text underline underline-offset-2 hover:opacity-80"
          >
            releases page
            <ExternalLink className="inline w-3 h-3 ml-0.5 align-baseline" aria-hidden="true" />
          </OutboundLink>
          .
        </p>
      ) : (
        <>
          {/* Status line — one message per state; idle needs none (the version
              line above is the message). Errors stay muted: offline is a normal
              state for this audience, never an alarm (D7). */}
          <div aria-live="polite">
            {checking && (
              <p className="text-sm text-mm-text-muted mt-2 flex items-center gap-1.5">
                <LoaderCircle className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                Checking for updates…
              </p>
            )}
            {downloading && (
              <p className="text-sm text-mm-text mt-2">
                Downloading version {state.version ?? '…'} in the background — {state.percent}%.
                You can keep working.
              </p>
            )}
            {downloaded && (
              <p className="text-sm text-mm-text mt-2 flex items-start gap-1.5">
                <CircleArrowUp
                  className="w-4 h-4 mt-0.5 shrink-0 text-[hsl(var(--mm-green))]"
                  aria-hidden="true"
                />
                <span>
                  Version {state.version ?? ''} is ready to install. It will install when
                  you restart now or the next time you quit.
                </span>
              </p>
            )}
            {available && (
              <p className="text-sm text-mm-text mt-2 flex items-start gap-1.5">
                <CircleArrowUp
                  className="w-4 h-4 mt-0.5 shrink-0 text-[hsl(var(--mm-green))]"
                  aria-hidden="true"
                />
                <span>
                  Version {state.version ?? ''} is available. Download it from the{' '}
                  <OutboundLink
                    href={RELEASES_URL}
                    className="text-mm-green-text underline underline-offset-2 hover:opacity-80"
                  >
                    releases page
                    <ExternalLink className="inline w-3 h-3 ml-0.5 align-baseline" aria-hidden="true" />
                  </OutboundLink>
                  {' '}and use it in place of this AppImage.
                </span>
              </p>
            )}
            {/* #554c: the full sentence comes from main, which is the only side that
                knows WHICH phase failed. This used to staple "If you're offline,
                that's fine" onto every message — so a download that died at 80% on a
                full disk gave the user advice for a network problem. Don't re-add a
                hardcoded tail here. */}
            {state.status === 'error' && (
              <p className="text-sm text-mm-text-muted mt-2">
                {state.message ||
                  "Could not check for updates. If you're offline, that's fine — it will try again later."}
              </p>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {/* `aria-disabled`, never `disabled`, while backing up (#1025, #965/#959
                §4): Chrome blurs a focused button that becomes disabled, and the
                backup takes tens of seconds on a large project. */}
            {downloaded && (
              <Button
                size="sm"
                onClick={() => void handleInstall()}
                aria-disabled={installing || undefined}
                aria-busy={installing || undefined}
                className="aria-busy:cursor-wait aria-busy:opacity-50"
              >
                {installing ? (
                  <LoaderCircle className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                ) : (
                  <CircleArrowUp className="w-3.5 h-3.5 mr-1.5" />
                )}
                {installing ? 'Backing up…' : 'Restart to update'}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void check()}
              disabled={checking || downloading || installing}
            >
              <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
              Check now
            </Button>
            <OutboundLink
              href={RELEASES_URL}
              className="inline-flex items-center gap-1 text-sm text-mm-text-muted hover:text-mm-text transition-colors"
            >
              Release notes
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </OutboundLink>
          </div>
          {downloaded && (
            <p className="text-xs text-mm-text-muted mt-2">
              A fresh backup is taken before the update installs.
            </p>
          )}
          {notifyOnly && (
            <p className="text-xs text-mm-text-muted mt-2">
              On Linux, Mixed Measures tells you about a new version but doesn't install it.
            </p>
          )}

          <div className="mt-3 pt-3 border-t border-mm-border-subtle">
            <label className="flex items-center gap-2 text-sm text-mm-text cursor-pointer select-none">
              <Checkbox
                checked={state.autoCheck}
                onCheckedChange={v => void setAutoCheck(v === true)}
              />
              Check for updates automatically
            </label>
            {/* #1288: it said the check sends "this app's version and platform …
                nothing else". electron-updater sends no version, and adds a random id
                it keeps per installation (`x-user-staging-id`, `.updaterId`) to every
                check — read in the installed package, 6.8.10. */}
            <p className="text-xs text-mm-text-muted mt-1.5">
              Checking asks github.com for the newest release. It sends no project
              data; the update library adds a random identifier for this installation.
            </p>
          </div>
        </>
      )}
    </section>
  )
}
