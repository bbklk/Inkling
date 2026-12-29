import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { CurveSegment } from '@/components/Curve'
import { useFrame, usePluck } from '@/components/Line'
import { usd } from '@/lib/format'
import { exactPath, LivingLine, Spring, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'
import { dayLabel, dayStarts, posAt, ruleCorners, timeAt, type Playhead } from '@/lib/replay'
import { Guide } from './Guide'

export interface StageRule {
  /** The stretches of the rule line in time and price, exactly as the rule gives them. */
  segments: readonly CurveSegment[]
  /** The price each stretch is measured from, so a height on the chart can be read as a drop. */
  references: readonly number[]
  /** Pencil while the rule is a draft, ink once it has been confirmed. */
  matter: 'pencil' | 'ink'
  /** The drop is under the reader's hand right now, here or in the sentence: the line goes where it is put. */
  held: boolean
  /** The line as a control, or null when the rule cannot be changed. */
  control: {
    value: number
    text: string
    label: string
    valueText: string
    /** The line was moved to this drop, in percent and not yet rounded. `done` when it was let go. */
    onMove: (raw: number, done: boolean) => void
    onNudge: (direction: 1 | -1) => void
  } | null
}

export interface StageMark { bar: number; time: number; price: number; role: 'entry' | 'exit'; word: string; title: string }
/** A moment the rule's condition was first met on a day. `sure` when the server found it, not when it is estimated while a number moves. */
export interface StageHit { time: number; level: number; sure: boolean }
export interface Riding { money: string; tone: 'gain' | 'loss' | 'flat'; words: string }

/**
 * A place kept on the stage for a figure that stands on the line: a group in the drawing, above
 * the lines and below the playhead, and where on the stage a moment is.
 */
export interface StageRail {
  /** The group `<g data-figure-rail>`, or null while the stage has nothing drawn. */
  readonly group: SVGGElement | null
  /** x of a moment and y of the price line there, in the drawing's own units. Null with no line drawn. */
  at(time: number): { x: number; y: number } | null
  /** The moment under the playhead, in epoch seconds. Null with no line drawn. */
  time(): number | null
  /** Calls back whenever the playhead moves or the stage is drawn again. Returns the way to stop. */
  watch(reader: () => void): () => void
  /** The time axis as a floor to stand on: its y, and the x it runs between. Null with no line drawn. */
  floor(): { y: number; left: number; right: number } | null
  /**
   * The least room above the floor between two x, under everything drawn there: the price
   * line, the rule line and the trade marks with their words. Null with no line drawn.
   */
  room(x0: number, x1: number): number | null
}

/** How far a trade mark's stem and word reach from its dot, and how wide its word may be. */
const MARK_REACH = 40
const MARK_HALF = 34

let rail: StageRail | null = null
/** The rail of the stage that is on the page, or null when there is none. */
export const stageRail = (): StageRail | null => rail

export interface StageProps {
  points: readonly { time: number; price: number }[]
  rule: StageRule | null
  marks: readonly StageMark[]
  hits: readonly StageHit[]
  head: Playhead
  /** What rides on the playhead when it is on this bar. */
  riding: (index: number, atEnd: boolean) => Riding
  /** The trades and figures are of an older rule. */
  stale: boolean
  /** A change is being saved or replayed: the pencil line thinks. */
  thinking: boolean
  picked: number | null
  onPick: (index: number) => void
  /** The reader is dragging along the line: the playhead goes here. */
  onScrub: (pos: number, done: boolean) => void
  label: string
  /** Said under the figure that rides on the playhead. */
  children?: ReactNode
}

const PAD_TOP = 40
const PAD_BOTTOM = 22
const PAD_RIGHT = 16
/** How close to the rule line a press has to be to take hold of it, in px. */
const GRIP = 11
/** Seconds the new rule line takes to travel into place, and how long the old one stays behind as a ghost. */
const TRAVEL = 0.85
const GHOST_MS = 1500

/** Points the living line has along each stretch of the rule: enough for it to bend where it is plucked. */
const nodesPer = (stretches: number) => (stretches <= 1 ? 48 : stretches <= 45 ? 4 : 2)

/**
 * The rule line as the points of a living line: each stretch level, with a point on both of its
 * ends, so that at rest the pencil lies exactly where the ink would.
 */
function nodes(corners: readonly Pt[]): Pt[] {
  const per = nodesPer(corners.length / 2)
  const out: Pt[] = []
  for (let i = 0; i + 1 < corners.length; i += 2) {
    const [x0, y] = corners[i]!
    const x1 = corners[i + 1]![0]
    for (let j = 0; j < per; j++) out.push([x0 + ((x1 - x0) * j) / (per - 1), y])
  }
  return out
}

/**
 * The stage: the price in ink, with the rule drawn on it. Time and price keep their true
 * places; the price line is never eased or smoothed. The rule line is pencil while the rule is a
 * draft, which means it is alive: it breathes, it can be plucked, and it can be dragged up and
 * down to change the drop. Behind the playhead the price is full ink, ahead of it faint, and
 * trades are stamped on as the playhead passes them.
 */
export function Stage({ points, rule, marks, hits, head, riding, stale, thinking, picked, onPick, onScrub, label, children }: StageProps) {
  const reduced = useReducedMotion()
  const plot = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = plot.current
    if (!el) return
    const measure = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const { w, h } = size

  const [dragging, setDragging] = useState(false)
  const frozen = useRef<{ lo: number; hi: number } | null>(null)
  const extent = useMemo(() => {
    if (points.length < 2) return null
    let min = Infinity
    let max = -Infinity
    for (const p of points) { if (p.price < min) min = p.price; if (p.price > max) max = p.price }
    return { min, max, t0: points[0]!.time, t1: points[points.length - 1]!.time }
  }, [points])
  const segments = rule?.segments
  const domain = useMemo(() => {
    if (!extent) return null
    // While the line is held the scale stays put, so it does not slide under the hand.
    if (dragging && frozen.current) return frozen.current
    const range = Math.max(extent.max - extent.min, extent.max * 0.002)
    const floor = extent.min - range * 0.7
    let lo = extent.min
    for (const s of segments ?? []) if (s.level < lo) lo = Math.max(floor, s.level)
    const next = { lo: lo - range * 0.05, hi: extent.max + range * 0.05 }
    const before = frozen.current
    frozen.current = before && before.lo === next.lo && before.hi === next.hi ? before : next
    return frozen.current
  }, [extent, segments, dragging])

  const g = useMemo(() => {
    if (!extent || !domain || w < 40 || h < 80) return null
    const { t0, t1 } = extent
    const right = w - PAD_RIGHT
    const bottom = h - PAD_BOTTOM
    const x = (t: number) => ((t - t0) / (t1 - t0)) * right
    const y = (p: number) => PAD_TOP + ((domain.hi - p) / (domain.hi - domain.lo)) * (bottom - PAD_TOP)
    const priceAt = (py: number) => domain.hi - ((Math.min(bottom, Math.max(PAD_TOP, py)) - PAD_TOP) / (bottom - PAD_TOP)) * (domain.hi - domain.lo)
    const timeOf = (px: number) => t0 + (Math.min(right, Math.max(0, px)) / right) * (t1 - t0)
    let d = ''
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!
      d += (i ? 'L' : 'M') + x(p.time).toFixed(1) + ' ' + y(p.price).toFixed(1)
    }
    const starts = dayStarts(points)
    const every = Math.max(1, Math.ceil(starts.length / 8))
    let grid = ''
    for (const s of starts) grid += `M${x(points[s]!.time).toFixed(1)} ${PAD_TOP - 8}V${bottom}`
    const dates = starts.filter((_, i) => i % every === 0).map((s) => ({ x: x(points[s]!.time), text: dayLabel(points[s]!.time) }))
    // Where a position on the tape is on the line: between two bars it is on the straight stroke that joins them.
    const at = (pos: number): Pt => {
      const p = Math.min(points.length - 1, Math.max(0, pos))
      const i = Math.min(points.length - 2, Math.floor(p))
      const a = points[i]!
      const b = points[i + 1]!
      return [x(timeAt(points, p)), y(a.price + (b.price - a.price) * (p - i))]
    }
    return { x, y, priceAt, timeOf, at, d, grid, dates, right, bottom, window: `${t0}:${t1}`, min: extent.min, max: extent.max }
  }, [points, extent, domain, w, h])

  // ── The rule line ─────────────────────────────────────────────────────────
  const stretches = segments?.length ?? 0
  const line = useMemo(() => new LivingLine({ n: Math.max(4, stretches * nodesPer(stretches)), breath: 1.3, seed: 7 }), [stretches])
  line.still = reduced
  const pencilPath = useRef<SVGPathElement>(null)
  const shape = useMemo(() => (g && segments?.length ? ruleCorners(segments).map((c) => [g.x(c.time), g.y(c.level)] as Pt) : null), [g, segments])
  const exact = shape ? exactPath(shape) : ''
  const pencil = rule?.matter === 'pencil'
  const held = !!rule?.held || dragging
  const before = useRef<{ segments: readonly CurveSegment[]; window: string; exact: string } | null>(null)
  const [ghost, setGhost] = useState<string | null>(null)
  const ghostTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (ghostTimer.current) clearTimeout(ghostTimer.current) }, [])

  useLayoutEffect(() => {
    if (!g || !shape || !segments) { before.current = null; return }
    const was = before.current
    // Nothing about the shape changed (the hand only let go): the line is left to ring.
    if (was && was.exact === exact && !line.ink) return
    before.current = { segments, window: g.window, exact }
    const target = nodes(shape)
    const changed = !!was && was.segments !== segments && was.window === g.window
      && (was.segments.length !== segments.length || was.segments.some((s, i) => s.level !== segments[i]!.level))
    if (!pencil || reduced || !changed || held) {
      line.setTarget(target, { immediate: true })
      pencilPath.current?.setAttribute('d', exactPath(line.points()))
      return
    }
    // The rule changed without the line being dragged there: what it was stays for a moment as a
    // ghost, and the line travels from it into its new place, left to right.
    const old = ruleCorners(was.segments).map((c) => [g.x(c.time), g.y(c.level)] as Pt)
    line.setTarget(nodes(old), { immediate: true })
    line.setTarget(target, { over: TRAVEL })
    setGhost(exactPath(old))
    if (ghostTimer.current) clearTimeout(ghostTimer.current)
    ghostTimer.current = setTimeout(() => { ghostTimer.current = null; setGhost(null) }, GHOST_MS)
  }, [exact, pencil, held, reduced, line]) // eslint-disable-line react-hooks/exhaustive-deps

  // While a change is on its way to the server and back, a pulse runs along the pencil line.
  useEffect(() => {
    if (!thinking || !pencil || reduced) return
    line.pulse(0.03, 34, 3)
    const timer = setInterval(() => line.pulse(0.03, 34, 3), 900)
    return () => clearInterval(timer)
  }, [thinking, pencil, reduced, line])

  // Pencil is alive: it is moved on every frame and drawn through its own points, corner to corner.
  const alive = pencil && !reduced && !!shape
  useFrame((dt) => {
    line.step(dt)
    pencilPath.current?.setAttribute('d', exactPath(line.points()))
  }, alive)
  usePluck(svg, alive ? [line] : [], alive && !dragging)

  // ── Hands on the stage ────────────────────────────────────────────────────
  const local = (e: PointerEvent<Element>): Pt => {
    const box = plot.current!.getBoundingClientRect()
    return [e.clientX - box.left, e.clientY - box.top]
  }
  /** The stretch of the rule line under an x, and how far a y is from it. */
  const stretchAt = (px: number, py: number): { k: number; off: number } | null => {
    if (!g || !segments?.length) return null
    let k = segments.findIndex((s) => px >= g.x(s.from) && px <= g.x(s.to))
    if (k < 0) k = px < g.x(segments[0]!.from) ? 0 : segments.length - 1
    return { k, off: Math.abs(py - g.y(segments[k]!.level)) }
  }
  /** What the pointer is holding. A held rule line keeps the distance it was taken at, so it does not jump to the pointer. */
  const hand = useRef<{ kind: 'rule'; k: number; dy: number } | { kind: 'scrub' } | null>(null)
  const control = rule?.control ?? null
  const moveRule = (k: number, py: number, done: boolean) => {
    const reference = rule?.references[k]
    if (!g || !control || !reference) return
    control.onMove((1 - g.priceAt(py) / reference) * 100, done)
  }
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (!g || e.button !== 0) return
    const [px, py] = local(e)
    const near = control ? stretchAt(px, py) : null
    e.currentTarget.setPointerCapture(e.pointerId)
    if (near && near.off <= GRIP) {
      hand.current = { kind: 'rule', k: near.k, dy: py - g.y(segments![near.k]!.level) }
      setDragging(true)
    } else {
      hand.current = { kind: 'scrub' }
      onScrub(posAt(points, g.timeOf(px)), false)
    }
  }
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (!g) return
    const [px, py] = local(e)
    const held = hand.current
    if (!held) {
      // Over the pencil line the pointer says it can be taken hold of.
      const near = control ? stretchAt(px, py) : null
      const grip = near !== null && near.off <= GRIP
      if ((e.currentTarget.dataset.over === 'rule') !== grip) e.currentTarget.dataset.over = grip ? 'rule' : ''
    } else if (held.kind === 'rule') moveRule(held.k, py - held.dy, false)
    else onScrub(posAt(points, g.timeOf(px)), false)
  }
  const up = (e: PointerEvent<SVGSVGElement>) => {
    const held = hand.current
    if (!g || !held) return
    hand.current = null
    const [px, py] = local(e)
    if (held.kind === 'rule') {
      moveRule(held.k, py - held.dy, true)
      setDragging(false)
      // Let go, the line rings once.
      if (!reduced) line.pluck(px, g.y(segments![held.k]!.level), 0, 5, 140, 0.5, 6)
    } else onScrub(posAt(points, g.timeOf(px)), true)
  }

  // The same control as a labelled knob at the line's end: for the keyboard, and as a place to take hold.
  const lastK = (segments?.length ?? 1) - 1
  const knobDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!g || !control || !segments?.length || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    hand.current = { kind: 'rule', k: lastK, dy: local(e)[1] - g.y(segments[lastK]!.level) }
    setDragging(true)
  }
  const knobMove = (e: PointerEvent<HTMLDivElement>) => {
    if (hand.current?.kind === 'rule') moveRule(hand.current.k, local(e)[1] - hand.current.dy, false)
  }
  const knobUp = (e: PointerEvent<HTMLDivElement>) => {
    if (hand.current?.kind !== 'rule') return
    const { k, dy } = hand.current
    hand.current = null
    moveRule(k, local(e)[1] - dy, true)
    setDragging(false)
  }
  const knobKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!control) return
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); control.onNudge(-1) }
    if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); control.onNudge(1) }
  }

  // ── What follows the playhead ─────────────────────────────────────────────
  const behind = useRef<SVGRectElement>(null)
  const hair = useRef<SVGGElement>(null)
  const tip = useRef<SVGCircleElement>(null)
  const cross = useRef<SVGGElement>(null)
  const crossLevel = useRef<SVGPathElement>(null)
  const crossPrice = useRef<SVGTextElement>(null)
  const markEls = useRef<(SVGGElement | null)[]>([])
  const rider = useRef<HTMLDivElement>(null)
  const money = useRef<HTMLElement>(null)
  const words = useRef<HTMLSpanElement>(null)
  const latest = useRef(riding)
  latest.current = riding

  // The rail: what a figure standing on the line needs to know, read from the stage as it is drawn now.
  const railGroup = useRef<SVGGElement>(null)
  const railReaders = useRef(new Set<() => void>())
  const drawn = useRef({ g, points, shape, marks })
  drawn.current = { g, points, shape, marks }
  useEffect(() => {
    const mine: StageRail = {
      get group() { return railGroup.current },
      at(time) {
        const now = drawn.current
        if (!now.g || now.points.length < 2) return null
        const [x, y] = now.g.at(posAt(now.points, time))
        return { x, y }
      },
      time() {
        const now = drawn.current
        return now.g && now.points.length >= 2 ? timeAt(now.points, head.pos) : null
      },
      watch(reader) {
        railReaders.current.add(reader)
        return () => { railReaders.current.delete(reader) }
      },
      floor() {
        const now = drawn.current
        // The lowest price is written at the left end of the floor: the floor starts past it.
        return now.g && now.points.length >= 2 ? { y: now.g.bottom, left: Math.round(usd(now.g.min).length * 7.6) + 12, right: now.g.right } : null
      },
      room(x0, x1) {
        const now = drawn.current
        if (!now.g || now.points.length < 2) return null
        const g = now.g
        const lo = Math.min(x0, x1)
        const hi = Math.max(x0, x1)
        let lowest = -Infinity
        // A stroke from a to b, as far as it lies between the two x: its lower end is what counts.
        const stroke = (ax: number, ay: number, bx: number, by: number) => {
          const left = Math.min(ax, bx)
          const right = Math.max(ax, bx)
          if (right < lo || left > hi) return
          const yAt = (x: number) => (bx === ax ? Math.max(ay, by) : ay + ((by - ay) * (Math.min(right, Math.max(left, x)) - ax)) / (bx - ax))
          lowest = Math.max(lowest, yAt(lo), yAt(hi), bx === ax ? Math.max(ay, by) : -Infinity)
          if (ax >= lo && ax <= hi) lowest = Math.max(lowest, ay)
          if (bx >= lo && bx <= hi) lowest = Math.max(lowest, by)
        }
        const from = Math.max(0, Math.floor(posAt(now.points, g.timeOf(lo))) - 1)
        const to = Math.min(now.points.length - 1, Math.ceil(posAt(now.points, g.timeOf(hi))) + 1)
        for (let i = from; i < to; i++) {
          const a = now.points[i]!
          const b = now.points[i + 1]!
          stroke(g.x(a.time), g.y(a.price), g.x(b.time), g.y(b.price))
        }
        const corners = now.shape
        if (corners) for (let i = 0; i + 1 < corners.length; i++) stroke(corners[i]![0], corners[i]![1], corners[i + 1]![0], corners[i + 1]![1])
        for (const m of now.marks) {
          const mx = g.x(m.time)
          if (mx + MARK_HALF >= lo && mx - MARK_HALF <= hi) lowest = Math.max(lowest, g.y(m.price) + MARK_REACH)
        }
        return lowest === -Infinity ? g.bottom - PAD_TOP : g.bottom - lowest
      },
    }
    rail = mine
    return () => { if (rail === mine) rail = null }
  }, [head])

  useLayoutEffect(() => {
    if (!g) return
    const max = points.length - 1
    const on: boolean[] = []
    const markXs = marks.map((m) => g.x(m.time))
    let said = ''
    let first = true
    const place = (pos: number, moving: boolean) => {
      const [x, y] = g.at(pos)
      behind.current?.setAttribute('width', Math.max(0, x).toFixed(1))
      hair.current?.setAttribute('transform', `translate(${x.toFixed(1)} 0)`)
      tip.current?.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`)
      for (let k = 0; k < marks.length; k++) {
        const passed = marks[k]!.bar <= pos + 1e-6
        if (on[k] === passed) continue
        on[k] = passed
        const el = markEls.current[k]
        // A mark the playhead passes is stamped on; passed the other way it is lifted off again.
        if (el) el.dataset.on = first ? (passed ? 'yes' : 'no') : passed ? 'stamp' : 'lift'
      }
      const index = Math.min(max, Math.max(0, Math.floor(pos + 1e-6)))
      const atEnd = pos >= max - 1e-6
      const key = `${index}:${atEnd}`
      if (key !== said) {
        said = key
        const r = latest.current(index, atEnd)
        if (money.current) { money.current.textContent = r.money; money.current.dataset.tone = r.tone }
        if (words.current) words.current.textContent = r.words
        // The crosshair reads the bar the playhead has reached: nothing between two bars is named.
        const p = points[index]!
        if (crossPrice.current) crossPrice.current.textContent = usd(p.price)
        cross.current?.setAttribute('visibility', atEnd ? 'hidden' : 'visible')
      }
      if (!atEnd) {
        crossLevel.current?.setAttribute('d', `M0 ${y.toFixed(1)}H${x.toFixed(1)}`)
        // The reading stands beside the playhead, on the side where the line is still faint, and stays on the paper.
        const inside = x < g.right - 90
        crossPrice.current?.setAttribute('transform', `translate(${(x + (inside ? 10 : -10)).toFixed(1)} ${(y - 9).toFixed(1)})`)
        crossPrice.current?.setAttribute('text-anchor', inside ? 'start' : 'end')
        // Beside a trade's own words the reading would lie on them; the counter still gives the price.
        crossPrice.current?.setAttribute('visibility', markXs.some((mx) => Math.abs(mx - x) < 64) ? 'hidden' : 'inherit')
      }
      const el = rider.current
      if (el) {
        // The figure rides on the playhead and leans inwards, so it never leaves the stage.
        const lean = Math.min(1, Math.max(0, x / g.right))
        el.style.transform = `translateX(${x.toFixed(1)}px) translateX(${(-lean * 100).toFixed(2)}%)`
        el.dataset.at = atEnd ? 'end' : 'pen'
        if ((el.getAttribute('aria-live') === 'off') !== moving) el.setAttribute('aria-live', moving ? 'off' : 'polite')
      }
      first = false
      for (const reader of railReaders.current) reader()
    }
    place(head.pos, head.moving)
    return head.watch(place)
  }, [g, head, marks, points, riding])

  // ── A layer coming forward takes the right third: the paper is squeezed there, not cut ──
  const squeeze = useRef(new Spring(1, { stiffness: 230, damping: 26 }))
  const widthWas = useRef(0)
  const [squeezing, setSqueezing] = useState(false)
  useLayoutEffect(() => {
    const was = widthWas.current
    widthWas.current = w
    if (!was || !w || reduced || Math.abs(w - was) < 60) return
    const s = squeeze.current
    s.value = (was / w) * s.value
    s.velocity = 0
    s.target = 1
    if (plot.current) plot.current.style.transform = `scaleX(${s.value.toFixed(4)})`
    setSqueezing(true)
  }, [w, reduced])
  useFrame((dt) => {
    const s = squeeze.current
    s.step(dt)
    const done = s.resting
    if (done) s.set(1)
    if (plot.current) plot.current.style.transform = done ? '' : `scaleX(${s.value.toFixed(4)})`
    if (done) setSqueezing(false)
  }, squeezing)

  const end = shape?.[shape.length - 1]

  return (
    <div className="studio-plot" ref={plot} data-stale={stale || undefined} data-dragging={dragging || undefined}>
      {g && (
        <svg
          ref={svg}
          viewBox={`0 0 ${w} ${h}`}
          role="img"
          aria-label={label}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        >
          <clipPath id="studio-behind"><rect ref={behind} x={0} y={0} width={w} height={h} /></clipPath>
          <path className="studio-grid" d={g.grid} />
          <g className="studio-axis" aria-hidden="true">
            <text x={2} y={g.y(g.max) - 7}>{usd(g.max)}</text>
            <text x={2} y={Math.min(g.bottom - 4, g.y(g.min) + 16)}>{usd(g.min)}</text>
            {g.dates.map((d) => <text key={d.text} x={d.x + 4} y={h - 7}>{d.text}</text>)}
          </g>

          <path className="studio-price ahead" d={g.d} />
          <path className="studio-price" d={g.d} clipPath="url(#studio-behind)" data-testid="price-line" />

          {shape && (
            <g className="studio-rule" data-matter={rule!.matter}>
              {ghost && <path className="studio-rule-ghost" d={ghost} />}
              {alive
                ? <path ref={pencilPath} className="line line-rule" data-matter="pencil" data-testid="rule-line" fill="none" />
                : <path className="line line-rule" data-matter={rule!.matter} data-testid="rule-line" d={exact} fill="none" />}
              {/* The same line in ink, drawn as far as the request to start has got: the stylesheet reads --hold. */}
              <path className="studio-rule-ink" d={exact} pathLength={1} />
              {hits.map((hit) => (
                <circle key={`${hit.time}:${hit.sure}`} className="studio-hit" data-sure={hit.sure || undefined} cx={g.x(hit.time)} cy={g.y(hit.level)} r={3.2} />
              ))}
            </g>
          )}

          {marks.map((m, k) => {
            const above = m.role === 'entry'
            // Near an edge of the stage the word stands beside its stem, so it stays on the paper.
            const mx = g.x(m.time)
            const side = mx < 64 ? 1 : mx > g.right - 44 ? -1 : 0
            return (
              <g
                key={`${m.bar}:${m.role}:${k}`}
                className="studio-mark"
                ref={(el) => { markEls.current[k] = el }}
                data-role={m.role}
                data-picked={picked === k || undefined}
                transform={`translate(${g.x(m.time).toFixed(1)} ${g.y(m.price).toFixed(1)})`}
              >
                <title>{m.title}</title>
                <circle className="studio-mark-ahead" r={4} />
                <g className="studio-mark-ink">
                  <path d={above ? 'M0 -7V-22' : 'M0 7V22'} />
                  <circle r={5.5} />
                  <text x={side * 9} y={side ? (above ? -11 : 21) : above ? -27 : 36} textAnchor={side > 0 ? 'start' : side < 0 ? 'end' : 'middle'}>{m.word}</text>
                </g>
              </g>
            )
          })}

          {/* Kept empty here: a figure that stands on the line is drawn above the lines and below the playhead. */}
          <g ref={railGroup} data-figure-rail=""><Guide /></g>

          <g ref={cross} className="studio-cross" visibility="hidden" aria-hidden="true">
            <path ref={crossLevel} />
            <text ref={crossPrice} />
          </g>
          <g ref={hair} className="studio-hair">
            <path d={`M0 ${PAD_TOP - 14}V${g.bottom}`} />
          </g>
          <circle ref={tip} className="studio-tip" r={4.5} />
        </svg>
      )}

      {g && marks.map((m, k) => (
        <button
          key={`${m.bar}:${m.role}:${k}`}
          type="button"
          className="studio-dot"
          style={{ left: g.x(m.time), top: g.y(m.price) }}
          aria-label={m.title}
          aria-pressed={picked === k}
          onFocus={() => onPick(k)}
          onClick={() => onPick(k)}
        />
      ))}

      {g && control && end && (
        <div
          className="studio-knob num"
          role="slider"
          tabIndex={0}
          aria-label={control.label}
          aria-orientation="vertical"
          aria-valuenow={control.value}
          aria-valuetext={control.valueText}
          style={{ transform: `translate(${(g.right - 4).toFixed(1)}px, ${end[1].toFixed(1)}px)` }}
          onPointerDown={knobDown}
          onPointerMove={knobMove}
          onPointerUp={knobUp}
          onPointerCancel={knobUp}
          onKeyDown={knobKey}
        >
          <span>{control.text}</span>
        </div>
      )}

      <div className="studio-rider" ref={rider} data-testid="readout" data-at="end" aria-live="polite">
        <p className="num"><b ref={money} /> <span ref={words} /></p>
        {children}
      </div>
    </div>
  )
}
