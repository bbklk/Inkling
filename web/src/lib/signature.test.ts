import { describe, expect, it } from 'vitest'
import { miniature, signature, type SignatureSpec } from './signature'

const prices = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 9) * 6 + i * 0.04)
const base: SignatureSpec = { id: 's1', side: 'buy', entry: 'drop', holdMinutes: 1440, prices, acted: [0.3, 0.7], outcome: 0.012 }
const box = (pts: readonly (readonly [number, number])[]) => ({
  minX: Math.min(...pts.map((p) => p[0])),
  maxX: Math.max(...pts.map((p) => p[0])),
  minY: Math.min(...pts.map((p) => p[1])),
  maxY: Math.max(...pts.map((p) => p[1])),
})

describe('a strategy signature', () => {
  it('is the same every time for the same rule and history', () => {
    expect(signature(base)).toEqual(signature({ ...base }))
  })

  it('stays inside its box', () => {
    for (const entry of ['now', 'drop', 'above_sma', 'volume', 'rsi_above']) {
      for (const holdMinutes of [5, 60, 1440, 43200]) {
        const b = box(signature({ ...base, entry, holdMinutes }, { width: 300, height: 100 }))
        expect(b.minX).toBeGreaterThanOrEqual(0)
        expect(b.maxX).toBeLessThanOrEqual(300)
        expect(b.minY).toBeGreaterThanOrEqual(0)
        expect(b.maxY).toBeLessThanOrEqual(100)
      }
    }
  })

  it('opens differently for each kind of entry', () => {
    const head = (entry: string) => JSON.stringify(signature({ ...base, entry }).slice(0, 5))
    const heads = ['now', 'drop', 'above_sma', 'volume'].map(head)
    expect(new Set(heads).size).toBe(4)
  })

  it('ties one loop for each time the rule acted', () => {
    const none = signature({ ...base, acted: [] })
    const one = signature({ ...base, acted: [0.5] })
    const two = signature({ ...base, acted: [0.2, 0.8] })
    expect(one.length - none.length).toBe(16)
    expect(two.length - none.length).toBe(32)
  })

  it('underlines its name only when the hold is long', () => {
    const short = signature({ ...base, holdMinutes: 5 })
    const long = signature({ ...base, holdMinutes: 43200 })
    expect(long.length).toBe(short.length + 4)
    const end = long[long.length - 1]!
    expect(end[0]).toBeLessThan(box(long).maxX - 100) // the pen has come back under the name
  })

  it('ends upward for a gain, downward for a loss and level when it never acted', () => {
    const lastRise = (outcome: number | null) => {
      const s = signature({ ...base, holdMinutes: 5, outcome })
      return s[s.length - 3]![1] - s[s.length - 1]![1]
    }
    expect(lastRise(0.02)).toBeGreaterThan(5)
    expect(lastRise(-0.02)).toBeLessThan(-5)
    const never = signature({ ...base, holdMinutes: 5, outcome: null })
    expect(Math.abs(never[never.length - 2]![1] - never[never.length - 1]![1])).toBeLessThan(6)
  })

  it('mirrors its strokes for a rule that sells', () => {
    expect(signature({ ...base, side: 'sell' })).not.toEqual(signature(base))
  })

  it('reduces a series to heights between its lowest and highest', () => {
    const m = miniature([1, 2, 3, 4, 5, 6, 7, 8], 4)
    expect(m).toEqual([0, 1 / 3, 2 / 3, 1])
    expect(miniature([], 3)).toEqual([0.5, 0.5, 0.5])
    expect(miniature([5, 5, 5, 5], 2)).toEqual([0.5, 0.5])
  })
})
