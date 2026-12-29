/**
 * Pure helpers for the "challenge this strategy" page. The server owns the reasoning, the
 * alternatives, the suggested changes and every figure. What is here only reads them: which line
 * ended ahead, what a patch changes in words, what each line was worth at one moment, and how to
 * draw 2,880 points in a few hundred pixel columns without losing a high or a low.
 */
import type { Comparison, CompareResponse, CouncilView, Improvement, PlanPatch, StressScenario, SuggestedPatch } from '@/api/lab'
import type { Condition, Plan } from '@/api/types'
import { duration, pct, usd } from './format'
import type { Pt } from './line'
import { basisText, conditionText, describeDiff, exitText, planText } from './plan'

/** The window the compare, stress and council endpoints look at, for copy shown before they answer. */
export const REPLAY_DAYS = 30

const cents = (n: number) => Math.round(n * 100) / 100

/** "$50" for whole dollars, "$33.33" otherwise. */
export const dollars = (value: number | string) => {
  const n = Number(value)
  return Number.isInteger(n) ? usd(n, 0) : usd(n)
}

/** A result in points with its sign; a figure under a tenth of a point keeps a third decimal so it does not read as zero. */
export const percent = (value: number) => pct(value, Math.abs(value) < 0.1 && value !== 0 ? 3 : 2)

/** "+$5.46", "−$0.44", "$0.00". */
export const signed = (n: number) => (cents(n) > 0 ? '+' : '') + usd(cents(n) === 0 ? 0 : n)

export function list(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
/** Small counts as words, the way a sentence wants them. */
export const inWords = (n: number) => NUMBERS[n] ?? String(n)

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

// ── The lines of the race ───────────────────────────────────────────────────

export interface LinePoint { time: number; value: number }

export interface Line {
  /** The server's name for this rule; also its key. */
  name: string
  /** What the reader sees: the server's name, or "Your plan". */
  label: string
  current: boolean
  /** Account value over the window, from the shared start. */
  points: LinePoint[]
  /** What every line started with: the server's `initial_capital`. */
  start: number
  /** The result in dollars, rounded to cents by the server. */
  pnl: number
  /** The unrounded figure lines are ranked on. */
  rank: number
  /** Result in points of the whole test account, idle cash included. */
  accountPct: number | null
  /** Result in points of the full planned budget, when the server sends it. */
  budgetPct: number | null
  /** Largest fall from an earlier high, in points of the whole test account. */
  drawdownPct: number | null
  /** How many fills the replay made. */
  fills: number
  /** What would turn the current plan into this rule, exactly as the server sent it. */
  patch: PlanPatch
  /** Its place in the server's own list, which says nothing about how it ended. */
  order: number
  /** The comparison as it arrived, for the figures only some servers send. */
  sent: Comparison
}

/** The server names the reader's own plan "Current". */
const isCurrent = (name: string) => name.trim().toLowerCase() === 'current'

/**
 * Every rule the server compared, best result first. Lines are ranked on a figure the server did
 * not round to cents, and equal results keep the server's order.
 */
export function buildLines(compare: CompareResponse): Line[] {
  const start = Number(compare.initial_capital)
  const sent = Object.entries(compare.comparisons ?? {})
  // Every line is ranked on the same figure: the exact result where each rule carries one, the unrounded return otherwise.
  const exactly = sent.length > 0 && sent.every(([, c]) => c.profit_loss_exact != null && Number.isFinite(Number(c.profit_loss_exact)))
  const lines = sent.map(([name, c], order): Line => {
    // `as_of` is the close of the bar, the moment its account value became known.
    const points = (c.curve ?? []).map((p) => ({ time: p.as_of ?? p.time, value: Number(p.equity) })).filter((p) => Number.isFinite(p.value))
    // Every line leaves from the same point: the starting amount at the start of the window.
    if (points.length && Number.isFinite(start) && points[0]!.time > compare.start) points.unshift({ time: compare.start, value: start })
    const pnl = Number(c.profit_loss)
    return {
      name,
      label: isCurrent(name) ? 'Your plan' : name,
      current: isCurrent(name),
      points,
      start,
      pnl: Number.isFinite(pnl) ? pnl : 0,
      rank: exactly ? Number(c.profit_loss_exact) : finite(c.total_return_pct) ? c.total_return_pct : Number.isFinite(pnl) ? pnl : 0,
      accountPct: finite(c.portfolio_return_pct) ? c.portfolio_return_pct : finite(c.total_return_pct) ? c.total_return_pct : null,
      budgetPct: finite(c.allocation_return_pct) ? c.allocation_return_pct : null,
      drawdownPct: finite(c.max_drawdown_pct) ? c.max_drawdown_pct : null,
      fills: finite(c.fill_count) ? c.fill_count : c.trade_count,
      patch: c.patch ?? {},
      order,
      sent: c,
    }
  })
  return lines.map((line, i) => ({ line, i })).sort((a, b) => b.line.rank - a.line.rank || a.i - b.i).map((x) => x.line)
}

export interface Standing { current: Line | null; better: Line[]; level: Line[]; alternatives: number }

/** Which alternatives ended ahead of the reader's plan, on the unrounded figure. */
export function standing(lines: readonly Line[]): Standing {
  const current = lines.find((l) => l.current) ?? null
  const others = lines.filter((l) => !l.current)
  if (!current) return { current, better: [], level: [], alternatives: others.length }
  return {
    current,
    better: others.filter((l) => l.rank > current.rank),
    level: others.filter((l) => l.rank === current.rank),
    alternatives: others.length,
  }
}

/** True when the replay ended while the rule was still holding: its result is a value at the last price, not a finished trade. */
export const stillOpen = (line: Line) => line.sent.position_status === 'open'

/**
 * Two results side by side in the server's own dollars. A gap too small to show in cents is said
 * in words, and a result that is only a value at the last price says so.
 */
export function against(other: Line, current: Line): string {
  const open = stillOpen(other) ? ' with its position still open' : ''
  if (signed(other.pnl) === signed(current.pnl)) return `ended ahead of your plan by less than a cent${open}, both at ${signed(current.pnl)}`
  return `ended at ${signed(other.pnl)}${open}, against ${signed(current.pnl)} for your plan`
}

/** One plain sentence on where the current plan finished among the alternatives. */
export function verdict(lines: readonly Line[]): string {
  const s = standing(lines)
  if (!s.current) return 'Your current plan is missing from this comparison, so these are only the alternatives.'
  if (s.alternatives === 0) return 'No alternatives came back to set your plan against.'
  const [best, ...rest] = s.better
  // A plan that never traded has a flat line: say so before ranking it.
  const idle = s.current.fills === 0 ? 'Your plan made no trades in this window, so its line stays flat. ' : ''
  if (!best) {
    const tie = s.level.length ? ` ${list(s.level.map((l) => l.label))} ended level with it.` : ''
    const none = s.alternatives === 1 ? 'The one alternative did no better' : `None of the ${inWords(s.alternatives)} alternatives did better`
    return `${idle}${none} than your plan in this replay.${tie}`
  }
  const also = rest.length ? ` ${list(rest.map((l) => l.label))} also did better.` : ''
  return `${idle}${idle ? 'It' : 'Your plan'} was not the best of these. ${best.label} ${against(best, s.current)}.${also}`
}

// ── Reading the lines at one moment ─────────────────────────────────────────

/** Index of the last point at or before a moment: what the account was known to be worth then. */
export function indexAt(points: readonly LinePoint[], time: number): number {
  let lo = 0
  let hi = points.length - 1
  if (hi < 1 || time <= points[0]!.time) return 0
  if (time >= points[hi]!.time) return hi
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid]!.time <= time) lo = mid
    else hi = mid
  }
  return lo
}

/** Index of the point closest in time, for a pointer that lands between two bars. */
/** One simulated fill in the replay of the reader's own plan, on the bar whose close first carries it. */
export interface Fill { index: number; side: 'buy' | 'sell'; words: string }

/** What the saved replay of the reader's own plan records beyond its curve: its fills and its deepest moment. */
export interface OwnRecord { fills: Fill[]; deepest: number | null }

/** The parts of a saved replay that are read here. */
export interface SavedReplay {
  version: number
  start: number
  end: number
  data_version: string
  trades?: readonly { time: number; side: string; price: string | number; quantity: string | number; fee: string | number; reason?: string | null }[] | null
  drawdown_time?: number | null
}

/**
 * The fills and the deepest moment of the reader's own plan, read from its saved replay. They are shown only
 * when that replay is the very one the comparison drew (same version, same window, same prices); the other
 * rules come with no fills. Nothing is worked out here: each record goes on the bar the server timed it at.
 */
export function ownRecord(saved: SavedReplay | null | undefined, compare: CompareResponse, grid: readonly LinePoint[], symbol: string): OwnRecord | null {
  const mine = Object.entries(compare.comparisons ?? {}).find(([name]) => isCurrent(name))?.[1]
  const bars = mine?.curve ?? []
  if (!saved || !mine || bars.length < 2 || grid.length < 2) return null
  if (saved.version !== compare.version || saved.start !== compare.start || saved.end !== compare.end || saved.data_version !== mine.data_version) return null
  // The server times a record at the open of a bar; the strand shows it from that bar's close on.
  const barOf = (time: number): number | null => {
    if (!Number.isFinite(time) || time < bars[0]!.time || time > compare.end) return null
    let lo = 0
    let hi = bars.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (bars[mid]!.time <= time) lo = mid
      else hi = mid - 1
    }
    return nearestIndex(grid, bars[lo]!.as_of ?? bars[lo]!.time)
  }
  const fills: Fill[] = []
  for (const trade of saved.trades ?? []) {
    const index = barOf(trade.time)
    if (index === null) continue
    const sold = trade.side === 'sell'
    const why = trade.reason ? ` Reason: ${trade.reason}.` : ''
    fills.push({ index, side: sold ? 'sell' : 'buy', words: `${sold ? 'Sold' : 'Bought'} ${trade.quantity} ${symbol} at ${usd(trade.price)}, fee ${usd(trade.fee)}.${why}` })
  }
  fills.sort((a, b) => a.index - b.index)
  const deepest = saved.drawdown_time == null ? null : barOf(saved.drawdown_time)
  return fills.length || deepest !== null ? { fills, deepest } : null
}

/** The bar of the next fill after `from`, going round to the first one after the last. */
export function nextFill(fills: readonly Fill[], from: number): number | null {
  if (!fills.length) return null
  return (fills.find((f) => f.index > from) ?? fills[0]!).index
}

export function nearestIndex(points: readonly LinePoint[], time: number): number {
  const lo = indexAt(points, time)
  const hi = Math.min(points.length - 1, lo + 1)
  if (hi === lo) return lo
  return time - points[lo]!.time <= points[hi]!.time - time ? lo : hi
}

/** A line's account value at the playhead. Always a value the server sent, never one in between. */
export const valueAt = (line: Line, time: number) => line.points[indexAt(line.points, time)]?.value ?? line.start

// ── Drawing ─────────────────────────────────────────────────────────────────

/**
 * What a chart `columns` pixels wide can show of a line: in every pixel column its lowest and its
 * highest point, in the order they happened, plus the very first and the very last point. Every
 * point kept is one the server sent, at its own time and value: nothing is averaged or smoothed.
 * A flat stretch is kept as its two ends, which draws the same line.
 */
export function reduce(points: readonly LinePoint[], t0: number, t1: number, columns: number): LinePoint[] {
  if (points.length <= 2 || columns < 1 || !(t1 > t0)) return [...points]
  const column = (time: number) => Math.min(columns - 1, Math.max(0, Math.floor(((time - t0) / (t1 - t0)) * columns)))
  const kept: LinePoint[] = []
  const keep = (p: LinePoint) => {
    const n = kept.length
    if (n >= 2 && kept[n - 1]!.value === p.value && kept[n - 2]!.value === p.value) kept[n - 1] = p
    else kept.push(p)
  }
  let i = 0
  while (i < points.length) {
    const here = column(points[i]!.time)
    let low = i
    let high = i
    let j = i + 1
    while (j < points.length && column(points[j]!.time) === here) {
      if (points[j]!.value < points[low]!.value) low = j
      if (points[j]!.value > points[high]!.value) high = j
      j++
    }
    keep(points[Math.min(low, high)]!)
    if (low !== high) keep(points[Math.max(low, high)]!)
    i = j
  }
  const first = points[0]!
  const last = points[points.length - 1]!
  if (kept[0] !== first) kept.unshift(first)
  if (kept[kept.length - 1] !== last) keep(last)
  return kept
}

/**
 * The top-to-bottom order of the labels that ride on the playhead. It follows the lines, but two
 * labels only swap once their lines are more than `slack` apart, so lines that run together do
 * not make their labels flicker.
 */
export function keepOrder(previous: readonly number[], ys: readonly number[], slack: number): number[] {
  const order = previous.filter((i, k) => i >= 0 && i < ys.length && previous.indexOf(i) === k)
  for (let i = 0; i < ys.length; i++) if (!order.includes(i)) order.push(i)
  for (let k = 1; k < order.length; k++) {
    const moving = order[k]!
    let at = k
    while (at > 0 && ys[moving]! < ys[order[at - 1]!]! - slack) {
      order[at] = order[at - 1]!
      at--
    }
    order[at] = moving
  }
  return order
}

/**
 * Where each label sits: in the given order, none closer than `gap` to the next, inside
 * [lo, hi], and as near as that allows to its own line. Labels that would collide share the
 * displacement, so a group stays centred on the lines it names.
 */
export function placeLabels(order: readonly number[], ys: readonly number[], lo: number, hi: number, gap: number): number[] {
  interface Block { first: number; count: number; sum: number }
  const top = (b: Block) => Math.max(lo, Math.min(hi - (b.count - 1) * gap, b.sum / b.count))
  const blocks: Block[] = []
  for (let k = 0; k < order.length; k++) {
    let block: Block = { first: k, count: 1, sum: Math.min(hi, Math.max(lo, ys[order[k]!]!)) }
    for (let before = blocks[blocks.length - 1]; before && top(before) + before.count * gap > top(block); before = blocks[blocks.length - 1]) {
      blocks.pop()
      block = { first: before.first, count: before.count + block.count, sum: before.sum + block.sum - block.count * before.count * gap }
    }
    blocks.push(block)
  }
  const out = new Array<number>(ys.length).fill(lo)
  for (const b of blocks) for (let r = 0; r < b.count; r++) out[order[b.first + r]!] = top(b) + r * gap
  return out
}

// ── A patch in words ────────────────────────────────────────────────────────

export interface DiffRow { key: string; label: string; before: string; after: string }

const same = (key: string, a: unknown, b: unknown, basis: Plan['basis']) => {
  if (key === 'entry' && a && b) return conditionText(a as Condition, basis) === conditionText(b as Condition, basis)
  if (key === 'amount') return Number(a) === Number(b)
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** Only the fields of a patch that would really change the plan. Used to describe it, never to send it. */
export function effectivePatch(plan: Plan, patch: PlanPatch | null | undefined): PlanPatch {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!same(key, (plan as unknown as Record<string, unknown>)[key], value, plan.basis)) out[key] = value
  }
  return out as PlanPatch
}

/** One string per distinct change, so the same change sent by two parts of the server is offered once. */
export function patchKey(plan: Plan, patch: PlanPatch | null | undefined): string {
  const real = effectivePatch(plan, patch) as Record<string, unknown>
  return JSON.stringify(Object.keys(real).sort().map((key) => [
    key,
    key === 'entry' && real[key] ? conditionText(real[key] as Condition, plan.basis) : key === 'amount' ? Number(real[key]) : real[key] ?? null,
  ]))
}

/**
 * Whether a patch is a change the reader can take. A missing or empty patch, or one the plan
 * already satisfies, offers nothing. A patch that would move a simulation or a watch onto the
 * testnet cannot work: the server only starts testnet plans from a new idea.
 */
export type Offer = 'change' | 'nothing' | 'testnet'
export function offer(plan: Plan, patch: PlanPatch | null | undefined): Offer {
  const real = effectivePatch(plan, patch)
  if (Object.keys(real).length === 0) return 'nothing'
  return real.mode === 'Testnet' ? 'testnet' : 'change'
}

function phrase(key: string, before: unknown, after: unknown, plan: Plan): string {
  const none = (v: unknown) => v === null || v === undefined
  switch (key) {
    case 'mode':
      if (after === 'Watch') return 'Only watch it'
      return after === 'Testnet' ? 'Run it on the Hyperliquid testnet' : 'Run it in the simulation'
    case 'stop_pct':
      if (none(after)) return 'Remove the stop'
      return none(before) ? `Add a ${after as number}% stop` : `Move the stop from ${before as number}% to ${after as number}%`
    case 'take_pct':
      if (none(after)) return 'Remove the take profit'
      return none(before) ? `Take profit at a ${after as number}% gain` : `Move the take profit from ${before as number}% to ${after as number}%`
    case 'amount': return `${Number(after) < Number(before) ? 'Lower' : 'Raise'} the amount to ${dollars(after as string)}`
    case 'exit_minutes': return `${plan.side === 'buy' ? 'Sell' : 'Buy back'} after ${duration(after as number)} instead of ${duration(before as number)}`
    case 'side': return after === 'sell' ? 'Sell instead of buy' : 'Buy instead of sell'
    case 'entry': return `Change the trigger to: ${conditionText(after as Condition, plan.basis)}`
    case 'installments': return after === 1 ? 'Buy it all at once' : `Split it into ${after as number} buys`
    case 'interval_days': return `Leave ${after as number} days between buys`
    case 'symbol': return `Switch to ${String(after)}`
    case 'basis': return `Measure from ${basisText[after as Plan['basis']]}`
    case 'expires_at': return none(after) ? 'Keep waiting, with no deadline' : 'Set a deadline'
    default: return `Change ${describeDiff(key, before, after, plan.basis).label.toLowerCase()} to ${String(after)}`
  }
}

/** The whole plan in sentences, the way the rest of the app writes it. */
export function planSummary(plan: Plan): string {
  if (plan.mode === 'Watch') return `${planText(plan)} Watch only: no money moves.`
  const parts = [planText(plan), `${exitText(plan)}.`]
  if (plan.installments > 1) parts.push(`Split into ${plan.installments} buys, ${plan.interval_days} days apart.`)
  return parts.join(' ')
}

export interface PatchWords {
  /** The change as an instruction, for a patch the server did not name: "Add a 3% stop". */
  title: string
  /** Each field that changes, before and after. */
  rows: DiffRow[]
  /** The plan this patch leads to, in sentences. */
  becomes: string
}

export function describePatch(plan: Plan, patch: PlanPatch | null | undefined): PatchWords {
  const real = effectivePatch(plan, patch) as Record<string, unknown>
  const before = plan as unknown as Record<string, unknown>
  const keys = Object.keys(real)
  const rows = keys.map((key) => ({ key, ...describeDiff(key, before[key], real[key], plan.basis) }))
  const next = { ...plan, ...real } as Plan
  const phrases = keys.map((key) => phrase(key, before[key], real[key], plan))
  const title = keys.length === 0 ? 'No change'
    : phrases.length <= 2 ? phrases.map((p, i) => (i ? p.charAt(0).toLowerCase() + p.slice(1) : p)).join(' and ')
      : planText(next).replace(/\.$/, '')
  return { title, rows, becomes: planSummary(next) }
}

/** Who wrote a piece of reasoning, as the response names it. An unknown value is shown as sent. */
export const writtenBy = (source: string | null | undefined) =>
  source === 'Agno' ? 'the language model' : source === 'Rules' || !source ? 'fixed rules' : source

// ── The changes worth offering ──────────────────────────────────────────────

/** Where on the page a change comes from: the race, an investor's method, the stress test, or the server's own list. */
export type Origin = 'race' | 'method' | 'stress' | 'server'

export interface Backing {
  origin: Origin
  /** The name the server gave the change there. */
  title: string
  /** The investor whose method asks for it. */
  investor?: string
  /** How that method's text was written. */
  source?: string
  /** The server's own reason, when it gave one. */
  reason?: string
}

export interface Change {
  key: string
  title: string
  /** The patch to post, untouched. */
  patch: PlanPatch
  rows: DiffRow[]
  becomes: string
  backing: Backing[]
  /** The same change as it ran in the race, when the server replayed it. */
  replay: Line | null
}

export interface Changes {
  /** The changes shown first. */
  top: Change[]
  /** Every other change the server sent. */
  more: Change[]
  /** How many alternatives ended ahead of the plan, takeable or not. */
  better: number
  alternatives: number
}

export interface Sent {
  lines: readonly Line[] | null
  views?: readonly CouncilView[] | null
  stress?: readonly SuggestedPatch[] | null
  improvements?: readonly Improvement[] | null
}

const TITLE_FROM: readonly Origin[] = ['server', 'stress', 'race', 'method']

/**
 * The changes the server sent, each offered once, in the order the page presents them: one from
 * each part of the page in turn. First the alternative that ended furthest ahead in the race, then
 * what the leading investor's method asks for, then what the stress test suggests, then the
 * server's own list, and round again. A change that came from several places keeps all of them
 * as its backing. Patches that change nothing, or cannot work, are left out.
 */
export function chooseChanges(plan: Plan, sent: Sent, limit = 3): Changes {
  const s = standing(sent.lines ?? [])
  type Candidate = Backing & { patch: PlanPatch | null | undefined }
  const queues: Candidate[][] = [
    s.better.map((line) => ({ origin: 'race', title: line.name, patch: line.patch })),
    (sent.views ?? []).map((view) => ({ origin: 'method', title: describePatch(plan, view.suggested_patch).title, investor: view.investor, source: view.source, patch: view.suggested_patch })),
    (sent.stress ?? []).map((p) => ({ origin: 'stress', title: p.title, patch: p.patch })),
    (sent.improvements ?? []).map((p) => ({ origin: 'server', title: p.title, reason: p.reason, patch: p.patch })),
  ]
  const found = new Map<string, Change>()
  const longest = Math.max(0, ...queues.map((q) => q.length))
  for (let turn = 0; turn < longest; turn++) {
    for (const queue of queues) {
      const candidate = queue[turn]
      if (!candidate?.patch || offer(plan, candidate.patch) !== 'change') continue
      const { patch, ...backing } = candidate
      const key = patchKey(plan, patch)
      const known = found.get(key)
      if (known) known.backing.push(backing)
      else {
        const words = describePatch(plan, patch)
        found.set(key, { key, title: backing.title, patch, rows: words.rows, becomes: words.becomes, backing: [backing], replay: null })
      }
    }
  }
  const all = [...found.values()]
  const raced = (sent.lines ?? []).filter((l) => !l.current)
  for (const change of all) {
    change.replay = raced.find((l) => patchKey(plan, l.patch) === change.key) ?? null
    for (const origin of TITLE_FROM) {
      const named = change.backing.find((b) => b.origin === origin)
      if (named) { change.title = named.title; break }
    }
  }
  return { top: all.slice(0, limit), more: all.slice(limit), better: s.better.length, alternatives: s.alternatives }
}

// ── Stress ──────────────────────────────────────────────────────────────────

export const sortedScenarios = (scenarios: readonly StressScenario[]) =>
  [...scenarios].filter((s) => Number.isFinite(s.change_pct)).sort((a, b) => a.change_pct - b.change_pct)

/**
 * The scenario to open on: of the server's steps that lose money, the one closest to a 20% move.
 * Without a losing step it is the one closest to no move at all.
 */
export function openingStep(steps: readonly StressScenario[]): number {
  let best = 0
  let score = Infinity
  const losing = steps.some((s) => Number(s.profit_loss) < 0)
  steps.forEach((s, i) => {
    if (losing && !(Number(s.profit_loss) < 0)) return
    const d = Math.abs(Math.abs(s.change_pct) - (losing ? 20 : 0))
    if (d < score) { score = d; best = i }
  })
  return best
}

/** Index of the server's step closest to a position on the scale. */
export function nearestStep(steps: readonly StressScenario[], move: number): number {
  let best = 0
  steps.forEach((s, i) => { if (Math.abs(s.change_pct - move) < Math.abs(steps[best]!.change_pct - move)) best = i })
  return best
}

/** "fell 20%", "rose 5%", "did not move". */
export const moveWords = (move: number) => (move === 0 ? 'did not move' : `${move < 0 ? 'fell' : 'rose'} ${Math.abs(move)}%`)

/** What a scenario means for the money, as the end of a sentence. */
export function outcomeWords(amount: number): string {
  if (cents(amount) === 0) return 'neither up nor down'
  return amount < 0 ? `down ${usd(-amount)}` : `up ${usd(amount)}`
}

// ── The fan of strands ──────────────────────────────────────────────────────

/**
 * Which place in the fan each rule leaves the knot towards, in the order given: the reader's own
 * plan through the middle, the alternatives around it as the server listed them. The fan is drawn
 * before anything has run, so it must not be arranged by how the rules ended.
 */
export function fanSlots(rules: readonly { current: boolean }[]): number[] {
  const mid = Math.floor((rules.length - 1) / 2)
  if (!rules.some((r) => r.current)) return rules.map((_, i) => i)
  let next = 0
  return rules.map((r) => {
    if (r.current) return mid
    if (next === mid) next++
    return next++
  })
}

/**
 * What a rule does differently from the reader's plan, as a short phrase to write along its
 * strand. The server sends a name and a patch, not a sentence, so this reads the patch in the
 * same words the rest of the app uses for a plan.
 */
export function differenceWords(plan: Plan, patch: PlanPatch | null | undefined): string {
  const real = effectivePatch(plan, patch) as Record<string, unknown>
  const has = (key: string) => key in real
  const next = { ...plan, ...real } as Plan
  const said: string[] = []
  if (has('mode')) said.push(real.mode === 'Watch' ? 'watch only, no order' : real.mode === 'Testnet' ? 'on the testnet' : 'in the simulation')
  if (has('symbol')) said.push(`${String(real.symbol)} instead of ${plan.symbol}`)
  if (has('side')) said.push(real.side === 'sell' ? 'sell instead of buy' : 'buy instead of sell')
  if (has('entry') && real.entry) said.push(conditionText(real.entry as Condition, next.basis))
  if (has('amount')) said.push(`${dollars(real.amount as string)} instead of ${dollars(plan.amount)}`)
  if (has('installments')) said.push(real.installments === 1 ? 'all at once' : `in ${String(real.installments)} buys`)
  if (has('exit_minutes')) said.push(`held for ${duration(real.exit_minutes as number)}`)
  if (has('stop_pct')) said.push(real.stop_pct == null ? 'no stop' : `with a ${String(real.stop_pct)}% stop`)
  if (has('take_pct')) said.push(real.take_pct == null ? 'no take profit' : `taking profit at ${String(real.take_pct)}%`)
  if (said.length > 0) return said.join(', ')
  if (has('expires_at')) return real.expires_at == null ? 'no deadline' : 'with a deadline'
  return Object.keys(real).length ? describePatch(plan, patch).title.toLowerCase() : 'the plan as it stands'
}

/** A phrase cut into words and figures, so the figures can be set in the face that keeps a 1 from reading as an l. */
export function figureParts(text: string): { text: string; figure: boolean }[] {
  return text.split(/([+\u2212-]?[$]?\d+(?:[.,]\d+)*%?)/).filter(Boolean).map((part) => ({ text: part, figure: /\d/.test(part) }))
}

// ── The council's hands ─────────────────────────────────────────────────────

/** How each method in the catalogue marks the reader's line. A method the catalogue adds later gets the plain hand. */
export type Hand = 'owner' | 'skeptic' | 'architect' | 'contrarian' | 'explorer' | 'hunter' | 'futurist' | 'independent'

const HANDS: Record<string, Hand> = {
  buffett: 'owner', munger: 'skeptic', dalio: 'architect', soros: 'contrarian', lynch: 'explorer', simons: 'hunter', wood: 'futurist',
}
export const handOf = (id: string | null | undefined): Hand => HANDS[id ?? ''] ?? 'independent'

/**
 * A question of the kind each method asks, for a seat the server sent no view for. These are
 * preset examples: they say nothing about the reader's strategy, carry no figure and no change,
 * and are always shown marked as illustrative, apart from the views the server did send.
 */
const EXAMPLES: Record<string, string> = {
  buffett: 'Would you still want to hold this if nobody showed you a price for a year?',
  munger: 'What would have to be true for this to fail, and how would you notice in time?',
  dalio: 'If this goes wrong on the same day as everything else you hold, what is left standing?',
  soros: 'What does everyone already believe here, and what happens when they stop believing it?',
  lynch: 'Could you explain why this should work, in two sentences, to someone who has never traded?',
  simons: 'How many times has this signal appeared, and is that enough to tell a pattern from luck?',
  wood: 'If the next five years look nothing like the last thirty days, does this rule still mean anything?',
}
export const exampleQuestion = (id: string | null | undefined): string | null => EXAMPLES[id ?? ''] ?? null

/** Where the reader's line lies on the table, which is all a mark is allowed to know about it. */
export interface Ground {
  /** The two ends of the line. */
  x0: number
  x1: number
  /** The level the line is drawn around, and half the height it takes. */
  y: number
  half: number
  /** How far to the right a mark may run past the end of the 30 days. */
  far: number
  /** The gist of the line in a handful of points, for the hand that turns it over. */
  gist: readonly Pt[]
}

/** One pencil stroke of a mark: its shape, how long the hand takes over it, and when it starts. */
export interface Stroke { points: Pt[]; seconds: number; wait: number }

const arc = (cx: number, cy: number, r: number, from: number, to: number, n: number): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = from + ((to - from) * i) / (n - 1)
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r] as Pt
  })

const bend = (a: Pt, c: Pt, b: Pt, n: number): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1)
    const m = 1 - t
    return [m * m * a[0] + 2 * m * t * c[0] + t * t * b[0], m * m * a[1] + 2 * m * t * c[1] + t * t * b[1]] as Pt
  })

/**
 * The mark a method makes on the reader's line, as pencil strokes. A mark is commentary: it is
 * placed from where the line lies and never from the values in it, and it carries no figure.
 */
export function markStrokes(hand: Hand, g: Ground): Stroke[] {
  const w = g.x1 - g.x0
  const mid = (g.x0 + g.x1) / 2
  const under = g.y + g.half
  const over = g.y - g.half
  switch (hand) {
    // The pattern hunter: small, exact, repeated rings. How few times did this happen?
    case 'hunter':
      return [0.34, 0.58, 0.82].map((at, i) => ({
        points: arc(g.x0 + w * at, g.y, 13, -Math.PI * 0.62, Math.PI * 1.66, 22), seconds: 0.28, wait: i * 0.34,
      }))
    // The patient owner: one long calm line that keeps going far past the 30 days.
    case 'owner':
      return [{ points: bend([g.x0 - 14, under + 20], [mid, under + 27], [g.far, under + 13], 28), seconds: 1.5, wait: 0 }]
    // The skeptic: where would the story break? Two sharp slashes through that place.
    case 'skeptic': {
      const x = g.x0 + w * 0.63
      return [
        { points: [[x + 19, over - 30], [x - 15, under + 30]], seconds: 0.16, wait: 0 },
        { points: [[x + 35, over - 16], [x + 7, under + 20]], seconds: 0.14, wait: 0.24 },
      ]
    }
    // The architect: brackets around the whole span, and a level beam on a fulcrum under it.
    case 'architect': {
      const beam = under + 28
      return [
        { points: [[g.x0 - 4, over - 12], [g.x0 - 16, over - 12], [g.x0 - 16, under + 12], [g.x0 - 4, under + 12]], seconds: 0.4, wait: 0 },
        { points: [[g.x1 + 4, over - 12], [g.x1 + 16, over - 12], [g.x1 + 16, under + 12], [g.x1 + 4, under + 12]], seconds: 0.4, wait: 0.3 },
        { points: [[g.x0 - 16, beam], [g.x1 + 16, beam]], seconds: 0.5, wait: 0.72 },
        { points: [[mid - 11, beam + 18], [mid, beam + 2], [mid + 11, beam + 18]], seconds: 0.22, wait: 1.2 },
      ]
    }
    // The contrarian: the same line turned over, and the turn that did it.
    case 'contrarian': {
      const flat = g.gist.length < 3 || Math.max(...g.gist.map((p) => p[1])) - Math.min(...g.gist.map((p) => p[1])) < 6
      const turned: Pt[] = flat
        ? bend([g.x0, g.y + 10], [mid, g.y + g.half + 18], [g.x1, g.y + 10], 14)
        : g.gist.map((p) => [p[0], 2 * g.y - p[1]] as Pt)
      return [
        { points: turned, seconds: 1.0, wait: 0 },
        { points: arc(g.x1 + 30, g.y, 17, -Math.PI * 0.85, Math.PI * 0.8, 16), seconds: 0.3, wait: 0.95 },
      ]
    }
    // The explorer: the ordinary stretch, underlined there and back.
    case 'explorer': {
      const a = g.x0 + w * 0.2
      const b = g.x0 + w * 0.68
      return [{ points: [...bend([a, under + 15], [(a + b) / 2, under + 19], [b, under + 14], 12), ...bend([b + 3, under + 21], [(a + b) / 2, under + 27], [a + 18, under + 23], 10)], seconds: 0.7, wait: 0 }]
    }
    // The futurist: one steep arc thrown forward from where the line ends.
    case 'futurist': {
      const reach = Math.min(220, Math.max(90, g.far - g.x1))
      return [{ points: bend([g.x1 - 6, g.y], [g.x1 + reach * 0.66, g.y + 6], [g.x1 + reach * 0.8, over - Math.max(g.half * 2.1, 64)], 18), seconds: 0.42, wait: 0 }]
    }
    // Any other method: a single hook over the middle, the shape of a question.
    default:
      return [{ points: [...arc(mid, over - 34, 15, Math.PI, Math.PI * 2.45, 14), [mid + 2, over - 10]], seconds: 0.45, wait: 0 }]
  }
}

/**
 * The angle the table has to be at for one seat to face the reader, taking the shorter way round
 * from where the table is now. Seats are spaced evenly; seat 0 faces the reader at angle 0.
 */
export function turnTo(now: number, seat: number, seats: number): number {
  const step = (Math.PI * 2) / Math.max(1, seats)
  const base = -seat * step
  return base + Math.round((now - base) / (Math.PI * 2)) * Math.PI * 2
}
