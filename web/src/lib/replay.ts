/**
 * Pure helpers for the strategy workbench: editing the condition tree, comparing
 * versions, and reading a replay. Nothing here talks to the network.
 */
import type { Backtest, Condition, Plan, Strategy } from '@/api/types'
import type { CurveSegment } from '@/components/Curve'
import { duration, usd, utcClock, utcStamp } from './format'
import { knobs } from './plan'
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
 * Whether an older version can be saved again from where the rule is now. The server takes
 * testnet orders only from an idea written for the testnet, so a rule that has left the
 * testnet cannot be brought back onto it, by a change or by restoring a version.
 */
export const restorable = (target: Plan, current: Plan) => !(target.mode === 'Testnet' && current.mode !== 'Testnet')

/** Why a rule like this could not run on the testnet at all, or null when the rule itself would fit. */
export function testnetBar(plan: Plan): string | null {
  if (plan.symbol !== 'ETH') return `The testnet only trades ETH, so this ${plan.symbol} rule can run as a simulation or as watch only.`
  if (plan.installments !== 1) return 'The testnet takes a single order, so a rule that buys in several parts can run as a simulation or as watch only.'
  return null
}

// ── Undo and redo over saved versions ────────────────────────────────────────

/** `at` is the version whose rule is on screen; `top` is how far redo can go. */
export interface Trail { at: number; top: number }

const planOf = (versions: readonly Strategy[], version: number) => versions.find((v) => v.version === version)?.plan

/** The nearest earlier version with a different rule that can still be saved again. */
export function undoTarget(versions: readonly Strategy[], trail: Trail, current: Plan): number | null {
  for (let v = trail.at - 1; v >= 1; v--) {
    const plan = planOf(versions, v)
    if (plan && !samePlan(plan, current) && restorable(plan, current)) return v
  }
  return null
}

/** The nearest later version, up to where undo started, with a different rule that can still be saved again. */
export function redoTarget(versions: readonly Strategy[], trail: Trail, current: Plan): number | null {
  for (let v = trail.at + 1; v <= trail.top; v++) {
    const plan = planOf(versions, v)
    if (plan && !samePlan(plan, current) && restorable(plan, current)) return v
  }
  return null
}

// ── What a new version changed in the sentence ──────────────────────────────

/** How the condition differs between two versions, in terms of what the sentence has to rewrite. */
export type EntryChange =
  | { kind: 'same' }
  /** The same conditions with other numbers. Each entry is a leaf as `path:field`, such as `0.1:value` or `:period`. */
  | { kind: 'values'; moved: string[] }
  /** Conditions joined on or taken off: positions among the new rule's members, and among the old rule's. */
  | { kind: 'members'; added: number[]; removed: number[] }
  /** Anything else: the whole condition is read as rewritten. */
  | { kind: 'replaced' }

const joined = (c: Condition) => c.op === 'all' || c.op === 'any'
const membersOf = (c: Condition) => (joined(c) ? c.children ?? [] : [c])

function sameShape(a: Condition, b: Condition): boolean {
  if (a.op !== b.op) return false
  const x = a.children ?? []
  const y = b.children ?? []
  return x.length === y.length && x.every((child, i) => sameShape(child, y[i]!))
}

function movedLeaves(a: Condition, b: Condition, path: Path, out: string[]) {
  if (isGroup(a)) {
    (a.children ?? []).forEach((child, i) => movedLeaves(child, b.children![i]!, [...path, i], out))
    return
  }
  if (a.value !== b.value) out.push(`${path.join('.')}:value`)
  if (a.period !== b.period) out.push(`${path.join('.')}:period`)
}

/** The positions in `long` left over once `short` has been found inside it in order, or null when it is not all there. */
function leftOver(short: readonly Condition[], long: readonly Condition[]): number[] | null {
  const extra: number[] = []
  let found = 0
  long.forEach((c, i) => {
    if (found < short.length && same(short[found], c)) found++
    else extra.push(i)
  })
  return found === short.length ? extra : null
}

export function entryChange(before: Condition, after: Condition): EntryChange {
  const a = tidy(before)
  const b = tidy(after)
  if (same(a, b)) return { kind: 'same' }
  if (sameShape(a, b)) {
    const moved: string[] = []
    movedLeaves(a, b, [], moved)
    return { kind: 'values', moved }
  }
  // "Right away" has no part that could stay, and "and" turning into "or" changes what every part means.
  if (a.op === 'now' || b.op === 'now' || (joined(a) && joined(b) && a.op !== b.op)) return { kind: 'replaced' }
  const added = leftOver(membersOf(a), membersOf(b))
  if (added?.length) return { kind: 'members', added, removed: [] }
  const removed = leftOver(membersOf(b), membersOf(a))
  if (removed?.length) return { kind: 'members', added: [], removed }
  return { kind: 'replaced' }
}

export type Presence = 'same' | 'changed' | 'added' | 'removed'

const presence = (before: number | null | undefined, after: number | null | undefined): Presence =>
  before == null ? (after == null ? 'same' : 'added') : after == null ? 'removed' : before === after ? 'same' : 'changed'

/** Which places in the sentence differ between two plans. Each field is one place the reader can point at. */
export interface SentenceChange {
  /** The opening words themselves: an order became watch only or the reverse, or it is staged differently. */
  opening: boolean
  side: boolean
  amount: boolean
  entry: EntryChange
  basis: boolean
  /** The sentence about selling again, which watch only does not have. */
  exit: Presence
  hold: boolean
  stop: Presence
  take: Presence
  where: boolean
}

export function sentenceChange(before: Plan, after: Plan): SentenceChange {
  const wasWatch = before.mode === 'Watch'
  const isWatch = after.mode === 'Watch'
  const order = !wasWatch && !isWatch
  const staged = before.installments !== after.installments || (after.installments > 1 && before.interval_days !== after.interval_days)
  return {
    opening: wasWatch !== isWatch || before.symbol !== after.symbol || (order && staged),
    side: order && before.side !== after.side,
    amount: order && Number(before.amount) !== Number(after.amount),
    entry: entryChange(before.entry, after.entry),
    basis: before.basis !== after.basis,
    exit: wasWatch === isWatch ? 'same' : wasWatch ? 'added' : 'removed',
    hold: order && before.exit_minutes !== after.exit_minutes,
    stop: order ? presence(before.stop_pct, after.stop_pct) : 'same',
    take: order ? presence(before.take_pct, after.take_pct) : 'same',
    where: before.mode !== after.mode,
  }
}

/** Whether the sentence reads differently at all. */
export const sentenceMoves = (c: SentenceChange) =>
  c.opening || c.side || c.amount || c.entry.kind !== 'same' || c.basis || c.exit !== 'same' || c.hold || c.stop !== 'same' || c.take !== 'same' || c.where

/** Whether old words have to go before the new ones are written. A change that only adds has nothing to strike through. */
export const sentenceStrikes = (c: SentenceChange) =>
  c.opening || c.side || c.amount || c.basis || c.hold || c.where || c.exit === 'removed'
  || c.stop === 'changed' || c.stop === 'removed' || c.take === 'changed' || c.take === 'removed'
  || c.entry.kind === 'values' || c.entry.kind === 'replaced' || (c.entry.kind === 'members' && c.entry.removed.length > 0)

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

/**
 * The replay's reason for a trade, in plain words. Unknown reasons are passed through as written.
 * The fill price already carries the replay's slippage, so the words do not call it the opening price itself.
 */
export function reasonText(t: Trade, plan: Plan): string {
  const r = t.reason.toLowerCase()
  const known = `known at ${utcClock(t.signal_time)}`
  if (r.startsWith('next open')) return `The condition was met in the bar before (${known}), so the replay filled at the next bar\u2019s open.`
  if (r.includes('scheduled')) return 'This is a later part of a staged entry, filled on its scheduled day at the open.'
  if (r.includes('holding')) return `The ${duration(plan.exit_minutes)} holding time ran out (${known}), so the replay closed the position at the next bar\u2019s open.`
  if (r.includes('stop')) return `The price had moved ${plan.stop_pct ?? ''}% against the position (${known}), so the stop closed it at the next bar\u2019s open.`
  if (r.includes('take') || r.includes('profit')) return `The price had reached the ${plan.take_pct ?? ''}% gain (${known}), so the replay took the profit at the next bar\u2019s open.`
  return t.reason
}

/** Whether a trade opens the position or closes it: the server's word when it sends one, otherwise the side it traded on. */
export function tradeRole(t: Trade, side: Plan['side']): 'entry' | 'exit' {
  if (t.role === 'entry' || t.role === 'exit') return t.role
  return t.side === side ? 'entry' : 'exit'
}

export interface RunSummary {
  entries: Trade[]
  exits: Trade[]
  /** A position was still held when the window ended. */
  open: boolean
}

export function summarise(trades: readonly Trade[], side: Plan['side']): RunSummary {
  const entries = trades.filter((t) => tradeRole(t, side) === 'entry')
  const exits = trades.filter((t) => tradeRole(t, side) === 'exit')
  return { entries, exits, open: entries.length > exits.length }
}

export interface RunCounts { entries: number; exits: number; fills: number; closed: number | null; open: boolean }

type Counted = Pick<Backtest, 'trades' | 'trade_count' | 'closed_trade_count' | 'entry_count' | 'exit_count' | 'fill_count' | 'round_trip_count' | 'position_status'>

/** How often the run got in and out: the server's counts where it sends them, the trades list otherwise. */
export function runCounts(backtest: Counted, side: Plan['side']): RunCounts {
  const own = summarise(backtest.trades, side)
  const entries = backtest.entry_count ?? own.entries.length
  const exits = backtest.exit_count ?? own.exits.length
  return {
    entries,
    exits,
    fills: backtest.fill_count ?? backtest.trade_count ?? backtest.trades.length,
    closed: backtest.round_trip_count ?? backtest.closed_trade_count ?? null,
    open: backtest.position_status ? backtest.position_status === 'open' : entries > exits,
  }
}

/** The replay format whose costs and fills the server stands behind when a strategy is confirmed. */
export const REPLAY_VERSION = 2

/** A stored replay from before that format has to be calculated again before it can be confirmed. */
export const replayCurrent = (backtest: { replay_version?: number | null }) => (backtest.replay_version ?? 0) >= REPLAY_VERSION

// ── Moving through a replay ─────────────────────────────────────────────────

/** How many of these moments, in ascending order, have happened by `time`. */
export function happenedBy(times: readonly number[], time: number): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid]! <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * When each day's condition was first met, in order, so a playhead can count the days met so far.
 * A day the replay only names, without the moment, counts from the end of that day.
 */
export function metTimes(backtest: { trigger_dates: readonly string[]; daily_first_hits?: readonly { date: string; signal_time: number }[] }): number[] {
  const hits = new Map((backtest.daily_first_hits ?? []).map((h) => [h.date, h.signal_time]))
  return backtest.trigger_dates
    .map((date) => hits.get(date) ?? Date.parse(date + 'T00:00:00Z') / 1000 + DAY - 1)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
}

/** Where a jump along the line is after the fraction `k` of its time: it leaves quickly and settles into the target. */
export function travelAt(from: number, to: number, k: number): number {
  const t = Math.min(1, Math.max(0, k))
  const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
  return from + (to - from) * eased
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

// ── The time machine ────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A UTC day as it is written on the wheel and under the chart: "29 Nov". */
export function dayLabel(time: number): string {
  const d = new Date(time * 1000)
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}

/** The bars that begin a UTC day, in order: where the wheel has its firm notches. */
export function dayStarts(points: readonly Timed[]): number[] {
  const out: number[] = []
  let day = NaN
  points.forEach((p, i) => {
    const d = Math.floor(p.time / DAY)
    if (d !== day) out.push(i)
    day = d
  })
  return out
}

/** How the wheel is geared: its length in bars, where its firm notches are, and how wide a bar is on its surface. */
export interface Tape {
  /** Bars in the window. Positions run from 0 to count − 1. */
  count: number
  /** Bars that start a UTC day, ascending. */
  days: readonly number[]
  /** Width of one bar on the wheel's surface, in px. */
  barPx: number
}

/**
 * The tape for a series. A day is about a hand's width on the wheel whatever the bar size, and a
 * bar is never narrower than a tick can be drawn.
 */
export function tapeOf(points: readonly Timed[]): Tape {
  const days = dayStarts(points)
  const spans = days.slice(1).map((d, i) => d - days[i]!).sort((a, b) => a - b)
  const perDay = spans[spans.length >> 1] ?? Math.max(1, points.length)
  return { count: points.length, days, barPx: Math.min(48, Math.max(3, 288 / perDay)) }
}

/** The time under a position on the tape: between two bars it is between their times. */
export function timeAt(points: readonly Timed[], pos: number): number {
  if (points.length === 0) return 0
  const p = Math.min(points.length - 1, Math.max(0, pos))
  const i = Math.min(points.length - 2, Math.floor(p))
  if (i < 0) return points[0]!.time
  return points[i]!.time + (points[i + 1]!.time - points[i]!.time) * (p - i)
}

/** The position on the tape of a moment: the bar at or before it, plus how far it is towards the next. */
export function posAt(points: readonly Timed[], time: number): number {
  if (points.length < 2) return 0
  const i = indexAt(points, time)
  const a = points[i]!.time
  const b = points[i + 1]?.time
  if (b === undefined || time <= a) return time < a ? 0 : i
  return i + Math.min(1, (time - a) / (b - a))
}

/** How the wheel feels. Distances are px on its surface, so the feel is the same whatever the bar size. */
export const WHEEL = {
  /** Per second: a wheel left to itself loses nine tenths of its speed in a second. */
  friction: 2.3,
  /** px per second under which the nearest notch takes hold of it. */
  catchSpeed: 150,
  /** px either side of a day boundary inside which that notch wins over a bar's. */
  dayReach: 44,
  /** Stiffness and damping of a day's notch: firm enough to rock once as the wheel drops in. */
  day: [300, 24] as const,
  /** Of a bar's notch: it settles without rocking. */
  bar: [240, 31] as const,
} as const

type JogMode = 'rest' | 'held' | 'coast' | 'settle' | 'travel' | 'run'

/**
 * The jog wheel of the time machine as a body with weight. Under the hand it goes exactly where
 * it is put. Let go, it keeps turning and slows; once slow it drops into a notch: a day boundary
 * when one is near where it would have stopped, the nearest bar otherwise. Thrown hard, it passes
 * notches until it has slowed. Positions are in bars.
 */
export class Jog {
  pos: number
  /** Bars per second. */
  vel = 0
  mode: JogMode = 'rest'
  private goal = 0
  private k = 0
  private c = 0
  private from = 0
  private clock = 0
  private length = 0

  constructor(readonly tape: Tape, pos?: number) {
    this.pos = this.clamp(pos ?? tape.count - 1)
  }

  get max(): number {
    return Math.max(0, this.tape.count - 1)
  }

  /** Turning by itself: not at rest and not under the hand. */
  get moving(): boolean {
    return this.mode !== 'rest' && this.mode !== 'held'
  }

  private clamp(pos: number): number {
    return Math.min(this.max, Math.max(0, pos))
  }

  /** The notch a wheel stopping at `at` drops into, and whether it is a day's. */
  notch(at: number): { to: number; firm: boolean } {
    const days = this.tape.days
    let lo = 0
    let hi = days.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (days[mid]! <= at) lo = mid
      else hi = mid - 1
    }
    let near = Infinity
    for (const d of [days[lo], days[lo + 1]]) {
      if (d !== undefined && Math.abs(d - at) < Math.abs(near - at)) near = d
    }
    if (Math.abs(near - at) * this.tape.barPx <= WHEEL.dayReach) return { to: this.clamp(near), firm: true }
    return { to: this.clamp(Math.round(at)), firm: false }
  }

  /** The next day boundary in a direction, or the end of the tape. */
  dayFrom(at: number, direction: 1 | -1): number {
    const days = this.tape.days
    if (direction > 0) return days.find((d) => d > at + 1e-6) ?? this.max
    for (let i = days.length - 1; i >= 0; i--) if (days[i]! < at - 1e-6) return days[i]!
    return 0
  }

  grab(): void {
    this.mode = 'held'
    this.vel = 0
  }

  /** While held the wheel is under the hand: no easing, no lag. */
  drag(pos: number): void {
    this.mode = 'held'
    this.pos = this.clamp(pos)
  }

  /** Let go with the hand's speed, in bars per second. */
  release(vel: number): void {
    this.vel = vel
    this.mode = 'coast'
    if (Math.abs(vel) * this.tape.barPx <= WHEEL.catchSpeed) this.settle()
  }

  private settle(): void {
    const { to, firm } = this.notch(this.pos + this.vel / WHEEL.friction)
    const [k, c] = firm ? WHEEL.day : WHEEL.bar
    this.goal = to
    this.k = k
    this.c = c
    this.mode = 'settle'
  }

  /** Turn at a steady rate, in bars per second, until an end of the tape stops it. */
  run(rate: number): void {
    this.vel = rate
    this.mode = rate === 0 ? 'rest' : 'run'
  }

  /** Stop turning: the wheel drops into the notch it is passing. */
  stop(): void {
    if (this.mode === 'rest' || this.mode === 'held') return
    this.vel *= 0.2
    this.settle()
  }

  /** Go to a bar and stop there, leaving quickly and arriving gently. A longer way takes a little longer. */
  travel(to: number): void {
    const goal = this.clamp(Math.round(to))
    if (goal === this.pos) { this.mode = 'rest'; this.vel = 0; return }
    const px = Math.abs(goal - this.pos) * this.tape.barPx
    this.from = this.pos
    this.goal = goal
    this.clock = 0
    this.length = Math.min(0.9, 0.26 + 0.08 * Math.log2(1 + px / 60))
    this.mode = 'travel'
  }

  /** Be somewhere at once, without motion. */
  put(pos: number): void {
    this.pos = this.clamp(pos)
    this.vel = 0
    this.mode = 'rest'
  }

  /** Advance by `dt` seconds. Returns whether the wheel is still turning by itself. */
  step(dt: number): boolean {
    let left = Math.min(Math.max(dt, 0), 0.1)
    while (left > 1e-9 && this.moving) {
      const h = Math.min(left, 1 / 240)
      left -= h
      this.tick(h)
    }
    return this.moving
  }

  private tick(h: number): void {
    if (this.mode === 'run') {
      this.pos += this.vel * h
      if (this.pos <= 0 || this.pos >= this.max) this.put(this.pos)
    } else if (this.mode === 'coast') {
      this.vel *= Math.exp(-WHEEL.friction * h)
      this.pos += this.vel * h
      if (this.pos <= 0 || this.pos >= this.max) this.put(this.pos)
      else if (Math.abs(this.vel) * this.tape.barPx <= WHEEL.catchSpeed) this.settle()
    } else if (this.mode === 'settle') {
      this.vel += (-this.k * (this.pos - this.goal) - this.c * this.vel) * h
      this.pos += this.vel * h
      const px = this.tape.barPx
      if (Math.abs(this.pos - this.goal) * px < 0.25 && Math.abs(this.vel) * px < 5) this.put(this.goal)
    } else if (this.mode === 'travel') {
      this.clock += h
      const k = this.clock / this.length
      const before = this.pos
      this.pos = travelAt(this.from, this.goal, k)
      this.vel = (this.pos - before) / h
      if (k >= 1) this.put(this.goal)
    }
  }
}

/** One window of a counter: the character it shows and, for a digit, which one, so its column can be rolled to it. */
export interface CounterCell { char: string; digit: number | null }

/** A text set right-aligned in a counter of `width` windows. Text that is too long keeps its right end. */
export function counterCells(text: string, width: number): CounterCell[] {
  const chars = [...text].slice(-width)
  const out: CounterCell[] = []
  for (let i = 0; i < width - chars.length; i++) out.push({ char: '', digit: null })
  for (const char of chars) out.push({ char, digit: char >= '0' && char <= '9' ? Number(char) : null })
  return out
}

/**
 * The rule line as one stroke from left to right: level through each stretch, stepping where the
 * next one begins. Each entry is a corner, in time and price.
 */
export function ruleCorners(segments: readonly CurveSegment[]): { time: number; level: number }[] {
  const out: { time: number; level: number }[] = []
  for (const s of segments) {
    out.push({ time: s.from, level: s.level }, { time: s.to, level: s.level })
  }
  return out
}

/** A store for where the playhead is, read by everything that follows it without a render in between. */
export class Playhead {
  /** Position in bars; between two bars while the wheel turns. */
  pos = 0
  moving = false
  private readers = new Set<(pos: number, moving: boolean) => void>()

  watch(reader: (pos: number, moving: boolean) => void): () => void {
    this.readers.add(reader)
    return () => { this.readers.delete(reader) }
  }

  set(pos: number, moving: boolean): void {
    if (pos === this.pos && moving === this.moving) return
    this.pos = pos
    this.moving = moving
    for (const reader of this.readers) reader(pos, moving)
  }
}
