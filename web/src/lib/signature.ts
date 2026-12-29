// A strategy's signature: one continuous stroke, written the way a person signs, made from the
// strategy's own rule and its own history. The same rule on the same history always signs the same
// way; a different rule or a different month signs differently at a glance.
//
// What each part of the stroke comes from:
//   the opening   the entry condition (mirrored for a rule that sells)
//   the body      the price over the replayed period, as observed, in miniature
//   the loops     the moments at which the rule acted, placed where in the period they fell
//   the tail      how long the rule holds: the longer the hold, the longer the tail
//   the ending    how the replay ended: it lifts for a gain, drops for a loss, runs level for none
//   the underline a rule that holds for long underlines its own name on the way back
//
// It is a drawing, not a chart: it has no axis and no figures and must never be read for values.

import type { Pt } from './line'

const TAU = Math.PI * 2

export interface SignatureSpec {
  /** Any stable text for the strategy, such as its id: it varies the handwriting slightly. */
  id?: string
  side?: 'buy' | 'sell' | string
  /** The entry condition's op: now, drop, above_sma, below_sma, volume, rsi_below, rsi_above. */
  entry?: string
  holdMinutes?: number
  /** Observed prices over the replayed period, oldest first, any length. */
  prices?: readonly number[]
  /** Positions 0..1 within the period at which the rule acted. */
  acted?: readonly number[]
  /** The replay's result as a fraction (0.0147 for +1.47%); null when the rule never acted. */
  outcome?: number | null
}

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

function random(seed: number): () => number {
  let s = Math.floor(seed * 2147483646) + 1
  return () => {
    s = (s * 48271) % 2147483647
    return s / 2147483647
  }
}

/** A series of prices reduced to m heights between 0 (its lowest) and 1 (its highest). */
export function miniature(prices: readonly number[], m: number): number[] {
  if (prices.length < 2) return Array.from({ length: m }, () => 0.5)
  const out: number[] = []
  for (let i = 0; i < m; i++) {
    const a = Math.floor((i / m) * prices.length)
    const b = Math.max(a + 1, Math.floor(((i + 1) / m) * prices.length))
    let sum = 0
    for (let j = a; j < b; j++) sum += prices[j]!
    out.push(sum / (b - a))
  }
  const lo = Math.min(...out)
  const hi = Math.max(...out)
  return out.map((v) => (hi > lo ? (v - lo) / (hi - lo) : 0.5))
}

type Mutable = [number, number]

/** The signature as points in a box `width` by `height`, to be drawn with a smooth path. */
export function signature(spec: SignatureSpec, { width = 300, height = 100 }: { width?: number; height?: number } = {}): Pt[] {
  const { id = '', side = 'buy', entry = 'now', holdMinutes = 60, prices = [], acted = [], outcome = null } = spec
  const r = random(hash(`${id}|${entry}|${side}`) || 0.5)
  const flip = side === 'sell' ? -1 : 1
  const base = height * 0.62
  const xh = height * 0.3
  const pts: Mutable[] = []
  let x = width * 0.04

  // The opening: one gesture per kind of entry.
  const cap = height * 0.62 * (0.9 + r() * 0.2)
  const open: Mutable[] = []
  if (entry === 'drop' || entry === 'below_sma' || entry === 'rsi_below') {
    // waits for a fall: the pen dives below the line and comes back up
    open.push([0, -0.15], [0.25, 0.15], [0.5, 0.95], [0.72, 0.25], [1, -0.55])
  } else if (entry === 'above_sma' || entry === 'rsi_above') {
    // waits for strength: a rising arc
    open.push([0, 0.2], [0.3, -0.35], [0.62, -0.95], [0.85, -0.6], [1, -0.1])
  } else if (entry === 'volume') {
    // watches: a wide level loop, an eye
    for (let i = 0; i <= 10; i++) {
      const t = (i / 10) * TAU * 1.05
      open.push([0.5 - Math.cos(t) * 0.5, -0.45 - Math.sin(t) * 0.32])
    }
    open.push([1.05, -0.1])
  } else {
    // acts at once: a straight confident upstroke and a turn
    open.push([0, 0.25], [0.35, -1], [0.55, -0.9], [0.7, 0.05], [1, -0.2])
  }
  const ow = width * 0.15
  for (const [u, v] of open) pts.push([x + u * ow, base + v * cap * flip])
  x += ow * 1.05

  // The body: the period's prices in miniature, with a loop wherever the rule acted.
  const m = 11
  const mini = miniature(prices, m)
  const bw = width * 0.47
  const loops = acted.map((a) => Math.min(m - 1, Math.max(0, Math.round(a * (m - 1)))))
  for (let i = 0; i < m; i++) {
    const px = x + (i / (m - 1)) * bw
    const py = base - (mini[i]! - 0.35) * xh * 1.5
    pts.push([px, py])
    if (loops.includes(i)) {
      const rad = xh * (0.42 + r() * 0.12)
      for (let k = 1; k <= 15; k++) {
        const t = (k / 16) * TAU
        pts.push([px + Math.sin(t) * rad * 0.72, py - (1 - Math.cos(t)) * rad * 1.15 * flip])
      }
      pts.push([px + rad * 0.15, py])
    }
  }
  x += bw

  // The tail: longer for a longer hold (five minutes is short, a month is long).
  const hold = Math.min(1, Math.max(0, Math.log10(Math.max(1, holdMinutes) / 5) / Math.log10(43200 / 5)))
  const tw = width * (0.08 + 0.24 * hold)
  const lastY = pts[pts.length - 1]![1]
  pts.push([x + tw * 0.3, lastY + (base + xh * 0.25 - lastY) * 0.8])
  pts.push([x + tw * 0.65, base + xh * 0.3])

  // The ending: it lifts for a gain, drops for a loss, runs level when the rule never acted.
  const lift = outcome == null ? 0 : Math.sign(outcome) * (0.35 + 0.65 * Math.min(1, Math.abs(outcome) / 0.02))
  pts.push([x + tw, base + xh * 0.3 - lift * height * 0.34])
  if (outcome != null) pts.push([x + tw + width * 0.035, base + xh * 0.3 - lift * height * 0.46])

  // The underline: a rule that holds for long underlines its own name on the way back.
  if (hold > 0.3) {
    const end = pts[pts.length - 1]!
    const under = base + xh * 0.95
    const back = x + tw - (x + tw - width * 0.06) * ((hold - 0.3) / 0.7)
    pts.push([end[0] + width * 0.03, (end[1] + under) / 2], [end[0] - width * 0.02, under - 1], [(end[0] + back) / 2, under + 2.5], [back, under - 1.5])
  }

  // Written with a forward slant, as a hand writes.
  for (const p of pts) p[0] += (base - p[1]) * 0.2

  // Fitted inside the box with a margin, proportions kept.
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const [px, py] of pts) {
    minX = Math.min(minX, px)
    maxX = Math.max(maxX, px)
    minY = Math.min(minY, py)
    maxY = Math.max(maxY, py)
  }
  const pad = 6
  const k = Math.min((width - pad * 2) / (maxX - minX || 1), (height - pad * 2) / (maxY - minY || 1))
  const dx = (width - (maxX - minX) * k) / 2
  const dy = (height - (maxY - minY) * k) / 2
  return pts.map(([px, py]) => [dx + (px - minX) * k, dy + (py - minY) * k] as Pt)
}
