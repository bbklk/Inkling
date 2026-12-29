/**
 * Pure helpers for the strategy workbench: editing the condition tree, comparing
 * versions, and reading a replay. Nothing here talks to the network.
 */
import type { Backtest, Condition, Mode, Plan, Strategy } from '@/api/types'
import type { CurveSegment } from '@/components/Curve'
import { duration, usd, utcClock, utcStamp } from './format'
import { amountLimits, knobs } from './plan'
import { dropHits, utcDays, type DayHit, type DayRange, type Point } from './rule'

export type Trade = Backtest['trades'][number]
export type Path = readonly number[]

const DAY = 86400

export const isGroup = (c: Condition) => c.op === 'all' || c.op === 'any' || c.op === 'not'

/** Only the fields a condition of this kind uses, so a patch never carries filler defaults. */
export function tidy(c: Condition): Condition {
  if (isGroup(c)) return { op: c.op, children: (c.children ?? []).map(tidy) }
  const knob = knobs[c.op]
  return {
    op: c.op,
    ...(knob?.value && typeof c.value === 'number' ? { value: c.value } : {}),
    ...(knob?.period && typeof c.period === 'number' ? { period: c.period } : {}),
  }
}

/**
 * Replaces the condition at `path`, or removes it when `next` is null. A group left
 * with one member becomes that member; a group left empty disappears.
 */
export function replaceAt(root: Condition, path: Path, next: Condition | null): Condition | null {
  if (path.length === 0) return next
  const [head, ...rest] = path as [number, ...number[]]
  const children = [...(root.children ?? [])]
  const child = children[head]
  if (!child) return root
  const replaced = replaceAt(child, rest, next)
  if (replaced) children[head] = replaced
  else children.splice(head, 1)
  if (children.length === 0) return null
  if (children.length === 1 && root.op !== 'not') return children[0]!
  return { ...root, children }
}

export const MAX_CONDITIONS = 6

/** Adds a condition next to the existing ones. "Right away" has nothing to combine with, so it is replaced. */
export function addCondition(root: Condition, seed: Condition): Condition {
  if (root.op === 'now') return seed
  if (root.op === 'all' || root.op === 'any') return { ...root, children: [...(root.children ?? []), seed] }
  return { op: 'all', children: [root, seed] }
}

export const canAdd = (root: Condition) => !((root.op === 'all' || root.op === 'any') && (root.children?.length ?? 0) >= MAX_CONDITIONS)

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export const samePlan = (a: Plan, b: Plan) => same(a, b)

export type PlanDiff = Partial<Record<keyof Plan, [unknown, unknown]>>

/** The same comparison the server returns with a new version, for versions it did not send a diff for. */
export function planDiff(before: Plan, after: Plan): PlanDiff {
  const out: PlanDiff = {}
  for (const key of Object.keys(after) as (keyof Plan)[]) {
    if (!same(before[key], after[key])) out[key] = [before[key], after[key]]
  }
  return out
}

export const TESTNET_MAX_HOLD = 5

/**
 * The patch for moving a plan to another venue. A move onto the testnet restates the
 * asset, side, amount and entry, which the server requires before it accepts the move,
 * and brings the amount and the holding time inside the testnet's limits.
 */
export function modePatch(plan: Plan, mode: Mode): Partial<Plan> {
  if (mode !== 'Testnet') return { mode }
  const { min, max } = amountLimits('Testnet')
  const amount = Math.min(max, Math.max(min, Number(plan.amount)))
  return {
    mode,
    symbol: plan.symbol,
    side: plan.side,
    amount: amount !== Number(plan.amount) ? String(amount) : plan.amount,
    entry: plan.entry,
    ...(plan.exit_minutes > TESTNET_MAX_HOLD ? { exit_minutes: TESTNET_MAX_HOLD } : {}),
  }
}

/** What a move to another venue changed besides the venue, in a sentence for the reader. Null when nothing else changed. */
export function modeAdjustments(plan: Plan, patch: Partial<Plan>): string | null {
  const parts: string[] = []
  if (patch.amount !== undefined && Number(patch.amount) !== Number(plan.amount)) {
    const edge = Number(patch.amount) < Number(plan.amount) ? 'the most' : 'the least'
    parts.push(`the amount was changed from ${usd(plan.amount, 0)} to ${usd(patch.amount, 0)}, ${edge} one testnet order allows`)
  }
  if (patch.exit_minutes !== undefined && patch.exit_minutes !== plan.exit_minutes) {
    parts.push(`the holding time was changed from ${duration(plan.exit_minutes)} to ${duration(patch.exit_minutes)}, the longest the testnet allows`)
  }
  if (parts.length === 0) return null
  return `To fit the testnet, ${parts.join(', and ')}. You can change either back by leaving the testnet.`
}

/**
 * What has to go with a request to bring back an older version. Coming back onto the
 * testnet from another venue is a move to the testnet like any other, so the older
 * version's order is restated; the saved result is still exactly that version.
 */
export function restorePatch(target: Plan, current: Plan): Partial<Plan> | undefined {
  if (target.mode !== 'Testnet' || current.mode === 'Testnet') return undefined
  return { symbol: target.symbol, side: target.side, amount: target.amount, entry: target.entry }
}

/** Why a plan cannot be moved to the testnet, or null when it can. */
export function testnetBar(plan: Plan): string | null {
  if (plan.symbol !== 'ETH') return `The testnet only trades ETH, so this ${plan.symbol} rule can run as a simulation or as watch only.`
  if (plan.installments !== 1) return 'The testnet takes a single order, so a rule that buys in several parts can run as a simulation or as watch only.'
  return null
}

export const testnetAllowed = (plan: Plan) => testnetBar(plan) === null

// ── Undo and redo over saved versions ────────────────────────────────────────

/** `at` is the version whose rule is on screen; `top` is how far redo can go. */
export interface Trail { at: number; top: number }

const planOf = (versions: readonly Strategy[], version: number) => versions.find((v) => v.version === version)?.plan

/** The nearest earlier version with a different rule. */
export function undoTarget(versions: readonly Strategy[], trail: Trail, current: Plan): number | null {
  for (let v = trail.at - 1; v >= 1; v--) {
    const plan = planOf(versions, v)
    if (plan && !samePlan(plan, current)) return v
  }
  return null
}

/** The nearest later version, up to where undo started, with a different rule. */
export function redoTarget(versions: readonly Strategy[], trail: Trail, current: Plan): number | null {
  for (let v = trail.at + 1; v <= trail.top; v++) {
    const plan = planOf(versions, v)
    if (plan && !samePlan(plan, current)) return v
  }
  return null
}

// ── Reading a replay ────────────────────────────────────────────────────────

type Timed = { time: number }
interface Indexed { curve: readonly Timed[]; day_index?: Record<string, number> }

export interface RuleLine {
  segments: CurveSegment[]
  hits: DayHit[]
  days: DayRange[]
  /** The reference price the last stretch of the line is measured from. */
  base: number
}

/**
 * The pencil line of a plain drop rule: one stretch per UTC day at `reference × (1 − drop%)`.
 * `opens` holds the references the server reported; other days fall back to the last
 * price before the day began. `fixed` is one reference for the whole window.
 */
export function ruleLine(points: readonly Point[], dropPct: number, opens?: Readonly<Record<string, number>>, fixed?: number | null): RuleLine {
  let days = utcDays(points, opens)
  if (fixed) days = days.map((d) => ({ ...d, open: fixed }))
  const segments = days.map((d, i) => ({
    from: points[d.from]!.time,
    to: points[days[i + 1]?.from ?? d.to]!.time,
    level: d.open * (1 - dropPct / 100),
  }))
  return { segments, hits: dropHits(points, days, dropPct), days, base: days[days.length - 1]?.open ?? 0 }
}

/**
 * How many days would meet a drop that the server has not replayed yet. The curve only
 * carries closing prices while the server tests each bar's low, so this is an estimate.
 * A replay at another drop narrows it: a deeper drop can only keep days that already
 * hit, and a shallower one keeps all of them.
 */
export function estimateHitDays(hits: readonly DayHit[], dropPct: number, known: { drop: number; dates: readonly string[] } | null): number {
  if (!known) return hits.length
  if (dropPct === known.drop) return known.dates.length
  const dates = new Set(known.dates)
  if (dropPct > known.drop) return hits.filter((h) => dates.has(h.date)).length
  for (const h of hits) dates.add(h.date)
  return dates.size
}

/** One UTC day of the sample as the server saw it: its opening price and its lowest price. */
export interface DayExtent { date: string; open: number; low: number }

/** A decimal as whole digits plus the count of digits after the point, so a comparison at the boundary is exact. */
function scaled(value: number | string): { digits: bigint; scale: number } | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(typeof value === 'number' ? String(value) : value.trim())
  if (!match) return null
  const fraction = match[2] ?? ''
  return { digits: BigInt(match[1]! + fraction), scale: fraction.length }
}

const tenTo = (n: number) => 10n ** BigInt(n)

/**
 * The server's own test for a drop, `low <= reference × (1 − drop/100)`, in decimal
 * arithmetic: binary floating point would misjudge a day that lands exactly on the line.
 */
export function meetsDrop(low: number | string, reference: number | string, dropPct: number): boolean {
  const l = scaled(low)
  const r = scaled(reference)
  const d = scaled(dropPct)
  // Values outside plain decimal notation fall back to floating point with a hair of tolerance.
  if (!l || !r || !d) return Number(low) <= Number(reference) * (1 - dropPct / 100) * (1 + 1e-12)
  // low × 100 <= reference × (100 − drop), with every term scaled to a whole number.
  return l.digits * 100n * tenTo(r.scale + d.scale) <= r.digits * (100n * tenTo(d.scale) - d.digits) * tenTo(l.scale)
}

/**
 * The days a plain drop is met on, counted exactly as the server counts them. The
 * reference is each day's open, or `fixed` when the drop is measured from one price.
 */
export function exactHitDates(days: readonly DayExtent[], dropPct: number, fixed?: number | string | null): string[] {
  return days.filter((d) => meetsDrop(d.low, fixed ?? d.open, dropPct)).map((d) => d.date)
}

/** Index of the last point at or before `time`. */
export function indexAt(points: readonly Timed[], time: number): number {
  let lo = 0
  let hi = points.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (points[mid]!.time <= time) lo = mid
    else hi = mid - 1
  }
  return Math.max(0, lo)
}

export function dayStartIndex(backtest: Indexed, date: string): number | null {
  const index = backtest.day_index
  if (index && date in index) return Math.min(backtest.curve.length - 1, index[date]!)
  const from = Date.parse(date + 'T00:00:00Z') / 1000
  if (!Number.isFinite(from)) return null
  const i = backtest.curve.findIndex((p) => p.time >= from && p.time < from + DAY)
  return i < 0 ? null : i
}

/** Index of the last point of a UTC day, from the server's day index when it sent one. */
export function dayEndIndex(backtest: Indexed, date: string): number | null {
  const start = dayStartIndex(backtest, date)
  if (start === null) return null
  const day = Math.floor(backtest.curve[start]!.time / DAY)
  let i = start
  while (i + 1 < backtest.curve.length && Math.floor(backtest.curve[i + 1]!.time / DAY) === day) i++
  return i
}

/** Stretches where prices are missing: steps far longer than the bar size. Daily bars normally skip weekends and holidays. */
export function countGaps(points: readonly Timed[], interval?: string): number {
  if (points.length < 3) return 0
  const steps: number[] = []
  for (let i = 1; i < points.length; i++) steps.push(points[i]!.time - points[i - 1]!.time)
  const sorted = [...steps].sort((a, b) => a - b)
  const usual = sorted[sorted.length >> 1]!
  const limit = interval === '1d' || usual >= DAY ? 4.5 * DAY : usual * 1.5
  return steps.filter((s) => s > limit).length
}

/** How many days of prices the replay really covers, counted from its first point to the end of the window. */
export function coveredDays(backtest: { curve: readonly Timed[]; start: number; end: number }): number {
  const first = backtest.curve[0]?.time ?? backtest.start
  return Math.max(1, Math.round((backtest.end - Math.max(first, backtest.start)) / DAY))
}

export const tradeVerb = (t: Trade) => (t.side === 'buy' ? 'Bought' : 'Sold')

/** Time, price and the replay's own reason: the title of a trade's dot. */
export const tradeTitle = (t: Trade, symbol: string) =>
  `${tradeVerb(t)} ${t.quantity} ${symbol} at ${usd(t.price)}, ${utcStamp(t.time)}. ${t.reason}`

/** The replay's reason for a trade, in plain words. Unknown reasons are passed through as written. */
export function reasonText(t: Trade, plan: Plan): string {
  const r = t.reason.toLowerCase()
  const known = `known at ${utcClock(t.signal_time)}`
  if (r.startsWith('next open')) return `The condition was met in the bar before (${known}), so the replay filled at the opening price of the next bar.`
  if (r.includes('scheduled')) return 'This is a later part of a staged entry, bought on its scheduled day at the opening price.'
  if (r.includes('holding')) return `The ${duration(plan.exit_minutes)} holding time ran out (${known}), so the replay closed the position at the next bar\u2019s opening price.`
  if (r.includes('stop')) return `The price had moved ${plan.stop_pct ?? ''}% against the position (${known}), so the stop closed it at the next bar\u2019s opening price.`
  if (r.includes('take') || r.includes('profit')) return `The price had reached the ${plan.take_pct ?? ''}% gain (${known}), so the replay took the profit at the next bar\u2019s opening price.`
  return t.reason
}

export interface RunSummary {
  entries: Trade[]
  exits: Trade[]
  /** A position was still held when the window ended. */
  open: boolean
}

export function summarise(trades: readonly Trade[], side: Plan['side']): RunSummary {
  const entries = trades.filter((t) => t.side === side)
  const exits = trades.filter((t) => t.side !== side)
  return { entries, exits, open: entries.length > exits.length }
}

/** Server assumption lines about one topic, kept in the server's own words. */
export const assumptionsAbout = (assumptions: readonly string[], topic: RegExp) => assumptions.filter((a) => topic.test(a))

export const RANGES = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
] as const

export const rangeLabel = (days: number) => RANGES.find((r) => r.days === days)?.label ?? `${days} days`

export function readRange(search: string): number {
  const days = Number(new URLSearchParams(search).get('days'))
  return RANGES.some((r) => r.days === days) ? days : 30
}
