import { describe, expect, it } from 'vitest'
import type { Condition, Plan, Strategy } from '@/api/types'
import {
  addCondition, assumptionsAbout, countGaps, coveredDays, dayEndIndex, dayStartIndex, estimateHitDays, exactHitDates, indexAt, meetsDrop,
  modeAdjustments, modePatch, planDiff, readRange, reasonText, redoTarget, replaceAt, restorePatch, ruleLine, summarise, testnetBar, tidy, tradeTitle,
  undoTarget, type Trade,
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

  it('restates the order when moving to the testnet, and keeps it inside the limits', () => {
    const entry = { op: 'drop', value: 3 } as Condition
    const far = plan({ mode: 'Simulation', amount: '500', exit_minutes: 60 })
    expect(modePatch(far, 'Testnet')).toEqual({ mode: 'Testnet', symbol: 'ETH', side: 'buy', amount: '100', entry, exit_minutes: 5 })
    expect(modePatch(plan({ mode: 'Watch', amount: '50' }), 'Testnet')).toEqual({ mode: 'Testnet', symbol: 'ETH', side: 'buy', amount: '50', entry })
    expect(modePatch(plan({ mode: 'Simulation', amount: '10' }), 'Testnet').amount).toBe('15')
    // Leaving the testnet needs nothing but the venue.
    expect(modePatch(plan(), 'Watch')).toEqual({ mode: 'Watch' })
    expect(modePatch(plan(), 'Simulation')).toEqual({ mode: 'Simulation' })
  })

  it('says what a move to the testnet changed besides the venue', () => {
    const far = plan({ mode: 'Simulation', amount: '500', exit_minutes: 60 })
    expect(modeAdjustments(far, modePatch(far, 'Testnet'))).toBe(
      'To fit the testnet, the amount was changed from $500 to $100, the most one testnet order allows, and the holding time was changed from 1 hour to 5 minutes, the longest the testnet allows. You can change either back by leaving the testnet.',
    )
    const small = plan({ mode: 'Simulation', amount: '10' })
    expect(modeAdjustments(small, modePatch(small, 'Testnet'))).toContain('from $10 to $15, the least one testnet order allows')
    const fits = plan({ mode: 'Simulation', amount: '50' })
    expect(modeAdjustments(fits, modePatch(fits, 'Testnet'))).toBeNull()
    expect(modeAdjustments(plan(), modePatch(plan(), 'Watch'))).toBeNull()
  })

  it('restates the order when an older testnet version is brought back from another venue', () => {
    const older = plan({ amount: '60' })
    expect(restorePatch(older, plan({ mode: 'Simulation', amount: '500' }))).toEqual({ symbol: 'ETH', side: 'buy', amount: '60', entry: older.entry })
    expect(restorePatch(older, plan())).toBeUndefined()
    expect(restorePatch(plan({ mode: 'Simulation' }), plan())).toBeUndefined()
  })

  it('says why a plan cannot go to the testnet', () => {
    expect(testnetBar(plan())).toBeNull()
    expect(testnetBar(plan({ symbol: 'BTC', mode: 'Simulation' }))).toContain('only trades ETH')
    expect(testnetBar(plan({ installments: 4, mode: 'Simulation' }))).toContain('single order')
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
    expect(reasonText(sell, plan())).toContain('5 minutes')
    expect(reasonText({ ...sell, reason: 'Something new' }, plan())).toBe('Something new')
  })

  it('separates entries from exits and notices an open position', () => {
    expect(summarise([buy, sell], 'buy')).toMatchObject({ open: false })
    expect(summarise([buy], 'buy').open).toBe(true)
    expect(summarise([], 'buy')).toEqual({ entries: [], exits: [], open: false })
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
