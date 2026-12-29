import { describe, expect, it } from 'vitest'
import { dayDrops, dropHits, runningDrop, utcDays, type Point } from './rule'

const day = (n: number) => Date.UTC(2026, 11, 1 + n) / 1000
const series = (days: number[][]): Point[] =>
  days.flatMap((prices, d) => prices.map((price, i) => ({ time: day(d) + i * 900, price })))

describe('daily drop from the UTC open', () => {
  const points = series([
    [100, 99, 98, 96.9, 99],   // falls 3.1% from 100
    [100, 99.5, 98.2, 99],     // previous close 99, low 98.2 is 0.81% down
    [100, 94, 93, 97],         // previous close 99, low 93 is 6.06% down
  ])
  const days = utcDays(points)

  it('splits on UTC midnight and takes the prior price as the open', () => {
    expect(days.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03'])
    expect(days.map((d) => d.open)).toEqual([100, 99, 99])
  })

  it('counts the first touch of each day only', () => {
    const hits = dropHits(points, days, 3)
    expect(hits.map((h) => h.date)).toEqual(['2026-12-01', '2026-12-03'])
    expect(hits[1]!.price).toBe(94)
  })

  it('never finds more days at 5% than at 3%', () => {
    for (let x = 0.5; x < 8; x += 0.5) {
      expect(dropHits(points, days, x + 2).length).toBeLessThanOrEqual(dropHits(points, days, x).length)
    }
    expect(dropHits(points, days, 5).length).toBe(1)
  })

  it('uses supplied opens when the server sends them', () => {
    const exact = utcDays(points, { '2026-12-02': 101.3 })
    expect(exact[1]!.open).toBe(101.3)
    expect(dayDrops(exact)[1]!).toBeCloseTo((1 - 98.2 / 101.3) * 100, 6)
  })
})

describe('running drop on a short window', () => {
  it('buys on each fall from the last high and resets after a buy', () => {
    const points = series([[100, 102, 100.9, 101, 99.8, 103, 101.9]])
    const run = runningDrop(points, 1, 100)
    expect(run.hits.map((h) => h.index)).toEqual([2, 4, 6])
    expect(run.spent).toBe(300)
    expect(run.holdPct).toBeCloseTo(1.9, 6)
  })

  it('reports nothing bought when the drop never happens', () => {
    const run = runningDrop(series([[100, 101, 100.5]]), 3, 100)
    expect(run.hits).toEqual([])
    expect(run.returnPct).toBe(0)
  })
})
