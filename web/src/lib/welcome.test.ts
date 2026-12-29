import { describe, expect, it } from 'vitest'
import {
  chartFloor, countDays, dayStart, estimatedRings, happened, isDated, outcome, penEase, pricePoints, reached, readRule,
  readRun, resultWords, ruleSearch, ruleSegments, runDetail, settledRings, splitDays, type Bar, type DayRange,
} from './welcome'

const DAY = 86400
const D1 = dayStart('2026-12-01')
const D2 = dayStart('2026-12-02')

/** Four 15-minute bars per day are enough to tell first, lowest and last apart. */
const bars = (start: number, closes: number[]): Bar[] =>
  closes.map((price, i) => ({ time: start + i * 900, as_of: start + i * 900 + 899, price }))

describe('reached', () => {
  it('counts a day whose low sits exactly on the line', () => {
    expect(reached(100, 97, 3)).toBe(true)
    expect(reached(100, 97.01, 3)).toBe(false)
    expect(reached(100, 96.99, 3)).toBe(true)
  })

  it('is exact where floating point is not', () => {
    // 1000 × (1 − 6.6/100) is 933.9999999999999 in floating point, which would wrongly exclude a low of 934.
    expect(934 <= 1000 * (1 - 6.6 / 100)).toBe(false)
    expect(reached(1000, 934, 6.6)).toBe(true)
    expect(reached(1000.3, 993.2979, 0.7)).toBe(true)
    expect(reached(1000.3, 993.298, 0.7)).toBe(false)
    expect(reached(1000.5, 986.493, 1.4)).toBe(true)
  })

  it('never counts a day without a usable open', () => {
    expect(reached(0, 0, 3)).toBe(false)
    expect(reached(Number.NaN, 90, 3)).toBe(false)
    expect(reached(100, Number.NaN, 3)).toBe(false)
  })
})

describe('countDays', () => {
  const ranges: DayRange[] = [
    { date: '2026-12-01', open: 1652.7, low: 1578.6 }, // fell 4.48%
    { date: '2026-12-02', open: 1656.8, low: 1612.7 }, // fell 2.66%
    { date: '2026-12-03', open: 1661.3, low: 1645.3 }, // fell 0.96%
    { date: '2026-12-04', open: 1000, low: 970 }, // fell exactly 3%
  ]

  it('judges each day on its own open and low', () => {
    expect(countDays(ranges, 0.5)).toBe(4)
    expect(countDays(ranges, 2.9)).toBe(2)
    expect(countDays(ranges, 4.5)).toBe(0)
  })

  it('includes the day that fell exactly as far as asked, and drops it one step later', () => {
    expect(countDays(ranges, 3)).toBe(2)
    expect(countDays(ranges, 3.1)).toBe(1)
  })

  it('is zero for an empty window', () => {
    expect(countDays([], 3)).toBe(0)
  })
})

describe('the address bar', () => {
  it('reads a full rule', () => {
    expect(readRule('?drop=2.5&symbol=BTC&span=7d&hold=1h')).toEqual({ drop: 2.5, symbol: 'BTC', span: '7d', hold: '1h' })
  })

  it('falls back to the default for anything missing or unreadable', () => {
    expect(readRule('')).toEqual({ drop: 3, symbol: 'ETH', span: '30d', hold: '1d' })
    expect(readRule('?drop=abc&symbol=DOGE&span=1y&hold=forever')).toEqual({ drop: 3, symbol: 'ETH', span: '30d', hold: '1d' })
    expect(readRule('?drop=-2').drop).toBe(3)
  })

  it('keeps the drop inside what the control can show, in tenths', () => {
    expect(readRule('?drop=0.01').drop).toBe(0.5)
    expect(readRule('?drop=99').drop).toBe(20)
    expect(readRule('?drop=2.449').drop).toBe(2.4)
  })

  it('writes what it reads', () => {
    const rule = { drop: 4, symbol: 'BTC', span: '24h', hold: '5m' } as const
    expect(ruleSearch(rule)).toBe('drop=4.0&symbol=BTC&span=24h&hold=5m')
    expect(readRule(`?${ruleSearch(rule)}`)).toEqual(rule)
  })
})

describe('the picture', () => {
  const ranges: DayRange[] = [
    { date: '2026-12-01', open: 100, low: 95 },
    { date: '2026-12-02', open: 98, low: 97.5 },
  ]
  const curve = [...bars(D1, [99, 97.5, 96, 98]), ...bars(D2, [98.2, 97.9, 97.6, 98])]

  it('draws each close at the end of its bar, starting from the first open', () => {
    const points = pricePoints(curve, ranges, D1)
    expect(points[0]).toEqual({ time: D1, price: 100 })
    expect(points[1]).toEqual({ time: D1 + 899, price: 99 })
    expect(points).toHaveLength(curve.length + 1)
    expect(pricePoints([], ranges, D1)).toEqual([])
  })

  it('puts one pencil level under each day, cut off at the end of the window', () => {
    const until = D2 + 4 * 900 - 1
    expect(ruleSegments(ranges, 2, until)).toEqual([
      { from: D1, to: D1 + DAY, level: 98 },
      { from: D2, to: until, level: 98 * 0.98 },
    ])
  })

  it('leaves out a level the chart cannot reach', () => {
    const points = pricePoints(curve, ranges, D1)
    const floor = chartFloor(points)
    expect(floor).toBeCloseTo(96 - (100 - 96) * 0.7)
    expect(ruleSegments(ranges, 2, D2 + DAY, floor)).toHaveLength(2)
    expect(ruleSegments(ranges, 10, D2 + DAY, floor)).toHaveLength(0)
  })

  it('places settled rings where the server found them, on the line', () => {
    const rings = settledRings([{ date: '2026-12-01', signal_time: D1 + 1799, reference: '100' }], 3)
    expect(rings).toEqual([{ date: '2026-12-01', time: D1 + 1799, price: 97, open: 100 }])
  })

  it('estimates a ring at the first close at or under the line', () => {
    const days = splitDays(curve, ranges)
    expect(days.map((d) => d.bars.length)).toEqual([4, 4])
    const rings = estimatedRings(days, 2.5)
    expect(rings).toHaveLength(1)
    expect(rings[0]).toMatchObject({ date: '2026-12-01', time: D1 + 900 + 899, price: 97.5 })
  })

  it('uses the lowest close when the dip never lasted to a close', () => {
    // The low of 95 reaches a 4.5% drop, but no close does: the lowest close is the third bar.
    const rings = estimatedRings(splitDays(curve, ranges), 4.5)
    expect(rings).toHaveLength(1)
    expect(rings[0]!.time).toBe(D1 + 2 * 900 + 899)
  })

  it('estimates exactly as many rings as days counted', () => {
    const days = splitDays(curve, ranges)
    for (const drop of [0.5, 1, 2, 3, 5, 6]) expect(estimatedRings(days, drop)).toHaveLength(countDays(ranges, drop))
  })

  it('keeps an estimate on the right side of a ring the server already placed', () => {
    const days = splitDays(curve, ranges)
    const known = { drop: 3, hits: [{ date: '2026-12-01', signal_time: D1 + 900 + 899, reference: '100' }] }
    // A deeper drop cannot be reached sooner than a shallower one, and a shallower one cannot come later.
    expect(estimatedRings(days, 4.5, known)[0]!.time).toBe(D1 + 2 * 900 + 899)
    expect(estimatedRings(days, 3.5, known)[0]!.time).toBe(D1 + 2 * 900 + 899)
    expect(estimatedRings(days, 2.5, known)[0]!.time).toBe(D1 + 900 + 899)
    const late = { drop: 3, hits: [{ date: '2026-12-01', signal_time: D1 + 899, reference: '100' }] }
    expect(estimatedRings(days, 2.5, late)[0]!.time).toBe(D1 + 899)
  })

  it('moves the pen from start to end without leaving the range', () => {
    expect(penEase(0)).toBe(0)
    expect(penEase(1)).toBe(1)
    expect(penEase(0.5)).toBeCloseTo(0.5)
    expect(penEase(-1)).toBe(0)
    expect(penEase(2)).toBe(1)
    for (let k = 0; k < 1; k += 0.05) expect(penEase(k + 0.05)).toBeGreaterThan(penEase(k) - 1e-12)
  })

  it('calls a window dated once it ends before the last complete day', () => {
    const end = dayStart('2026-12-29')
    expect(isDated(end, end + 16 * 3600)).toBe(false)
    expect(isDated(end, end + DAY + 3600)).toBe(false)
    expect(isDated(end, end + DAY + 4 * 3600)).toBe(true)
  })
})

describe('the one run', () => {
  const buy = { time: D1 + 900, side: 'buy', price: '1617.50835' }
  const sell = { time: D1 + 900 + DAY, side: 'sell', price: '1653.07305' }

  it('reads a finished run', () => {
    expect(readRun({ trades: [buy, sell], trigger_days: 11, exit_minutes: 1440 })).toEqual({ kind: 'closed', buy, sell, heldMinutes: 1440, note: '' })
  })

  it('says so when the replay held longer than asked', () => {
    const quick = { ...sell, time: buy.time + 900 }
    const run = readRun({ trades: [buy, quick], trigger_days: 11, exit_minutes: 5 })
    expect(run).toMatchObject({ kind: 'closed', heldMinutes: 15, note: 'The replay moves in 15-minute bars, so it held for 15 minutes.' })
  })

  it('prefers the server\u2019s own words and figures about a rounded hold', () => {
    const quick = { ...sell, time: buy.time + 900 }
    const run = readRun({
      trades: [{ ...buy, role: 'entry' }, { ...quick, role: 'exit' }], trigger_days: 3, exit_minutes: 5, position_status: 'closed',
      actual_hold_minutes: 15, holding_rounded_up: true, holding_note: 'The next 15-minute bar opened after 15 minutes',
    })
    expect(run).toMatchObject({ kind: 'closed', heldMinutes: 15, note: 'The next 15-minute bar opened after 15 minutes.' })
  })

  it('adds nothing when the hold was the one asked for', () => {
    const run = readRun({
      trades: [buy, sell], trigger_days: 3, exit_minutes: 1440, position_status: 'closed',
      actual_hold_minutes: 1440, holding_rounded_up: false, holding_note: 'The exit filled at the requested 1440-minute limit.',
    })
    expect(run).toMatchObject({ kind: 'closed', heldMinutes: 1440, note: '' })
  })

  it('reads a run that was still holding when the window ended', () => {
    expect(readRun({ trades: [buy], trigger_days: 1, exit_minutes: 1440 })).toEqual({ kind: 'open', buy, note: '' })
    const told = readRun({ trades: [buy], trigger_days: 1, exit_minutes: 1440, position_status: 'open', holding_note: 'Open at the last sampled close after 1005 minutes.' })
    expect(told).toEqual({ kind: 'open', buy, note: 'Open at the last sampled close after 1005 minutes.' })
  })

  it('trusts the server\u2019s status over the fills it lists', () => {
    expect(readRun({ trades: [buy, sell], trigger_days: 2, exit_minutes: 1440, position_status: 'open' }).kind).toBe('open')
    expect(readRun({ trades: [buy], trigger_days: 2, exit_minutes: 1440, position_status: 'no_entry' })).toEqual({ kind: 'none', met: true })
  })

  it('tells a quiet window from a trigger that came too late to fill', () => {
    expect(readRun({ trades: [], trigger_days: 0, exit_minutes: 1440 })).toEqual({ kind: 'none', met: false })
    expect(readRun({ trades: [], trigger_days: 1, exit_minutes: 1440 })).toEqual({ kind: 'none', met: true })
  })
})

describe('words', () => {
  it('counts days in words', () => {
    expect(happened(11, 30)).toEqual({ before: 'that happened on ', figure: '11 days', after: '' })
    expect(happened(1, 7).figure).toBe('1 day')
    expect(happened(1, 1)).toEqual({ before: 'that happened ', figure: 'once', after: '' })
    expect(happened(0, 30)).toEqual({ before: 'that ', figure: 'never', after: ' happened' })
  })

  it('names the result by its sign', () => {
    expect(outcome(2.11, false)).toEqual({ verb: 'have made', figure: '$2.11' })
    expect(outcome(-1.01, false)).toEqual({ verb: 'have lost', figure: '$1.01' })
    expect(outcome(0.004, false)).toEqual({ verb: 'have broken even', figure: '' })
    expect(outcome(2.42, true)).toEqual({ verb: 'be up', figure: '$2.42' })
    expect(outcome(-0.3, true)).toEqual({ verb: 'be down', figure: '$0.30' })
  })

  it('keeps the words of where a running figure is heading', () => {
    expect(outcome(0.001, false, 2.11)).toEqual({ verb: 'have made', figure: '$0.00' })
    expect(outcome(0, false, -1.01)).toEqual({ verb: 'have lost', figure: '$0.00' })
    expect(outcome(0.6, false, -1.01)).toEqual({ verb: 'have made', figure: '$0.60' })
  })

  const buy = { time: dayStart('2026-11-29') + 36900, side: 'buy', price: '1617.50835' }
  const sell = { time: dayStart('2026-11-30') + 36900, side: 'sell', price: '1653.07305' }

  it('says what the planned amount would have done', () => {
    const closed = readRun({ trades: [buy, sell], trigger_days: 11, exit_minutes: 1440 })
    expect(resultWords(closed, 2.11, '100')).toEqual({ before: 'The first time, $100 would have made ', figure: '$2.11', after: '.' })
    const open = readRun({ trades: [buy], trigger_days: 1, exit_minutes: 1440 })
    expect(resultWords(open, -0.5, '100.00')).toEqual({ before: 'The first time, $100 would be down ', figure: '$0.50', after: ', not yet sold.' })
    expect(resultWords({ kind: 'none', met: false }, 0, '100')).toBeNull()
  })

  it('writes the fine print from the server\u2019s figures and names what a percentage is of', () => {
    const run = readRun({ trades: [buy, sell], trigger_days: 11, exit_minutes: 1440 })
    expect(runDetail({ run, amount: '100', costs: '0.19', allocationPct: 2.10694359 })).toBe(
      'One run with test money: bought 2026-11-29 10:15 UTC at $1,617.51, sold 2026-11-30 10:15 UTC at $1,653.07, then stopped. That is +2.11% of the $100, with $0.19 in fees and slippage already taken off.',
    )
    expect(runDetail({ run, amount: '100', costs: '0.19', allocationPct: null })).toContain('then stopped. With $0.19 in fees')
  })

  it('explains a run that is still holding, in the server\u2019s words when it sends them', () => {
    const open = readRun({ trades: [buy], trigger_days: 1, exit_minutes: 1440 })
    expect(runDetail({ run: open, amount: '100', costs: '0.09', allocationPct: -1.014 })).toBe(
      'One run with test money: bought 2026-11-29 10:15 UTC at $1,617.51. It was still holding when the window ended, so it is valued at the last price. That is \u22121.01% of the $100, with $0.09 in fees and slippage already taken off.',
    )
    const told = readRun({ trades: [buy], trigger_days: 1, exit_minutes: 1440, holding_note: 'Open at the last sampled close after 1005 minutes. No exit filled.' })
    expect(runDetail({ run: told, amount: '100.00', costs: '0.09', allocationPct: 2.42 })).toBe(
      'One run with test money: bought 2026-11-29 10:15 UTC at $1,617.51. Open at the last sampled close after 1005 minutes. No exit filled. That is +2.42% of the $100, with $0.09 in fees and slippage already taken off.',
    )
  })

  it('explains a run that never bought', () => {
    expect(runDetail({ run: { kind: 'none', met: false }, amount: '100', costs: '0.00', allocationPct: 0 })).toContain('would have bought nothing')
    expect(runDetail({ run: { kind: 'none', met: true }, amount: '100', costs: '0.00', allocationPct: 0 })).toContain('before a run with test money could buy')
  })

  it('adds the note about a rounded hold', () => {
    const quick = { ...sell, time: buy.time + 900 }
    const run = readRun({ trades: [buy, quick], trigger_days: 11, exit_minutes: 5 })
    expect(runDetail({ run, amount: '100', costs: '0.19', allocationPct: -0.44 })).toMatch(/taken off\. The replay moves in 15-minute bars, so it held for 15 minutes\.$/)
  })
})
