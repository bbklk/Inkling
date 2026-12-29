import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Figure } from '@/components/Figure'
import { LinePath, useFrame, useLine, usePluck } from '@/components/Line'
import { useBox } from '@/components/PersonaCurve'
import { lookOfInvestor } from '@/lib/figure'
import { useFlags } from '@/lib/flags'
import { Spring, withLoops, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'
import { BEND_NAMES, FIELDS, STRETCH_POINTS, emblemOf, investorKey, linePoints, type Answers, type Field, type Said } from '@/lib/persona'

/** A box in the window, in CSS pixels. */
export interface Box { x: number; y: number; w: number; h: number }

/** The air kept between the line and the edges of its band. */
const PAD_X = 6
const PAD_Y = 18
const N = FIELDS.length * STRETCH_POINTS + 1
/** How long a new bend takes to run along its stretch, in seconds, and how soft its front is. */
const BEND_S = 0.6
const SOFT = 0.45
const INK_MS = 700
/** The person on the line: how tall, and how far they keep from the ends of it. */
const PERSON = 36
const PERSON_INSET = 20

/** The points of a line, given in the unit square, placed in a box. */
export function place(unit: readonly (readonly [number, number])[], box: Box): Pt[] {
  return unit.map((p) => [box.x + p[0] * box.w, box.y + p[1] * box.h] as Pt)
}

/** Straight strokes through the points: how ink is drawn. */
export function inkPath(points: readonly Pt[]): string {
  return points.length ? 'M' + points.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L') : ''
}

const smooth = (m: number) => m * m * (3 - 2 * m)
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

interface Bend { from: [number, number][]; t: number }

interface Props {
  username: string
  answers: Answers
  /** The question on the page: its stretch is the one the next answer bends. */
  step: Field
  /** The server is being waited for: the line ties loops for exactly as long. */
  thinking: boolean
  /** The reader has finished: ink runs along the line once, then `onInked` says where the line is. */
  inking: boolean
  onInked: (inner: Box) => void
}

/**
 * The reader's line, alive, across the page. Each answer bends its own stretch into the
 * shape that belongs to that answer, and the bend runs along the stretch with the pen tip at
 * its front. The line is pencil here: it breathes and rings when the pointer catches it.
 */
export function LineBand({ username, answers, step, thinking, inking, onInked }: Props) {
  const [plot, { w, h }] = useBox<HTMLDivElement>()
  const svg = useRef<SVGSVGElement>(null)
  const tip = useRef<SVGCircleElement>(null)
  const still = useReducedMotion()
  const line = useLine({ n: N, stiffness: 150, damping: 5, tension: 1500, viscosity: 24, breath: 1.5, seed: username.length + 3 })
  const ready = w > 40 && h > 40
  const index = FIELDS.indexOf(step)

  const unit = useMemo(() => linePoints(emblemOf(username, answers)), [username, answers])
  // What the line is on its way to (dest), and where its shape has got to (now), in the unit square.
  const dest = useRef(unit)
  const now = useRef<[number, number][] | null>(null)
  const bends = useRef(new Map<number, Bend>())
  const fresh = useRef(true)
  const size = useRef({ w: 0, h: 0 })
  const tipAt = useRef(new Spring(index / FIELDS.length, { stiffness: 120, damping: 20 }))

  if (dest.current !== unit) {
    const before = dest.current
    dest.current = unit
    if (now.current) {
      for (let k = 0; k < FIELDS.length; k++) {
        const a = k * STRETCH_POINTS
        let changed = false
        for (let j = 0; j <= STRETCH_POINTS && !changed; j++) changed = before[a + j]![1] !== unit[a + j]![1] || before[a + j]![0] !== unit[a + j]![0]
        if (changed) bends.current.set(k, { from: now.current.slice(a, a + STRETCH_POINTS + 1).map((p) => [p[0], p[1]] as [number, number]), t: 0 })
      }
    }
  }

  useFrame((dt) => {
    if (!ready) return
    const target = dest.current
    let shape = now.current
    let redraw = fresh.current || size.current.w !== w || size.current.h !== h
    if (!shape) {
      // The line starts out straight and takes the stored answers one after another, left to right.
      const flat = linePoints(emblemOf(username, {}))
      shape = now.current = (still ? target : flat).map((p) => [p[0], p[1]] as [number, number])
      if (!still) {
        FIELDS.forEach((field, k) => {
          const a = k * STRETCH_POINTS
          if (answers[field]) bends.current.set(k, { from: flat.slice(a, a + STRETCH_POINTS + 1).map((p) => [p[0], p[1]] as [number, number]), t: -0.35 - 0.16 * k })
        })
      }
    }
    let front: number | null = null
    for (const [k, bend] of bends.current) {
      bend.t = still ? BEND_S * 2 : bend.t + dt
      redraw = true
      const reach = (Math.max(0, bend.t) / BEND_S) * (1 + SOFT)
      const a = k * STRETCH_POINTS
      for (let j = 0; j <= STRETCH_POINTS; j++) {
        const m = smooth(clamp01((reach - j / STRETCH_POINTS) / SOFT))
        const from = bend.from[j]!
        const to = target[a + j]!
        shape[a + j]! = [from[0] + (to[0] - from[0]) * m, from[1] + (to[1] - from[1]) * m]
      }
      if (bend.t >= 0) front = Math.max(front ?? 0, (k + clamp01(bend.t / BEND_S)) / FIELDS.length)
      if (reach >= 1 + SOFT) bends.current.delete(k)
    }
    if (redraw) {
      // A new size is taken on the springs like any other bend; only the first placing is at once.
      const immediate = fresh.current || still
      line.setTarget(place(shape, { x: PAD_X, y: PAD_Y, w: w - 2 * PAD_X, h: h - 2 * PAD_Y }), { immediate })
      fresh.current = false
      size.current = { w, h }
    }
    // The pen tip rides the line: at the front of a bend while one runs, else where the next answer will land.
    const spring = tipAt.current
    spring.target = front ?? index / FIELDS.length
    if (still) spring.set(spring.target)
    else spring.step(dt)
    const [x, y] = line.at(clamp01(spring.value))
    tip.current?.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`)
  }, ready)

  usePluck(svg, [line], ready && !still && !inking)

  // With the figures preview on, a small person stands on the line where the next answer will
  // land and walks on with each one; once the reader has finished they wait at the far end.
  const figures = useFlags((s) => s.figures)
  const span = Math.max(1, w - 2 * PAD_X)
  const ground = useCallback((s: number): Pt => {
    // They stand on the line itself, not on the loops it ties while the server is waited for.
    const tied = line.gesture
    line.gesture = null
    const p = line.at(clamp01(s / span))
    line.gesture = tied
    return p
  }, [line, span])
  const waiting = thinking || inking
  // Having walked to the end for these answers they stay there; a changed answer brings them back.
  const endedFor = useRef<Answers | null>(null)
  if (waiting) endedFor.current = answers
  const atEnd = waiting || endedFor.current === answers
  const standAt = atEnd ? span - PERSON_INSET : Math.max(PERSON_INSET, (index / FIELDS.length) * span)
  const look = lookOfInvestor(investorKey(answers.investor))

  useEffect(() => {
    line.gesture = thinking && !inking
      ? (points, time) => withLoops(points, { at: ((time * 0.42) % 1.3) - 0.15, count: 3, radius: Math.min(13, h * 0.13), spread: 0.13, density: 2 })
      : null
    return () => {
      line.gesture = null
    }
  }, [line, thinking, inking, h])

  // Ink holds: once the reader has finished, the pencil underneath stops moving and ink is drawn over it.
  const [inkD, setInkD] = useState('')
  // The line leaves for the card once the ink has run, and the person does not stay behind on nothing.
  const [lifted, setLifted] = useState(false)
  const done = useRef(false)
  const finish = () => {
    if (done.current) return
    done.current = true
    setLifted(true)
    const r = plot.current?.getBoundingClientRect()
    onInked(r ? { x: r.left + PAD_X, y: r.top + PAD_Y, w: r.width - 2 * PAD_X, h: r.height - 2 * PAD_Y } : { x: 0, y: 0, w: 0, h: 0 })
  }
  const finishRef = useRef(finish)
  finishRef.current = finish
  useEffect(() => {
    if (!inking || !ready) return
    line.breath = 0
    bends.current.clear()
    now.current = dest.current.map((p) => [p[0], p[1]] as [number, number])
    const points = place(dest.current, { x: PAD_X, y: PAD_Y, w: w - 2 * PAD_X, h: h - 2 * PAD_Y })
    line.setTarget(points, { immediate: true })
    setInkD(inkPath(points))
    // The end of the animation says when the ink has run; the timer covers a page that never plays it.
    const timer = window.setTimeout(() => finishRef.current(), still ? 0 : INK_MS + 500)
    return () => window.clearTimeout(timer)
  }, [inking, ready, line, w, h, still])

  return (
    <div className="onb-band-plot" ref={plot} data-inking={inking || undefined}>
      {ready && (
        <svg ref={svg} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Your line, an emblem drawn from your name and answers. It is not price data.">
          <rect className="onb-band-here" width={w / FIELDS.length} height={h} style={{ transform: `translateX(${(index * w) / FIELDS.length}px)` }} />
          {FIELDS.slice(1).map((field, k) => {
            const x = PAD_X + ((k + 1) / FIELDS.length) * (w - 2 * PAD_X)
            return <line key={field} className="onb-band-join" x1={x} x2={x} y1={h - 9} y2={h} />
          })}
          <LinePath line={line} ink="rule" />
          {inking && inkD && <path className="onb-band-ink" d={inkD} pathLength={1} style={{ animationDuration: `${INK_MS}ms` }} onAnimationEnd={finish} />}
          <circle ref={tip} className="onb-band-tip" r={4.5} data-hidden={inking || undefined} />
          {figures && !lifted && <Figure ground={ground} at={standAt} height={PERSON} look={look} stance={thinking ? 'wait' : inking ? 'read' : 'stand'} gaze={1} leap={9} alive />}
        </svg>
      )}
    </div>
  )
}

/** Serif words with their figures set in the sans, where the serif's 1 would read as an l. */
export function Figures({ text }: { text: string }) {
  return <>{text.split(/(\d[\d.,:]*\d|\d)/).map((part, i) => (/^\d/.test(part) ? <span key={i} className="onb-fig">{part}</span> : part))}</>
}

/**
 * The six answers under their stretches of the line (or as a list): each is the way back to
 * its question. An answer still on its way to the server is shown in pencil.
 */
export function Bends({ said, step, unsaved, urlOf, list }: {
  said: readonly Said[]
  /** The question on the page, if one is. */
  step?: Field
  unsaved: (field: Field) => boolean
  urlOf: (field: Field) => string
  /** Set one under another instead of side by side. */
  list?: boolean
}) {
  return (
    <ol className={`onb-bends${list ? ' list' : ''}`}>
      {said.map((s) => {
        const here = s.field === step
        return (
          <li key={s.field} data-state={here ? 'here' : s.answered ? 'done' : 'open'} aria-current={here ? 'step' : undefined}>
            <span className="onb-bend-name">{BEND_NAMES[s.field]}</span>
            {s.answered ? (
              <Link className={`onb-bend-said${unsaved(s.field) ? ' unsaved' : ''}`} to={urlOf(s.field)} aria-label={`${s.before}${s.text}${s.after} Change this answer.`}>
                <Figures text={s.text} />
              </Link>
            ) : here ? (
              <span className="onb-bend-open">this question</span>
            ) : (
              <Link className="onb-bend-open" to={urlOf(s.field)} aria-label={`${BEND_NAMES[s.field]}: not answered yet. Go to this question.`}>open</Link>
            )}
          </li>
        )
      })}
    </ol>
  )
}
