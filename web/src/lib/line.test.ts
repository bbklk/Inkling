import { describe, expect, it } from 'vitest'
import { LivingLine, Spring, cut, exactPath, resample, resampleX, segment, smoothPath, strand, withLoops, type Pt } from './line'

const flat = (n = 72) => segment([0, 100], [710, 100], n)
const run = (line: LivingLine, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) line.step(1 / 60)
}

describe('shapes', () => {
  it('resamples to evenly spaced points and keeps both ends', () => {
    const r = resample([[0, 0], [10, 0], [10, 30]], 5)
    expect(r).toHaveLength(5)
    expect(r[0]).toEqual([0, 0])
    expect(r[4]!).toEqual([10, 30])
    expect(r[1]).toEqual([10, 0])
  })

  it('resamples a series by x so it stays a function of time', () => {
    const r = resampleX([[0, 0], [10, 10], [100, 10]], 11)
    expect(r.map((p) => p[0])).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100])
    expect(r[1]![1]).toBeCloseTo(10)
    expect(r[5]![1]).toBeCloseTo(10)
  })

  it('draws ink as straight segments through exactly the points given', () => {
    expect(exactPath([[1, 2], [3.456, 4], [5, 6]])).toBe('M1.00 2.00L3.46 4.00L5.00 6.00')
    expect(smoothPath([[0, 0], [10, 10], [20, 0]])).toMatch(/^M0\.00 0\.00C/)
  })

  it('makes a strand that leaves and arrives level', () => {
    const s = strand([0, 0], [100, 50], 21)
    expect(s[0]).toEqual([0, 0])
    expect(s[20]![0]).toBeCloseTo(100)
    expect(s[20]![1]).toBeCloseTo(50)
    expect(Math.abs(s[1]![1] - s[0]![1])).toBeLessThan(1)
    expect(Math.abs(s[20]![1] - s[19]![1])).toBeLessThan(1)
  })

  it('ties loops only where asked and leaves the rest of the line alone', () => {
    const base = flat(40)
    const looped = withLoops(base, { at: 0.5, spread: 0.2, radius: 12 })
    expect(Math.min(...looped.map((p) => p[1]))).toBeLessThan(100 - 12)
    const outside = looped.filter((p) => p[0] < 200 || p[0] > 520)
    expect(outside.every((p) => Math.abs(p[1] - 100) < 1e-6)).toBe(true)
  })

  it('cuts a line at a fraction of its points', () => {
    const c = cut([[0, 0], [10, 0], [20, 0]], 0.75)
    expect(c[c.length - 1]![0]).toBeCloseTo(15)
    expect(cut([[0, 0], [10, 0]], 1)).toHaveLength(2)
  })
})

describe('pencil', () => {
  it('rings when plucked and comes to rest on its shape', () => {
    const line = new LivingLine({ breath: 0 }).setTarget(flat())
    expect(line.resting).toBe(true)
    expect(line.pluck(355, 100, 0, 12)).toBe(true)
    expect(line.distance()).toBeGreaterThan(4)
    expect(line.resting).toBe(false)
    run(line, 0.25)
    const mid = line.points()[36]![1]
    expect(mid).toBeLessThan(100) // it has swung back through its place and beyond: it rings
    run(line, 4)
    expect(line.resting).toBe(true)
    expect(line.distance()).toBeLessThan(0.35)
  })

  it('keeps its ends where they are pinned', () => {
    const line = new LivingLine({ breath: 0 }).setTarget(flat())
    line.pluck(5, 100, 0, 40, 200)
    run(line, 0.1)
    expect(line.points()[0]).toEqual([0, 100])
    expect(line.points()[71]![0]).toBeCloseTo(710)
  })

  it('travels into a new shape from its start when given time to', () => {
    const line = new LivingLine({ n: 40, breath: 0 }).setTarget(segment([0, 0], [390, 0], 40))
    line.setTarget(strand([0, 0], [390, 200], 40), { over: 0.6 })
    expect(line.changing).toBe(true)
    run(line, 0.25)
    const p = line.points()
    expect(Math.abs(p[39]![1])).toBeLessThan(5) // the far end has not heard yet
    expect(p[8]![1]).toBeGreaterThan(0.5) // the near end is already on its way
    run(line, 5)
    expect(line.changing).toBe(false)
    expect(line.points()[39]![1]).toBeCloseTo(200, 0)
  })

  it('breathes only when asked to', () => {
    const still = new LivingLine({ breath: 0 }).setTarget(flat())
    run(still, 1)
    expect(still.points().every((p) => p[1] === 100)).toBe(true)
    const alive = new LivingLine({ breath: 3 }).setTarget(flat())
    run(alive, 1)
    expect(alive.points().some((p) => Math.abs(p[1] - 100) > 0.2)).toBe(true)
  })
})

describe('for a reader who asked for less motion', () => {
  it('arrives at once and neither breathes, rings nor loops', () => {
    const line = new LivingLine({ n: 40, still: true, breath: 3 }).setTarget(segment([0, 0], [390, 0], 40))
    line.gesture = (pts) => withLoops(pts)
    line.grow = 0.2
    line.setTarget(strand([0, 0], [390, 200], 40), { over: 0.6 })
    expect(line.changing).toBe(false)
    expect(line.points()).toHaveLength(40)
    expect(line.points()[39]![1]).toBeCloseTo(200)
    expect(line.pluck(200, 100, 0, 30, 400)).toBe(false)
    line.pulse(0.5, 300)
    run(line, 1)
    expect(line.resting).toBe(true)
    expect(line.points()[20]![1]).toBeCloseTo(strand([0, 0], [390, 200], 40)[20]![1], 3)
  })
})

describe('ink', () => {
  const series: Pt[] = [[0, 50], [100, 20.5], [200, 80.25], [300, 40]]

  it('sits on exactly the points it was given, however many', () => {
    const line = new LivingLine({ n: 24 }).setTarget(series)
    line.toInk(series)
    expect(line.ink).toBe(true)
    expect(line.points()).toEqual(series)
    expect(line.path()).toBe('M0.00 50.00L100.00 20.50L200.00 80.25L300.00 40.00')
  })

  it('does not move when touched, pulsed or stepped', () => {
    const line = new LivingLine({ n: 24 }).setTarget(series)
    line.toInk(series)
    expect(line.pluck(100, 20, 0, 50, 300)).toBe(false)
    line.pulse(0.5, 500)
    run(line, 1)
    expect(line.points()).toEqual(series)
    expect(line.resting).toBe(true)
  })

  it('becomes pencil again when given a new shape', () => {
    const line = new LivingLine({ n: 24, breath: 0 }).setTarget(series)
    line.toInk(series)
    line.setTarget(flat(24))
    expect(line.ink).toBe(false)
    expect(line.pluck(300, 100, 0, 10)).toBe(true)
  })
})

describe('a number on a spring', () => {
  it('arrives at its target and rests', () => {
    const s = new Spring(0)
    s.target = 10
    for (let i = 0; i < 240; i++) s.step(1 / 60)
    expect(s.value).toBeCloseTo(10, 1)
    expect(s.resting).toBe(true)
  })
})
