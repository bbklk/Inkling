/**
 * Pure helpers for the "challenge this strategy" page: reading the comparison,
 * the stress table and a suggested change as plain figures and plain sentences.
 * Every sentence here is built from numbers the server sent or the plan holds.
 */
import type { Comparison, StressScenario } from '@/api/lab'
import type { Condition, Mode, Plan } from '@/api/types'
import { duration, pct, usd } from './format'
import { amountLimits, basisText, conditionText, describeDiff, exitText, planText } from './plan'
import { modeName } from './status'

/** The compare, stress and council endpoints always look at the last 30 days. */
export const REPLAY_DAYS = 30
/** The stop the app offers wherever it suggests one. */
export const STANDARD_STOP = 3
/** A fall from a high counts as large once it reaches this share of the amount put in, in points. */
export const LARGE_FALL_PCT = 5

const cents = (n: number) => Math.round(n * 100) / 100

/** "$50" for whole dollars, "$33.33" otherwise. */
export const dollars = (value: number | string) => {
  const n = Number(value)
  return Number.isInteger(n) ? usd(n, 0) : usd(n)
}

/** "+$5.46", "−$0.44", "$0.00". */
export const signed = (n: number) => (cents(n) > 0 ? '+' : '') + usd(cents(n) === 0 ? 0 : n)

const count = (n: number, one: string) => (n === 0 ? `no ${one}s` : `${n} ${one}${n === 1 ? '' : 's'}`)

function list(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

// ── Comparison ──────────────────────────────────────────────────────────────

export interface LinePoint { time: number; value: number }

export interface Line {
  /** The server's name for this rule; also its key. */
  name: string
  /** What the reader sees. */
  label: string
  /** A few words on what the rule does. Empty when the name is not one this page knows. */
  about: string
  current: boolean
  points: LinePoint[]
  /** Account value before the first bar. */
  start: number
  pnl: number
  /** The result against the amount the plan puts in, in points. */
  stakePct: number | null
  /** Largest fall from an earlier high, in dollars. */
  deepest: number
  trades: number
}

/** Names are matched loosely so a change of case on the server keeps its explanation. */
const known = (name: string) => name.trim().toLowerCase()

export function describeAlternative(name: string, plan: Plan): { label: string; about: string } {
  const watching = plan.mode === 'Watch'
  switch (known(name)) {
    case 'current': return { label: 'Your plan', about: watching ? 'Only watches, so it never trades' : 'The rule as it stands' }
    case 'buy and hold': return { label: name, about: 'Buys once at the start and holds' }
    case 'deeper pullback': return { label: name, about: 'Waits for a larger drop' }
    case 'weekly': return { label: name, about: 'Buys a quarter each week' }
    case 'opposite':
      if (watching) return { label: name, about: 'The other direction, also only watching' }
      return { label: name, about: plan.side === 'buy' ? 'Sells where you would buy' : 'Buys where you would sell' }
    case 'cash': return { label: name, about: 'Does nothing' }
    default: return { label: name, about: '' }
  }
}

/** Exact deepest fall in dollars, read off the account curve. */
export function deepestFall(points: readonly LinePoint[], start: number): number {
  let peak = start
  let worst = 0
  for (const p of points) {
    if (p.value > peak) peak = p.value
    if (peak - p.value > worst) worst = peak - p.value
  }
  return cents(worst)
}

/** Every rule the server compared, best result first. Equal results keep the server's order. */
export function buildLines(comparisons: Readonly<Record<string, Comparison>>, plan: Plan): Line[] {
  const stake = Number(plan.amount)
  const lines = Object.entries(comparisons).map(([name, c]): Line => {
    // `as_of` is the close of the bar, the moment its account value became known.
    const points = (c.curve ?? []).map((p) => ({ time: p.as_of ?? p.time, value: Number(p.equity) })).filter((p) => Number.isFinite(p.value))
    const pnl = Number(c.profit_loss)
    // Entries fill at the next open, so the first point is always the untouched account.
    const start = points[0]?.value ?? 0
    return {
      name,
      ...describeAlternative(name, plan),
      current: known(name) === 'current',
      points,
      start,
      pnl: Number.isFinite(pnl) ? pnl : 0,
      stakePct: stake > 0 && Number.isFinite(pnl) ? (pnl / stake) * 100 : null,
      deepest: points.length ? deepestFall(points, start) : cents((c.max_drawdown_pct / 100) * start),
      trades: c.trade_count,
    }
  })
  return lines.map((line, i) => ({ line, i })).sort((a, b) => b.line.pnl - a.line.pnl || a.i - b.i).map((x) => x.line)
}

export interface Standing { current: Line | null; better: Line[]; level: Line[]; alternatives: number }

export function standing(lines: readonly Line[]): Standing {
  const current = lines.find((l) => l.current) ?? null
  const others = lines.filter((l) => !l.current)
  if (!current) return { current, better: [], level: [], alternatives: others.length }
  return {
    current,
    better: others.filter((l) => cents(l.pnl - current.pnl) > 0),
    level: others.filter((l) => cents(l.pnl - current.pnl) === 0),
    alternatives: others.length,
  }
}

/** One plain sentence on where the current plan finished among the alternatives. */
export function verdict(lines: readonly Line[]): string {
  const s = standing(lines)
  if (!s.current) return 'The server did not include your current plan in this comparison, so these are only the alternatives.'
  if (s.alternatives === 0) return 'The server sent no alternatives to set your plan against.'
  const [best, ...rest] = s.better
  // A plan that never traded has a flat line: say so before ranking it.
  const idle = s.current.trades === 0 ? 'Your plan made no trades in this window, so its line stays flat. ' : ''
  if (!best) {
    const tie = s.level.length ? ` ${list(s.level.map((l) => l.label))} ended level with it.` : ''
    return `${idle}None of the ${s.alternatives} alternatives did better than your plan in this replay.${tie}`
  }
  const also = rest.length ? ` ${list(rest.map((l) => l.label))} also did better.` : ''
  return `${idle}${idle ? 'It' : 'Your plan'} was not the best of these. ${best.label} ended ${usd(best.pnl - s.current.pnl)} ahead of it.${also}`
}

/** Index of the point closest in time. */
export function nearestIndex(points: readonly LinePoint[], time: number): number {
  let lo = 0
  let hi = points.length - 1
  if (hi < 1) return 0
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid]!.time <= time) lo = mid
    else hi = mid
  }
  return time - points[lo]!.time <= points[hi]!.time - time ? lo : hi
}

/**
 * Moves labels apart so that none sits closer than `gap` to its neighbour, staying
 * inside [lo, hi] and as near as possible to where each line really ends.
 */
export function spreadLabels(ys: readonly number[], lo: number, hi: number, gap: number): number[] {
  const order = ys.map((y, i) => ({ y: Math.min(hi, Math.max(lo, y)), i })).sort((a, b) => a.y - b.y || a.i - b.i)
  for (let k = 1; k < order.length; k++) {
    if (order[k]!.y < order[k - 1]!.y + gap) order[k]!.y = order[k - 1]!.y + gap
  }
  const last = order[order.length - 1]
  if (last && last.y > hi) {
    last.y = hi
    for (let k = order.length - 2; k >= 0; k--) {
      if (order[k]!.y > order[k + 1]!.y - gap) order[k]!.y = order[k + 1]!.y - gap
    }
  }
  const out = new Array<number>(ys.length)
  for (const o of order) out[o.i] = o.y
  return out
}

// ── Stress ──────────────────────────────────────────────────────────────────

export interface StressReading {
  move: number
  full: number
  half: number
  /** True when the position sits on one of the server's own steps. */
  exact: boolean
  /** The two steps the figure was read between, when it was. */
  between: [number, number] | null
}

export const sortedScenarios = (scenarios: readonly StressScenario[]) =>
  [...scenarios].filter((s) => Number.isFinite(s.change_pct)).sort((a, b) => a.change_pct - b.change_pct)

/** Reads the table at any move: the step itself when there is one, a straight line between its neighbours otherwise. */
export function stressAt(scenarios: readonly StressScenario[], move: number): StressReading | null {
  const steps = sortedScenarios(scenarios)
  const first = steps[0]
  const last = steps[steps.length - 1]
  if (!first || !last) return null
  const at = Math.min(last.change_pct, Math.max(first.change_pct, move))
  const hit = steps.find((s) => s.change_pct === at)
  if (hit) return { move: at, full: Number(hit.profit_loss), half: Number(hit.half_allocation), exact: true, between: null }
  const hi = steps.findIndex((s) => s.change_pct > at)
  const a = steps[hi - 1]!
  const b = steps[hi]!
  const k = (at - a.change_pct) / (b.change_pct - a.change_pct)
  const mix = (x: string, y: string) => cents(Number(x) + (Number(y) - Number(x)) * k)
  return { move: at, full: mix(a.profit_loss, b.profit_loss), half: mix(a.half_allocation, b.half_allocation), exact: false, between: [a.change_pct, b.change_pct] }
}

/** "falls 20%", "rises 5%", "does not move". */
export const moveWords = (move: number) => (move === 0 ? 'does not move' : `${move < 0 ? 'falls' : 'rises'} ${Math.abs(move)}%`)

/** What the reading means for the money, as the end of a sentence. */
export function outcomeWords(amount: number): string {
  if (cents(amount) === 0) return 'nothing would be gained or lost'
  return amount < 0 ? `you would be down about ${usd(-amount)}` : `you would be up about ${usd(amount)}`
}

/** The server's step that moves 20% against the plan, if the table has one. */
export function adverseStep(scenarios: readonly StressScenario[], size = 20): StressScenario | null {
  return sortedScenarios(scenarios).find((s) => Math.abs(s.change_pct) === size && Number(s.profit_loss) < 0) ?? null
}

// ── Suggested changes in words ──────────────────────────────────────────────

const same = (key: string, a: unknown, b: unknown, basis: Plan['basis']) => {
  if (key === 'entry' && a && b) return conditionText(a as Condition, basis) === conditionText(b as Condition, basis)
  if (key === 'amount') return Number(a) === Number(b)
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** Only the fields of a patch that would really change the plan. */
export function effectivePatch(plan: Plan, patch: Partial<Plan>): Partial<Plan> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!same(key, (plan as unknown as Record<string, unknown>)[key], value, plan.basis)) out[key] = value
  }
  return out as Partial<Plan>
}

function phrase(key: string, before: unknown, after: unknown, plan: Plan): string {
  switch (key) {
    case 'mode':
      if (after === 'Watch') return 'Only watch it'
      return after === 'Testnet' ? 'Run it on the Hyperliquid testnet' : 'Run it in the simulation'
    case 'stop_pct':
      if (after === null || after === undefined) return 'Remove the stop'
      return before === null || before === undefined ? `Add a ${after as number}% stop` : `Move the stop from ${before as number}% to ${after as number}%`
    case 'take_pct':
      if (after === null || after === undefined) return 'Remove the take profit'
      return before === null || before === undefined ? `Take profit at a ${after as number}% gain` : `Move the take profit from ${before as number}% to ${after as number}%`
    case 'amount': {
      const a = Number(after)
      const b = Number(before)
      if (a * 2 === b) return `Halve it to ${dollars(a)}`
      return `${a < b ? 'Lower' : 'Raise'} it to ${dollars(a)}`
    }
    case 'exit_minutes':
      return `${plan.side === 'buy' ? 'Sell' : 'Buy back'} after ${duration(after as number)} instead of ${duration(before as number)}`
    case 'side': return after === 'sell' ? 'Sell instead of buy' : 'Buy instead of sell'
    case 'entry': return `Change the trigger to: ${conditionText(after as Condition, plan.basis)}`
    case 'installments': return after === 1 ? 'Buy it all at once' : `Split it into ${after as number} buys`
    case 'interval_days': return `Leave ${after as number} days between buys`
    case 'symbol': return `Switch to ${String(after)}`
    case 'basis': return `Measure from ${basisText[after as Plan['basis']]}`
    case 'expires_at': return after === null || after === undefined ? 'Keep waiting past today' : 'Set a deadline'
    default: return `Change ${describeDiff(key, before, after, plan.basis).label.toLowerCase()} to ${String(after)}`
  }
}

export interface PatchWords {
  /** The change as an instruction: "Add a 3% stop". */
  title: string
  /** Each field that changes, before and after. */
  changes: { key: string; label: string; before: string; after: string }[]
  /** True when the plan already is what the patch asks for. */
  noop: boolean
}

export function describePatch(plan: Plan, patch: Partial<Plan>): PatchWords {
  const real = effectivePatch(plan, patch) as Record<string, unknown>
  const before = plan as unknown as Record<string, unknown>
  const keys = Object.keys(real)
  const changes = keys.map((key) => {
    const row = describeDiff(key, before[key], real[key], plan.basis)
    if (key === 'mode') return { key, label: row.label, before: modeName[before[key] as Mode], after: modeName[real[key] as Mode] }
    return { key, ...row }
  })
  if (keys.length === 0) return { title: 'No change', changes, noop: true }
  const phrases = keys.map((key) => phrase(key, before[key], real[key], plan))
  const title = phrases.length <= 2
    ? phrases.map((p, i) => (i ? p.charAt(0).toLowerCase() + p.slice(1) : p)).join(' and ')
    : planText({ ...plan, ...real } as Plan).replace(/\.$/, '')
  return { title, changes, noop: false }
}

/** The whole plan a patch would lead to, in sentences. */
export function planSummary(plan: Plan): string {
  if (plan.mode === 'Watch') return `${planText(plan)} Watch only: no money moves.`
  const parts = [planText(plan), `${exitText(plan)}.`]
  if (plan.installments > 1) parts.push(`Split into ${plan.installments} buys, ${plan.interval_days} days apart.`)
  parts.push(plan.mode === 'Testnet' ? 'Runs on the Hyperliquid testnet.' : 'Runs in the simulation, with test money.')
  return parts.join(' ')
}

// ── Facts, and what they add up to ──────────────────────────────────────────

export interface Facts { plan: Plan; lines: readonly Line[] | null; stress: readonly StressScenario[] | null }

const closes = (plan: Plan) => (plan.side === 'buy' ? 'sells' : 'buys back')

function sizeFact(plan: Plan): string {
  const verb = plan.side === 'buy' ? 'buys' : 'sells'
  const how = plan.installments > 1 ? `in ${plan.installments} orders, ${plan.interval_days} days apart` : 'in one order'
  return `It ${verb} ${dollars(plan.amount)} of ${plan.symbol} ${how}.`
}

function exitFact(plan: Plan): string {
  const base = `It ${closes(plan)} after ${duration(plan.exit_minutes)}`
  if (plan.take_pct) return `${base}, or sooner at a ${plan.take_pct}% gain.`
  return `${base}, whatever the price is then.`
}

function stopFact(plan: Plan): string {
  if (!plan.stop_pct) return 'It has no stop: nothing in it ends the trade early if the price keeps moving against it.'
  return `It has a ${plan.stop_pct}% stop, which would end the trade near a ${usd((Number(plan.amount) * plan.stop_pct) / 100)} loss if it fills.`
}

function sampleFact(facts: Facts): string {
  const current = facts.lines?.find((l) => l.current)
  if (!current) return `The replay only covers the last ${REPLAY_DAYS} days.`
  return `The replay covers ${REPLAY_DAYS} days, and in them the plan made ${count(current.trades, 'trade')}.`
}

/**
 * What in this plan raises an investor's question: the plan's own numbers, with the
 * ones closest to the suggested change first.
 */
export function whyNot(facts: Facts, patch: Partial<Plan>): string[] {
  const { plan } = facts
  const size = sizeFact(plan)
  const exit = exitFact(plan)
  const stop = stopFact(plan)
  const sample = sampleFact(facts)
  const lead = 'stop_pct' in patch ? [stop, exit, sample, size]
    : 'amount' in patch ? [size, stop, sample, exit]
    : 'mode' in patch ? [exit, sample, size, stop]
    : [size, exit, stop, sample]
  if (plan.mode === 'Watch') return ['Right now it only watches, so no money moves. The rest applies once it trades.', ...lead]
  return lead
}

/** The strongest case against the plan, one fact per sentence. Nothing here is a forecast. */
export function caseAgainst(facts: Facts): string[] {
  const { plan, lines, stress } = facts
  const out: string[] = []
  const stake = Number(plan.amount)
  if (lines) {
    const s = standing(lines)
    const current = s.current
    if (current) {
      if (current.trades === 0) {
        out.push(`In the last ${REPLAY_DAYS} days the plan never traded, so the replay says nothing about how it behaves once it does.`)
      } else if (cents(current.pnl) < 0) {
        out.push(`In this replay the plan lost ${usd(-current.pnl)}.`)
      }
      const [best, ...rest] = s.better
      if (best) {
        const idle = (l: Line) => known(l.name) === 'cash'
        const others = rest.filter((l) => !idle(l)).map((l) => `${l.label} (${usd(l.pnl - current.pnl)} ahead)`)
        out.push(
          `${s.better.length} of the ${s.alternatives} alternatives did better. `
          + (idle(best) ? 'The best of them was to do nothing, which' : best.label)
          + ` ended ${usd(best.pnl - current.pnl)} ahead of the plan`
          + (others.length ? `, followed by ${list(others)}.` : '.'),
        )
        const cash = rest.find(idle)
        if (cash) out.push(`Doing nothing at all would have left you ${usd(cash.pnl - current.pnl)} better off than the plan.`)
      }
      if (current.deepest > 0) {
        const share = stake > 0 ? `, ${pct((current.deepest / stake) * 100, 1, false)} of the ${dollars(stake)} it puts in` : ''
        out.push(`At its worst the plan stood ${usd(current.deepest)} below an earlier high${share}.`)
      }
      if (current.trades > 0) {
        out.push(`It made ${count(current.trades, 'trade')} in ${REPLAY_DAYS} days, counting each buy and each sell. That is a very small sample: one good or bad day decides the whole result.`)
      }
    }
  }
  const step = stress ? adverseStep(stress) : null
  if (step) {
    const move = step.change_pct < 0 ? 'fall' : 'rise'
    const loss = usd(-Number(step.profit_loss))
    const guard = plan.stop_pct
      ? `The plan's ${plan.stop_pct}% stop would cut that to about ${usd((stake * plan.stop_pct) / 100)} if it fills, which is not guaranteed.`
      : 'The plan has no stop to end the trade sooner.'
    out.push(
      plan.mode === 'Watch'
        ? `If the plan traded instead of watching, the stress table says a ${Math.abs(step.change_pct)}% ${move} in ${plan.symbol} would cost ${loss} before any exit.`
        : `The stress table says a ${Math.abs(step.change_pct)}% ${move} in ${plan.symbol} would cost ${loss} before any exit. ${guard}`,
    )
  }
  return out
}

const HOLD = { entry: { op: 'now' }, side: 'buy', mode: 'Simulation', expires_at: null, exit_minutes: REPLAY_DAYS * 1440, stop_pct: null, take_pct: null, installments: 1 } satisfies Partial<Plan>

/**
 * The patch that turns the plan into one of the server's named alternatives, and a
 * short name for doing so. Mirrors the variants in the server's compare endpoint,
 * which does not say what each one changes. Unknown names have no patch.
 */
export function variantChange(name: string, plan: Plan): { title: string; patch: Partial<Plan> } | null {
  const days = `${REPLAY_DAYS} days`
  switch (known(name)) {
    case 'buy and hold': return { title: `Buy once and hold for ${days}`, patch: HOLD }
    case 'deeper pullback': {
      const value = plan.entry.op === 'drop' ? Math.min(99, (plan.entry.value ?? 0) + 2) : 5
      return { title: `Wait for a ${value}% drop, then hold for ${days}`, patch: { ...HOLD, entry: { op: 'drop', value } } }
    }
    case 'weekly': return { title: 'Buy in four weekly parts and hold', patch: { ...HOLD, installments: 4, interval_days: 7 } }
    case 'opposite': return { title: plan.side === 'buy' ? 'Sell instead of buy' : 'Buy instead of sell', patch: { side: plan.side === 'buy' ? 'sell' : 'buy' } }
    case 'cash': return { title: 'Only watch it', patch: { mode: 'Watch' } }
    default: return null
  }
}

export interface Improvement {
  key: string
  title: string
  patch: Partial<Plan>
  /** One line, drawn from the replay or the stress table. */
  reason: string
  /** Whether the replay itself tested this change. */
  replayed: boolean
  /** The plan this would lead to, when the change touches more than one thing. */
  becomes: string | null
}

/** Up to three concrete changes, each backed by a fact on this page. */
export function improvements(facts: Facts): Improvement[] {
  const { plan, lines, stress } = facts
  const out: Improvement[] = []
  const stake = Number(plan.amount)
  const s = lines ? standing(lines) : null
  const current = s?.current ?? null

  if (s && current) {
    for (const alt of s.better) {
      const change = variantChange(alt.name, plan)
      if (!change) continue
      const patch = effectivePatch(plan, change.patch)
      const keys = Object.keys(patch)
      if (keys.length === 0) continue
      out.push({
        key: `alternative:${alt.name}`,
        title: change.title,
        patch,
        reason: `${alt.label} ${alt === s.better[0] ? 'did best of the alternatives' : 'did better than your plan'} in this replay: ${signed(alt.pnl)}, against ${signed(current.pnl)} for your plan.`,
        replayed: true,
        becomes: keys.length > 1 ? planSummary({ ...plan, ...patch }) : null,
      })
      break
    }
  }

  if (!plan.stop_pct && plan.mode !== 'Watch') {
    const step = stress ? adverseStep(stress) : null
    const cap = usd((stake * STANDARD_STOP) / 100)
    out.push({
      key: 'stop',
      title: `Add a ${STANDARD_STOP}% stop`,
      patch: { stop_pct: STANDARD_STOP },
      reason: (step
        ? `Your plan has no stop, and the stress table puts a ${Math.abs(step.change_pct)}% ${step.change_pct < 0 ? 'fall' : 'rise'} at a ${usd(-Number(step.profit_loss))} loss.`
        : 'Your plan has no stop, so nothing ends the trade early.')
        + ` A ${STANDARD_STOP}% stop would end it near a ${cap} loss if it fills. The replay did not test this.`,
      replayed: false,
      becomes: null,
    })
  }

  if (current && stake > 0 && plan.mode !== 'Watch' && (current.deepest / stake) * 100 >= LARGE_FALL_PCT) {
    const floor = amountLimits(plan.mode).min
    const half = Math.max(floor, Math.floor(stake * 50) / 100)
    if (half < stake) {
      out.push({
        key: 'amount',
        title: describePatch(plan, { amount: String(half) }).title,
        patch: { amount: String(half) },
        reason: `At its worst in this replay the plan stood ${usd(current.deepest)} below an earlier high, ${pct((current.deepest / stake) * 100, 1, false)} of the ${dollars(stake)} it puts in. A smaller amount shrinks every loss in step.`,
        replayed: true,
        becomes: null,
      })
    }
  }

  const cash = s?.better.find((l) => known(l.name) === 'cash')
  if (cash && current && plan.mode !== 'Watch' && !out.some((i) => i.patch.mode === 'Watch')) {
    out.push({
      key: 'watch',
      title: 'Only watch it',
      patch: { mode: 'Watch' },
      reason: `Doing nothing ended ${usd(cash.pnl - current.pnl)} ahead of the plan in this replay. Watching moves no money and still tells you when the condition is met.`,
      replayed: true,
      becomes: null,
    })
  }
  return out.slice(0, 3)
}
