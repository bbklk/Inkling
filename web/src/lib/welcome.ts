/**
 * Pure logic for the welcome page. The server runs the rule and owns every money figure.
 * What lives here is the reading of the address bar, the shape of the picture, the words of
 * the answer, and the instant day count shown while the drop number is under the reader's hand.
 */
import type { Point } from '@/lib/rule'
import { duration, plural, usd, utcDay, utcStamp } from '@/lib/format'

export const ASSETS = [
  { value: 'ETH', label: 'ETH' },
  { value: 'BTC', label: 'BTC' },
] as const
export type Asset = (typeof ASSETS)[number]['value']

/** The replay works in whole UTC days, so "24 hours" is the last complete one. */
export const SPANS = [
  { value: '24h', label: '24 hours', days: 1 },
  { value: '7d', label: '7 days', days: 7 },
  { value: '30d', label: '30 days', days: 30 },
] as const
export type Span = (typeof SPANS)[number]['value']

/** The three holding periods the public replay accepts. */
export const HOLDS = [
  { value: '5m', label: '5 minutes later', minutes: 5 },
  { value: '1h', label: 'an hour later', minutes: 60 },
  { value: '1d', label: 'a day later', minutes: 1440 },
] as const
export type Hold = (typeof HOLDS)[number]['value']

export const DROP = { min: 0.5, max: 20, step: 0.1, start: 3 } as const

export interface Rule { drop: number; symbol: Asset; span: Span; hold: Hold }

export const spanDays = (span: Span): number => SPANS.find((s) => s.value === span)!.days
export const holdMinutes = (hold: Hold): number => HOLDS.find((h) => h.value === hold)!.minutes

const oneOf = <T extends string>(options: readonly { value: T }[], raw: string | null, fallback: T): T =>
  options.some((o) => o.value === raw) ? (raw as T) : fallback

/** The rule lives in the address bar, so a link reproduces the picture. Anything unreadable falls back to the default. */
export function readRule(search: string): Rule {
  const q = new URLSearchParams(search)
  const raw = q.get('drop')
  const drop = raw === null || raw.trim() === '' ? NaN : Number(raw)
  return {
    drop: Number.isFinite(drop) && drop > 0 ? Math.min(DROP.max, Math.max(DROP.min, Math.round(drop * 10) / 10)) : DROP.start,
    symbol: oneOf(ASSETS, q.get('symbol'), 'ETH'),
    span: oneOf(SPANS, q.get('span'), '30d'),
    hold: oneOf(HOLDS, q.get('hold'), '1d'),
  }
}

export const ruleSearch = (rule: Rule): string =>
  new URLSearchParams({ drop: rule.drop.toFixed(1), symbol: rule.symbol, span: rule.span, hold: rule.hold }).toString()

// ── The day count ───────────────────────────────────────────────────────────

export interface DayRange { date: string; open: number; low: number }

const UNIT = 10_000_000_000n
/** n × 10¹⁰ as an integer, read from the number's decimal form. Prices and percentages carry far fewer decimals. */
const scaled = (n: number): bigint => BigInt(n.toFixed(10).replace('.', ''))

/**
 * Did the price reach `dropPct` below the day's open? True when low ≤ open × (1 − drop/100),
 * compared as exact decimals so a low that sits precisely on the line counts, as it does on the server.
 */
export function reached(open: number, low: number, dropPct: number): boolean {
  if (!Number.isFinite(open) || !Number.isFinite(low) || !Number.isFinite(dropPct) || open <= 0) return false
  if (Math.abs(open) > 1e9 || Math.abs(low) > 1e9 || Math.abs(dropPct) > 1e9) return low <= open * (1 - dropPct / 100)
  // low ≤ open × (1 − drop/100)  ⇔  low × 100 ≤ open × (100 − drop)
  return scaled(low) * 100n * UNIT <= scaled(open) * (100n * UNIT - scaled(dropPct))
}

/** How many days met the rule, each judged on its own open and low. */
export const countDays = (ranges: readonly DayRange[], dropPct: number): number =>
  ranges.reduce((n, day) => n + (reached(day.open, day.low, dropPct) ? 1 : 0), 0)

// ── The picture ─────────────────────────────────────────────────────────────

const DAY = 86400
export const dayStart = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 1000

export interface Bar { time: number; as_of: number; price: number }

/**
 * The price line as it was known: each close sits at the last second of its bar, and the
 * line starts from the first day's opening price at the first second of the window.
 */
export function pricePoints(bars: readonly Bar[], ranges: readonly DayRange[], start: number): Point[] {
  const points: Point[] = []
  const first = ranges[0]
  if (first && bars[0] && dayStart(first.date) === start && bars[0].as_of > start) points.push({ time: start, price: first.open })
  for (const bar of bars) points.push({ time: bar.as_of, price: bar.price })
  return points
}

/** The curve never stretches further than this below its lowest price, so a rule line under it cannot be shown. */
export function chartFloor(points: readonly Point[]): number {
  let min = Infinity
  let max = -Infinity
  for (const p of points) { if (p.price < min) min = p.price; if (p.price > max) max = p.price }
  if (min === Infinity) return -Infinity
  return min - Math.max(max - min, max * 0.002) * 0.7
}

export interface Segment { from: number; to: number; level: number }

/** The pencil rule line: one level per UTC day, `dropPct` below that day's open. */
export function ruleSegments(ranges: readonly DayRange[], dropPct: number, until: number, floor = -Infinity): Segment[] {
  const segments: Segment[] = []
  for (const day of ranges) {
    const from = dayStart(day.date)
    const level = day.open * (1 - dropPct / 100)
    if (from >= until || level < floor) continue
    segments.push({ from, to: Math.min(from + DAY, until), level })
  }
  return segments
}

export interface FirstHit { date: string; signal_time: number; reference: string }

/** Where a ring goes: the moment the price first reached the line that day, on the line itself. */
export interface Ring { date: string; time: number; price: number; open: number }

/** Rings exactly where the server found them. */
export const settledRings = (hits: readonly FirstHit[], dropPct: number): Ring[] =>
  hits.map((h) => {
    const open = Number(h.reference)
    return { date: h.date, time: h.signal_time, price: open * (1 - dropPct / 100), open }
  })

export interface DayBars extends DayRange { bars: readonly Bar[] }

/** Groups the bars under their UTC day once, so a drag only has to walk the days. */
export function splitDays(bars: readonly Bar[], ranges: readonly DayRange[]): DayBars[] {
  const byDate = new Map<string, Bar[]>()
  for (const bar of bars) {
    const date = utcDay(bar.time)
    const list = byDate.get(date)
    if (list) list.push(bar)
    else byDate.set(date, [bar])
  }
  return ranges.map((day) => ({ ...day, bars: byDate.get(day.date) ?? [] }))
}

/**
 * Rings while the number is being dragged. Which days count is exact (open and low). When in the
 * day is an estimate: the browser only has each bar's close, so the ring sits at the first close
 * at or under the line, or at the day's lowest close when the dip never lasted to a close.
 * A ring the server already placed for another drop bounds the guess: a deeper drop cannot come sooner.
 */
export function estimatedRings(days: readonly DayBars[], dropPct: number, known?: { drop: number; hits: readonly FirstHit[] }): Ring[] {
  const anchors = new Map<string, number>()
  for (const hit of known?.hits ?? []) anchors.set(hit.date, hit.signal_time)
  const rings: Ring[] = []
  for (const day of days) {
    if (!reached(day.open, day.low, dropPct) || day.bars.length === 0) continue
    const level = day.open * (1 - dropPct / 100)
    let at: Bar | undefined
    let lowest = day.bars[0]!
    for (const bar of day.bars) {
      if (bar.price <= level) { at = bar; break }
      if (bar.price < lowest.price) lowest = bar
    }
    let time = (at ?? lowest).as_of
    const anchor = anchors.get(day.date)
    if (known && anchor !== undefined) time = dropPct >= known.drop ? Math.max(time, anchor) : Math.min(time, anchor)
    rings.push({ date: day.date, time, price: level, open: day.open })
  }
  return rings
}

/** The pen keeps an even pace across the month and only eases at its two ends. */
export const penEase = (k: number): number => {
  const t = Math.min(1, Math.max(0, k))
  return t < 0.5 ? 2 * t * t : 1 - ((2 - 2 * t) * (2 - 2 * t)) / 2
}

/** The window should end at the latest UTC midnight. One that ended earlier is a dated example. */
export const isDated = (end: number, now: number, graceSeconds = 3 * 3600): boolean => now - end > DAY + graceSeconds

// ── The one run ─────────────────────────────────────────────────────────────

export interface Fill { time: number; side: string; price: string; role?: string | null }

/** The parts of a replay that describe its single run. Older servers send only the first three. */
export interface RunSource {
  trades: readonly Fill[]
  trigger_days: number
  exit_minutes: number
  position_status?: string | null
  actual_hold_minutes?: number | null
  holding_rounded_up?: boolean | null
  holding_note?: string | null
}

export type Run =
  /** Nothing was bought. `met` says the rule was met but the window ended before a fill. */
  | { kind: 'none'; met: boolean }
  /** Bought, and the window ended before the sale: valued at the last price. `note` is the server's account of it, when sent. */
  | { kind: 'open'; buy: Fill; note: string }
  /** Bought and sold. `note` is set when the hold was not the one asked for, in the server's words when it sends them. */
  | { kind: 'closed'; buy: Fill; sell: Fill; heldMinutes: number; note: string }

const isEntry = (t: Fill) => (t.role ? t.role === 'entry' : t.side === 'buy')
const isExit = (t: Fill) => (t.role ? t.role === 'exit' : t.side === 'sell')
const sentence = (text: string | null | undefined) => {
  const trimmed = (text ?? '').trim()
  return !trimmed || /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

/** What the one run did. The server's own status and holding figures win over anything read from the fills. */
export function readRun(replay: RunSource): Run {
  const buy = replay.trades.find(isEntry)
  if (!buy || replay.position_status === 'no_entry') return { kind: 'none', met: replay.trigger_days > 0 }
  const sell = replay.trades.find((t) => isExit(t) && t.time >= buy.time)
  if (!sell || replay.position_status === 'open') return { kind: 'open', buy, note: sentence(replay.holding_note) }
  const between = Math.round((sell.time - buy.time) / 60)
  const heldMinutes = typeof replay.actual_hold_minutes === 'number' && replay.actual_hold_minutes > 0 ? replay.actual_hold_minutes : between
  const rounded = replay.holding_rounded_up ?? heldMinutes !== replay.exit_minutes
  const note = !rounded ? '' : sentence(replay.holding_note) || `The replay moves in 15-minute bars, so it held for ${duration(heldMinutes)}.`
  return { kind: 'closed', buy, sell, heldMinutes, note }
}

// ── Words ───────────────────────────────────────────────────────────────────

export const spanWords = (days: number): string => (days <= 1 ? '24 hours' : `${days} days`)

/** "that happened on 11 days", "that happened once" for a single day, "that never happened". The figure is the part that counts. */
export function happened(count: number, days: number): { before: string; figure: string; after: string } {
  if (count <= 0) return { before: 'that ', figure: 'never', after: ' happened' }
  if (days <= 1) return { before: 'that happened ', figure: 'once', after: '' }
  return { before: 'that happened on ', figure: plural(count, 'day'), after: '' }
}

/**
 * "have made" $2.11, "have lost" $1.01, or "be up" and "be down" while the run still holds: by the
 * sign the server reports. While a figure is still running to `toward`, a value that rounds to
 * nothing takes its words from where it is heading, so the sentence never reads "broken even" on the way.
 */
export function outcome(profit: number, open: boolean, toward = profit): { verb: string; figure: string } {
  const cents = (value: number) => Math.round(Math.abs(value) * 100)
  const even = cents(profit) === 0
  if (even && cents(toward) === 0) return { verb: open ? 'be level' : 'have broken even', figure: '' }
  const up = (even ? toward : profit) > 0
  const figure = usd(Math.abs(profit))
  if (open) return { verb: up ? 'be up' : 'be down', figure }
  return { verb: up ? 'have made' : 'have lost', figure }
}

/** The second sentence of the answer: what the one run did with the planned amount. Null when nothing was bought. */
export function resultWords(run: Run, profit: number, amount: string, toward = profit): { before: string; figure: string; after: string } | null {
  if (run.kind === 'none') return null
  const o = outcome(profit, run.kind === 'open', toward)
  const before = `The first time, ${usd(amount, 0)} would ${o.verb}`
  // A run that is still holding has no final result, only a value so far.
  const after = run.kind === 'open' ? ', not yet sold.' : '.'
  return { before: o.figure ? `${before} ` : before, figure: o.figure, after }
}

export interface RunFacts {
  run: Run
  amount: string
  costs: string
  /** The result as a share of the planned amount, in percentage points, when the server sends it. */
  allocationPct: number | null
}

const shareOf = (value: number | null, amount: string): string => {
  if (value === null || !Number.isFinite(value)) return ''
  const rounded = Number(value.toFixed(2))
  const sign = rounded < 0 ? '\u2212' : rounded > 0 ? '+' : ''
  return `${sign}${Math.abs(rounded).toFixed(2)}% of the ${usd(amount, 0)}`
}

/** The fine print under the answer: what the single run did, in the server's own figures. */
export function runDetail(f: RunFacts): string {
  if (f.run.kind === 'none') {
    return f.run.met
      ? 'The rule was met, but the window ended before a run with test money could buy.'
      : 'No day in this window fell that far, so a run with test money would have bought nothing. Try a smaller drop.'
  }
  const share = shareOf(f.allocationPct, f.amount)
  const costs = `${usd(f.costs)} in fees and slippage already taken off`
  const bought = `bought ${utcStamp(f.run.buy.time)} at ${usd(f.run.buy.price)}`
  const result = `${share ? `That is ${share}, with` : 'With'} ${costs}.`
  if (f.run.kind === 'open') {
    const holding = f.run.note || 'It was still holding when the window ended, so it is valued at the last price.'
    return `One run with test money: ${bought}. ${holding} ${result}`
  }
  const close = `One run with test money: ${bought}, sold ${utcStamp(f.run.sell.time)} at ${usd(f.run.sell.price)}, then stopped. ${result}`
  return f.run.note ? `${close} ${f.run.note}` : close
}
