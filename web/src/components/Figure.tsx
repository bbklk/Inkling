import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { useFrame } from '@/components/Line'
import { LOOKS, Walker, figurePaths, pose, type Ground, type Look, type LookName, type Stance } from '@/lib/figure'
import { useFlags } from '@/lib/flags'
import { useReducedMotion } from '@/lib/motion'

export interface FigureProps {
  /** The line the person walks: a point for each distance along it, in the surrounding SVG's units. */
  ground: Ground
  /** Where the person should be, in pixels along the line. Change it and they walk there. */
  at: number
  /** Where they first appear, when that is not `at`: they walk in from there. */
  from?: number
  height?: number
  look?: LookName | Look
  /** How they stand once still. */
  stance?: Stance
  /** While looking: 1 ahead, -1 back over the shoulder, 0 out at the reader. */
  gaze?: number
  /** Change this number to have them agree once (the near hand comes up). */
  agreed?: number
  /** Change this number to put them where they should be at once, with no walk. */
  skip?: number
  onArrive?: () => void
  /** For callers that need to read where the person is. */
  walker?: RefObject<Walker | null>
}

/**
 * A small drawn person inside an SVG, walking a line while the reader waits or chooses.
 *
 * Decoration only: hidden from assistive technology, never in the way of the pointer, and drawn
 * only while the "figures" preview is on. With reduced motion the person is simply standing where
 * they should be. The page must be complete without them.
 */
export function Figure({ ground, at, from, height = 56, look = 'reader', stance = 'stand', gaze = 1, agreed, skip, onArrive, walker: expose }: FigureProps) {
  const on = useFlags((s) => s.figures)
  const still = useReducedMotion()
  const appearance = typeof look === 'string' ? LOOKS[look] : look
  const walker = useMemo(() => new Walker({ height, look: appearance, at: from ?? at }), [height, appearance]) // eslint-disable-line react-hooks/exhaustive-deps
  const groundRef = useRef(ground)
  groundRef.current = ground
  const arrive = useRef(onArrive)
  arrive.current = onArrive

  const behind = useRef<SVGPathElement>(null)
  const body = useRef<SVGPathElement>(null)
  const front = useRef<SVGPathElement>(null)
  const head = useRef<SVGCircleElement>(null)
  const hair = useRef<SVGPathElement>(null)
  const sheet = useRef<SVGPathElement>(null)

  useEffect(() => {
    if (expose) expose.current = walker
    walker.onArrive = () => arrive.current?.()
    return () => { walker.onArrive = null; if (expose) expose.current = null }
  }, [walker, expose])

  useEffect(() => { walker.still = still }, [walker, still])
  useEffect(() => { walker.goTo(at) }, [walker, at])
  useEffect(() => { walker.stand(stance, gaze) }, [walker, stance, gaze])
  const firstAgree = useRef(agreed)
  useEffect(() => {
    if (agreed !== firstAgree.current) { firstAgree.current = agreed; walker.agreeOnce() }
  }, [walker, agreed])
  const firstSkip = useRef(skip)
  useEffect(() => {
    if (skip !== firstSkip.current) { firstSkip.current = skip; walker.settle() }
  }, [walker, skip])

  useFrame((dt) => {
    walker.step(dt)
    const paths = figurePaths(pose(walker.state(), groundRef.current, appearance), appearance)
    behind.current?.setAttribute('d', paths.behind)
    body.current?.setAttribute('d', paths.body)
    front.current?.setAttribute('d', paths.front)
    const circle = head.current
    if (circle) {
      circle.setAttribute('cx', paths.head.cx.toFixed(1))
      circle.setAttribute('cy', paths.head.cy.toFixed(1))
      circle.setAttribute('r', paths.head.r.toFixed(1))
    }
    hair.current?.setAttribute('d', paths.hair)
    sheet.current?.setAttribute('d', paths.sheet)
  }, on)

  if (!on) return null
  return (
    <g className="figure" aria-hidden="true" style={{ strokeWidth: Math.max(1.3, height * 0.029) }}>
      <path ref={behind} />
      <path ref={body} className="figure-fill" />
      <path ref={front} />
      <circle ref={head} className="figure-fill" />
      <path ref={hair} className="figure-hair" />
      <path ref={sheet} className="figure-fill figure-sheet" />
    </g>
  )
}
