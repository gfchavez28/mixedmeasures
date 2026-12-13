/**
 * MEASURED chart geometry — the chart-legibility build's repros (Phase 0 found
 * them, Phase 1 captured them, 2026-12-07c).
 *
 * ⚠️ **Read off live renders, not invented.** Each fixture is the bundled example
 * project drawn by the app in headless Chrome at a 1280 × 800 or 640 × 360 window:
 * every bar's box from `getBoundingClientRect()` relative to its `<svg>`, every dot's
 * centre from `getBBox()`, and the label text exactly as drawn. A fixture with round
 * made-up spacings sits on one side of a threshold or the other by luck (the #787
 * lesson); these are the cases a researcher actually sees.
 *
 * Coordinates are SVG user units. The recharts charts draw at 1:1 with CSS pixels;
 * the dumbbell has a 700-wide `viewBox`, so its numbers are in that space.
 */
import type { Box } from '@/lib/chart-text-layout'

export interface BarChartRepro {
  svg: { width: number; height: number }
  /** The plot area (recharts' clip rectangle). */
  plot: Box
  fontSize: number
  /** `[value label as drawn, bar left, top, right, bottom]`, in drawing order. */
  bars: ReadonlyArray<readonly [string, number, number, number, number]>
}

/**
 * Post_Score's 44 categories as vertical frequency bars, chart 928 px wide
 * (#1911 (a)). Today's labels (centred, baseline 6 px above the bar) overlap in 43
 * pairs here — Phase 0's probe count.
 */
export const BARS_44_AT_928: BarChartRepro = {
  svg: { width: 928, height: 360 },
  plot: { left: 80, top: 30, right: 908, bottom: 250 },
  fontSize: 12,
  bars: [
    ['1.8%', 80, 246, 96.94, 250],
    ['0.9%', 98.82, 248, 115.75, 250],
    ['1.8%', 117.64, 246, 134.57, 250],
    ['4.5%', 136.45, 239.99, 153.39, 250],
    ['2.7%', 155.27, 243.99, 172.21, 250],
    ['0.9%', 174.09, 248, 191.03, 250],
    ['0.9%', 192.91, 248, 209.85, 250],
    ['3.6%', 211.73, 241.99, 228.66, 250],
    ['0.9%', 230.55, 248, 247.48, 250],
    ['1.8%', 249.36, 246, 266.3, 250],
    ['0.9%', 268.18, 248, 285.12, 250],
    ['2.7%', 287, 243.99, 303.94, 250],
    ['0.9%', 305.82, 248, 322.75, 250],
    ['0.9%', 324.64, 248, 341.57, 250],
    ['2.7%', 343.45, 243.99, 360.39, 250],
    ['2.7%', 362.27, 243.99, 379.21, 250],
    ['1.8%', 381.09, 246, 398.03, 250],
    ['3.6%', 399.91, 241.99, 416.85, 250],
    ['5.5%', 418.73, 238.01, 435.66, 250],
    ['4.5%', 437.55, 239.99, 454.48, 250],
    ['2.7%', 456.36, 243.99, 473.3, 250],
    ['2.7%', 475.18, 243.99, 492.12, 250],
    ['1.8%', 494, 246, 510.94, 250],
    ['5.5%', 512.82, 238.01, 529.75, 250],
    ['0.9%', 531.64, 248, 548.57, 250],
    ['0.9%', 550.45, 248, 567.39, 250],
    ['4.5%', 569.27, 239.99, 586.21, 250],
    ['0.9%', 588.09, 248, 605.03, 250],
    ['0.9%', 606.91, 248, 623.85, 250],
    ['1.8%', 625.73, 246, 642.66, 250],
    ['1.8%', 644.55, 246, 661.48, 250],
    ['2.7%', 663.36, 243.99, 680.3, 250],
    ['3.6%', 682.18, 241.99, 699.12, 250],
    ['0.9%', 701, 248, 717.94, 250],
    ['3.6%', 719.82, 241.99, 736.75, 250],
    ['2.7%', 738.64, 243.99, 755.57, 250],
    ['0.9%', 757.45, 248, 774.39, 250],
    ['2.7%', 776.27, 243.99, 793.21, 250],
    ['0.9%', 795.09, 248, 812.03, 250],
    ['4.5%', 813.91, 239.99, 830.85, 250],
    ['0.9%', 832.73, 248, 849.66, 250],
    ['0.9%', 851.55, 248, 868.48, 250],
    ['0.9%', 870.36, 248, 887.3, 250],
    ['3.6%', 889.18, 241.99, 906.12, 250],
  ],
}

/** The same 44 bars at 368 px (a 640 × 360 window): 166 overlapping pairs today. */
export const BARS_44_AT_368: BarChartRepro = {
  svg: { width: 368, height: 360 },
  plot: { left: 80, top: 30, right: 348, bottom: 250 },
  fontSize: 12,
  bars: [
    ['1.8%', 80, 246, 85.48, 250],
    ['0.9%', 86.09, 248, 91.57, 250],
    ['1.8%', 92.18, 246, 97.66, 250],
    ['4.5%', 98.27, 239.99, 103.75, 250],
    ['2.7%', 104.36, 243.99, 109.85, 250],
    ['0.9%', 110.45, 248, 115.94, 250],
    ['0.9%', 116.55, 248, 122.03, 250],
    ['3.6%', 122.64, 241.99, 128.12, 250],
    ['0.9%', 128.73, 248, 134.21, 250],
    ['1.8%', 134.82, 246, 140.3, 250],
    ['0.9%', 140.91, 248, 146.39, 250],
    ['2.7%', 147, 243.99, 152.48, 250],
    ['0.9%', 153.09, 248, 158.57, 250],
    ['0.9%', 159.18, 248, 164.66, 250],
    ['2.7%', 165.27, 243.99, 170.75, 250],
    ['2.7%', 171.36, 243.99, 176.85, 250],
    ['1.8%', 177.45, 246, 182.94, 250],
    ['3.6%', 183.55, 241.99, 189.03, 250],
    ['5.5%', 189.64, 238.01, 195.12, 250],
    ['4.5%', 195.73, 239.99, 201.21, 250],
    ['2.7%', 201.82, 243.99, 207.3, 250],
    ['2.7%', 207.91, 243.99, 213.39, 250],
    ['1.8%', 214, 246, 219.48, 250],
    ['5.5%', 220.09, 238.01, 225.57, 250],
    ['0.9%', 226.18, 248, 231.66, 250],
    ['0.9%', 232.27, 248, 237.75, 250],
    ['4.5%', 238.36, 239.99, 243.85, 250],
    ['0.9%', 244.45, 248, 249.94, 250],
    ['0.9%', 250.55, 248, 256.03, 250],
    ['1.8%', 256.64, 246, 262.12, 250],
    ['1.8%', 262.73, 246, 268.21, 250],
    ['2.7%', 268.82, 243.99, 274.3, 250],
    ['3.6%', 274.91, 241.99, 280.39, 250],
    ['0.9%', 281, 248, 286.48, 250],
    ['3.6%', 287.09, 241.99, 292.57, 250],
    ['2.7%', 293.18, 243.99, 298.66, 250],
    ['0.9%', 299.27, 248, 304.75, 250],
    ['2.7%', 305.36, 243.99, 310.85, 250],
    ['0.9%', 311.45, 248, 316.94, 250],
    ['4.5%', 317.55, 239.99, 323.03, 250],
    ['0.9%', 323.64, 248, 329.12, 250],
    ['0.9%', 329.73, 248, 335.21, 250],
    ['0.9%', 335.82, 248, 341.3, 250],
    ['3.6%', 341.91, 241.99, 347.39, 250],
  ],
}

/**
 * School (9) by Grade (3) as grouped vertical frequency bars at 928 px — 26 bars
 * (one school × grade cell is empty) at a 28-px pitch inside each school (#1911 (b)).
 * Listed by series, as recharts draws them.
 */
export const GROUPED_9X3_AT_928: BarChartRepro = {
  svg: { width: 928, height: 360 },
  plot: { left: 80, top: 30, right: 908, bottom: 225.5 },
  fontSize: 12,
  bars: [
    ['12.5%', 86, 201.06, 110, 225.5],
    ['2.5%', 178, 220.61, 202, 225.5],
    ['10.0%', 270, 205.95, 294, 225.5],
    ['12.5%', 362, 201.06, 386, 225.5],
    ['12.5%', 454, 201.06, 478, 225.5],
    ['12.5%', 546, 201.06, 570, 225.5],
    ['12.5%', 638, 201.06, 662, 225.5],
    ['12.5%', 730, 201.06, 754, 225.5],
    ['12.5%', 822, 201.06, 846, 225.5],
    ['12.5%', 114, 201.06, 138, 225.5],
    ['2.5%', 206, 220.61, 230, 225.5],
    ['10.0%', 298, 205.95, 322, 225.5],
    ['12.5%', 390, 201.06, 414, 225.5],
    ['12.5%', 482, 201.06, 506, 225.5],
    ['12.5%', 574, 201.06, 598, 225.5],
    ['12.5%', 666, 201.06, 690, 225.5],
    ['12.5%', 758, 201.06, 782, 225.5],
    ['12.5%', 850, 201.06, 874, 225.5],
    ['12.5%', 142, 201.06, 166, 225.5],
    ['12.5%', 326, 201.06, 350, 225.5],
    ['12.5%', 418, 201.06, 442, 225.5],
    ['12.5%', 510, 201.06, 534, 225.5],
    ['12.5%', 602, 201.06, 626, 225.5],
    ['12.5%', 694, 201.06, 718, 225.5],
    ['12.5%', 786, 201.06, 810, 225.5],
    ['12.5%', 878, 201.06, 902, 225.5],
  ],
}

export interface DumbbellRowRepro {
  baseY: number
  dotRadius: number
  /** The value labels' size and weight as drawn. */
  fontSize: number
  fontWeight: number
  /** Per group, in drawing order: name, the label as drawn, dot centre x, jitter. */
  dots: ReadonlyArray<{ group: string; text: string; cx: number; jitter: number }>
  /** The groups whose label the live chart SHOWED (the rest were hidden). */
  shownLive: readonly string[]
}

/**
 * Post_Score compared across the 9 schools — one dumbbell row, 1280 × 800 window
 * (#1889). Dots and labels are the live chart's; Lincoln's shown "67.7" prints over
 * Jefferson's and Roosevelt's dots, the label-on-mark defect #1889 (c) names.
 *
 * ⚠️ The BEFORE: since D2 (Phase 3, 2026-12-07e) nine groups draw in lanes, so this
 * one-line geometry is history; `DumbbellChart.lanes-1889.test.tsx` reads its values.
 */
export const DUMBBELL_9_GROUPS: DumbbellRowRepro = {
  baseY: 108,
  dotRadius: 6,
  fontSize: 12,
  fontWeight: 600,
  dots: [
    { group: 'Brookside', text: '73.7', cx: 461.755, jitter: 0 },
    { group: 'Frankin', text: '77.0', cx: 485.167, jitter: 0 },
    { group: 'Franklin', text: '85.8', cx: 548.013, jitter: 0 },
    { group: 'Garfield', text: '60.0', cx: 363.333, jitter: -5 },
    { group: 'Jefferson', text: '69.9', cx: 434.522, jitter: -5 },
    { group: 'Lincoln', text: '67.7', cx: 418.278, jitter: 0 },
    { group: 'Maple Ridge', text: '79.9', cx: 506.189, jitter: 0 },
    { group: 'Roosevelt', text: '70.0', cx: 435, jitter: 5 },
    { group: 'Washington', text: '60.6', cx: 367.894, jitter: 5 },
  ],
  shownLive: ['Franklin', 'Garfield', 'Jefferson', 'Lincoln', 'Roosevelt', 'Washington'],
}
