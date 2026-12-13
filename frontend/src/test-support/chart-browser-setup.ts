/**
 * Setup for the real-browser chart check (`vitest.browser.config.ts`, G2).
 *
 * The app's stylesheet, so a chart lays out as it does in the app: Tailwind's classes (legends,
 * notes and wrappers lay out by them) and the `@font-face` rules for the bundled fonts. The width
 * table in `lib/chart-text-layout.ts` holds ONLY in the bundled font (#1917), so a check that
 * measured in a fallback font would be measuring a different chart — the font is proven loaded
 * by `ensureAppFonts()` before any case is drawn, and the run fails if it is not.
 */
import '@/index.css'
