import { describe, expect, it, vi } from 'vitest'
import { dotPath, dots, initialOf, PORTRAIT_KEYS, portraitKeyOf, toneOf } from './portraits'

/** Mean absolute difference in darkness between two portraits, sampled on a 40 by 40 grid. */
function distance(a: string | null, b: string | null, reader?: string): number {
  const ta = toneOf(a, { reader })
  const tb = toneOf(b, { reader })
  let sum = 0
  const n = 40
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) / n
      const y = (j + 0.5) / n
      sum += Math.abs(ta(x, y) - tb(x, y))
    }
  }
  return sum / (n * n)
}

// Seven portraits at several grid sizes is real computation: allow for a busy machine.
vi.setConfig({ testTimeout: 30_000 })

describe('portraitKeyOf', () => {
  it('reads the full name the profile stores, in any case, and the older short key', () => {
    expect(portraitKeyOf('Jim Simons')).toBe('simons')
    expect(portraitKeyOf('  warren   BUFFETT ')).toBe('buffett')
    expect(portraitKeyOf('simons')).toBe('simons')
  })

  it('gives null for Custom, an unlisted name and nothing', () => {
    expect(portraitKeyOf('Custom')).toBeNull()
    expect(portraitKeyOf('Sam Rivera')).toBeNull()
    expect(portraitKeyOf('')).toBeNull()
    expect(portraitKeyOf(null)).toBeNull()
    expect(portraitKeyOf(undefined)).toBeNull()
  })
})

describe('dots', () => {
  it('is deterministic', () => {
    for (const key of PORTRAIT_KEYS) expect(dots(key, 22)).toEqual(dots(key, 22))
    expect(dots('Custom', 22, { reader: 'alex_1' })).toEqual(dots('Custom', 22, { reader: 'alex_1' }))
    expect(dots(null, 22)).toEqual(dots(null, 22))
  })

  it('gives every portrait a non-empty, bounded set of dots inside the unit square', () => {
    for (const who of [...PORTRAIT_KEYS, 'Custom', null]) {
      for (const n of [20, 22, 28, 48, 56]) {
        const list = dots(who, n, { reader: 'alex_1' })
        expect(list.length).toBeGreaterThan(n)
        expect(list.length).toBeLessThanOrEqual(n * n)
        for (const d of list) {
          expect(d.r).toBeGreaterThan(0)
          // The darkest dots only just reach past their own cell.
          expect(d.r).toBeLessThanOrEqual(0.53 / n)
          expect(d.x - d.r).toBeGreaterThanOrEqual(-0.002)
          expect(d.y - d.r).toBeGreaterThanOrEqual(-0.002)
          expect(d.x + d.r).toBeLessThanOrEqual(1.002)
          expect(d.y + d.r).toBeLessThanOrEqual(1.002)
        }
      }
    }
  })

  it('keeps the corners of the square clear, so a face is always round', () => {
    for (const key of PORTRAIT_KEYS) {
      for (const d of dots(key, 48)) expect(Math.hypot(d.x - 0.5, d.y - 0.5)).toBeLessThan(0.51)
    }
  })

  it('draws more dots on a finer grid', () => {
    for (const key of PORTRAIT_KEYS) {
      const coarse = dots(key, 22).length
      const fine = dots(key, 44).length
      expect(fine).toBeGreaterThan(coarse * 3)
      expect(fine).toBeLessThan(coarse * 5)
    }
  })

  it('works a portrait out once and hands the same list back', () => {
    expect(dots('Jim Simons', 26)).toBe(dots('simons', 26))
    expect(dots('Custom', 26, { reader: 'alex' })).toBe(dots('Custom', 26, { reader: 'amy' }))
    expect(dots('Custom', 26, { reader: 'alex' })).not.toBe(dots('Custom', 26, { reader: 'sam' }))
    expect(dots('simons', 26)).not.toBe(dots('simons', 27))
    expect(dots(null, 26)).toBe(dots('', 26))
  })

  it('treats the full name and the short key as the same person', () => {
    expect(dots('Jim Simons', 22)).toEqual(dots('simons', 22))
    expect(dots('Cathie Wood', 48)).toEqual(dots('wood', 48))
  })

  it('clamps a grid size that makes no sense', () => {
    expect(dots('buffett', 0).length).toBeGreaterThan(0)
    expect(dots('buffett', 5000).length).toBeLessThanOrEqual(96 * 96)
  })
})

describe('the seven faces', () => {
  it('differ from each other by a clear margin', () => {
    for (let i = 0; i < PORTRAIT_KEYS.length; i++) {
      for (let j = i + 1; j < PORTRAIT_KEYS.length; j++) {
        const a = PORTRAIT_KEYS[i]!
        const b = PORTRAIT_KEYS[j]!
        expect(distance(a, b), `${a} and ${b}`).toBeGreaterThan(0.05)
      }
    }
  })

  it('still differ at pointer size, dot for dot', () => {
    for (let i = 0; i < PORTRAIT_KEYS.length; i++) {
      for (let j = i + 1; j < PORTRAIT_KEYS.length; j++) {
        const a = new Map(dots(PORTRAIT_KEYS[i]!, 22).map((d) => [`${d.x.toFixed(4)},${d.y.toFixed(4)}`, d.r * 22]))
        const b = new Map(dots(PORTRAIT_KEYS[j]!, 22).map((d) => [`${d.x.toFixed(4)},${d.y.toFixed(4)}`, d.r * 22]))
        let changed = 0
        for (const cell of new Set([...a.keys(), ...b.keys()])) {
          if (Math.abs((a.get(cell) ?? 0) - (b.get(cell) ?? 0)) > 0.1) changed++
        }
        expect(changed, `${PORTRAIT_KEYS[i]} and ${PORTRAIT_KEYS[j]}`).toBeGreaterThan(40)
      }
    }
  })

  it('are mostly symmetric heads on a mid-tone ground', () => {
    for (const key of PORTRAIT_KEYS) {
      const t = toneOf(key)
      // The ground beside the head, level with the eyes.
      expect(t(0.06, 0.5)).toBeGreaterThan(0.25)
      expect(t(0.94, 0.5)).toBeGreaterThan(0.25)
      // Outside the circle there is nothing.
      expect(t(0.02, 0.02)).toBe(0)
      expect(t(0.98, 0.98)).toBe(0)
    }
  })
})

describe('no face', () => {
  it('draws the first letter of the reader for Custom', () => {
    expect(initialOf('alex_4f2k9d')).toBe('A')
    expect(initialOf('_sam')).toBe('S')
    expect(initialOf('7up')).toBe('7')
    expect(initialOf('')).toBe('')
    expect(distance('Custom', 'Custom', 'alex')).toBe(0)
    // A and S are different letters, so different marks.
    const a = dots('Custom', 28, { reader: 'alex' })
    const s = dots('Custom', 28, { reader: 'sam' })
    expect(a).not.toEqual(s)
  })

  it('falls back to the quiet mark when nothing is chosen or no letter is known', () => {
    const none = dots(null, 28)
    expect(dots(undefined, 28)).toEqual(none)
    expect(dots('', 28)).toEqual(none)
    expect(dots('Custom', 28)).toEqual(none)
    expect(dots('Custom', 28, { reader: '___' })).toEqual(none)
    expect(dots('Custom', 28, { reader: 'alex' })).not.toEqual(none)
  })

  it('is far lighter than a face: a ring and a mark, not a filled ground', () => {
    const ink = (who: string | null) => dots(who, 40, { reader: 'alex' }).reduce((sum, d) => sum + d.r * d.r, 0)
    expect(ink(null)).toBeLessThan(ink('buffett') * 0.5)
    expect(ink('Custom')).toBeLessThan(ink('buffett') * 0.85)
  })
})

describe('dotPath', () => {
  it('writes one closed circle per dot', () => {
    const list = dots('lynch', 22)
    const d = dotPath(list, 100)
    expect(d.match(/M/g)?.length).toBe(list.length)
    expect(d.match(/a/g)?.length).toBe(list.length * 2)
    expect(d).not.toMatch(/NaN|Infinity|e-/)
    expect(dotPath([])).toBe('')
  })
})
