/**
 * VideoPane (V1 slab 4) invariants:
 *  - the <video> element is NEVER unmounted across state changes (collapse /
 *    PiP / sizes) — Chromium pauses reparented/remounted media elements, so
 *    every state is a CSS-only restyle of one mounted element;
 *  - S/M/L + collapsed persist per conversation; theater/PiP never persist;
 *  - exitOverlay() (the workbench Escape layer) leaves theater/PiP back to
 *    the previous docked size.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createRef } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import VideoPane, { type VideoPaneHandle } from './VideoPane'

function renderPane(overrides: Partial<React.ComponentProps<typeof VideoPane>> = {}) {
  const handle = createRef<VideoPaneHandle>()
  const mediaRef = createRef<HTMLVideoElement | HTMLAudioElement | null>()
  const props: React.ComponentProps<typeof VideoPane> = {
    projectId: 1,
    ownerKind: 'conversation' as const,
    ownerId: 7,
    mediaRef,
    mediaVersion: '1700000000-1234',
    segments: [],
    mediaDuration: 120,
    isVbr: false,
    isPlaying: false,
    isMediaReady: true,
    isBuffering: false,
    mediaError: null,
    currentTime: 0,
    playbackSpeed: 1,
    onTogglePlayback: vi.fn(),
    onCycleSpeed: vi.fn(),
    onTimeChange: vi.fn(),
    ...overrides,
  }
  const view = render(<VideoPane ref={handle} {...props} />)
  return { ...view, handle, mediaRef, props }
}

const getVideo = (container: HTMLElement) => container.querySelector('video')

// jsdom 29's Storage proxy has uneven function binding under this vitest
// config; install a clean in-memory shim per test (mirrors useBlindMode.test).
let store: Record<string, string> = {}
beforeEach(() => {
  store = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
    },
  })
})

describe('VideoPane', () => {
  it('defaults to Medium with the transport strip and a mounted video element', () => {
    const { container, mediaRef } = renderPane()
    expect(getVideo(container)).toBeTruthy()
    expect(mediaRef.current).toBe(getVideo(container))
    expect(screen.getByRole('group', { name: 'Video pane size' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'M', pressed: true })).toBeTruthy()
  })

  it('persists a size change per conversation', () => {
    renderPane()
    fireEvent.click(screen.getByRole('button', { name: 'S' }))
    expect(localStorage.getItem('mm-video-pane-7')).toBe('s')
  })

  it('collapse keeps the video element mounted (audio-parity bar) and persists', () => {
    const { container } = renderPane()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse video pane' }))
    expect(getVideo(container)).toBeTruthy() // display:none, never unmounted
    expect(screen.getByRole('button', { name: /show video/i })).toBeTruthy()
    expect(localStorage.getItem('mm-video-pane-7')).toBe('collapsed')
  })

  it('theater does not persist; exitOverlay restores the previous docked size', () => {
    const { handle } = renderPane()
    fireEvent.click(screen.getByRole('button', { name: 'L' }))
    fireEvent.click(screen.getByRole('button', { name: 'Theater mode' }))
    expect(localStorage.getItem('mm-video-pane-7')).toBe('l') // theater never persisted
    expect(screen.getByText(/Theater —/)).toBeTruthy()

    act(() => {
      expect(handle.current!.exitOverlay()).toBe(true)
    })
    expect(screen.getByRole('button', { name: 'L', pressed: true })).toBeTruthy()
  })

  it('PiP shows the popped-out bar, keeps the element mounted, and returns to dock', () => {
    const { container, handle } = renderPane()
    fireEvent.click(screen.getByRole('button', { name: 'Pop out mini-player' }))
    expect(getVideo(container)).toBeTruthy()
    expect(screen.getByText(/popped out/i)).toBeTruthy()
    expect(localStorage.getItem('mm-video-pane-7')).toBeNull() // pip never persisted

    act(() => {
      expect(handle.current!.exitOverlay()).toBe(true)
    })
    expect(screen.getByRole('group', { name: 'Video pane size' })).toBeTruthy()
  })

  it('exitOverlay is a no-op (false) in docked states', () => {
    const { handle } = renderPane()
    expect(handle.current!.exitOverlay()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse video pane' }))
    expect(handle.current!.exitOverlay()).toBe(false)
  })

  // #1952 — a docked size is the most the well takes. jsdom computes no layout,
  // so these pin the STYLES that make it give way; the measurements are in
  // the internal design notes (git-ignored).
  describe('#1952 — a docked pane gives way, down to a floor', () => {
    const paneOf = (container: HTMLElement) => container.querySelector('[data-video-pane]') as HTMLElement
    const wellOf = (container: HTMLElement) => paneOf(container).firstElementChild as HTMLElement

    it.each([['S', 282], ['M', 342], ['L', 412]] as const)(
      'at %s the size is the well\'s BASIS, never a fixed height, with the floor below it',
      (size, px) => {
        const { container } = renderPane()
        fireEvent.click(screen.getByRole('button', { name: size }))
        const well = wellOf(container)
        expect(well.style.flexBasis).toBe(`${px}px`)
        expect(well.style.flexShrink).toBe('1')
        expect(well.style.flexGrow).toBe('0')
        expect(well.style.height).toBe('')
        expect(well.style.minHeight).toBe('150px')
        // The pane is a shrinkable column whose floor holds the well's floor,
        // the transport strip and its border — below it the strip would be
        // drawn under the next row (#894).
        const pane = paneOf(container)
        expect(pane.className).toMatch(/\bflex flex-col\b/)
        expect(pane.className).not.toMatch(/\bflex-shrink-0\b/)
        expect(pane.style.minHeight).toBe('189px')
      },
    )

    it('the transport strip does not shrink, and its height is the one the floor counts', () => {
      const { container } = renderPane()
      const strip = wellOf(container).nextElementSibling as HTMLElement
      expect(strip.className).toMatch(/\bh-\[38px\]/)
      expect(strip.className).toMatch(/\bflex-shrink-0\b/)
      // 150 (the well) + 38 (this strip) + 1 (the pane's bottom border).
      expect(paneOf(container).style.minHeight).toBe(`${150 + 38 + 1}px`)
    })

    it('theater keeps its fixed expansion and the pane does not shrink', () => {
      const { container } = renderPane()
      fireEvent.click(screen.getByRole('button', { name: 'Theater mode' }))
      const well = wellOf(container)
      // (Its `max(412px, …)` height is a CSS function jsdom does not parse, so
      // it reads empty here; what is pinned is that it is NOT a shrinkable basis.)
      expect(well.style.flexBasis).toBe('')
      expect(well.style.minHeight).toBe('')
      expect(paneOf(container).className).toMatch(/\bflex-shrink-0\b/)
      expect(paneOf(container).style.minHeight).toBe('')
    })

    it('collapsed and PiP keep fixed sizes too', () => {
      const { container } = renderPane()
      fireEvent.click(screen.getByRole('button', { name: 'Collapse video pane' }))
      expect(paneOf(container).className).toMatch(/\bflex-shrink-0\b/)
      fireEvent.click(screen.getByRole('button', { name: /show video/i }))
      fireEvent.click(screen.getByRole('button', { name: 'Pop out mini-player' }))
      expect(paneOf(container).className).toMatch(/\bflex-shrink-0\b/)
      expect(wellOf(container).style.height).toBe('180px')
    })

    it('each size button says it is a MOST, not a fixed size', () => {
      renderPane()
      expect(screen.getByRole('button', { name: 'S' })).toHaveProperty('title', 'Small (up to ~320px)')
      expect(screen.getByRole('button', { name: 'M' })).toHaveProperty('title', 'Medium (up to ~380px)')
      expect(screen.getByRole('button', { name: 'L' })).toHaveProperty('title', 'Large (up to ~450px)')
    })
  })

  it('renders the codec-error message inside the well', () => {
    renderPane({ mediaError: 'This video uploaded, but your browser can’t play this codec.' })
    expect(screen.getByText(/can’t play this codec/)).toBeTruthy()
  })

  // #549: replacing a recording changes media_version → the src attribute
  // changes → the media load algorithm re-runs on the SAME element (no
  // remount — the never-unmount invariant holds through a replace).
  it('a media_version change updates the src in place (replace reloads, element persists)', () => {
    const { container, rerender, props } = renderPane()
    const videoBefore = getVideo(container)
    expect(videoBefore!.getAttribute('src')).toContain('v=1700000000-1234')

    rerender(<VideoPane ref={createRef<VideoPaneHandle>()} {...props} mediaVersion="1800000000-5678" />)
    const videoAfter = getVideo(container)
    expect(videoAfter).toBe(videoBefore) // same element — reload, not remount
    expect(videoAfter!.getAttribute('src')).toContain('v=1800000000-5678')
    expect(videoAfter!.getAttribute('src')).not.toContain('1700000000-1234')
  })
})
