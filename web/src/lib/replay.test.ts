import { describe, expect, it } from 'vitest'
import type { Condition, Plan, Strategy } from '@/api/types'
import {
  addCondition, assumptionsAbout, countGaps, coveredDays, dayEndIndex, dayStartIndex, entryChange, estimateHitDays, exactHitDates, happenedBy, indexAt,
  meetsDrop, metTimes, planDiff, readRange, reasonText, redoTarget, replaceAt, replayCurrent, restorable, ruleLine, runCounts, sentenceChange,
  sentenceMoves, sentenceStrikes, summarise, testnetBar, tidy, tradeRole, tradeTitle, travelAt, undoTarget, type Trade,
  counterCells, dayLabel, dayStarts, Jog, Playhead, posAt, ruleCorners, tapeOf, timeAt, WHEEL,
} from './replay'

const plan = (over: Partial<Plan> = {}): Plan => ({
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Testnet', entry: { op: 'drop', value: 3 }, basis: 'utc_open', reference: null,
  reference_time: null, expires_at: null, exit_minutes: 5, stop_pct: null, take_pct: null, installments: 1, interval_days: 7, ...over,
})

const drop: Condition = { op: 'drop', value: 3, period: 14, children: [] }
const friday: Condition = { op: 'friday', value: 0, period: 14, children: [] }

describe('condition tree', () => {
  it('drops the filler fields a condition does not use', () => {
    expect(tidy(drop)).toEqual({ op: 'drop', value: 3 })
    expect(tidy({ op: 'all', value: 0, period: 14, children: [drop, friday] })).toEqual({ op: 'all', children: [{ op: 'drop', value: 3 }, { op: 'friday' }] })
    expect(tidy({ op: 'rsi_below', value: 30, period: 14 })).toEqual({ op: 'rsi_below', value: 30, period: 14 })
  })

  it('adds beside a single condition and inside an existing group', () => {
    expect(addCondition(drop, friday)).toEqual({ op: 'all', children: [drop, friday] })
    expect(addCondition({ op: 'any', children: [drop] }, friday).children).toHaveLength(2)
    expect(addCondition({ op: 'now' }, friday)).toEqual(friday)
  })

  it('collapses a group that is left with one member', () => {
    const group: Condition = { op: 'all', children: [drop, friday] }
    expect(replaceAt(group, [1], null)).toEqual(drop)
    expect(replaceAt(group, [0], { ...drop, value: 5 })).toEqual({ op: 'all', children: [{ ...drop, value: 5 }, friday] })
    expect(replaceAt(group, [], { ...group, op: 'any' })?.op).toBe('any')
    expect(replaceAt({ op: 'not', children: [friday] }, [0], null)).toBeNull()
  })
})

describe('versions', () => {
  const v = (version: number, value: number) => ({ version, plan: plan({ entry: { op: 'drop', value } }) }) as Strategy

  it('reports exactly the fields that differ', () => {
    expect(planDiff(plan(), plan({ amount: '50', stop_pct: 3 }))).toEqual({ amount: ['100', '50'], stop_pct: [null, 3] })
    expect(planDiff(plan(), plan())).toEqual({})
  })

  it('undo skips versions that hold the same rule, and redo stops where undo began', () => {
    const versions = [v(1, 3), v(2, 5), v(3, 5), v(4, 7)]
    expect(undoTarget(versions, { at: 4, top: 4 }, versions[3]!.plan)).toBe(3)
    expect(undoTarget(versions, { at: 3, top: 4 }, versions[2]!.plan)).toBe(1)
    expect(undoTarget(versions, { at: 1, top: 4 }, versions[0]!.plan)).toBeNull()
    expect(redoTarget(versions, { at: 1, top: 4 }, versions[0]!.plan)).toBe(2)
    expect(redoTarget(versions, { at: 4, top: 4 }, versions[3]!.plan)).toBeNull()
  })

  it('never offers a way back onto the testnet once a rule has left it', () => {
    const testnet = plan()
    const simulation = plan({ mode: 'Simulation' })
    expect(restorable(testnet, simulation)).toBe(false)
    expect(restorable(testnet, plan({ mode: 'Watch' }))).toBe(false)
    expect(restorable(testnet, plan({ amount: '50' }))).toBe(true)
    expect(restorable(simulation, testnet)).toBe(true)
    expect(restorable(plan({ mode: 'Watch' }), simulation)).toBe(true)
  })

  it('stops undo and redo at the version where the rule left the testnet', () => {
    const at = (version: number, over: Partial<Plan>) => ({ version, plan: plan(over) }) as Strategy
    const versions = [at(1, {}), at(2, { amount: '50' }), at(3, { amount: '50', mode: 'Simulation' }), at(4, { amount: '80', mode: 'Simulation' })]
    expect(undoTarget(versions, { at: 4, top: 4 }, versions[3]!.plan)).toBe(3)
    // Version 2 and version 1 are testnet rules: from a simulation there is nothing further back to go to.
    expect(undoTarget(versions, { at: 3, top: 4 }, versions[2]!.plan)).toBeNull()
    expect(redoTarget(versions, { at: 3, top: 4 }, versions[2]!.plan)).toBe(4)
    // While the rule is still on the testnet, undo works as usual.
    expect(undoTarget(versions.slice(0, 2), { at: 2, top: 2 }, versions[1]!.plan)).toBe(1)
  })

  it('says why a plan cannot go to the testnet', () => {
    expect(testnetBar(plan())).toBeNull()
    expect(testnetBar(plan({ symbol: 'BTC', mode: 'Simulation' }))).toContain('only trades ETH')
    expect(testnetBar(plan({ installments: 4, mode: 'Simulation' }))).toContain('single order')
  })
})

describe('what a new version changed in the sentence', () => {
  const rsi: Condition = { op: 'rsi_below', value: 30, period: 14 }

  it('names the numbers that moved inside the same conditions', () => {
    expect(entryChange(drop, drop)).toEqual({ kind: 'same' })
    expect(entryChange(drop, { op: 'drop', value: 5 })).toEqual({ kind: 'values', moved: [':value'] })
    expect(entryChange({ op: 'all', children: [drop, rsi] }, { op: 'all', children: [drop, { ...rsi, value: 25, period: 10 }] }))
      .toEqual({ kind: 'values', moved: ['1:value', '1:period'] })
  })

  it('finds a condition that was joined on or taken off, and where', () => {
    expect(entryChange(drop, { op: 'all', children: [drop, friday] })).toEqual({ kind: 'members', added: [1], removed: [] })
    expect(entryChange({ op: 'all', children: [drop, friday] }, drop)).toEqual({ kind: 'members', added: [], removed: [1] })
    expect(entryChange({ op: 'all', children: [drop, friday] }, { op: 'all', children: [rsi, drop, friday] })).toEqual({ kind: 'members', added: [0], removed: [] })
    expect(entryChange({ op: 'all', children: [rsi, drop, friday] }, { op: 'all', children: [rsi, friday] })).toEqual({ kind: 'members', added: [], removed: [1] })
  })

  it('reads anything else as a condition written again', () => {
    expect(entryChange({ op: 'now' }, drop)).toEqual({ kind: 'replaced' })
    expect(entryChange(drop, rsi)).toEqual({ kind: 'replaced' })
    expect(entryChange({ op: 'all', children: [drop, friday] }, { op: 'any', children: [drop, friday, rsi] })).toEqual({ kind: 'replaced' })
  })

  it('marks every place one change in words can touch at once', () => {
    // "Make it safer" halves the amount and adds a stop loss in one version.
    const safer = sentenceChange(plan(), plan({ amount: '50.00', stop_pct: 3 }))
    expect(safer).toMatchObject({ amount: true, stop: 'added', take: 'same', side: false, where: false, hold: false, opening: false, exit: 'same' })
    expect(safer.entry).toEqual({ kind: 'same' })
    expect(sentenceMoves(safer)).toBe(true)
    expect(sentenceStrikes(safer)).toBe(true)

    const three = sentenceChange(plan({ stop_pct: 3 }), plan({ side: 'sell', stop_pct: null, take_pct: 5, exit_minutes: 3 }))
    expect(three).toMatchObject({ side: true, stop: 'removed', take: 'added', hold: true })
  })

  it('has nothing to strike when a change only adds, and nothing to do when the rule is the same', () => {
    const added = sentenceChange(plan(), plan({ stop_pct: 3, entry: { op: 'all', children: [drop, friday] } }))
    expect(sentenceMoves(added)).toBe(true)
    expect(sentenceStrikes(added)).toBe(false)
    expect(sentenceStrikes(sentenceChange(plan({ stop_pct: 3 }), plan({ stop_pct: 4 })))).toBe(true)
    expect(sentenceStrikes(sentenceChange(plan({ entry: { op: 'all', children: [drop, friday] } }), plan()))).toBe(true)

    const none = sentenceChange(plan(), plan({ amount: '100.00' }))
    expect(sentenceMoves(none)).toBe(false)
    expect(sentenceStrikes(none)).toBe(false)
  })

  it('treats watch only as a sentence without an order in it', () => {
    const toWatch = sentenceChange(plan({ stop_pct: 3 }), plan({ mode: 'Watch', stop_pct: 3 }))
    expect(toWatch).toMatchObject({ opening: true, exit: 'removed', where: true, amount: false, side: false, stop: 'same', hold: false })
    const fromWatch = sentenceChange(plan({ mode: 'Watch' }), plan({ mode: 'Simulation' }))
    expect(fromWatch).toMatchObject({ opening: true, exit: 'added', where: true })
    // Between two watch-only plans the amount is not in the sentence, so a different amount is no change to it.
    expect(sentenceMoves(sentenceChange(plan({ mode: 'Watch' }), plan({ mode: 'Watch', amount: '50' })))).toBe(false)
  })
})

describe('reading a replay', () => {
  const day0 = Date.UTC(2026, 10, 29) / 1000
  // Two UTC days of hourly prices: day one falls 4% from its open, day two stays flat.
  const points = Array.from({ length: 48 }, (_, i) => ({ time: day0 + i * 3600, price: i < 24 ? 100 - (i === 10 ? 4 : 0) : 100 }))

  it('draws one stretch of rule line per UTC day and finds one hit per day', () => {
    const line = ruleLine(points, 3)
    expect(line.segments).toHaveLength(2)
    expect(line.segments[0]!.level).toBeCloseTo(97)
    expect(line.segments[0]!.to).toBe(line.segments[1]!.from)
    expect(line.hits.map((h) => h.date)).toEqual(['2026-11-29'])
    expect(ruleLine(points, 5).hits).toHaveLength(0)
  })

  it('uses the references the server reported, and one level for a fixed reference', () => {
    expect(ruleLine(points, 3, { '2026-11-30': 104 }).hits.map((h) => h.date)).toEqual(['2026-11-29', '2026-11-30'])
    const fixed = ruleLine(points, 3, undefined, 102)
    expect(new Set(fixed.segments.map((s) => s.level)).size).toBe(1)
    expect(fixed.base).toBe(102)
  })

  it('narrows a live estimate with the days a replay already found', () => {
    const hits = ruleLine(points, 3).hits
    expect(estimateHitDays(hits, 3, null)).toBe(1)
    // Same drop as the replay: the server's own count.
    expect(estimateHitDays(hits, 3, { drop: 3, dates: ['2026-11-29', '2026-11-30'] })).toBe(2)
    // Deeper: only days that already hit can still hit.
    expect(estimateHitDays(hits, 3, { drop: 2, dates: ['2026-11-30'] })).toBe(0)
    // Shallower: every day that hit before still hits.
    expect(estimateHitDays(hits, 3, { drop: 4, dates: ['2026-11-30'] })).toBe(2)
  })

  it('counts a day that lands exactly on the line, as decimal arithmetic does', () => {
    // 1648.8 × 0.97 is exactly 1599.336, which binary floating point puts a hair lower.
    expect(meetsDrop(1599.336, 1648.8, 3)).toBe(true)
    expect(meetsDrop(1599.337, 1648.8, 3)).toBe(false)
    expect(meetsDrop(1599.336, '1648.8', 3)).toBe(true)
    expect(meetsDrop(97, 100, 3)).toBe(true)
    expect(meetsDrop(97.01, 100, 3)).toBe(false)
    expect(meetsDrop(95.5, 100, 4.5)).toBe(true)
    expect(meetsDrop(95.51, 100, 4.5)).toBe(false)
  })

  it('counts drop days exactly from each day\u2019s open and low, or from one fixed reference', () => {
    const extents = [
      { date: '2026-11-29', open: 1648.8, low: 1599.336 },
      { date: '2026-11-30', open: 1600, low: 1590 },
      { date: '2026-12-01', open: 1610, low: 1529.5 },
    ]
    expect(exactHitDates(extents, 3)).toEqual(['2026-11-29', '2026-12-01'])
    expect(exactHitDates(extents, 5)).toEqual(['2026-12-01'])
    expect(exactHitDates(extents, 0.5)).toHaveLength(3)
    // Measured from one price for the whole window.
    expect(exactHitDates(extents, 3, '1648.8')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01'])
    expect(exactHitDates(extents, 7, 1648.8)).toEqual(['2026-12-01'])
    expect(exactHitDates([], 3)).toEqual([])
  })

  it('finds the point at a time and the edges of a day', () => {
    expect(indexAt(points, day0 + 3600 * 2.5)).toBe(2)
    expect(indexAt(points, day0 - 10)).toBe(0)
    const backtest = { curve: points, day_index: { '2026-11-29': 0, '2026-11-30': 24 } }
    expect(dayStartIndex(backtest, '2026-11-30')).toBe(24)
    expect(dayEndIndex(backtest, '2026-11-29')).toBe(23)
    expect(dayEndIndex(backtest, '2026-11-30')).toBe(47)
    expect(dayEndIndex({ curve: points }, '2026-11-29')).toBe(23)
    expect(dayStartIndex({ curve: points }, '2026-12-25')).toBeNull()
  })

  it('counts missing stretches and the days really covered', () => {
    expect(countGaps(points, '15m')).toBe(0)
    expect(countGaps([...points.slice(0, 10), ...points.slice(20)], '15m')).toBe(1)
    expect(coveredDays({ curve: points, start: day0, end: day0 + 2 * 86400 })).toBe(2)
    expect(coveredDays({ curve: points.slice(24), start: day0, end: day0 + 2 * 86400 })).toBe(1)
  })

  const buy: Trade = { time: day0 + 900, signal_time: day0 + 899, side: 'buy', price: '1617.50835', quantity: '0.0618', fee: '0.04', reason: 'Next open after drop' }
  const sell: Trade = { ...buy, time: day0 + 1800, signal_time: day0 + 1799, side: 'sell', reason: 'Holding limit' }

  it('describes a trade with its time, price and reason', () => {
    expect(tradeTitle(buy, 'ETH')).toBe('Bought 0.0618 ETH at $1,617.51, 2026-11-29 00:15 UTC. Next open after drop')
    expect(reasonText(buy, plan())).toContain('known at 00:14 UTC')
    // The fill price carries slippage, so the words say where it filled and not that it paid the open exactly.
    expect(reasonText(buy, plan())).toContain('filled at the next bar\u2019s open')
    expect(reasonText(buy, plan())).not.toContain('opening price')
    expect(reasonText(sell, plan())).toContain('5 minutes')
    expect(reasonText({ ...sell, reason: 'Something new' }, plan())).toBe('Something new')
  })

  it('separates entries from exits and notices an open position', () => {
    expect(summarise([buy, sell], 'buy')).toMatchObject({ open: false })
    expect(summarise([buy], 'buy').open).toBe(true)
    expect(summarise([], 'buy')).toEqual({ entries: [], exits: [], open: false })
  })

  it('takes the server\u2019s word for what a trade was, and its side otherwise', () => {
    expect(tradeRole(buy, 'buy')).toBe('entry')
    expect(tradeRole(sell, 'buy')).toBe('exit')
    expect(tradeRole(sell, 'sell')).toBe('entry')
    // A short entry and a long exit are both sells: only the server's role tells them apart for certain.
    expect(tradeRole({ ...sell, role: 'entry' }, 'buy')).toBe('entry')
    expect(tradeRole({ ...buy, role: 'exit' }, 'buy')).toBe('exit')
    expect(summarise([{ ...buy, role: 'entry' }, { ...buy, role: 'exit' }], 'buy')).toMatchObject({ open: false })
  })

  it('counts a run from the server\u2019s figures when it sends them, and from the trades when it does not', () => {
    expect(runCounts({ trades: [buy, sell] }, 'buy')).toEqual({ entries: 1, exits: 1, fills: 2, closed: null, open: false })
    expect(runCounts({ trades: [buy], trade_count: 1, closed_trade_count: 0 }, 'buy')).toEqual({ entries: 1, exits: 0, fills: 1, closed: 0, open: true })
    expect(runCounts({ trades: [buy, sell], trade_count: 2, closed_trade_count: 1, entry_count: 3, exit_count: 3, fill_count: 6, round_trip_count: 3 }, 'buy'))
      .toEqual({ entries: 3, exits: 3, fills: 6, closed: 3, open: false })
    expect(runCounts({ trades: [buy, sell], position_status: 'open' }, 'buy').open).toBe(true)
    expect(runCounts({ trades: [buy], position_status: 'closed' }, 'buy').open).toBe(false)
  })

  it('knows a replay in the current format from an older one', () => {
    expect(replayCurrent({ replay_version: 2 })).toBe(true)
    expect(replayCurrent({ replay_version: 3 })).toBe(true)
    expect(replayCurrent({ replay_version: 1 })).toBe(false)
    expect(replayCurrent({ replay_version: null })).toBe(false)
    expect(replayCurrent({})).toBe(false)
  })

  it('counts what had happened by a moment in the replay', () => {
    const times = [100, 200, 200, 350]
    expect(happenedBy(times, 99)).toBe(0)
    expect(happenedBy(times, 100)).toBe(1)
    expect(happenedBy(times, 200)).toBe(3)
    expect(happenedBy(times, 349)).toBe(3)
    expect(happenedBy(times, 1000)).toBe(4)
    expect(happenedBy([], 5)).toBe(0)
  })

  it('orders the moments the condition was first met, and puts a day without one at its end', () => {
    const met = metTimes({
      trigger_dates: ['2026-11-30', '2026-11-29', '2026-12-01'],
      daily_first_hits: [{ date: '2026-11-29', signal_time: day0 + 600 }, { date: '2026-11-30', signal_time: day0 + 86400 + 60 }],
    })
    expect(met).toEqual([day0 + 600, day0 + 86400 + 60, day0 + 3 * 86400 - 1])
    expect(happenedBy(met, day0 + 599)).toBe(0)
    expect(happenedBy(met, day0 + 86400)).toBe(1)
    expect(metTimes({ trigger_dates: [] })).toEqual([])
  })

  it('travels from one moment to another without overshooting either end', () => {
    expect(travelAt(100, 200, 0)).toBe(100)
    expect(travelAt(100, 200, 0.5)).toBe(150)
    expect(travelAt(100, 200, 1)).toBe(200)
    expect(travelAt(100, 200, 4)).toBe(200)
    expect(travelAt(100, 200, -1)).toBe(100)
    expect(travelAt(200, 100, 0.25)).toBeGreaterThan(travelAt(200, 100, 0.75))
    // It leaves slowly and arrives slowly: the first quarter covers less ground than the second.
    expect(travelAt(0, 1, 0.25)).toBeLessThan(0.25)
    expect(travelAt(0, 1, 0.75)).toBeGreaterThan(0.75)
  })

  it('picks the fee and fill lines out of the assumptions', () => {
    const lines = ['Signals use completed bars. Next-open fills.', '0.045% fee plus 0.05% slippage per fill.', 'Short, selected sample.']
    expect(assumptionsAbout(lines, /fee|slippage/i)).toHaveLength(1)
    expect(assumptionsAbout(lines, /next-open|completed bars/i)).toHaveLength(1)
  })

  it('reads the range from the address and falls back to 30 days', () => {
    expect(readRange('?days=7')).toBe(7)
    expect(readRange('?days=12')).toBe(30)
    expect(readRange('')).toBe(30)
  })
})

describe('the time machine', () => {
  // Three UTC days of 15-minute bars, starting at midnight.
  const START = Date.UTC(2026, 10, 29) / 1000
  const bars = Array.from({ length: 96 * 3 }, (_, i) => ({ time: START + i * 900 }))
  const tape = tapeOf(bars)
  const settle = (jog: Jog, seconds = 12) => {
    for (let t = 0; t < seconds * 60 && jog.step(1 / 60); t++) { /* turning */ }
    return jog
  }

  it('reads the tape: one notch per bar, a firmer one where a UTC day starts', () => {
    expect(dayStarts(bars)).toEqual([0, 96, 192])
    expect(tape).toEqual({ count: 288, days: [0, 96, 192], barPx: 3 })
    expect(tapeOf(bars.filter((_, i) => i % 96 === 0)).barPx).toBe(48)
    expect(dayLabel(START)).toBe('29 Nov')
  })

  it('places a moment between two bars and back, and never outside the window', () => {
    expect(timeAt(bars, 1.5)).toBe(START + 1350)
    expect(posAt(bars, START + 1350)).toBe(1.5)
    expect(timeAt(bars, -4)).toBe(START)
    expect(timeAt(bars, 999)).toBe(bars[287]!.time)
    expect(posAt(bars, START - 60)).toBe(0)
    expect(posAt(bars, START + 1e9)).toBe(287)
  })

  it('starts at the end of the window and follows the hand exactly while it is held', () => {
    const jog = new Jog(tape)
    expect(jog.pos).toBe(287)
    jog.grab()
    jog.drag(140.37)
    expect(jog.pos).toBe(140.37)
    expect(jog.step(1 / 60)).toBe(false)
    expect(jog.pos).toBe(140.37)
    jog.drag(-20)
    expect(jog.pos).toBe(0)
  })

  it('let go slowly, it drops into the nearest bar, or into a day boundary within reach', () => {
    const far = new Jog(tape)
    far.drag(140.37)
    far.release(0)
    expect(settle(far).pos).toBe(140)
    expect(far.mode).toBe('rest')

    const reach = WHEEL.dayReach / tape.barPx
    const near = new Jog(tape)
    near.drag(96 + reach - 1)
    near.release(0)
    expect(settle(near).pos).toBe(96)
    expect(near.notch(96 + reach + 2)).toEqual({ to: Math.round(96 + reach + 2), firm: false })
  })

  it('thrown, it keeps turning, slows, and comes to rest in a notch inside the window', () => {
    const jog = new Jog(tape)
    jog.drag(250)
    jog.release(-400)
    expect(jog.mode).toBe('coast')
    jog.step(0.1)
    expect(jog.pos).toBeLessThan(250)
    settle(jog)
    expect(jog.mode).toBe('rest')
    expect(Number.isInteger(jog.pos)).toBe(true)
    expect(jog.pos).toBeLessThan(200)
    expect(jog.pos).toBeGreaterThanOrEqual(0)

    const hard = new Jog(tape)
    hard.drag(40)
    hard.release(-5000)
    expect(settle(hard).pos).toBe(0)
  })

  it('travels to a bar and arrives exactly, and runs at a steady rate until the end stops it', () => {
    const jog = new Jog(tape)
    jog.travel(12.4)
    expect(jog.moving).toBe(true)
    expect(settle(jog).pos).toBe(12)
    jog.travel(12)
    expect(jog.moving).toBe(false)

    jog.run(48)
    jog.step(0.1)
    jog.step(0.1)
    expect(jog.pos).toBeCloseTo(21.6, 1)
    jog.stop()
    settle(jog)
    expect(Number.isInteger(jog.pos)).toBe(true)
    jog.run(4000)
    expect(settle(jog).pos).toBe(287)
    expect(jog.mode).toBe('rest')
  })

  it('steps by UTC days from anywhere', () => {
    const jog = new Jog(tape)
    expect(jog.dayFrom(287, -1)).toBe(192)
    expect(jog.dayFrom(192, -1)).toBe(96)
    expect(jog.dayFrom(100, 1)).toBe(192)
    expect(jog.dayFrom(200, 1)).toBe(287)
    expect(jog.dayFrom(0, -1)).toBe(0)
  })

  it('lays a figure out in the counter: right-aligned, a column for each digit', () => {
    expect(counterCells('-$0.44', 8).map((c) => c.char)).toEqual(['', '', '-', '$', '0', '.', '4', '4'])
    expect(counterCells('$1,575', 6).map((c) => c.digit)).toEqual([null, 1, null, 5, 7, 5])
    expect(counterCells('123456', 4).map((c) => c.char).join('')).toBe('3456')
  })

  it('gives the rule line a corner at both ends of every level stretch', () => {
    expect(ruleCorners([{ from: 0, to: 10, level: 97 }, { from: 10, to: 20, level: 94 }])).toEqual([
      { time: 0, level: 97 }, { time: 10, level: 97 }, { time: 10, level: 94 }, { time: 20, level: 94 },
    ])
  })

  it('tells every reader where the playhead is, once per change', () => {
    const head = new Playhead()
    const seen: [number, boolean][] = []
    const stop = head.watch((pos, moving) => seen.push([pos, moving]))
    head.set(4, true)
    head.set(4, true)
    head.set(4, false)
    stop()
    head.set(9, false)
    expect(seen).toEqual([[4, true], [4, false]])
    expect(head.pos).toBe(9)
  })
})
