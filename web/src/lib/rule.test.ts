import { describe, expect, it } from 'vitest'
import { dropHits, utcDays, type Point } from './rule'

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
    expect(exact[1]!.low).toBe(98.2)
  })
})
