/**
 * The REAL-BROWSER chart check (the chart-legibility build's G2; D4 decided 2026-12-08f,
 * Option A). `npm run test:charts` — never part of `npm test`, whose jsdom suite cannot see a
 * text width, a font, or one label printed on another.
 *
 * It draws every chart in `src/test-support/chart-gallery.tsx` from fixture props, in the app's
 * own font, at the widths charts fail at, inside Playwright's pinned Chromium (installed once
 * with `npx playwright install --only-shell chromium`), and asserts what
 * `src/test-support/chart-legibility.ts` reads off the drawn page.
 *
 * Standalone on purpose, not `mergeConfig(viteConfig, …)`: a merge CONCATENATES `include`, so
 * the browser run would also pick up the 8,000-odd jsdom tests. The two plugins and the alias are
 * the ones `vite.config.ts` declares; Tailwind is load-bearing here (legends and notes lay out
 * by its classes), React is the JSX.
 */
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { playwright } from '@vitest/browser-playwright'
import path from 'path'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  define: {
    // Chart components do not read these, but a module they import might; the values only
    // need to exist (vite.config.ts derives the real ones from package.json for the app).
    __APP_VERSION__: JSON.stringify('0.0.0-chart-check'),
    __APP_RELEASE_DATE__: JSON.stringify('2000-01-01'),
  },
  test: {
    include: ['src/**/*.browser.test.{ts,tsx}'],
    setupFiles: ['./src/test-support/chart-browser-setup.ts'],
    // A failing case's screenshot is the first thing to look at; both folders sit under
    // `frontend/test-results/`, which the repository ignores (the defaults write into `src/`).
    attachmentsDir: 'test-results/chart-check/attachments',
    browser: {
      enabled: true,
      // Reduced motion, as a researcher who asks for it sees the chart: recharts draws NO data
      // labels while a bar animates (`showLabels = !isAnimating`), so an animating chart would
      // read as "no collisions" by having no labels (the jsdom helper stubs `matchMedia` for the
      // same reason; here the browser itself is told).
      //
      // `channel: 'chromium'`: the FULL Chrome for Testing build in Chrome's own headless mode,
      // NOT Playwright's default "headless shell". Measured 2026-12-08f: the headless shell rounds
      // every glyph's advance to a whole pixel in the app's font ("80" drew 17 px — '8' 7.55 → 8,
      // '0' 8.80 → 9 — where the width table and full Chrome give 16.34), so it read the 44 names
      // at 928 px as colliding by 1.6 px where the app draws 0.94. A check must measure the text
      // the app draws. Install it with `npx playwright install --no-shell chromium`.
      provider: playwright({ contextOptions: { reducedMotion: 'reduce' }, launchOptions: { channel: 'chromium' } }),
      headless: true,
      // The iframe a test draws into. Wide enough for the widest gallery width plus padding;
      // each case sets its own container width inside it.
      viewport: { width: 1400, height: 1000 },
      screenshotDirectory: 'test-results/chart-check/screenshots',
      instances: [{ browser: 'chromium' }],
    },
  },
})
