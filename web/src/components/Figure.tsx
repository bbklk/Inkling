import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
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
  /** A way longer than this many of their own heights is not walked; they are simply there. */
  leap?: number
  /** Keep redrawing even at rest, for a ground that itself moves under the feet. */
  alive?: boolean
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
export function Figure({ ground, at, from, height = 56, look = 'reader', stance = 'stand', gaze = 1, agreed, skip, leap, alive = false, onArrive, walker: expose }: FigureProps) {
  const on = useFlags((s) => s.figures)
  const still = useReducedMotion()
  const appearance = typeof look === 'string' ? LOOKS[look] : look
  // A change of clothes or of size keeps the person where they are: they walk on from there.
  const prior = useRef<Walker | null>(null)
  const walker = useMemo(() => {
    const next = new Walker({ height, look: appearance, at: prior.current?.s ?? from ?? at })
    prior.current = next
    return next
  }, [height, appearance]) // eslint-disable-line react-hooks/exhaustive-deps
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

  // The person is redrawn only while something about them is changing. Anything that can change
  // them wakes the drawing; once they have come to rest it stops until the next change.
  const [awake, setAwake] = useState(true)
  useEffect(() => { walker.still = still; setAwake(true) }, [walker, still])
  useEffect(() => { walker.goTo(at, leap); setAwake(true) }, [walker, at]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { walker.stand(stance, gaze); setAwake(true) }, [walker, stance, gaze])
  useEffect(() => { setAwake(true) }, [ground, on])
  const firstAgree = useRef(agreed)
  useEffect(() => {
    if (agreed !== firstAgree.current) { firstAgree.current = agreed; walker.agreeOnce(); setAwake(true) }
  }, [walker, agreed])
  const firstSkip = useRef(skip)
  useEffect(() => {
    if (skip !== firstSkip.current) { firstSkip.current = skip; walker.settle(); setAwake(true) }
  }, [walker, skip])

  // Only what changed is written, so a person standing still costs the page nothing to paint.
  const drawn = useRef({ behind: '', body: '', front: '', hair: '', sheet: '', head: '' })
  const paint = () => {
    const paths = figurePaths(pose(walker.state(), groundRef.current, appearance), appearance)
    const was = drawn.current
    if (!behind.current) return
    if (paths.behind !== was.behind) behind.current.setAttribute('d', (was.behind = paths.behind))
    if (paths.body !== was.body) body.current?.setAttribute('d', (was.body = paths.body))
    if (paths.front !== was.front) front.current?.setAttribute('d', (was.front = paths.front))
    if (paths.hair !== was.hair) hair.current?.setAttribute('d', (was.hair = paths.hair))
    if (paths.sheet !== was.sheet) sheet.current?.setAttribute('d', (was.sheet = paths.sheet))
    const at = `${paths.head.cx.toFixed(1)} ${paths.head.cy.toFixed(1)} ${paths.head.r.toFixed(1)}`
    const circle = head.current
    if (circle && at !== was.head) {
      was.head = at
      circle.setAttribute('cx', paths.head.cx.toFixed(1))
      circle.setAttribute('cy', paths.head.cy.toFixed(1))
      circle.setAttribute('r', paths.head.r.toFixed(1))
    }
  }
  useFrame((dt) => {
    walker.step(dt)
    paint()
    if (walker.resting && !alive) setAwake(false)
  }, on && (awake || alive))
  // When the ground itself is moved (the line they stand on is laid out again), they are drawn on
  // it in the same paint as the line, not a frame later.
  useLayoutEffect(() => { if (on) paint() }, [ground, on]) // eslint-disable-line react-hooks/exhaustive-deps
  // A new set of elements (the switch was turned off and on) has to be drawn from nothing.
  useEffect(() => { drawn.current = { behind: '', body: '', front: '', hair: '', sheet: '', head: '' } }, [on])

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

export interface FigureMarkProps extends Pick<FigureProps, 'look' | 'stance' | 'gaze' | 'agreed'> {
  /** Standing height in pixels. In a working area 32 to 64; a little larger for a featured person. */
  height?: number
  /** 1 facing right, -1 facing left. */
  facing?: 1 | -1
  className?: string
}

/**
 * One person standing on their own, outside any chart: beside a post, in a reveal, on a card.
 * It takes the room of its own small picture and nothing else, and renders nothing at all while
 * the "figures" preview is off, so whatever it stands beside must read complete without it.
 */
export function FigureMark({ look = 'reader', height = 56, facing = 1, stance = 'stand', gaze = 1, agreed, className }: FigureMarkProps) {
  const on = useFlags((s) => s.figures)
  const walker = useRef<Walker | null>(null)
  const width = Math.round(height * 0.72)
  const tall = Math.round(height * 1.06)
  const ground = useMemo<Ground>(() => { const y = tall - 2; return (s) => [s, y] }, [tall])
  useEffect(() => { walker.current?.face(facing) }, [facing, on])
  if (!on) return null
  return (
    <svg className={className ? `figure-mark ${className}` : 'figure-mark'} width={width} height={tall} viewBox={`0 0 ${width} ${tall}`} aria-hidden="true" focusable="false">
      <Figure ground={ground} at={width / 2} height={height} look={look} stance={stance} gaze={gaze} agreed={agreed} walker={walker} />
    </svg>
  )
}
