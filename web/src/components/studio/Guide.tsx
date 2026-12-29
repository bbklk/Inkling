import { useCallback, useRef, useState } from 'react'
import { Figure } from '@/components/Figure'
import { useFrame } from '@/components/Line'
import type { Walker } from '@/lib/figure'
import { useFlags } from '@/lib/flags'
import type { Pt } from '@/lib/line'
import { stageRail, type StageRail } from './Stage'

/** How tall the person is, how far from the playhead they like to stand, and the room they need. */
const TALL = 32
const BESIDE = 16
const STEP = 22
const HALF = 9
const AIR = 6
/** The playhead counts as at rest once it has not moved for this long, in seconds (the frame clock's unit). */
const REST_S = 0.35
/** A way longer than this many of their heights is not walked. */
const LEAP = 5

/** Whether everything between two x on the floor leaves the person room to stand. */
const fits = (rail: StageRail, x0: number, x1: number) => (rail.room(x0, x1) ?? 0) >= TALL + AIR

/**
 * The nearest place by the playhead where the person covers nothing drawn: just behind it
 * if there is room, else further back, else just ahead of it and on. Null when there is none.
 */
export function placeBeside(rail: StageRail, head: number): number | null {
  const floor = rail.floor()
  if (!floor) return null
  for (const side of [-1, 1] as const) {
    for (let k = 0; k < 6; k++) {
      const x = head + side * (BESIDE + k * STEP)
      if (x - HALF < floor.left + 2 || x + HALF > floor.right - 2) continue
      if (fits(rail, x - HALF, x + HALF)) return x
    }
  }
  return null
}

/**
 * A small person on the chart's time axis who keeps the reader company at the playhead.
 * While the replay moves they stay where they are and look after it; when it comes to rest
 * they walk the short way to stand beside it, or are simply there when the way is long or
 * would take them through something drawn. They never stand over the price line, the rule
 * line or a trade. Drawn only with the figures preview on; the chart is complete without them.
 */
export function Guide() {
  const on = useFlags((s) => s.figures)
  const [at, setAt] = useState<number | null>(null)
  const [gaze, setGaze] = useState(1)
  const [skip, setSkip] = useState(0)
  const walker = useRef<Walker | null>(null)
  // The floor moves when the chart is laid out again; a new ground has the person drawn on it at once.
  const [floorY, setFloorY] = useState(0)
  const seen = useRef({ head: NaN, movedAt: 0 })
  const ground = useCallback((s: number): Pt => [s, floorY], [floorY])

  useFrame((_dt, now) => {
    const rail = stageRail()
    const time = rail?.time()
    const floor = rail?.floor()
    const head = rail && time != null ? rail.at(time) : null
    if (!rail || !floor || !head) {
      if (at !== null) setAt(null)
      return
    }
    if (floor.y !== floorY) setFloorY(floor.y)
    const s = seen.current
    if (!(Math.abs(head.x - s.head) < 0.5)) { s.head = head.x; s.movedAt = now }
    const w = walker.current
    const here = w ? w.s : at
    if (now - s.movedAt >= REST_S) {
      // Where they stand may have been drawn over since (a new rule, another window): look again.
      const stillFits = at !== null && Math.abs(at - head.x) <= BESIDE + 5 * STEP + 1 && fits(rail, at - HALF, at + HALF)
      const spot = stillFits && Math.abs(at! - head.x) <= BESIDE + 1 ? at : placeBeside(rail, head.x) ?? (stillFits ? at : null)
      if (spot !== at) {
        // A way through something drawn is not walked: they are simply there.
        if (spot !== null && here !== null && !fits(rail, Math.min(here, spot) - HALF, Math.max(here, spot) + HALF)) setSkip((n) => n + 1)
        setAt(spot)
      }
    }
    // They look to the playhead: ahead when facing it, back over the shoulder when not.
    if (w && !w.moving && here !== null) {
      const want = (head.x >= here ? 1 : -1) === w.way ? 1 : -1
      if (want !== gaze) setGaze(want)
    }
  }, on)

  if (!on || at === null) return null
  return <Figure ground={ground} at={at} height={TALL} stance="look" gaze={gaze} skip={skip} leap={LEAP} walker={walker} />
}
