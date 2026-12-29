import { describe, expect, it } from 'vitest'
import type { Comparison, CompareResponse, CouncilView, Improvement, PlanPatch, StressScenario, SuggestedPatch } from '@/api/lab'
import type { Condition, Plan } from '@/api/types'
import {
  against, buildLines, chooseChanges, describePatch, differenceWords, effectivePatch, exampleQuestion, fanSlots, figureParts, handOf, indexAt, inWords, keepOrder,
  markStrokes, moveWords, nearestIndex, nearestStep, nextFill, offer, openingStep, outcomeWords, ownRecord, patchKey, percent, placeLabels, planSummary, reduce, signed,
  sortedScenarios, standing, turnTo, valueAt, verdict, writtenBy,
  type Ground, type Hand, type LinePoint,
} from './lab'

const plan: Plan = {
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Simulation', entry: { op: 'drop', value: 3, period: 14, children: [] },
  basis: 'utc_open', reference: null, reference_time: null, expires_at: 1798588800, exit_minutes: 5, stop_pct: null, take_pct: null,
  installments: 1, interval_days: 7,
}

const START = 1795910400
const NOW: Condition = { op: 'now', value: 0, period: 14, children: [] }

/** A comparison as the server sends it: figures, the patch, and a curve that visits each value in turn. */
const rule = (pct: number, pnl: string, values: number[], trades: number, patch: PlanPatch): Comparison => ({
  total_return_pct: pct,
  profit_loss: pnl,
  max_drawdown_pct: 0.2653,
  trade_count: trades,
  data_version: 'test',
  patch,
  curve: values.map((v, i) => ({ time: START + i * 900, as_of: START + i * 900 + 899, price: 1600, equity: v.toFixed(2), benchmark: '10000.00' })),
})

// The figures and patches recorded from the development API for "If ETH drops 3% today, buy $100 of it."
const PATCH = {
  hold: { entry: NOW, expires_at: null, exit_minutes: 43200 },
  deeper: { entry: { op: 'drop', value: 5, period: 14, children: [] }, expires_at: null, exit_minutes: 43200 },
  weekly: { entry: NOW, expires_at: null, exit_minutes: 43200, installments: 4 },
  opposite: { side: 'sell' },
  cash: { mode: 'Watch' },
  stop: { stop_pct: 3 },
  half: { amount: '50.00' },
} satisfies Record<string, PlanPatch>

const recorded: Record<string, Comparison> = {
  Current: rule(-0.00436798, '-0.44', [10000, 10000, 9999.56], 2, {}),
  'Buy and hold': rule(-0.04583922, '-4.58', [10000, 10002, 9975.46, 9995.42], 1, PATCH.hold),
  'Deeper pullback': rule(-0.01359421, '-1.36', [10000, 10000, 9976.27, 9998.64], 1, PATCH.deeper),
  Weekly: rule(0.0545796, '5.46', [10000, 9999.89, 9990.1, 10005.46], 4, PATCH.weekly),
  Opposite: rule(0.00057602, '0.06', [10000, 10000.02, 10000.06], 2, PATCH.opposite),
  Cash: rule(0, '0.00', [10000, 10000, 10000], 0, PATCH.cash),
}

const response = (comparisons: Record<string, Comparison>): CompareResponse => ({
  request_id: 'r', strategy_id: 's', version: 1, initial_capital: '10000.00', start: START, end: START + 30 * 86400, source: 'Hyperliquid Testnet',
  comparisons, analysis: null, suggested_patches: [], change_my_mind: '', improvements: [],
})

const view = (investor: CouncilView['investor'], suggested_patch: PlanPatch | null): CouncilView => ({
  investor, lens: 'A lens', summary: 'A summary.', review: 'A summary.', question: 'A question?', source: 'Rules', indicators: [], checks: [],
  counterargument: 'A counterargument.', sources: [], horizon: 'years', suggested_patch,
})

const improvements: Improvement[] = [
  { title: 'Reduce exposure', reason: 'A 10% adverse move on the full allocation would cost $10.00.', patch: PATCH.half },
  { title: 'Test a 3% stop', reason: 'Signal an exit after a 3% adverse close.', patch: PATCH.stop },
  { title: 'Observe before committing', reason: 'Track the signal without exposure.', patch: PATCH.cash },
]
const stressPatches: SuggestedPatch[] = [{ title: 'Reduce exposure', patch: PATCH.half }]
const simonsFirst = [view('Jim Simons', PATCH.stop), view('Warren Buffett', PATCH.cash), view('Ray Dalio', PATCH.half)]

describe('reading the race', () => {
  const lines = buildLines(response(recorded))

  it('ranks on the unrounded figure and keeps every loser', () => {
    expect(lines.map((l) => l.name)).toEqual(['Weekly', 'Opposite', 'Cash', 'Current', 'Deeper pullback', 'Buy and hold'])
    expect(lines.find((l) => l.current)?.label).toBe('Your plan')
  })

  it('takes the starting amount, the result and the patch from the server', () => {
    const weekly = lines.find((l) => l.name === 'Weekly')!
    expect(weekly.start).toBe(10000)
    expect(weekly.pnl).toBe(5.46)
    expect(weekly.accountPct).toBe(0.0545796)
    expect(weekly.budgetPct).toBeNull()
    expect(weekly.drawdownPct).toBe(0.2653)
    expect(weekly.fills).toBe(4)
    expect(weekly.patch).toBe(PATCH.weekly)
  })

  it('prefers the figures a newer server sends over the older ones', () => {
    const newer = buildLines(response({ Current: { ...recorded.Current!, allocation_return_pct: -0.44, portfolio_return_pct: -0.0044, fill_count: 3 } }))[0]!
    expect(newer.budgetPct).toBe(-0.44)
    expect(newer.accountPct).toBe(-0.0044)
    expect(newer.fills).toBe(3)
  })

  it('starts every line from the same point and reads a bar at its close', () => {
    for (const line of lines) expect(line.points[0]).toEqual({ time: START, value: 10000 })
    expect(lines[0]!.points[1]!.time).toBe(START + 899)
  })

  it('says plainly when the plan was not the best, in the server\u2019s own dollars', () => {
    expect(verdict(lines)).toBe('Your plan was not the best of these. Weekly ended at +$5.46, against \u2212$0.44 for your plan. Opposite and Cash also did better.')
    const s = standing(lines)
    expect(s.better.map((l) => l.name)).toEqual(['Weekly', 'Opposite', 'Cash'])
    expect(s.alternatives).toBe(5)
  })

  it('counts a lead too small to show in cents, and says so', () => {
    const close = buildLines(response({ Current: rule(0.0001, '0.01', [10000, 10000.01], 1, {}), Weekly: rule(0.00014, '0.01', [10000, 10000.01], 4, PATCH.weekly) }))
    const s = standing(close)
    expect(s.better.map((l) => l.name)).toEqual(['Weekly'])
    expect(against(s.better[0]!, s.current!)).toBe('ended ahead of your plan by less than a cent, both at +$0.01')
  })

  it('ranks on the exact result once every rule carries one', () => {
    // The rounded return calls these level; the exact dollars do not.
    const exact = buildLines(response({
      Current: { ...rule(0.0001, '0.01', [10000, 10000.01], 1, {}), profit_loss_exact: '0.01200000' },
      Weekly: { ...rule(0.0001, '0.01', [10000, 10000.01], 4, PATCH.weekly), profit_loss_exact: '0.01400000' },
      Cash: { ...rule(0, '0.00', [10000, 10000], 0, PATCH.cash), profit_loss_exact: '0.00000000' },
    }))
    expect(exact.map((l) => l.name)).toEqual(['Weekly', 'Current', 'Cash'])
    expect(standing(exact).better.map((l) => l.name)).toEqual(['Weekly'])
    // One rule without the exact figure puts every rule back on the same older one.
    const mixed = buildLines(response({
      Current: { ...rule(0.0002, '0.02', [10000, 10000.02], 1, {}), profit_loss_exact: '0.02000000' },
      Weekly: rule(0.0001, '0.01', [10000, 10000.01], 4, PATCH.weekly),
    }))
    expect(standing(mixed).better).toEqual([])
  })

  it('says when a result is a value at the last price and not a finished trade', () => {
    const open = buildLines(response({ ...recorded, Weekly: { ...recorded.Weekly!, position_status: 'open' } }))
    expect(verdict(open)).toBe('Your plan was not the best of these. Weekly ended at +$5.46 with its position still open, against \u2212$0.44 for your plan. Opposite and Cash also did better.')
  })

  it('names a tie instead of calling the plan a winner', () => {
    const tied = buildLines(response({ Current: rule(0.0028, '0.28', [10000.28], 1, {}), 'Buy and hold': rule(0.0028, '0.28', [10000.28], 1, PATCH.hold), Cash: rule(0, '0.00', [10000], 0, PATCH.cash) }))
    expect(verdict(tied)).toBe('None of the two alternatives did better than your plan in this replay. Buy and hold ended level with it.')
  })

  it('says a plan that never traded has a flat line before ranking it', () => {
    const idle = buildLines(response({ Current: rule(0, '0.00', [10000], 0, {}), Weekly: rule(0.0546, '5.46', [10005.46], 4, PATCH.weekly) }))
    expect(verdict(idle)).toBe('Your plan made no trades in this window, so its line stays flat. It was not the best of these. Weekly ended at +$5.46, against $0.00 for your plan.')
  })

  it('keeps a small percentage from reading as zero', () => {
    expect(percent(5.45796042)).toBe('+5.46%')
    expect(percent(0.05760198)).toBe('+0.058%')
    expect(percent(-0.00436798)).toBe('\u22120.004%')
    expect(percent(0)).toBe('0.00%')
  })

  it('formats signed money and small counts', () => {
    expect(signed(5.456)).toBe('+$5.46')
    expect(signed(-0.44)).toBe('\u2212$0.44')
    expect(signed(-0.001)).toBe('$0.00')
    expect(inWords(6)).toBe('six')
    expect(inWords(14)).toBe('14')
  })
})

describe('reading every line at the playhead', () => {
  const points = [0, 10, 20, 30].map((time) => ({ time, value: time * 2 }))

  it('reads the last value known at a moment, never one in between', () => {
    expect(indexAt(points, -5)).toBe(0)
    expect(indexAt(points, 10)).toBe(1)
    expect(indexAt(points, 19)).toBe(1)
    expect(indexAt(points, 99)).toBe(3)
    expect(indexAt([], 5)).toBe(0)
  })

  it('finds the bar nearest to where a pointer lands', () => {
    expect(nearestIndex(points, -5)).toBe(0)
    expect(nearestIndex(points, 14)).toBe(1)
    expect(nearestIndex(points, 16)).toBe(2)
    expect(nearestIndex(points, 99)).toBe(3)
  })

  it('gives each line its own value at the shared moment', () => {
    const lines = buildLines(response(recorded))
    const at = START + 900 + 899
    const read = Object.fromEntries(lines.map((l) => [l.name, valueAt(l, at)]))
    expect(read).toEqual({ Weekly: 9999.89, Opposite: 10000.02, Cash: 10000, Current: 10000, 'Deeper pullback': 10000, 'Buy and hold': 10002 })
    // Between two bars the account is still worth what it was at the last close.
    expect(valueAt(lines[0]!, at + 450)).toBe(9999.89)
    expect(valueAt(lines[0]!, START - 60)).toBe(10000)
  })
})

describe('drawing 2,880 points in a few hundred columns', () => {
  // A deterministic jagged walk, so the test does not depend on chance.
  const walk: LinePoint[] = []
  let seed = 7
  let value = 10000
  for (let i = 0; i < 2880; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648
    value += (seed / 2147483648 - 0.5) * 4
    walk.push({ time: i * 900, value: Math.round(value * 100) / 100 })
  }
  const t0 = 0
  const t1 = 2879 * 900
  const columns = 600
  const column = (p: LinePoint) => Math.min(columns - 1, Math.floor(((p.time - t0) / (t1 - t0)) * columns))
  const extremes = (points: readonly LinePoint[]) => {
    const out = new Map<number, [number, number]>()
    for (const p of points) {
      const e = out.get(column(p))
      out.set(column(p), e ? [Math.min(e[0], p.value), Math.max(e[1], p.value)] : [p.value, p.value])
    }
    return out
  }

  it('keeps the high and the low of every pixel column', () => {
    const drawn = reduce(walk, t0, t1, columns)
    expect(drawn.length).toBeLessThan(walk.length / 2)
    expect(extremes(drawn)).toEqual(extremes(walk))
  })

  it('only keeps points the server sent, in order, from the first to the last', () => {
    const drawn = reduce(walk, t0, t1, columns)
    const sent = new Set(walk)
    expect(drawn.every((p) => sent.has(p))).toBe(true)
    expect(drawn.every((p, i) => i === 0 || p.time > drawn[i - 1]!.time)).toBe(true)
    expect(drawn[0]).toBe(walk[0])
    expect(drawn[drawn.length - 1]).toBe(walk[walk.length - 1])
  })

  it('keeps a flat stretch as its two ends and a single spike whole', () => {
    const flat = Array.from({ length: 2880 }, (_, i) => ({ time: i * 900, value: 10000 }))
    expect(reduce(flat, t0, t1, columns)).toEqual([flat[0], flat[2879]])
    const spiked = flat.map((p, i) => (i === 1500 ? { ...p, value: 10040 } : p))
    const drawn = reduce(spiked, t0, t1, columns)
    expect(drawn.map((p) => p.value)).toContain(10040)
    expect(drawn.length).toBeLessThan(8)
    expect(drawn[0]).toBe(spiked[0])
    expect(drawn[drawn.length - 1]).toBe(spiked[2879])
  })

  it('leaves a short line alone', () => {
    const short = walk.slice(0, 2)
    expect(reduce(short, t0, t1, columns)).toEqual(short)
  })
})

describe('placing the labels that ride on the playhead', () => {
  it('keeps a group centred on its lines, inside the chart', () => {
    const placed = placeLabels([0, 1, 2, 3], [100, 101, 102, 300], 20, 310, 17)
    expect(placed.map((y) => Math.round(y))).toEqual([84, 101, 118, 300])
    expect(placeLabels([0, 1, 2], [300, 301, 302], 20, 310, 17)).toEqual([276, 293, 310])
    expect(placeLabels([0, 1], [10, 11], 20, 310, 17)).toEqual([20, 37])
  })

  it('follows the order it is given', () => {
    expect(placeLabels([1, 0], [100, 100], 0, 300, 20)).toEqual([110, 90])
  })

  it('swaps two labels only once their lines are clearly apart', () => {
    expect(keepOrder([], [50, 10, 30], 3)).toEqual([1, 2, 0])
    expect(keepOrder([0, 1], [100, 99], 3)).toEqual([0, 1])
    expect(keepOrder([0, 1], [100, 96], 3)).toEqual([1, 0])
    // A line that was hidden drops out; a new one joins where it belongs.
    expect(keepOrder([2, 0, 1], [10, 50], 3)).toEqual([0, 1])
  })
})

describe('a patch in words', () => {
  it('describes only what would really change', () => {
    expect(effectivePatch(plan, { entry: { op: 'drop', value: 3 }, amount: '100.00', stop_pct: 3 })).toEqual({ stop_pct: 3 })
    expect(describePatch(plan, PATCH.stop).rows).toEqual([{ key: 'stop_pct', label: 'Stop', before: 'none', after: '3%' }])
    expect(describePatch(plan, PATCH.cash).rows).toEqual([{ key: 'mode', label: 'Runs on', before: 'a simulation with test money', after: 'watch only, no order' }])
    expect(describePatch(plan, PATCH.weekly).rows.map((r) => `${r.label}: ${r.after}`)).toEqual(['Trigger: right away', 'Expires: none', 'Exit after: 30 days', 'Entries: 4'])
  })

  it('names a change the server left unnamed', () => {
    expect(describePatch(plan, PATCH.cash).title).toBe('Only watch it')
    expect(describePatch(plan, PATCH.stop).title).toBe('Add a 3% stop')
    expect(describePatch(plan, PATCH.half).title).toBe('Lower the amount to $50')
    expect(describePatch({ ...plan, stop_pct: 5 }, PATCH.stop).title).toBe('Move the stop from 5% to 3%')
  })

  it('writes out the plan a patch leads to', () => {
    expect(describePatch(plan, PATCH.hold).becomes).toBe('Buy $100 of ETH right away. Sell after 30 days.')
    expect(describePatch(plan, PATCH.weekly).becomes).toBe('Buy $100 of ETH right away. Sell after 30 days. Split into 4 buys, 7 days apart.')
    expect(describePatch(plan, PATCH.opposite).becomes).toBe('Sell $100 of ETH if it drops 3% from today\u2019s UTC open. Buy back after 5 minutes.')
    expect(planSummary({ ...plan, mode: 'Watch' })).toBe('Watch ETH and tell me if it drops 3% from today\u2019s UTC open. Watch only: no money moves.')
  })

  it('offers nothing for a missing, empty or already satisfied patch', () => {
    expect(offer(plan, null)).toBe('nothing')
    expect(offer(plan, {})).toBe('nothing')
    expect(offer({ ...plan, stop_pct: 3 }, PATCH.stop)).toBe('nothing')
    expect(offer(plan, PATCH.stop)).toBe('change')
  })

  it('does not offer a move onto the testnet, and allows one off it', () => {
    expect(offer(plan, { mode: 'Testnet' })).toBe('testnet')
    expect(offer({ ...plan, mode: 'Watch' }, { mode: 'Testnet', amount: '50' })).toBe('testnet')
    expect(offer({ ...plan, mode: 'Testnet' }, { mode: 'Simulation', ...PATCH.weekly })).toBe('change')
    expect(offer({ ...plan, mode: 'Testnet' }, { mode: 'Testnet', stop_pct: 3 })).toBe('change')
  })

  it('gives the same change one key however it is written', () => {
    expect(patchKey(plan, { amount: '50.00' })).toBe(patchKey(plan, { amount: '50' }))
    expect(patchKey(plan, { entry: NOW, exit_minutes: 43200 })).toBe(patchKey(plan, { exit_minutes: 43200, entry: { op: 'now' } }))
    expect(patchKey(plan, PATCH.stop)).not.toBe(patchKey(plan, PATCH.half))
  })

  it('says who wrote a piece of reasoning', () => {
    expect(writtenBy('Rules')).toBe('fixed rules')
    expect(writtenBy('Agno')).toBe('the language model')
    expect(writtenBy('Committee')).toBe('Committee')
  })
})

describe('choosing the changes to offer', () => {
  const lines = buildLines(response(recorded))
  const sent = { lines, views: simonsFirst, stress: stressPatches, improvements }

  it('takes one from each part of the page: the race, the leading method, the stress test', () => {
    const chosen = chooseChanges(plan, sent)
    expect(chosen.top.map((c) => c.title)).toEqual(['Weekly', 'Test a 3% stop', 'Reduce exposure'])
    expect(chosen.more.map((c) => c.title)).toEqual(['Opposite', 'Observe before committing'])
    expect(chosen.better).toBe(3)
    expect(chosen.alternatives).toBe(5)
  })

  it('hands back the server\u2019s patch itself, not a copy or a trimmed one', () => {
    const chosen = chooseChanges(plan, sent)
    expect(chosen.top[0]!.patch).toBe(PATCH.weekly)
    expect(chosen.top[1]!.patch).toBe(PATCH.stop)
    expect(chosen.top[2]!.patch).toBe(PATCH.half)
  })

  it('offers a change once and keeps everything that backs it', () => {
    const chosen = chooseChanges(plan, sent)
    const stop = chosen.top[1]!
    expect(stop.backing.map((b) => b.origin)).toEqual(['method', 'server'])
    expect(stop.backing[0]).toMatchObject({ investor: 'Jim Simons', source: 'Rules' })
    expect(stop.backing[1]!.reason).toBe('Signal an exit after a 3% adverse close.')
    expect(chosen.top[2]!.backing.map((b) => b.origin)).toEqual(['stress', 'server', 'method'])
    expect(chosen.more[1]!.backing.map((b) => b.origin)).toEqual(['method', 'race', 'server'])
  })

  it('says what a change did over the same 30 days only where the server replayed it', () => {
    const chosen = chooseChanges(plan, sent)
    expect(chosen.top[0]!.replay?.pnl).toBe(5.46)
    expect(chosen.top[1]!.replay).toBeNull()
    expect(chosen.top[2]!.replay).toBeNull()
    expect(chosen.more[1]!.replay?.name).toBe('Cash')
  })

  it('leads with the reader\u2019s chosen investor, whoever that is', () => {
    const buffettFirst = [view('Warren Buffett', PATCH.cash), view('Jim Simons', PATCH.stop), view('Ray Dalio', PATCH.half)]
    expect(chooseChanges(plan, { ...sent, views: buffettFirst }).top.map((c) => c.title)).toEqual(['Weekly', 'Observe before committing', 'Reduce exposure'])
  })

  it('offers no alternative as better when none ended ahead', () => {
    const winning = buildLines(response({ ...recorded, Current: rule(0.09, '9.00', [10000, 10009], 2, {}) }))
    const chosen = chooseChanges(plan, { ...sent, lines: winning })
    expect(chosen.better).toBe(0)
    expect(chosen.top.map((c) => c.title)).toEqual(['Test a 3% stop', 'Reduce exposure', 'Observe before committing'])
    expect(chosen.more).toEqual([])
    // The watch-only change still says what the race showed for it, though it did not do better.
    expect(chosen.top[2]!.replay?.pnl).toBe(0)
  })

  it('leaves out a patch that is missing, empty, already true or bound for the testnet', () => {
    const watching: Plan = { ...plan, mode: 'Watch' }
    const raced = buildLines(response({
      Current: rule(0, '0.00', [10000, 10000], 0, {}),
      Cash: rule(0, '0.00', [10000, 10000], 0, {}),
      Opposite: rule(0.0247, '2.47', [10000, 10002.47], 1, { side: 'sell', mode: 'Simulation' }),
      Live: rule(0.05, '5.00', [10000, 10005], 1, { mode: 'Testnet' }),
    }))
    const chosen = chooseChanges(watching, { lines: raced, views: [view('Warren Buffett', null), view('Jim Simons', {})], stress: [], improvements: [] })
    expect(chosen.better).toBe(2)
    expect(chosen.top.map((c) => c.title)).toEqual(['Opposite'])
  })

  it('works with whatever has arrived', () => {
    expect(chooseChanges(plan, { lines: null })).toEqual({ top: [], more: [], better: 0, alternatives: 0 })
    expect(chooseChanges(plan, { lines: null, views: simonsFirst }).top.map((c) => c.title)).toEqual(['Add a 3% stop', 'Only watch it', 'Lower the amount to $50'])
    expect(chooseChanges(plan, sent, 1).top).toHaveLength(1)
  })
})

describe('reading the stress steps', () => {
  const scenarios: StressScenario[] = [30, -50, -30, -20, -10, 0, 10, 20].map((change) => ({
    change_pct: change, profit_loss: change.toFixed(2), half_allocation: (change / 2).toFixed(2),
  }))
  const steps = sortedScenarios(scenarios)

  it('puts the server\u2019s steps in order on the scale', () => {
    expect(steps.map((s) => s.change_pct)).toEqual([-50, -30, -20, -10, 0, 10, 20, 30])
  })

  it('opens on the step that moves 20% against the plan', () => {
    expect(steps[openingStep(steps)]!.change_pct).toBe(-20)
    const selling = steps.map((s) => ({ ...s, profit_loss: (-Number(s.profit_loss)).toFixed(2) }))
    expect(selling[openingStep(selling)]!.change_pct).toBe(20)
    const harmless = steps.map((s) => ({ ...s, profit_loss: '0.00' }))
    expect(harmless[openingStep(harmless)]!.change_pct).toBe(0)
  })

  it('rests only on a step the server worked out', () => {
    expect(steps[nearestStep(steps, -24)]!.change_pct).toBe(-20)
    expect(steps[nearestStep(steps, -26)]!.change_pct).toBe(-30)
    expect(steps[nearestStep(steps, 80)]!.change_pct).toBe(30)
  })

  it('puts the move and its outcome in words', () => {
    expect(moveWords(-20)).toBe('fell 20%')
    expect(moveWords(5)).toBe('rose 5%')
    expect(moveWords(0)).toBe('did not move')
    expect(outcomeWords(-20)).toBe('down $20.00')
    expect(outcomeWords(7.5)).toBe('up $7.50')
    expect(outcomeWords(0)).toBe('neither up nor down')
  })
})

describe('the fan before anything has run', () => {
  it('keeps the server\u2019s order, so the fan is not arranged by how the rules ended', () => {
    const lines = buildLines(response(recorded))
    const sent = Object.keys(recorded)
    // The lines come back ranked; each still knows the place the server listed it in.
    for (const line of lines) expect(sent[line.order]).toBe(line.name)
    expect(lines.find((l) => l.current)!.order).toBe(0)
  })

  it('sends the reader\u2019s plan through the middle and the others around it in the order given', () => {
    const six = [true, false, false, false, false, false].map((current) => ({ current }))
    expect(fanSlots(six)).toEqual([2, 0, 1, 3, 4, 5])
    expect(fanSlots([{ current: false }, { current: true }, { current: false }])).toEqual([0, 1, 2])
    expect(fanSlots([{ current: true }])).toEqual([0])
    expect(fanSlots([{ current: false }, { current: false }])).toEqual([0, 1])
    // Every rule has a slot of its own.
    expect([...fanSlots(six)].sort()).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('says what a strand does differently in the words a plan is written in', () => {
    expect(differenceWords(plan, PATCH.opposite)).toBe('sell instead of buy')
    expect(differenceWords(plan, PATCH.cash)).toBe('watch only, no order')
    expect(differenceWords(plan, PATCH.stop)).toBe('with a 3% stop')
    expect(differenceWords(plan, PATCH.half)).toBe('$50 instead of $100')
    expect(differenceWords(plan, PATCH.weekly)).toMatch(/in 4 buys, held for 30 days$/)
    expect(differenceWords(plan, {})).toBe('the plan as it stands')
    expect(differenceWords(plan, { side: 'buy' })).toBe('the plan as it stands')
  })

  it('cuts a phrase into words and figures without losing a character', () => {
    const parts = figureParts('$50.00 instead of $100.00, with a 3% stop')
    expect(parts.map((p) => p.text).join('')).toBe('$50.00 instead of $100.00, with a 3% stop')
    expect(parts.filter((p) => p.figure).map((p) => p.text)).toEqual(['$50.00', '$100.00', '3%'])
    expect(figureParts('sell instead of buy')).toEqual([{ text: 'sell instead of buy', figure: false }])
    expect(figureParts('')).toEqual([])
  })
})

describe('the council\u2019s hands', () => {
  const ground: Ground = {
    x0: 200, x1: 420, y: 260, half: 30, far: 560,
    gist: [[200, 262], [240, 250], [280, 270], [330, 244], [380, 280], [420, 256]],
  }
  const hands: Hand[] = ['owner', 'skeptic', 'architect', 'contrarian', 'explorer', 'hunter', 'futurist', 'independent']
  const xs = (hand: Hand) => markStrokes(hand, ground).flatMap((s) => s.points.map((p) => p[0]))
  const ys = (hand: Hand) => markStrokes(hand, ground).flatMap((s) => s.points.map((p) => p[1]))

  it('gives every method in the catalogue a hand of its own', () => {
    const ids = ['buffett', 'munger', 'dalio', 'soros', 'lynch', 'simons', 'wood']
    expect(new Set(ids.map(handOf)).size).toBe(ids.length)
    expect(handOf('simons')).toBe('hunter')
    expect(handOf('buffett')).toBe('owner')
    expect(handOf('someone-new')).toBe('independent')
    expect(handOf(null)).toBe('independent')
  })

  it('has a preset question for every method in the catalogue, with no figure in it', () => {
    const ids = ['buffett', 'munger', 'dalio', 'soros', 'lynch', 'simons', 'wood']
    const questions = ids.map((id) => exampleQuestion(id))
    for (const q of questions) {
      expect(q).toMatch(/\?$/)
      expect(q).not.toMatch(/[\d$%]/)
    }
    expect(new Set(questions).size).toBe(ids.length)
    expect(exampleQuestion('custom')).toBeNull()
    expect(exampleQuestion(null)).toBeNull()
  })

  it('draws a different mark for each hand, every stroke with a shape and a time', () => {
    const drawn = hands.map((hand) => JSON.stringify(markStrokes(hand, ground).map((s) => s.points)))
    expect(new Set(drawn).size).toBe(hands.length)
    for (const hand of hands) {
      const strokes = markStrokes(hand, ground)
      expect(strokes.length).toBeGreaterThan(0)
      for (const stroke of strokes) {
        expect(stroke.points.length).toBeGreaterThanOrEqual(2)
        expect(stroke.seconds).toBeGreaterThan(0)
        expect(stroke.wait).toBeGreaterThanOrEqual(0)
        for (const [x, y] of stroke.points) expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true)
      }
    }
  })

  it('fits each hand to how the method thinks', () => {
    // The pattern hunter makes three small rings; the owner one line that runs far past the end of the window.
    expect(markStrokes('hunter', ground)).toHaveLength(3)
    expect(Math.max(...xs('hunter')) - Math.min(...xs('hunter'))).toBeLessThan(ground.x1 - ground.x0)
    expect(markStrokes('owner', ground)).toHaveLength(1)
    expect(Math.max(...xs('owner'))).toBe(ground.far)
    // The skeptic's slashes are quick and cut through the line; the futurist's arc leaves its end and climbs.
    for (const slash of markStrokes('skeptic', ground)) expect(slash.seconds).toBeLessThan(0.2)
    expect(Math.min(...ys('skeptic'))).toBeLessThan(ground.y - ground.half)
    expect(Math.max(...ys('skeptic'))).toBeGreaterThan(ground.y + ground.half)
    expect(Math.max(...xs('futurist'))).toBeGreaterThan(ground.x1)
    expect(Math.min(...ys('futurist'))).toBeLessThan(ground.y - ground.half)
    // The architect brackets both ends; the contrarian's first stroke is the line turned over.
    expect(Math.min(...xs('architect'))).toBeLessThan(ground.x0)
    expect(Math.max(...xs('architect'))).toBeGreaterThan(ground.x1)
    expect(markStrokes('contrarian', ground)[0]!.points).toEqual(ground.gist.map(([x, y]) => [x, 2 * ground.y - y]))
  })

  it('still turns a flat line over into something that can be seen', () => {
    const flat = { ...ground, gist: [[200, 260], [310, 260], [420, 260]] as [number, number][] }
    const turned = markStrokes('contrarian', flat)[0]!.points
    expect(Math.max(...turned.map((p) => p[1])) - Math.min(...turned.map((p) => p[1]))).toBeGreaterThan(6)
  })

  it('turns the table the shorter way round to bring a seat to face the words', () => {
    const step = (Math.PI * 2) / 7
    expect(turnTo(0, 0, 7)).toBeCloseTo(0)
    expect(turnTo(0, 1, 7)).toBeCloseTo(-step)
    // Seat 6 is one place the other way: the table goes forward a step, not back six.
    expect(turnTo(0, 6, 7)).toBeCloseTo(step)
    // From wherever the table already is, the turn is never more than half a circle.
    for (const now of [-9, -2.5, 0, 1.3, 7.7]) {
      for (let seat = 0; seat < 7; seat++) expect(Math.abs(turnTo(now, seat, 7) - now)).toBeLessThanOrEqual(Math.PI + 1e-9)
    }
  })
})

describe('the fills and deepest moment of the plan itself', () => {
  const compare = response(recorded)
  const grid = buildLines(compare).find((l) => l.current)!.points
  const saved = {
    version: 1, start: compare.start, end: compare.end, data_version: 'test', drawdown_time: START + 1800,
    trades: [
      { time: START + 900, side: 'buy', price: '1617.50835', quantity: '0.0618', fee: '0.04498291', reason: 'Next open after drop' },
      { time: START + 1800, side: 'sell', price: '1611.89365', quantity: '0.0618', fee: '0.04482676', reason: 'Holding limit' },
    ],
  }

  it('puts each fill on the bar the server timed it at, in the server\u2019s own figures', () => {
    const record = ownRecord(saved, compare, grid, 'ETH')!
    // The strand starts with the shared starting point, so the bar that opens at START + 900 is the third point.
    expect(record.fills.map((f) => [f.index, f.side])).toEqual([[2, 'buy'], [3, 'sell']])
    expect(grid[record.fills[0]!.index]!.time).toBe(START + 900 + 899)
    expect(record.fills[0]!.words).toBe('Bought 0.0618 ETH at $1,617.51, fee $0.04. Reason: Next open after drop.')
    expect(record.fills[1]!.words).toBe('Sold 0.0618 ETH at $1,611.89, fee $0.04. Reason: Holding limit.')
    expect(record.deepest).toBe(3)
  })

  it('shows nothing from a saved replay of another version, window or set of prices', () => {
    expect(ownRecord(null, compare, grid, 'ETH')).toBeNull()
    expect(ownRecord({ ...saved, version: 2 }, compare, grid, 'ETH')).toBeNull()
    expect(ownRecord({ ...saved, start: saved.start - 86400 }, compare, grid, 'ETH')).toBeNull()
    expect(ownRecord({ ...saved, end: saved.end + 86400 }, compare, grid, 'ETH')).toBeNull()
    expect(ownRecord({ ...saved, data_version: 'other' }, compare, grid, 'ETH')).toBeNull()
    expect(ownRecord({ ...saved, trades: [], drawdown_time: null }, compare, grid, 'ETH')).toBeNull()
  })

  it('leaves out a record timed outside the window', () => {
    const record = ownRecord({ ...saved, trades: [{ ...saved.trades[0]!, time: START - 900 }], drawdown_time: compare.end + 900 }, compare, grid, 'ETH')
    expect(record).toBeNull()
  })

  it('steps to the next fill and comes round to the first', () => {
    const { fills } = ownRecord(saved, compare, grid, 'ETH')!
    expect(nextFill(fills, -1)).toBe(2)
    expect(nextFill(fills, 2)).toBe(3)
    expect(nextFill(fills, 3)).toBe(2)
    expect(nextFill([], 0)).toBeNull()
  })
})
