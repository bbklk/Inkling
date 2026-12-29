import type { Condition, Mode, Plan } from '@/api/types'
import { dollars, duration, usd } from './format'

export type Op = Condition['op']

export const basisText: Record<Plan['basis'], string> = {
  utc_open: 'today\u2019s UTC open',
  instruction: 'the price when you wrote the idea',
}

/** Sliders offered for each condition. Anything absent is shown as plain words. */
export const knobs: Partial<Record<Op, { value?: { min: number; max: number; step: number; unit: '%' | '$' | '×' | '' }; period?: { min: number; max: number; step: number } }>> = {
  drop: { value: { min: 0.5, max: 20, step: 0.5, unit: '%' } },
  bounce: { value: { min: 0.5, max: 20, step: 0.5, unit: '%' } },
  below: { value: { min: 1, max: 1_000_000, step: 1, unit: '$' } },
  above: { value: { min: 1, max: 1_000_000, step: 1, unit: '$' } },
  rsi_below: { value: { min: 5, max: 95, step: 1, unit: '' }, period: { min: 2, max: 50, step: 1 } },
  rsi_above: { value: { min: 5, max: 95, step: 1, unit: '' }, period: { min: 2, max: 50, step: 1 } },
  rsi_recovery: { value: { min: 5, max: 95, step: 1, unit: '' }, period: { min: 2, max: 50, step: 1 } },
  above_sma: { period: { min: 5, max: 200, step: 1 } },
  breakout: { period: { min: 5, max: 200, step: 1 } },
  volume: { value: { min: 1, max: 10, step: 0.5, unit: '×' } },
}

export const opNames: Record<Op, string> = {
  now: 'Right away',
  drop: 'A drop from the reference price',
  below: 'Price below a level',
  above: 'Price above a level',
  rsi_below: 'RSI below a level',
  rsi_above: 'RSI above a level',
  rsi_recovery: 'RSI recovering above a level',
  bounce: 'A bounce off the low',
  above_sma: 'Close above the moving average',
  volume: 'Unusual volume',
  breakout: 'A new high',
  friday: 'Only on Fridays',
  all: 'All of these',
  any: 'Any of these',
  not: 'Not this',
}

/** Conditions a reader can add from the editor, with sensible starting values. */
export const addable: { op: Op; seed: Condition }[] = [
  { op: 'drop', seed: { op: 'drop', value: 3 } },
  { op: 'rsi_below', seed: { op: 'rsi_below', value: 30, period: 14 } },
  { op: 'rsi_recovery', seed: { op: 'rsi_recovery', value: 30, period: 14 } },
  { op: 'rsi_above', seed: { op: 'rsi_above', value: 70, period: 14 } },
  { op: 'bounce', seed: { op: 'bounce', value: 3 } },
  { op: 'above_sma', seed: { op: 'above_sma', period: 20 } },
  { op: 'breakout', seed: { op: 'breakout', period: 20 } },
  { op: 'volume', seed: { op: 'volume', value: 2 } },
  { op: 'friday', seed: { op: 'friday' } },
]

export function conditionText(c: Condition, basis: Plan['basis']): string {
  const v = c.value ?? 0
  const n = c.period ?? 14
  switch (c.op) {
    case 'now': return 'right away'
    case 'drop': return `if it drops ${v}% from ${basisText[basis]}`
    case 'below': return `if it falls below ${usd(v)}`
    case 'above': return `if it rises above ${usd(v)}`
    case 'rsi_below': return `if RSI(${n}) is below ${v}`
    case 'rsi_above': return `if RSI(${n}) is above ${v}`
    case 'rsi_recovery': return `once RSI(${n}) climbs back above ${v}`
    case 'bounce': return `once it bounces ${v}% off its low`
    case 'above_sma': return `once it closes above its ${n}-bar average`
    case 'volume': return `when volume runs ${v}× its usual`
    case 'breakout': return `when it breaks its ${n}-bar high`
    case 'friday': return 'on a Friday'
    case 'all': return (c.children ?? []).map((k) => conditionText(k, basis)).join(' and ') || 'right away'
    case 'any': return (c.children ?? []).map((k) => conditionText(k, basis)).join(' or ') || 'right away'
    case 'not': return `unless ${(c.children ?? []).map((k) => conditionText(k, basis)).join(' or ')}`
  }
}

const verb = (plan: Plan) => (plan.side === 'buy' ? 'Buy' : 'Sell')

export function planText(plan: Plan): string {
  if (plan.mode === 'Watch') return `Watch ${plan.symbol} and tell me ${conditionText(plan.entry, plan.basis)}.`
  return `${verb(plan)} ${dollars(plan.amount)} of ${plan.symbol} ${conditionText(plan.entry, plan.basis)}.`
}

export const EXITS = [5, 15, 60, 240, 1440, 10080, 43200]

export function exitText(plan: Plan): string {
  const back = plan.side === 'buy' ? 'Sell' : 'Buy back'
  const parts = [`${back} after ${duration(plan.exit_minutes)}`]
  if (plan.stop_pct) parts.push(`or at a ${plan.stop_pct}% loss`)
  if (plan.take_pct) parts.push(`or at a ${plan.take_pct}% gain`)
  return parts.join(', ')
}

export function amountLimits(mode: Mode) {
  return mode === 'Testnet' ? { min: 15, max: 100, step: 5, perPx: 0.4 } : { min: 10, max: 5000, step: 10, perPx: 4 }
}

/** The single drop percentage of a plain drop rule, or null when the entry is anything else. */
export const dropOf = (plan: Plan): number | null => (plan.entry.op === 'drop' && typeof plan.entry.value === 'number' ? plan.entry.value : null)

export function describeDiff(key: string, before: unknown, after: unknown, basis: Plan['basis']): { label: string; before: string; after: string } {
  const show = (v: unknown): string => {
    if (v === null || v === undefined) return 'none'
    if (key === 'entry') return conditionText(v as Condition, basis)
    if (key === 'amount') return dollars(v as string)
    if (key === 'exit_minutes') return duration(v as number)
    if (key === 'stop_pct' || key === 'take_pct') return `${v as number}%`
    if (key === 'basis') return basisText[v as Plan['basis']]
    if (key === 'mode') return ({ Testnet: 'the Hyperliquid testnet', Simulation: 'a simulation with test money', Watch: 'watch only, no order' } as Record<Mode, string>)[v as Mode] ?? String(v)
    if (key === 'side') return v === 'sell' ? 'Sell' : 'Buy'
    if (key === 'expires_at' || key === 'reference_time') return new Date((v as number) * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    return String(v)
  }
  const labels: Record<string, string> = {
    entry: 'Trigger', amount: 'Size', exit_minutes: 'Exit after', stop_pct: 'Stop', take_pct: 'Take profit', basis: 'Reference',
    mode: 'Runs on', side: 'Direction', symbol: 'Asset', expires_at: 'Expires', installments: 'Entries', interval_days: 'Days between entries',
    reference: 'Reference price', reference_time: 'Reference time',
  }
  return { label: labels[key] ?? key, before: show(before), after: show(after) }
}
