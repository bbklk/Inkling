import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LinePath, useFrame, useLine } from '@/components/Line'
import { markStrokes, type Ground, type Hand, type Stroke } from '@/lib/lab'
import type { LivingLine } from '@/lib/line'

/** A mark is being drawn or has been, is lifting off as the table turns, or is being taken into the line. */
export type MarkPhase = 'drawing' | 'leaving' | 'absorbing'

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

interface StrokeProps {
  stroke: Stroke
  seed: number
  /** The reader took the change: ink runs along the stroke as it was at that moment. */
  inking: boolean
  /** Every pencil line on the table, so the pointer can pluck them. */
  pluckable: LivingLine[]
}

/** One stroke of a hand: it draws itself once at the hand's own speed, then stays as living pencil. */
function PencilStroke({ stroke, seed, inking, pluckable }: StrokeProps) {
  const line = useLine({ n: clamp(stroke.points.length * 2, 8, 48), stiffness: 150, damping: 6, tension: 300, viscosity: 9, breath: 1, pinned: true, seed: 11 + seed * 5 })
  const began = useRef<number | null>(null)
  const [started, setStarted] = useState(false)
  const [drawn, setDrawn] = useState(false)
  const [ink, setInk] = useState<string | null>(null)

  useLayoutEffect(() => {
    line.setTarget(stroke.points, { immediate: true })
    line.grow = line.still ? 1 : 0
    began.current = null
    setStarted(line.still)
    setDrawn(line.still)
  }, [line, stroke])

  useEffect(() => {
    pluckable.push(line)
    return () => {
      const i = pluckable.indexOf(line)
      if (i >= 0) pluckable.splice(i, 1)
    }
  }, [line, pluckable])

  useFrame((_dt, now) => {
    if (began.current === null) began.current = now
    const t = (now - began.current - stroke.wait) / stroke.seconds
    line.grow = clamp(t, 0, 1)
    if (t > 0 && !started) setStarted(true)
    if (t >= 1) setDrawn(true)
  }, !drawn)

  useEffect(() => {
    if (inking) setInk(line.path())
  }, [inking, line])

  return (
    <>
      <LinePath line={line} className="council-stroke" style={{ visibility: started ? 'visible' : 'hidden' }} />
      {ink && <path className="council-ink" d={ink} pathLength={1} />}
    </>
  )
}

export interface PencilMarkProps {
  hand: Hand
  ground: Ground
  phase: MarkPhase
  pluckable: LivingLine[]
}

/**
 * The mark one method makes on the reader's line, in its own hand. It is commentary: always
 * pencil, placed from where the line lies and never from the values in it.
 */
export function PencilMark({ hand, ground, phase, pluckable }: PencilMarkProps) {
  const strokes = useMemo(() => markStrokes(hand, ground), [hand, ground])
  return (
    <g className={`council-mark is-${phase}`} data-hand={hand} style={{ transformOrigin: `${(ground.x0 + ground.x1) / 2}px ${ground.y}px` }}>
      {strokes.map((stroke, i) => <PencilStroke key={i} stroke={stroke} seed={i} inking={phase === 'absorbing'} pluckable={pluckable} />)}
    </g>
  )
}
