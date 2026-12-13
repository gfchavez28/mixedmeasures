import { forwardRef, useCallback, useImperativeHandle, useRef, useState, type RefObject } from 'react'
import { ChevronDown, Loader2, Maximize2, Pause, PictureInPicture2, Play, Undo2, Video, Volume2, VolumeX } from 'lucide-react'
import { mediaApi, type MediaOwnerKind } from '@/lib/api'
import { type TimelineUnit } from '@/lib/playback-utils'
import { SELECTED_SEGMENT } from '@/lib/selection'
import { cn, formatTimecode } from '@/lib/utils'
import TimelineScrubber from '@/components/TimelineScrubber'

/**
 * Video pane (V1 slab 4 — Layout A per the 2026-07-05 mockup): docks at the top
 * of the LEFT column, height-capped, code panel untouched in every state.
 *
 * ⚠️ Its only consumer is the OBSERVATION workbench — this docstring said
 * "conversation workbench" until 2026-08-02, which is where video coding was
 * first scoped, not where the pane landed. Conversations reach
 * `TimelineScrubber` directly through `TranscriptPanel`.
 *
 * Load-bearing DOM invariant: the <video> element is NEVER unmounted or
 * reparented across state changes — Chromium pauses a media element moved
 * between DOM parents. Collapse hides the well with display:none (audio
 * keeps playing — the "audio parity" listening mode); PiP restyles the SAME
 * well to position:fixed. All state changes are CSS-only.
 *
 * Persistence (mockup note 5): S/M/L + collapsed persist per conversation;
 * theater and PiP are temporary and never persist — Esc (via the workbench
 * keyboard layer's onEscapeOverlay) or the return controls restore the
 * previous docked size.
 *
 * #1952 — a DOCKED size is the most the well takes, not a fixed height: the
 * pane is the column's one part that gives way when the timeline, the clip
 * list and the rating strip below it need the room, down to a floor
 * (`DOCKED_WELL_MIN_HEIGHT`). MEASURED at 1366×768 with *M* chosen and a
 * scaled code applied: the strip had opened at 777–855 in a 768-px window
 * (0 of 3 ticks clickable, the clip list 0 px); with the well giving way it
 * is 168 px tall, the list keeps two rows and the strip is wholly on screen.
 * The pane's own minimum is stated in pixels because a column flexbox's
 * automatic minimum is the SUM of its children's bases (342 + 38 here), which
 * would never let it shrink; and it may not go below what it holds, or the
 * transport strip is drawn under the timeline (#894: a collapse with no floor
 * is an overlap). Theater, PiP and collapsed keep their fixed sizes.
 */

export type VideoPaneMode = 'collapsed' | 's' | 'm' | 'l' | 'theater' | 'pip'
type DockedSize = 's' | 'm' | 'l'

const WELL_HEIGHTS: Record<DockedSize, number> = { s: 282, m: 342, l: 412 }
/** #1952 — the least a docked well gives way to. */
export const DOCKED_WELL_MIN_HEIGHT = 150
/** The docked transport strip's height — its class is `h-[38px]`; the two
 *  must agree (`VideoPane.test.tsx` reads both). */
const TRANSPORT_STRIP_HEIGHT = 38
/** The docked pane's floor: the well's floor, the transport strip and the
 *  pane's 1-px bottom border (`box-sizing: border-box`). */
export const DOCKED_PANE_MIN_HEIGHT = DOCKED_WELL_MIN_HEIGHT + TRANSPORT_STRIP_HEIGHT + 1
/** #1760 CW-13 — theater is the temporary EXPANSION, so it is never smaller
 *  than the largest docked size. It was `min(500px, 55vh)`, which at a
 *  1280×720 window is 396 px: pressing it from L shrank the video. */
const THEATER_HEIGHT = `max(${WELL_HEIGHTS.l}px, min(560px, 70vh))`
const PERSISTABLE = new Set<VideoPaneMode>(['s', 'm', 'l', 'collapsed'])

function storageKey(ownerKind: MediaOwnerKind, ownerId: number) {
  // The kind is part of the key (slab 3c): conversation and observation ids are
  // independent sequences, so a bare id would share one persisted size across
  // two unrelated sources. Conversations keep the historical un-prefixed key so
  // existing preferences survive.
  return ownerKind === 'observation'
    ? `mm-video-pane-obs-${ownerId}`
    : `mm-video-pane-${ownerId}`
}

/**
 * #880 — below `md` the pane opens COLLAPSED, and only when nothing is stored.
 *
 * MEASURED at the 640×360 CSS viewport a 1280×720 window has at 200% zoom: the
 * docked pane is **381 px** tall inside a **209 px** content column, so it alone
 * exceeds the viewport and everything after it — the timeline, the clip list —
 * is pushed below the fold. The clip list's virtualiser mounted ZERO rows.
 *
 * ⚠️ A stored preference always wins, so this changes nothing for anyone who has
 * ever set a size; it only moves the FIRST-RUN default at a width where the old
 * default could not be used. The collapsed bar keeps the transport and its own
 * "Show video" control, so nothing becomes unreachable.
 */
function narrowViewport(): boolean {
  // `md` in Tailwind's default scale. Guarded: jsdom has no matchMedia.
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(max-width: 767px)').matches
  } catch {
    return false
  }
}

function readPersistedMode(ownerKind: MediaOwnerKind, ownerId: number): VideoPaneMode {
  try {
    const v = localStorage.getItem(storageKey(ownerKind, ownerId))
    if (v && PERSISTABLE.has(v as VideoPaneMode)) return v as VideoPaneMode
  } catch {
    // private mode — default below
  }
  return narrowViewport() ? 'collapsed' : 'm'
}

export interface VideoPaneHandle {
  /** Exit theater/PiP back to the previous docked size. True if an overlay was exited. */
  exitOverlay: () => boolean
}

interface VideoPaneProps {
  projectId: number
  /** The media owner. Kind is EXPLICIT (never inferred): conversation and
   * observation ids are bare numbers from independent sequences, so a
   * mis-wired call would stream a VALID but WRONG source. */
  ownerKind: MediaOwnerKind
  ownerId: number
  /** Media element ref shared with usePlayback (the pane's <video> assigns into it). */
  mediaRef: RefObject<HTMLVideoElement | HTMLAudioElement | null>
  /** Cache token for the stream URL (#549) — conversation.media_version. */
  mediaVersion: string | null
  /** All timeline units (unfiltered) — drives the scrubber's bounds. */
  segments: TimelineUnit[]
  mediaDuration: number | null
  /** Media sync offset (#564) — the scrubber needs it to know where the recording ends. */
  mediaOffset?: number
  isVbr: boolean
  isPlaying: boolean
  /** #564: the playhead is past the end of the recording — the video is parked
   *  and the transcript is rolling on its own. Explains the frozen frame. */
  isTranscriptOnly?: boolean
  isMediaReady: boolean
  isBuffering: boolean
  mediaError: string | null
  /** Transcript-domain playhead time for the scrubber/readout. */
  currentTime: number | null
  playbackSpeed: number
  onTogglePlayback: () => void
  onCycleSpeed: () => void
  /** Scrubber seek (transcript-domain) — same contract as the toolbar scrubber. */
  onTimeChange: (time: number) => void
  onPositionChange?: (position: number) => void
  /**
   * The host renders its own, wider seek surface directly below the pane (#662
   * — the Observations ClipTimeline). The DOCKED transport strip then shows a
   * time readout instead of a second slider, and the strip's remaining controls
   * keep their places.
   *
   * ⚠️ Scoped to the docked sizes on purpose. THEATER expands the well and
   * pushes the host's timeline out of reach, PiP floats free of it, and
   * COLLAPSED hides the video entirely — in all three the pane's own scrubber
   * is the only way to seek, so it stays.
   */
  hasExternalScrubber?: boolean
}

const VideoPane = forwardRef<VideoPaneHandle, VideoPaneProps>(function VideoPane(
  {
    projectId,
    ownerKind,
    ownerId,
    mediaRef,
    mediaVersion,
    segments,
    mediaDuration,
    mediaOffset = 0,
    isVbr,
    isPlaying,
    isTranscriptOnly = false,
    isMediaReady,
    isBuffering,
    mediaError,
    currentTime,
    playbackSpeed,
    onTogglePlayback,
    onCycleSpeed,
    onTimeChange,
    onPositionChange,
    hasExternalScrubber = false,
  },
  ref,
) {
  const [mode, setModeState] = useState<VideoPaneMode>(() => readPersistedMode(ownerKind, ownerId))
  const prevSizeRef = useRef<DockedSize>('m')
  const [muted, setMuted] = useState(false)
  // PiP drag offset from the anchored bottom-right position.
  const [pipOffset, setPipOffset] = useState({ x: 0, y: 0 })
  const dragStartRef = useRef<{ pointerX: number; pointerY: number; x: number; y: number } | null>(null)

  const setMode = useCallback(
    (next: VideoPaneMode) => {
      setModeState(prev => {
        if (prev === 's' || prev === 'm' || prev === 'l') prevSizeRef.current = prev
        return next
      })
      if (PERSISTABLE.has(next)) {
        try {
          localStorage.setItem(storageKey(ownerKind, ownerId), next)
        } catch {
          // session-only
        }
      }
      if (next !== 'pip') setPipOffset({ x: 0, y: 0 })
    },
    [ownerKind, ownerId],
  )

  // NOTE: the mounting surface keys this component by owner id, so a
  // conversation switch remounts it — the useState initializer re-reads the
  // persisted size and theater/PiP state naturally drops.

  const restorePrevSize = useCallback(() => setMode(prevSizeRef.current), [setMode])

  useImperativeHandle(
    ref,
    () => ({
      exitOverlay: () => {
        if (mode === 'theater' || mode === 'pip') {
          restorePrevSize()
          return true
        }
        return false
      },
    }),
    [mode, restorePrevSize],
  )

  // muted is React-controlled on the <video> element, so it can never desync.
  const toggleMute = useCallback(() => setMuted(m => !m), [])

  // PiP drag-to-reposition (mockup note 4): pointer-drag on the video area.
  const handlePipPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (mode !== 'pip') return
      if ((e.target as HTMLElement).closest('button, [role="slider"]')) return
      dragStartRef.current = { pointerX: e.clientX, pointerY: e.clientY, ...pipOffset }
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    },
    [mode, pipOffset],
  )
  const handlePipPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current
    if (!start) return
    setPipOffset({ x: start.x + (e.clientX - start.pointerX), y: start.y + (e.clientY - start.pointerY) })
  }, [])
  const handlePipPointerUp = useCallback(() => {
    dragStartRef.current = null
  }, [])

  const isCollapsed = mode === 'collapsed'
  const isPip = mode === 'pip'
  const isDocked = mode === 's' || mode === 'm' || mode === 'l'
  const dockedSize: DockedSize = mode === 's' || mode === 'l' ? mode : 'm'
  const wellHeight: string | number =
    mode === 'theater' ? THEATER_HEIGHT : isPip ? 180 : WELL_HEIGHTS[dockedSize]

  const playDisabled = !isMediaReady || !!mediaError

  const scrubber = (
    <TimelineScrubber
      segments={segments}
      currentTime={currentTime}
      onTimeChange={onTimeChange}
      onPositionChange={onPositionChange}
      mediaDuration={mediaDuration}
      mediaOffset={mediaOffset}
      isVbr={isVbr}
      className="flex-1"
    />
  )

  /**
   * What the docked strip shows in the scrubber's place when the host owns a
   * wider one (#662). It keeps the two things the slider was really carrying —
   * where you are, and how long the recording is — and keeps `flex-1` so the
   * controls to its right do not slide leftward.
   */
  const timeReadout = (
    <span className="flex-1 flex items-center gap-1.5 text-[11px] tabular-nums text-mm-text-secondary">
      <span className="font-medium text-mm-text">{formatTimecode(currentTime ?? 0)}</span>
      {mediaDuration != null && (
        <>
          <span className="text-mm-text-faint">/</span>
          <span className="text-mm-text-faint">{formatTimecode(mediaDuration)}</span>
        </>
      )}
    </span>
  )

  const playButton = (extraClass?: string) => (
    <button
      type="button"
      onClick={onTogglePlayback}
      disabled={playDisabled}
      aria-label={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
      title={
        mediaError ? 'Video unavailable — this codec can’t play in-browser' :
        playDisabled ? 'Loading video...' :
        isPlaying ? 'Pause (Space)' : 'Play (Space)'
      }
      className={cn(
        'w-7 h-7 rounded-md inline-flex items-center justify-center text-mm-text-secondary hover:bg-mm-surface-hover disabled:opacity-40 disabled:pointer-events-none flex-shrink-0',
        extraClass,
      )}
    >
      {isBuffering ? <Loader2 className="w-4 h-4 animate-spin" /> : isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
    </button>
  )

  return (
    <div
      data-video-pane
      // #1952: docked, the pane is a column that may shrink to its stated floor
      // (the docstring); every other mode keeps its size.
      className={cn('bg-mm-surface border-b border-mm-border-medium', isDocked ? 'flex flex-col' : 'flex-shrink-0')}
      style={isDocked ? { minHeight: DOCKED_PANE_MIN_HEIGHT } : undefined}
    >
      {/* The well — docked, floating (PiP), or display:none (collapsed).
        * ONE element for the life of the pane; the <video> inside never
        * unmounts, so playback survives every state change. */}
      <div
        className={cn(
          isCollapsed && 'hidden',
          !isCollapsed && !isPip && 'relative w-full flex items-center justify-center overflow-hidden bg-[hsl(var(--mm-media-well))]',
          isPip &&
            'fixed z-50 w-80 flex items-center justify-center overflow-hidden rounded-lg border border-mm-border-medium shadow-2xl bg-[hsl(var(--mm-media-well))] cursor-grab active:cursor-grabbing',
        )}
        style={{
          // #1952: a docked size is the well's BASIS — the most it takes —
          // and it gives way down to the floor; theater and PiP are fixed.
          ...(isDocked
            ? { flex: `0 1 ${WELL_HEIGHTS[dockedSize]}px`, minHeight: DOCKED_WELL_MIN_HEIGHT }
            : { height: isCollapsed ? undefined : wellHeight }),
          ...(isPip
            ? { right: 16, bottom: 48, transform: `translate(${pipOffset.x}px, ${pipOffset.y}px)` }
            : {}),
        }}
        onPointerDown={handlePipPointerDown}
        onPointerMove={handlePipPointerMove}
        onPointerUp={handlePipPointerUp}
      >
        {/* No <track> captions: the synced transcript IS the caption surface (transcript-first design). */}
        {/* mediaVersion in the URL (#549): a replaced recording changes the
          * src, which re-runs the media load algorithm — the SAME element
          * reloads in place (the never-unmount invariant holds; pane
          * size/PiP state survive a replace). */}
        <video
          ref={mediaRef as RefObject<HTMLVideoElement>}
          src={mediaApi.getStreamUrl(projectId, ownerKind, ownerId, mediaVersion)}
          preload="metadata"
          playsInline
          muted={muted}
          className="h-full max-w-full"
          onClick={onTogglePlayback}
        />

        {/* paused-state play disc */}
        {!isPlaying && !mediaError && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <button
              type="button"
              onClick={onTogglePlayback}
              disabled={playDisabled}
              aria-label="Play video"
              className="pointer-events-auto rounded-full bg-mm-surface/90 text-mm-text shadow-lg flex items-center justify-center disabled:opacity-50"
              style={{ width: 52, height: 52 }}
            >
              {isMediaReady ? <Play className="w-5 h-5 ml-0.5" /> : <Loader2 className="w-5 h-5 animate-spin" />}
            </button>
          </div>
        )}

        {/* #564: past the end of the recording the video sits frozen on its last
          * frame while the transcript rolls on. A frozen picture with a moving
          * transcript reads as a stall — say what is actually happening. */}
        {isTranscriptOnly && !mediaError && (
          <div className="absolute inset-x-0 bottom-2 flex justify-center pointer-events-none">
            <span className="px-2.5 py-1 rounded-full bg-amber-500/90 text-white text-[10.5px] shadow-sm">
              Recording ended — transcript continues
            </span>
          </div>
        )}

        {/* codec-failure state — mirror the toast inside the well so the
          * black box explains itself */}
        {mediaError && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <p className="text-xs text-center max-w-md" style={{ color: 'hsl(var(--mm-chrome-text-muted))' }}>{mediaError}</p>
          </div>
        )}

        {mode === 'theater' && (
          <span className="absolute top-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-mm-surface/90 text-mm-text-secondary text-[10.5px] shadow-sm">
            Theater — <span className="font-mono font-medium">Esc</span> to exit
          </span>
        )}

        {/* PiP overlay controls */}
        {isPip && (
          <div className="absolute inset-x-0 bottom-0 flex items-center gap-2 px-2 pb-1.5 pt-5 bg-gradient-to-t from-black/70 to-transparent text-white">
            <button
              type="button"
              onClick={onTogglePlayback}
              disabled={playDisabled}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-6 h-6 rounded inline-flex items-center justify-center hover:bg-white/15 disabled:opacity-40 flex-shrink-0"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            {scrubber}
            <button
              type="button"
              onClick={restorePrevSize}
              aria-label="Return video to the dock"
              title="Return to dock (restores previous size)"
              className="w-6 h-6 rounded inline-flex items-center justify-center hover:bg-white/15 flex-shrink-0"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* transport strip (expanded states) */}
      {!isCollapsed && !isPip && (
        <div className="flex items-center gap-2 h-[38px] flex-shrink-0 px-2.5">
          {playButton()}
          {/* #662: two seek surfaces at different scales invite reading one and
            * clicking the other. Theater keeps its slider — it pushes the
            * host's timeline out of reach. */}
          {hasExternalScrubber && mode !== 'theater' ? timeReadout : scrubber}
          <button
            type="button"
            onClick={onCycleSpeed}
            title="Playback speed (0.5×–2×, pitch preserved)"
            className="h-[22px] px-1.5 rounded font-mono text-[11px] text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            {playbackSpeed}×
          </button>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute' : 'Mute'}
            title={muted ? 'Unmute' : 'Mute'}
            className="w-6 h-6 rounded inline-flex items-center justify-center text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <span className="w-px h-[18px] bg-mm-border-subtle flex-shrink-0" />
          <div role="group" aria-label="Video pane size" className="flex rounded-md border border-mm-border-medium overflow-hidden flex-shrink-0">
            {(['s', 'm', 'l'] as const).map(size => (
              <button
                key={size}
                type="button"
                onClick={() => setMode(size)}
                aria-pressed={mode === size}
                // "up to": the pane gives way when the column needs the room (#1952).
                title={size === 's' ? 'Small (up to ~320px)' : size === 'm' ? 'Medium (up to ~380px)' : 'Large (up to ~450px)'}
                className={cn(
                  'h-[22px] px-2.5 text-[11px] border-l border-mm-border-subtle first:border-l-0',
                  mode === size ? SELECTED_SEGMENT : 'text-mm-text-muted hover:bg-mm-surface-hover',
                )}
              >
                {size.toUpperCase()}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setMode('theater')}
            aria-label="Theater mode"
            title="Theater (temporary expansion — Esc exits)"
            className="w-6 h-6 rounded inline-flex items-center justify-center text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMode('pip')}
            aria-label="Pop out mini-player"
            title="Pop out floating mini-player"
            className="w-6 h-6 rounded inline-flex items-center justify-center text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            <PictureInPicture2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMode('collapsed')}
            aria-label="Collapse video pane"
            title="Collapse to bar"
            className="w-6 h-6 rounded inline-flex items-center justify-center text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* collapsed bar — audio parity: transport stays, glass goes */}
      {isCollapsed && (
        <div className="flex items-center gap-2 h-[42px] px-3">
          <Video className="w-3.5 h-3.5 text-mm-green-text flex-shrink-0" aria-hidden="true" />
          {playButton()}
          {scrubber}
          <button
            type="button"
            onClick={onCycleSpeed}
            title="Playback speed"
            className="h-[22px] px-1.5 rounded font-mono text-[11px] text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            {playbackSpeed}×
          </button>
          <span className="w-px h-[18px] bg-mm-border-subtle flex-shrink-0" />
          <button
            type="button"
            onClick={restorePrevSize}
            className="h-[26px] px-2.5 rounded-md border border-mm-border-medium inline-flex items-center gap-1.5 text-[11.5px] text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            <Video className="w-3 h-3" aria-hidden="true" />
            Show video
          </button>
        </div>
      )}

      {/* popped-out placeholder bar (PiP active) */}
      {isPip && (
        <div className="flex items-center gap-2 h-[42px] px-3">
          <PictureInPicture2 className="w-3.5 h-3.5 text-mm-green-text flex-shrink-0" aria-hidden="true" />
          <span className="text-xs text-mm-text-muted">Video popped out — playing in the mini-player</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={restorePrevSize}
            className="h-[26px] px-2.5 rounded-md border border-mm-border-medium inline-flex items-center gap-1.5 text-[11.5px] text-mm-text-secondary hover:bg-mm-surface-hover flex-shrink-0"
          >
            <Undo2 className="w-3 h-3" aria-hidden="true" />
            Return to dock
          </button>
        </div>
      )}
    </div>
  )
})

export default VideoPane
