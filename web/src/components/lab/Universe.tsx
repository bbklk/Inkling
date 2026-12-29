import {
  forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type PointerEvent, type ReactNode,
} from 'react'
import { LinePath, toSvg, useFrame } from '@/components/Line'
import { usd, utcDay, utcStamp } from '@/lib/format'
import { fanSlots, figureParts, keepOrder, nearestIndex, placeLabels, reduce, signed, valueAt, type Line, type LinePoint, type OwnRecord } from '@/lib/lab'
import { LivingLine, Spring, exactPath, strand, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'

/** Nothing has run yet, the playhead is crossing the window, it is held part of the way, or it has crossed the window at least once. */
export type Phase = 'ready' | 'running' | 'paused' | 'done'
/** Where the playhead is: on the starting moment, somewhere inside the window, or at its end. */
export type At = 'start' | 'mid' | 'end'

export interface UniverseHandle {
  /** Put the playhead back on the knot, for a run from the start. */
  rewind: () => void
  /** Put the playhead at the end of the window now. */
  finish: () => void
  /** Put the playhead on one bar, as the reader's own hand would. */
  seek: (index: number) => void
  /** The bar the playhead is on. */
  where: () => number
}

/** Where things on the stage are, for whatever is laid over it. */
export interface Layout {
  w: number
  h: number
  /** The one point every strand leaves from. */
  knot: Pt
  /** Where the last bar is drawn. */
  right: number
  /** The room to the right of the strands, where one strand's consequence opens. */
  panelLeft: number
  panelWidth: number
}

export interface UniverseProps {
  /** The rules to draw, each with its account history. */
  lines: readonly Line[]
  /** The bars every line shares: the playhead always rests on one of them. */
  grid: readonly LinePoint[]
  /** What every rule started with. */
  start: number
  /** The playhead moves on its own only while this is 'running'. */
  phase: Phase
  onPhase: (phase: Phase) => void
  /** How many times faster than its usual pace the playhead runs. */
  speed: number
  onAt: (at: At) => void
  /** The strand the reader has pulled forward. */
  picked: string | null
  onPick: (name: string | null) => void
  /** What each rule does differently, to write along its strand. */
  words: Readonly<Record<string, string>>
  /** True while something is open beside the strands, so the readings keep clear of it. */
  beside: boolean
  /** How many changes wait at the knot as buds. */
  buds: number
  /** The fills and the deepest moment of the reader's own plan, where its saved replay records them. */
  record?: OwnRecord | null
  /** Told the bar the playhead rests on when that bar holds a fill or the deepest moment, and null when it leaves. */
  onMoment?: (index: number | null) => void
  label: string
  children?: (layout: Layout) => ReactNode
}

const TOP = 30
const AXIS = 52
const TAG_GAP = 21
const TAG_WIDTH = 214
const RING_WIDTH = TAG_WIDTH - 14
const SLACK = 3
/** The playhead crosses the 30 days in this many seconds at its usual pace. */
const RUN_SECONDS = 6
/** Strands come to rest one after another once the playhead arrives. */
const REEL_EACH = 0.07
const REEL_FOR = 0.2

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** Moves a spring through the time that really passed, in steps small enough to stay steady on a slow frame. */
const advance = (spring: Spring, seconds: number) => {
  for (let left = seconds; left > 1e-4; left -= 1 / 60) spring.step(Math.min(left, 1 / 60))
}
const smooth = (t: number) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u) }

/** Where the i-th bud sits: just under the knot, where no strand passes. */
export const budPlace = (knot: Pt, i: number): Pt => [knot[0] - 8 - i * 12, knot[1] + 48 + i * 30]

function useSize<T extends Element>() {
  const ref = useRef<T | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const r = el.getBoundingClientRect()
      setSize((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }))
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

const distance = (p: Pt, a: Pt, b: Pt) => {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1)
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t)
}

interface Given { hx: number; time: number; index: number; at: At; tips: number[]; values: number[]; of: unknown }
interface TagMotion { off: Spring; reading: boolean; fade: number; backing: string }

/**
 * The same starting money at the same starting moment, and one strand for every rule the server
 * compared. Ahead of the playhead a strand is pencil: alive, relaxed, not pretending to know.
 * Behind it the strand is ink on the exact account values the server sent. One playhead cuts
 * every strand at the same moment, and each carries its name and its gain or loss there.
 */
export const Universe = forwardRef<UniverseHandle, UniverseProps>(function Universe(
  { lines, grid, start, phase, onPhase, speed, onAt, picked, onPick, words, beside, buds, record, onMoment, label, children }, handle,
) {
  const [box, { w, h }] = useSize<HTMLDivElement>()
  const svg = useRef<SVGSVGElement>(null)
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const still = useReducedMotion()
  const [near, setNear] = useState<string | null>(null)
  const last = grid.length - 1

  const g = useMemo(() => {
    const first = grid[0]
    const final = grid[grid.length - 1]
    if (!first || !final || final.time <= first.time || w < 240 || h < 200) return null
    const t0 = first.time
    const t1 = final.time
    const zone = clamp(w * 0.27, 320, 400)
    const x0 = clamp(w * 0.125, 150, 190)
    const right = w - zone
    let min = start
    let max = start
    for (const line of lines) for (const p of line.points) { if (p.value < min) min = p.value; if (p.value > max) max = p.value }
    let up = max - start
    let down = start - min
    // A set of flat lines still needs a scale: one dollar, centred on them.
    if (up + down < 1) { up = 0.5; down = 0.5 }
    // The starting level stays near the middle, so the strands can open both ways from the knot.
    up = Math.max(up, down * 0.45)
    down = Math.max(down, up * 0.45)
    const hi = start + up * 1.1
    const lo = start - down * 1.1
    const top = TOP
    const bottom = h - AXIS
    const x = (t: number) => x0 + ((t - t0) / (t1 - t0)) * (right - x0)
    const y = (v: number) => top + ((hi - v) / (hi - lo)) * (bottom - top)
    const tInv = (px: number) => t0 + ((clamp(px, x0, right) - x0) / (right - x0)) * (t1 - t0)
    const columns = Math.max(1, Math.round(right - x0))
    const ordered = [...lines].filter((l) => l.points.length > 1).sort((a, b) => a.order - b.order)
    const slots = fanSlots(ordered)
    const gap = ordered.length > 1 ? (bottom - top - 28) / (ordered.length - 1) : 0
    const strands = ordered.map((line, i) => ({
      line,
      d: exactPath(reduce(line.points, t0, t1, columns).map((p) => [x(p.time), y(p.value)] as Pt)),
      slot: ordered.length > 1 ? top + 14 + slots[i]! * gap : y(start),
    }))
    const panelWidth = zone - 44
    return { t0, t1, x0, right, fan: right + 26, top, bottom, x, y, tInv, strands, zy: y(start), panelWidth, panelLeft: w - 24 - panelWidth }
  }, [lines, grid, start, w, h])

  // One pencil line per rule, kept for as long as the rule is on the stage.
  const pencils = useRef(new Map<string, LivingLine>())
  const stems = useRef<LivingLine[]>([])
  const pencilOf = (name: string, seed: number, from: Pt, to: Pt) => {
    let line = pencils.current.get(name)
    if (!line) {
      line = new LivingLine({ n: 44, stiffness: 96, damping: 8, tension: 380, viscosity: 14, breath: 2.3, pinned: true, seed })
      // A strand exists as a shape from the moment it is on the stage: the frame loop takes it from here.
      line.setTarget(strand(from, to, line.n), { immediate: true })
      pencils.current.set(name, line)
    }
    line.still = still
    return line
  }
  while (stems.current.length < buds) stems.current.push(new LivingLine({ n: 12, stiffness: 120, damping: 5, breath: 1.2, seed: 40 + stems.current.length }))
  for (const stem of stems.current) stem.still = still

  const head = useRef(phase === 'done' ? Math.max(0, last) : 0)
  /** Seconds since the playhead arrived at the end, while the loose ends are being drawn in. */
  const reel = useRef<number | null>(null)
  const completed = useRef(phase === 'done')
  const given = useRef<Given | null>(null)
  const order = useRef<number[]>([])
  const motions = useRef(new Map<string, TagMotion>())
  const eases = useRef(new Map<string, Spring>())
  const told = useRef<At | null>(null)
  const scrubbing = useRef(false)
  const pointer = useRef<{ at: Pt | null; down: string | null; from: Pt | null }>({ at: null, down: null, from: null })

  const live = useRef({ near, picked, beside, phase, speed, onPhase, onAt, onPick, onMoment, still })
  live.current = { near, picked, beside, phase, speed, onPhase, onAt, onPick, onMoment, still }
  // The bars that hold something of the reader's own plan to stop at.
  const notable = useMemo(() => new Set([...(record?.fills.map((f) => f.index) ?? []), ...(record?.deepest == null ? [] : [record.deepest])]), [record])
  const moment = useRef<number | null>(null)
  const records = useRef<SVGGElement>(null)

  const root = useRef<HTMLDivElement | null>(null)
  const clip = useRef<SVGRectElement>(null)
  const hair = useRef<SVGGElement>(null)
  const stamp = useRef<SVGTextElement>(null)
  const grip = useRef<SVGGElement>(null)
  const slider = useRef<SVGRectElement>(null)
  const leader = useRef<SVGPathElement>(null)
  const tags = useRef(new Map<string, SVGGElement>())

  useImperativeHandle(handle, () => ({
    rewind: () => {
      reel.current = null
      head.current = live.current.still ? Math.max(0, last) : 0
    },
    finish: () => {
      reel.current = null
      head.current = Math.max(0, last)
    },
    seek: (index) => take(index),
    where: () => Math.round(head.current),
  }))

  // A playhead the reader has not moved follows the phase it is given.
  useEffect(() => {
    if (phase === 'done' && !completed.current) head.current = Math.max(0, last)
  }, [phase, last])

  /** The reader takes the playhead: a run stops where they put it, and can be carried on from there. */
  const take = (index: number) => {
    reel.current = null
    head.current = clamp(index, 0, Math.max(0, last))
    const now = live.current.phase
    if (head.current < last && (now === 'running' || (now === 'ready' && head.current > 0))) live.current.onPhase('paused')
  }

  /** The rule whose strand passes closest to a point on the stage, if any passes near it. */
  const strandAt = (p: Pt): string | null => {
    const state = given.current
    if (!g || !state || state.of !== g.strands) return null
    let best: string | null = null
    let reach = 13
    for (const s of g.strands) {
      let d = Infinity
      if (state.at !== 'start' && p[0] >= g.x0 && p[0] <= state.hx) {
        d = Math.abs(g.y(valueAt(s.line, g.tInv(p[0]))) - p[1])
      } else if (state.at !== 'end') {
        const pencil = pencils.current.get(s.line.name)
        const points = pencil && !pencil.ink ? pencil.points() : []
        for (let i = 1; i < points.length; i++) d = Math.min(d, distance(p, points[i - 1]!, points[i]!))
      }
      if (d < reach) { reach = d; best = s.line.name }
    }
    return best
  }

  const before = useRef(0)
  useFrame((dt, now) => {
    if (!g) return
    // The run keeps to the clock, but never jumps more than a tenth of a second in one frame: on a
    // slow machine it takes a little longer instead of leaving the pencil behind.
    const passed = before.current ? clamp(now - before.current, 0, 0.1) : dt
    before.current = now
    if (live.current.phase === 'running' && reel.current === null && head.current < last) {
      head.current = Math.min(last, head.current + (passed * live.current.speed * last) / RUN_SECONDS)
      if (head.current >= last) reel.current = 0
    } else if (reel.current !== null) {
      reel.current += passed
    }
    show(passed)
    give(passed)
  })

  /** This frame's shapes for the pencil strands. They are drawn on the next frame, and `show` waits for that. */
  function give(dt: number) {
    if (!g) return
    const { near: nearNow, picked: pickedNow, still: stillNow } = live.current
    const f = clamp(head.current, 0, Math.max(0, last))
    const i = Math.min(Math.max(0, last - 1), Math.floor(f))
    const time = f >= last ? grid[last]!.time : grid[i]!.time + (grid[i + 1]!.time - grid[i]!.time) * (f - i)
    const hx = g.x(time)
    const reeling = reel.current !== null && !stillNow
    const at: At = f <= 0 ? 'start' : f >= last && !reeling ? 'end' : 'mid'
    // As the playhead nears the end the loose ends are drawn in towards what the strand is really worth.
    const pull = smooth(((last ? f / last : 1) - 0.62) / 0.38)
    const anyTight = Boolean(nearNow || pickedNow)
    const tips: number[] = []
    const values: number[] = []
    g.strands.forEach((s, k) => {
      const name = s.line.name
      const value = f >= last ? s.line.points[s.line.points.length - 1]!.value : valueAt(s.line, time)
      const tip = g.y(value)
      tips.push(tip)
      values.push(value)
      const pencil = pencils.current.get(name)
      if (!pencil) return
      if (at === 'end') { if (!pencil.ink) pencil.toInk(); return }
      const tight = nearNow === name || pickedNow === name
      let ease = eases.current.get(name)
      if (!ease) { ease = new Spring(0.5, { stiffness: 120, damping: 15 }); eases.current.set(name, ease) }
      ease.target = tight ? 0.12 : anyTight ? 0.6 : 0.5
      if (stillNow) ease.set(ease.target); else advance(ease, dt)
      pencil.breath = tight ? 0.6 : 2.3
      pencil.setTarget(strand([hx, tip], [g.fan, s.slot + (tip - s.slot) * pull], pencil.n, clamp(ease.value, 0.05, 0.7)))
      pencil.grow = reeling ? 1 - clamp((reel.current! - k * REEL_EACH) / REEL_FOR, 0, 1) : 1
    })
    stems.current.slice(0, buds).forEach((stem, k) => {
      // Once the run is over nothing on the stage moves, the stems of the buds included.
      stem.breath = at === 'end' ? 0 : 1.2
      stem.setTarget(strand([g.x0, g.zy], budPlace([g.x0, g.zy], k), stem.n, 0.2))
    })
    if (reeling && reel.current! > REEL_FOR + g.strands.length * REEL_EACH) reel.current = null
    given.current = { hx, time, index: Math.round(f), at, tips, values, of: g.strands }
  }

  /** Everything that rides the playhead, placed where the strands were drawn this frame. */
  function show(dt: number) {
    const state = given.current
    // What was worked out last frame is for the strands that were on the stage then: after a strand
    // is hidden or shown, this waits one frame for figures that match.
    if (!g || !state || state.of !== g.strands) return
    const { beside: besideNow, picked: pickedNow, still: stillNow } = live.current
    const { hx, at } = state
    const el = root.current
    if (el && el.dataset.head !== at) el.dataset.head = at
    clip.current?.setAttribute('width', (at === 'end' ? w : Math.max(0, hx)).toFixed(1))
    hair.current?.setAttribute('transform', `translate(${hx.toFixed(1)} 0)`)
    grip.current?.setAttribute('transform', `translate(${hx.toFixed(1)} ${(g.bottom + 22).toFixed(1)})`)
    if (stamp.current) {
      const text = utcStamp(state.time)
      if (stamp.current.textContent !== text) stamp.current.textContent = text
      stamp.current.setAttribute('x', (clamp(hx, g.x0 + 60, g.right - 60) - hx).toFixed(1))
    }
    if (slider.current) {
      const index = String(state.index)
      if (slider.current.getAttribute('aria-valuenow') !== index) {
        slider.current.setAttribute('aria-valuenow', index)
        slider.current.setAttribute('aria-valuetext', `${utcStamp(state.time)}. ${g.strands.map((s, k) => `${s.line.label} ${usd(state.values[k])}`).join(', ')}`)
      }
    }

    const reading = at !== 'start'
    order.current = reading ? keepOrder(order.current, state.tips, SLACK) : []
    const placed = reading ? placeLabels(order.current, state.tips, g.top + 8, g.bottom - 6, TAG_GAP) : []
    const left = besideNow && (reading ? hx : g.fan) + TAG_WIDTH + 14 > g.panelLeft
    g.strands.forEach((s, k) => {
      const name = s.line.name
      const tag = tags.current.get(name)
      if (!tag) return
      let m = motions.current.get(name)
      if (!m) {
        m = { off: new Spring(0, { stiffness: 260, damping: 22 }), reading, fade: 1, backing: '' }
        motions.current.set(name, m)
      }
      // A name waits at the end of its pencil strand; once the playhead moves it rides the playhead,
      // exactly on the strand's value there. Between the two places it fades out and in, it does not fly.
      if (m.reading !== reading) {
        m.reading = reading
        m.fade = stillNow ? 1 : 0
        m.off.set(reading ? placed[k]! - state.tips[k]! : 0)
      }
      const tx = reading ? hx : g.fan
      const ty = reading ? state.tips[k]! : s.slot
      const off = reading ? placed[k]! - state.tips[k]! : 0
      if (stillNow) m.off.set(off); else { m.off.target = off; advance(m.off, dt) }
      if (m.fade < 1 || tag.style.opacity) {
        m.fade = Math.min(1, m.fade + dt / 0.22)
        tag.style.opacity = m.fade < 1 ? m.fade.toFixed(2) : ''
      }
      tag.setAttribute('transform', `translate(${tx.toFixed(1)} ${ty.toFixed(1)})`)
      const body = tag.children[2] as SVGGElement | undefined
      const tick = tag.children[1] as SVGLineElement | undefined
      const side = left ? -1 : 1
      body?.setAttribute('transform', `translate(${side * 16} ${m.off.value.toFixed(1)})`)
      if (tag.dataset.side !== (left ? 'left' : 'right')) tag.dataset.side = left ? 'left' : 'right'
      tick?.setAttribute('x1', String(side * 5))
      tick?.setAttribute('x2', String(side * 13))
      tick?.setAttribute('y2', m.off.value.toFixed(1))
      const text = reading ? signed(at === 'end' ? s.line.pnl : state.values[k]! - start) : ''
      const value = tag.querySelector('.uni-tag-value')
      if (value && value.textContent !== text) value.textContent = text
      // The words sit on a strip of paper as wide as they are, judged from their length so that nothing is measured per frame.
      const width = Math.min(RING_WIDTH, 13 + s.line.label.length * 7.5 + (text ? 9 + text.length * 8.4 : 0))
      const backing = `${left ? 6 - width : -6}|${width}`
      if (m.backing !== backing) {
        m.backing = backing
        const paper = body?.firstElementChild
        paper?.setAttribute('x', (left ? 6 - width : -6).toFixed(1))
        paper?.setAttribute('width', width.toFixed(1))
      }
    })

    if (leader.current) {
      const k = g.strands.findIndex((s) => s.line.name === pickedNow)
      const from: Pt | null = k < 0 ? null : reading ? [hx, state.tips[k]!] : [g.fan, g.strands[k]!.slot]
      const d = from && besideNow
        ? `M${(from[0] + 7).toFixed(1)} ${from[1].toFixed(1)}C${(from[0] + 60).toFixed(1)} ${from[1].toFixed(1)} ${(g.panelLeft - 70).toFixed(1)} ${TOP + 36} ${(g.panelLeft - 8).toFixed(1)} ${TOP + 36}`
        : ''
      if (leader.current.getAttribute('d') !== d) leader.current.setAttribute('d', d)
    }

    // A fill is on the page from the bar it happened in, and not before the playhead has reached it.
    if (records.current) {
      for (const el of records.current.children) {
        const mark = el as SVGElement
        const seen = at === 'end' || state.index >= Number(mark.dataset.index) ? 'visible' : ''
        if (mark.style.visibility !== seen) mark.style.visibility = seen
      }
    }
    // While the run plays the playhead only passes these bars; it is said to be on one when it rests there.
    const on = live.current.phase !== 'running' && notable.has(state.index) ? state.index : null
    if (on !== moment.current) {
      moment.current = on
      live.current.onMoment?.(on)
    }

    if (told.current !== at && reel.current === null) {
      told.current = at
      if (at === 'end') completed.current = true
      live.current.onAt(at)
      if (at === 'end' && live.current.phase !== 'done') live.current.onPhase('done')
    }
  }

  const seek = (e: PointerEvent<SVGRectElement>) => {
    if (!g || !svg.current) return
    take(nearestIndex(grid, g.tInv(toSvg(svg.current, e.clientX, e.clientY)[0])))
  }
  const key = (e: KeyboardEvent<SVGRectElement>) => {
    // One press moves about a sixtieth of the window; Shift moves a single bar.
    const index = Math.round(head.current)
    const step = e.shiftKey ? 1 : Math.max(1, Math.round(grid.length / 60))
    const to = { ArrowLeft: index - step, ArrowRight: index + step, PageDown: index - step * 10, PageUp: index + step * 10, Home: 0, End: last }[e.key]
    if (to === undefined) return
    e.preventDefault()
    take(to)
  }

  const overStrands = (e: PointerEvent<SVGSVGElement>) => !(e.target as Element).closest('.uni-tag, .lab-scrub')
  const move = (e: PointerEvent<SVGSVGElement>) => {
    if (!svg.current || scrubbing.current) return
    const p = toSvg(svg.current, e.clientX, e.clientY)
    const before = pointer.current.at
    pointer.current.at = p
    if (before) {
      // Pencil can be caught and carried; a strand held by the pointer follows it further.
      for (const [name, pencil] of pencils.current) pencil.pluck(p[0], p[1], p[0] - before[0], p[1] - before[1], 80, pointer.current.down === name ? 1 : 0.5, 5)
      for (const stem of stems.current) stem.pluck(p[0], p[1], p[0] - before[0], p[1] - before[1], 40)
    }
    const name = overStrands(e) ? strandAt(p) : null
    if (name !== live.current.near) setNear(name)
  }
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (!svg.current || !overStrands(e)) return
    const p = toSvg(svg.current, e.clientX, e.clientY)
    pointer.current.down = strandAt(p)
    pointer.current.from = p
  }
  const up = () => {
    const name = pointer.current.down
    pointer.current.down = null
    if (name) live.current.onPick(live.current.picked === name ? null : name)
  }

  const toneOf = (line: Line) => (line.name === picked ? 'main' : line.current ? 'yours' : 'other')
  const rank = { other: 0, yours: 1, main: 2 }
  const drawn = g ? [...g.strands].sort((a, b) => rank[toneOf(a.line)] - rank[toneOf(b.line)]) : []
  // Rules that left the stage give their pencil back.
  if (g) for (const name of [...pencils.current.keys()]) if (!g.strands.some((s) => s.line.name === name)) { pencils.current.delete(name); motions.current.delete(name); eases.current.delete(name) }

  // The reader's own strand, while it is on the stage: its fills are marked on it.
  const own = g?.strands.find((s) => s.line.current)?.line ?? null
  const layout: Layout | null = g ? { w, h, knot: [g.x0, g.zy], right: g.right, panelLeft: g.panelLeft, panelWidth: g.panelWidth } : null
  const weeks = g ? [7, 14, 21].map((d) => g.t0 + d * 86400).filter((t) => t < g.t1 - 3 * 86400) : []

  return (
    <div
      className={`uni${picked ? ' has-main' : ''}`}
      ref={(el) => { box.current = el; root.current = el }}
      data-head={phase === 'done' ? 'end' : 'start'}
    >
      {g && (
        <svg ref={svg} viewBox={`0 0 ${w} ${h}`} role="group" aria-label={label} onPointerMove={move} onPointerDown={down} onPointerUp={up} onPointerLeave={() => { pointer.current.at = null; pointer.current.down = null; setNear(null) }}>
          <clipPath id={`${uid}-clip`}><rect ref={clip} x={0} y={0} width={phase === 'done' ? w : 0} height={h} /></clipPath>

          <path className="uni-level" d={`M${g.x0} ${g.zy.toFixed(1)}H${g.right.toFixed(1)}`} />
          <g className="uni-axis" aria-hidden="true">
            <path d={`M${g.x0} ${g.bottom + 22}H${g.right.toFixed(1)}`} />
            <text x={g.x0} y={g.bottom + 47}>{utcDay(g.t0)}</text>
            {weeks.map((t) => (
              <g key={t}>
                <path d={`M${g.x(t).toFixed(1)} ${g.bottom + 18}v8`} />
                <text x={g.x(t)} y={g.bottom + 47} textAnchor="middle">{utcDay(t).slice(5)}</text>
              </g>
            ))}
            <text x={g.right} y={g.bottom + 47} textAnchor="end">{utcDay(g.t1)} UTC</text>
          </g>
          <text className="uni-level-name" x={g.right - 6} y={g.zy + 15} textAnchor="end" aria-hidden="true">the starting level: no gain, no loss</text>
          <g className="uni-origin">
            <text x={g.x0 - 16} y={g.zy - 26} textAnchor="end" className="uni-origin-money">{usd(start)}</text>
            <text x={g.x0 - 16} y={g.zy - 9} textAnchor="end">of test money each,</text>
            <text x={g.x0 - 16} y={g.zy + 8} textAnchor="end">from {utcDay(g.t0)} UTC</text>
          </g>

          <g className="uni-stems" aria-hidden="true">
            {stems.current.slice(0, buds).map((stem, k) => <LinePath key={k} line={stem} className="uni-stem" />)}
          </g>

          <g className="uni-inks" clipPath={`url(#${uid}-clip)`}>
            {drawn.map((s) => (
              <path key={s.line.name} className={`line uni-strand ${toneOf(s.line)}${near === s.line.name ? ' is-near' : ''}`} data-matter="ink" data-series={s.line.name} d={s.d} />
            ))}
          </g>
          <g className="uni-pencils">
            {drawn.map((s) => (
              <LinePath
                key={s.line.name}
                id={`${uid}-${s.line.order}`}
                line={pencilOf(s.line.name, 3 + s.line.order * 7, [g.x0, g.zy], [g.fan, s.slot])}
                className={`uni-strand uni-pencil ${toneOf(s.line)}${near === s.line.name ? ' is-near' : ''}`}
                data-strand={s.line.name}
              />
            ))}
          </g>
          <g className="uni-alongs" aria-hidden="true">
            {g.strands.map((s) => (
              <text key={s.line.name} className={`uni-along ${toneOf(s.line)}${near === s.line.name ? ' is-near' : ''}`}>
                <textPath href={`#${uid}-${s.line.order}`} startOffset="46%">
                  {figureParts(words[s.line.name] ?? '').map((part, i) => <tspan key={i} dy={i === 0 ? -8 : undefined} className={part.figure ? 'uni-figure' : undefined}>{part.text}</tspan>)}
                </textPath>
              </text>
            ))}
          </g>

          {own && record && (
            <g ref={records} className="uni-records" aria-hidden="true">
              {record.deepest !== null && grid[record.deepest] && (
                <path className="uni-deepest" data-index={record.deepest} d={`M${g.x(grid[record.deepest]!.time).toFixed(1)} ${(g.y(valueAt(own, grid[record.deepest]!.time)) + 11).toFixed(1)}v16`} />
              )}
              {record.fills.map((fill, i) => grid[fill.index] && (
                <g key={i} className={`uni-fill ${fill.side}`} data-index={fill.index} transform={`translate(${g.x(grid[fill.index]!.time).toFixed(1)} ${g.y(valueAt(own, grid[fill.index]!.time)).toFixed(1)})`}>
                  <circle className="uni-fill-ring" r={7} />
                  <circle className="uni-fill-dot" r={2.6} />
                </g>
              ))}
            </g>
          )}

          <circle className="uni-knot" cx={g.x0} cy={g.zy} r={5.5} />
          <path ref={leader} className="uni-leader" aria-hidden="true" />

          <g ref={hair} className="uni-hair" aria-hidden="true">
            <line y1={TOP - 12} y2={g.bottom + 22} />
            <text ref={stamp} y={12} textAnchor="middle" />
          </g>

          <g className="uni-tags">
            {g.strands.map((s) => (
              <g
                key={s.line.name}
                ref={(el) => { if (el) tags.current.set(s.line.name, el); else tags.current.delete(s.line.name) }}
                className={`uni-tag ${toneOf(s.line)}${near === s.line.name ? ' is-near' : ''}`}
                data-label={s.line.name}
                role="button"
                tabIndex={0}
                aria-pressed={picked === s.line.name}
                aria-label={picked === s.line.name ? `Put ${s.line.label} back` : `Pull ${s.line.label} forward`}
                onClick={() => onPick(picked === s.line.name ? null : s.line.name)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(picked === s.line.name ? null : s.line.name) } }}
                onPointerEnter={() => setNear(s.line.name)}
              >
                <circle className="uni-tag-dot" r={4} />
                <line className="uni-tag-tick" y1={0} />
                <g className="uni-tag-body">
                  <rect className="uni-tag-ring" x={-6} y={-10} width={RING_WIDTH} height={20} rx={4} />
                  <text y={5}><tspan className="uni-tag-name">{s.line.label}</tspan><tspan className="uni-tag-value" dx={7} /></text>
                </g>
              </g>
            ))}
          </g>

          <rect
            ref={slider}
            className="lab-scrub"
            x={g.x0 - 14}
            y={g.bottom + 4}
            width={g.right - g.x0 + 28}
            height={AXIS - 14}
            rx={6}
            role="slider"
            tabIndex={0}
            aria-label="Moment in the replay"
            aria-valuemin={0}
            aria-valuemax={last}
            aria-valuenow={phase === 'done' ? last : 0}
            onPointerDown={(e) => { scrubbing.current = true; e.currentTarget.setPointerCapture(e.pointerId); seek(e) }}
            onPointerMove={(e) => { if (scrubbing.current) seek(e) }}
            onPointerUp={() => { scrubbing.current = false }}
            onPointerCancel={() => { scrubbing.current = false }}
            onKeyDown={key}
          />
          <g ref={grip} className="uni-grip" aria-hidden="true">
            <circle r={10} />
            <path d="M-3 -4v8M3 -4v8" />
          </g>
        </svg>
      )}
      {layout && children?.(layout)}
    </div>
  )
})
