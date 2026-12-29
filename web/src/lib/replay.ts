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
