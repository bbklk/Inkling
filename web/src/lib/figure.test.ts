import { describe, expect, it } from 'vitest'
import { lookOfInvestor, LOOKS, Walker, figurePaths, footfall, groundFrom, pose, reach, type FigureState, type Ground } from './figure'
import type { Pt } from './line'

const walking: FigureState = { s: 0, height: 60, gait: 1, facing: 1, phase: 0, time: 0, look: 0, read: 0, wait: 0, agree: 0, gaze: 1 }
const flat: Ground = (s) => [s, 100]
const hill: Ground = (s) => [s, 100 + Math.sin(s / 40) * 12]
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])

describe('reach', () => {
  it('keeps both parts of the limb their own length', () => {
    const { mid, end } = reach([0, 0], [6, 20], 14, 13, 1)
    expect(dist([0, 0], mid)).toBeCloseTo(14, 5)
    expect(dist(mid, end)).toBeCloseTo(13, 5)
    expect(end[0]).toBeCloseTo(6, 5)
    expect(end[1]).toBeCloseTo(20, 5)
  })

  it('pulls in an end that is too far, along the same direction', () => {
    const { end } = reach([0, 0], [0, 100], 14, 13, 1)
    expect(end[0]).toBeCloseTo(0, 5)
    expect(end[1]).toBeLessThan(27.01)
    expect(end[1]).toBeGreaterThan(26.9)
  })

  it('bends to the side asked for', () => {
    expect(reach([0, 0], [0, 20], 14, 13, 1).mid[0]).toBeGreaterThan(0)
    expect(reach([0, 0], [0, 20], 14, 13, -1).mid[0]).toBeLessThan(0)
  })
})

describe('footfall', () => {
  it('holds a planted foot in one place while the body passes over it', () => {
    const cycle = 40
    const places = new Set<number>()
    for (let s = 0; s < cycle * 0.6; s += 1) {
      const foot = footfall(s, cycle, 0)
      expect(foot.planted).toBe(true)
      expect(foot.lift).toBe(0)
      places.add(Math.round(foot.at * 1000))
    }
    expect(places.size).toBe(1)
  })

  it('lands each step one cycle on from the last, with no jump as the foot comes down', () => {
    const cycle = 40
    const first = footfall(1, cycle, 0).at
    const second = footfall(cycle + 1, cycle, 0).at
    expect(second - first).toBeCloseTo(cycle, 5)
    const justBefore = footfall(cycle - 0.001, cycle, 0)
    expect(justBefore.at).toBeCloseTo(second, 1)
    expect(justBefore.lift).toBeLessThan(0.01)
  })

  it('always has at least one foot on the ground', () => {
    const cycle = 40
    for (let s = 0; s < cycle * 3; s += 0.5) {
      const a = footfall(s, cycle, 0)
      const b = footfall(s, cycle, 0.5)
      expect(a.planted || b.planted).toBe(true)
    }
  })
})

describe('pose', () => {
  it('keeps the limbs their own length and the feet on the line, on a slope too', () => {
    for (const ground of [flat, hill]) {
      for (let s = 0; s < 200; s += 3) {
        const p = pose({ ...walking, s }, ground)
        for (const { leg } of [p.near, p.far]) {
          expect(dist(leg.hip, leg.knee)).toBeCloseTo(0.245 * 60, 3)
          expect(dist(leg.knee, leg.ankle)).toBeCloseTo(0.238 * 60, 3)
          // The ankle is never under the line.
          const under = ground(leg.ankle[0])[1]
          expect(leg.ankle[1]).toBeLessThanOrEqual(under + 0.5)
        }
      }
    }
  })

  it('keeps the body upright whatever the slope', () => {
    for (let s = 0; s < 200; s += 7) {
      const p = pose({ ...walking, s }, hill)
      expect(Math.abs(p.shoulder[0] - p.hip[0])).toBeLessThan(60 * 0.03)
      expect(p.head[1]).toBeLessThan(p.shoulder[1])
      expect(p.shoulder[1]).toBeLessThan(p.hip[1])
    }
  })

  it('stands about as tall as asked', () => {
    const p = pose({ ...walking, gait: 0, s: 50 }, flat)
    const top = p.head[1] - p.headRadius
    expect(100 - top).toBeGreaterThan(60 * 0.93)
    expect(100 - top).toBeLessThan(60 * 1.04)
  })

  it('faces the other way as a mirror image', () => {
    const right = pose({ ...walking, gait: 0, s: 50, read: 1 }, flat)
    const left = pose({ ...walking, gait: 0, s: 50, read: 1, facing: -1 }, flat)
    expect(right.near.arm.hand[0]).toBeGreaterThan(right.hip[0])
    expect(left.near.arm.hand[0]).toBeLessThan(left.hip[0])
    expect(right.sheet).not.toBeNull()
  })

  it('draws every look without a broken number', () => {
    for (const look of Object.values(LOOKS)) {
      for (const state of [walking, { ...walking, gait: 0, read: 1 }, { ...walking, gait: 0, look: 1, gaze: 0 }, { ...walking, facing: 0.2 }]) {
        const paths = figurePaths(pose({ ...state, s: 37 }, hill, look), look)
        const all = paths.behind + paths.body + paths.front + paths.hair + paths.sheet
        expect(all).not.toMatch(/NaN|undefined|Infinity/)
        expect(paths.head.r).toBeGreaterThan(0)
      }
    }
  })
})

describe('Walker', () => {
  const run = (walker: Walker, seconds: number) => { for (let i = 0; i < seconds * 60; i++) walker.step(1 / 60) }

  it('walks to where it is sent, says so once, and ends standing still', () => {
    const walker = new Walker({ height: 56, at: 20 })
    let arrivals = 0
    walker.onArrive = () => { arrivals += 1 }
    walker.goTo(260)
    expect(walker.moving).toBe(true)
    run(walker, 0.2)
    expect(walker.s).toBeGreaterThan(20)
    expect(walker.s).toBeLessThan(260)
    run(walker, 4)
    expect(walker.s).toBeCloseTo(260, 3)
    expect(walker.moving).toBe(false)
    expect(arrivals).toBe(1)
    run(walker, 1)
    expect(walker.state().gait).toBeLessThan(0.01)
    expect(arrivals).toBe(1)
  })

  it('never takes long, however far', () => {
    const walker = new Walker({ height: 56, at: 0 })
    walker.goTo(900)
    run(walker, 6.5)
    expect(walker.moving).toBe(false)
  })

  it('turns round to walk back', () => {
    const walker = new Walker({ height: 56, at: 300 })
    walker.goTo(100)
    run(walker, 4)
    expect(walker.s).toBeCloseTo(100, 3)
    expect(walker.state().facing).toBe(-1)
  })

  it('never passes the place it was sent', () => {
    const walker = new Walker({ height: 56, at: 0 })
    walker.goTo(180)
    let furthest = 0
    for (let i = 0; i < 400; i++) { walker.step(1 / 60); furthest = Math.max(furthest, walker.s) }
    expect(furthest).toBeLessThanOrEqual(180)
  })

  it('can be put there at once', () => {
    const walker = new Walker({ height: 56, at: 0 })
    let arrivals = 0
    walker.onArrive = () => { arrivals += 1 }
    walker.stand('read')
    walker.goTo(400)
    walker.settle()
    expect(walker.s).toBe(400)
    expect(walker.state().read).toBe(1)
    expect(walker.state().gait).toBe(0)
    expect(arrivals).toBe(1)
  })

  it('does not move at all for a reader who asked for less motion', () => {
    const walker = new Walker({ height: 56, at: 0, still: true })
    walker.goTo(400)
    expect(walker.s).toBe(400)
    walker.agreeOnce()
    walker.step(1 / 60)
    expect(walker.state().agree).toBe(0)
    expect(walker.state().gait).toBe(0)
  })

  it('comes to rest after a walk and after a change of stance, but not while waiting', () => {
    const walker = new Walker({ height: 56, at: 0 })
    expect(walker.resting).toBe(true)
    walker.goTo(120)
    expect(walker.resting).toBe(false)
    run(walker, 4)
    expect(walker.resting).toBe(true)
    walker.stand('read')
    expect(walker.resting).toBe(false)
    run(walker, 3)
    expect(walker.resting).toBe(true)
    walker.agreeOnce()
    expect(walker.resting).toBe(false)
    run(walker, 1.5)
    expect(walker.resting).toBe(true)
    walker.stand('wait')
    run(walker, 5)
    expect(walker.resting).toBe(false)
  })

  it('does not walk a way that is too long to watch', () => {
    const walker = new Walker({ height: 40, at: 0 })
    walker.goTo(100, 8)
    expect(walker.s).toBe(0)
    expect(walker.moving).toBe(true)
    walker.settle()
    walker.goTo(900, 8)
    expect(walker.s).toBe(900)
    expect(walker.moving).toBe(false)
  })

  it('takes a new place while still on the way to the old one', () => {
    const walker = new Walker({ height: 56, at: 0 })
    walker.goTo(300)
    run(walker, 0.5)
    walker.goTo(40)
    run(walker, 4)
    expect(walker.s).toBeCloseTo(40, 3)
    expect(walker.moving).toBe(false)
  })
})

describe('groundFrom', () => {
  it('measures along the line and carries on straight past the ends', () => {
    const ground = groundFrom(() => [[0, 0], [30, 40], [130, 40]])
    expect(ground(0)).toEqual([0, 0])
    expect(ground(25)[0]).toBeCloseTo(15, 5)
    expect(ground(25)[1]).toBeCloseTo(20, 5)
    expect(ground(100)).toEqual([80, 40])
    expect(ground(160)[0]).toBeCloseTo(140, 5)
    expect(ground(-5)[0]).toBeCloseTo(-3, 5)
  })
})

describe('lookOfInvestor', () => {
  it('dresses the person for each listed investor and as the reader otherwise', () => {
    const keys = ['buffett', 'munger', 'dalio', 'soros', 'lynch', 'simons', 'wood']
    const looks = keys.map(lookOfInvestor)
    expect(new Set(looks).size).toBe(keys.length)
    for (const look of looks) expect(Object.hasOwn(LOOKS, look)).toBe(true)
    expect(looks).not.toContain('reader')
    expect(lookOfInvestor('simons')).toBe('hunter')
    expect(lookOfInvestor(null)).toBe('reader')
    expect(lookOfInvestor('custom')).toBe('reader')
  })
})
