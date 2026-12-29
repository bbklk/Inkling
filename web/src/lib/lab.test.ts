import { describe, expect, it } from 'vitest'
import type { Comparison, StressScenario } from '@/api/lab'
import type { Plan } from '@/api/types'
import {
  adverseStep, buildLines, caseAgainst, deepestFall, describeAlternative, describePatch, effectivePatch, improvements,
  moveWords, nearestIndex, outcomeWords, signed, spreadLabels, standing, stressAt, variantChange, verdict, whyNot,
} from './lab'

const plan: Plan = {
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Testnet', entry: { op: 'drop', value: 3, period: 14, children: [] },
  basis: 'utc_open', reference: null, reference_time: null, expires_at: 1798588800, exit_minutes: 5, stop_pct: null, take_pct: null,
  installments: 1, interval_days: 7,
}

/** A curve that starts untouched at $10,000 and then visits each value in turn. */
const rule = (pnl: string, values: number[], trades: number): Comparison => ({
  total_return_pct: Number(pnl) / 100,
  profit_loss: pnl,
  max_drawdown_pct: 0,
  trade_count: trades,
  data_version: 'test',
  curve: [10000, ...values].map((v, i) => ({ time: i * 900, as_of: i * 900 + 899, price: 1600, equity: v.toFixed(2), benchmark: '10000.00' })),
})

// The figures recorded from the development API for "If ETH drops 3% today, buy $100 of it."
const recorded: Record<string, Comparison> = {
  Current: rule('-0.44', [10000, 9999.56], 2),
  'Buy and hold': rule('-4.58', [10002, 9975.46, 9995.42], 1),
  'Deeper pullback': rule('-1.36', [10000, 9976.27, 9998.64], 1),
  Weekly: rule('5.46', [9999.89, 9990.1, 10005.46], 4),
  Opposite: rule('0.06', [10000.02, 10000.06], 2),
  Cash: rule('0.00', [10000, 10000], 0),
}

const scenarios: StressScenario[] = [-50, -30, -20, -10, 10, 20, 30].map((change) => ({
  change_pct: change, profit_loss: String(change), half_allocation: String(change / 2),
}))

describe('reading the comparison', () => {
  const lines = buildLines(recorded, plan)

  it('sorts by result and keeps every loser', () => {
    expect(lines.map((l) => l.name)).toEqual(['Weekly', 'Opposite', 'Cash', 'Current', 'Deeper pullback', 'Buy and hold'])
    expect(lines.find((l) => l.current)?.label).toBe('Your plan')
  })

  it('states the result against the amount put in, not the whole test account', () => {
    const weekly = lines.find((l) => l.name === 'Weekly')!
    expect(weekly.pnl).toBe(5.46)
    expect(weekly.stakePct).toBeCloseTo(5.46)
    expect(weekly.start).toBe(10000)
  })

  it('reads the deepest fall off the curve, from the highest point before it', () => {
    expect(lines.find((l) => l.name === 'Buy and hold')!.deepest).toBe(26.54)
    expect(lines.find((l) => l.name === 'Cash')!.deepest).toBe(0)
    expect(deepestFall([{ time: 0, value: 90 }, { time: 1, value: 120 }, { time: 2, value: 95 }], 100)).toBe(25)
  })

  it('uses the close of each bar as the moment its value is known', () => {
    expect(lines[0]!.points[1]!.time).toBe(900 + 899)
  })

  it('says plainly when the plan was not the best', () => {
    expect(verdict(lines)).toBe('Your plan was not the best of these. Weekly ended $5.90 ahead of it. Opposite and Cash also did better.')
    const s = standing(lines)
    expect(s.better.map((l) => l.name)).toEqual(['Weekly', 'Opposite', 'Cash'])
    expect(s.alternatives).toBe(5)
  })

  it('names a tie instead of calling the plan a winner', () => {
    const tied = buildLines({ Current: rule('0.28', [10000.28], 1), 'Buy and hold': rule('0.28', [10000.28], 1), Cash: rule('0.00', [10000], 0) }, plan)
    expect(verdict(tied)).toBe('None of the 2 alternatives did better than your plan in this replay. Buy and hold ended level with it.')
  })

  it('says a plan that never traded has a flat line before ranking it', () => {
    const idle = buildLines({ Current: rule('0.00', [10000], 0), Weekly: rule('5.46', [10005.46], 4) }, { ...plan, mode: 'Watch' })
    expect(verdict(idle)).toBe('Your plan made no trades in this window, so its line stays flat. It was not the best of these. Weekly ended $5.46 ahead of it.')
  })

  it('explains known alternatives and leaves unknown names as they are', () => {
    expect(describeAlternative('Opposite', plan).about).toBe('Sells where you would buy')
    expect(describeAlternative('Opposite', { ...plan, side: 'sell' }).about).toBe('Buys where you would sell')
    expect(describeAlternative('Cash', plan).about).toBe('Does nothing')
    expect(describeAlternative('Momentum tilt', plan)).toEqual({ label: 'Momentum tilt', about: '' })
  })

  it('finds the point nearest to a moment', () => {
    const points = [0, 10, 20, 30].map((time) => ({ time, value: time }))
    expect(nearestIndex(points, -5)).toBe(0)
    expect(nearestIndex(points, 14)).toBe(1)
    expect(nearestIndex(points, 16)).toBe(2)
    expect(nearestIndex(points, 99)).toBe(3)
  })

  it('moves end labels apart without changing their order or leaving the chart', () => {
    const placed = spreadLabels([100, 101, 102, 300], 20, 310, 17)
    expect(placed).toEqual([100, 117, 134, 300])
    const squeezed = spreadLabels([300, 301, 302], 20, 310, 17)
    expect(squeezed).toEqual([276, 293, 310])
  })

  it('formats signed money', () => {
    expect(signed(5.456)).toBe('+$5.46')
    expect(signed(-0.44)).toBe('\u2212$0.44')
    expect(signed(-0.001)).toBe('$0.00')
  })
})

describe('reading the stress table', () => {
  it('returns a step exactly and reads between two steps on a straight line', () => {
    expect(stressAt(scenarios, -20)).toEqual({ move: -20, full: -20, half: -10, exact: true, between: null })
    expect(stressAt(scenarios, -25)).toEqual({ move: -25, full: -25, half: -12.5, exact: false, between: [-30, -20] })
    expect(stressAt(scenarios, 0)).toMatchObject({ full: 0, half: 0, between: [-10, 10] })
  })

  it('never reads beyond the ends of the table', () => {
    expect(stressAt(scenarios, -80)).toMatchObject({ move: -50, full: -50, exact: true })
    expect(stressAt([], 10)).toBeNull()
  })

  it('follows the sign the server sends, so a rise hurts a sale', () => {
    const selling = scenarios.map((s) => ({ ...s, profit_loss: String(-Number(s.profit_loss)), half_allocation: String(-Number(s.half_allocation)) }))
    expect(stressAt(selling, 15)).toMatchObject({ full: -15, half: -7.5 })
    expect(adverseStep(selling)?.change_pct).toBe(20)
    expect(adverseStep(scenarios)?.change_pct).toBe(-20)
  })

  it('puts the move and its outcome in words', () => {
    expect(moveWords(-20)).toBe('falls 20%')
    expect(moveWords(5)).toBe('rises 5%')
    expect(outcomeWords(-20)).toBe('you would be down about $20.00')
    expect(outcomeWords(7.5)).toBe('you would be up about $7.50')
    expect(outcomeWords(0)).toBe('nothing would be gained or lost')
  })
})

describe('a suggested change in words', () => {
  it('phrases the three changes the server suggests', () => {
    expect(describePatch(plan, { mode: 'Watch' }).title).toBe('Only watch it')
    expect(describePatch(plan, { stop_pct: 3 }).title).toBe('Add a 3% stop')
    expect(describePatch(plan, { amount: '50' }).title).toBe('Halve it to $50')
    expect(describePatch({ ...plan, amount: '20' }, { amount: '15' }).title).toBe('Lower it to $15')
    expect(describePatch({ ...plan, stop_pct: 5 }, { stop_pct: 3 }).title).toBe('Move the stop from 5% to 3%')
  })

  it('lists what changes, before and after', () => {
    expect(describePatch(plan, { mode: 'Watch' }).changes).toEqual([{ key: 'mode', label: 'Runs on', before: 'Hyperliquid testnet', after: 'Watch only' }])
    expect(describePatch(plan, { stop_pct: 3 }).changes).toEqual([{ key: 'stop_pct', label: 'Stop', before: 'none', after: '3%' }])
  })

  it('notices a change the plan already has', () => {
    expect(describePatch({ ...plan, mode: 'Watch' }, { mode: 'Watch' }).noop).toBe(true)
    expect(describePatch({ ...plan, stop_pct: 3 }, { stop_pct: 3 }).noop).toBe(true)
    expect(effectivePatch(plan, { entry: { op: 'drop', value: 3 }, amount: '100.00', stop_pct: 3 })).toEqual({ stop_pct: 3 })
  })

  it('mirrors the alternatives the server replays', () => {
    expect(variantChange('Opposite', plan)?.patch).toEqual({ side: 'sell' })
    expect(variantChange('Cash', plan)?.patch).toEqual({ mode: 'Watch' })
    expect(variantChange('Weekly', plan)?.patch).toMatchObject({ entry: { op: 'now' }, installments: 4, interval_days: 7, exit_minutes: 43200, mode: 'Simulation' })
    expect(variantChange('Deeper pullback', plan)?.patch.entry).toEqual({ op: 'drop', value: 5 })
    expect(variantChange('Deeper pullback', { ...plan, entry: { op: 'now' } })?.title).toBe('Wait for a 5% drop, then hold for 30 days')
    expect(variantChange('Momentum tilt', plan)).toBeNull()
  })
})

describe('the case against, and what might do better', () => {
  const lines = buildLines(recorded, plan)
  const facts = { plan, lines, stress: scenarios }

  it('builds the case only from figures on the page', () => {
    expect(caseAgainst(facts)).toEqual([
      'In this replay the plan lost $0.44.',
      '3 of the 5 alternatives did better. Weekly ended $5.90 ahead of the plan, followed by Opposite ($0.50 ahead).',
      'Doing nothing at all would have left you $0.44 better off than the plan.',
      'At its worst the plan stood $0.44 below an earlier high, 0.4% of the $100 it puts in.',
      'It made 2 trades in 30 days, counting each buy and each sell. That is a very small sample: one good or bad day decides the whole result.',
      'The stress table says a 20% fall in ETH would cost $20.00 before any exit. The plan has no stop to end the trade sooner.',
    ])
  })

  it('says less, never more, when a part of the page is missing', () => {
    expect(caseAgainst({ plan, lines: null, stress: null })).toEqual([])
    expect(caseAgainst({ plan, lines: null, stress: scenarios })).toHaveLength(1)
  })

  it('mentions the stop the plan has, and that it may not fill', () => {
    const guarded = caseAgainst({ plan: { ...plan, stop_pct: 4 }, lines: null, stress: scenarios })
    expect(guarded[0]).toContain('4% stop would cut that to about $4.00 if it fills, which is not guaranteed')
  })

  it('treats a plan that never traded as no evidence either way', () => {
    const idle = buildLines({ Current: rule('0.00', [10000], 0), Cash: rule('0.00', [10000], 0) }, { ...plan, mode: 'Watch' })
    const points = caseAgainst({ plan: { ...plan, mode: 'Watch' }, lines: idle, stress: scenarios })
    expect(points[0]).toBe('In the last 30 days the plan never traded, so the replay says nothing about how it behaves once it does.')
    expect(points[1]).toContain('If the plan traded instead of watching')
  })

  it('suggests the best alternative, a stop and watching, each with its fact', () => {
    const ideas = improvements(facts)
    expect(ideas.map((i) => i.title)).toEqual(['Buy in four weekly parts and hold', 'Add a 3% stop', 'Only watch it'])
    expect(ideas[0]!.reason).toBe('Weekly did best of the alternatives in this replay: +$5.46, against \u2212$0.44 for your plan.')
    expect(ideas[0]!.patch).toEqual({ entry: { op: 'now' }, mode: 'Simulation', expires_at: null, exit_minutes: 43200, installments: 4 })
    expect(ideas[0]!.becomes).toBe('Buy $100 of ETH right away. Sell after 30 days. Split into 4 buys, 7 days apart. Runs in the simulation, with test money.')
    expect(ideas[1]!.patch).toEqual({ stop_pct: 3 })
    expect(ideas[1]!.replayed).toBe(false)
    expect(ideas[1]!.reason).toContain('The replay did not test this.')
    expect(ideas[2]!.patch).toEqual({ mode: 'Watch' })
  })

  it('suggests a smaller amount only when the fall was large against the amount', () => {
    const rough = buildLines({ Current: rule('-4.58', [10002, 9975.46, 9995.42], 1), Cash: rule('0.00', [10000], 0) }, { ...plan, stop_pct: 3 })
    const ideas = improvements({ plan: { ...plan, stop_pct: 3 }, lines: rough, stress: scenarios })
    expect(ideas.map((i) => i.title)).toEqual(['Only watch it', 'Halve it to $50'])
    expect(ideas[1]!.reason).toContain('$26.54 below an earlier high, 26.5% of the $100')
    expect(improvements(facts).some((i) => i.key === 'amount')).toBe(false)
  })

  it('offers nothing it cannot back, and at most three changes', () => {
    expect(improvements({ plan: { ...plan, stop_pct: 3 }, lines: null, stress: null })).toEqual([])
    expect(improvements(facts).length).toBeLessThanOrEqual(3)
  })

  it('answers "why not" with the plan\u2019s own numbers, the most relevant first', () => {
    const stop = whyNot(facts, { stop_pct: 3 })
    expect(stop[0]).toBe('It has no stop: nothing in it ends the trade early if the price keeps moving against it.')
    expect(stop).toContain('It sells after 5 minutes, whatever the price is then.')
    expect(stop).toContain('The replay covers 30 days, and in them the plan made 2 trades.')
    expect(whyNot(facts, { amount: '50' })[0]).toBe('It buys $100 of ETH in one order.')
    expect(whyNot({ ...facts, plan: { ...plan, mode: 'Watch' } }, { mode: 'Watch' })[0]).toContain('only watches')
  })
})
