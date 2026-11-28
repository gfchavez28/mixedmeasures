/// <reference types="vite/client" />

// Electron preload bridge (electron/preload.js). Present only in the packaged
// desktop app; undefined in the browser/dev — always feature-detect before use.
export {}
declare global {
  // Injected by vite.config.ts `define` from package.json / CITATION.cff.
  const __APP_VERSION__: string
  const __APP_RELEASE_DATE__: string

  // Mirrors the state object emitted by electron/updater.js (#29). `available` is
  // emitted only by a NOTIFY-ONLY install (#1446, a Linux AppImage): it checks and
  // never downloads, so a new version stays `available`. On macOS and Windows an
  // update goes straight to `downloading`.
  interface MMDesktopUpdateState {
    status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'error' | 'unsupported'
    version: string | null
    percent: number
    message: string | null
    autoCheck: boolean
    supported: boolean
    // #1446: true on a Linux AppImage — say "download it", never offer a restart.
    // Optional so a state without it (an older shell) reads as an installing one.
    notifyOnly?: boolean
  }

  interface Window {
    mmDesktop?: {
      isDesktop: boolean
      saveRecoveryKey: () => Promise<
        { ok: true; path: string } | { ok: false; reason: string; message?: string }
      >
      // Absent in desktop builds older than 1.2.0 — feature-detect the whole
      // object, not just mmDesktop. Verbs only: the renderer can never hand the
      // main process a URL, path, or version to install (electron/preload.js).
      updates?: {
        getState: () => Promise<MMDesktopUpdateState>
        check: () => Promise<MMDesktopUpdateState>
        setAutoCheck: (enabled: boolean) => Promise<MMDesktopUpdateState>
        install: () => Promise<boolean>
        onState: (callback: (state: MMDesktopUpdateState) => void) => () => void
      }
    }
  }
}
