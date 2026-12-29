import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Point } from '@/lib/rule'
import type { MarkKind } from './Mark'
import { usd, utcClock, utcDay } from '@/lib/format'

export interface CurveDot {
  time: number
  price: number
  kind: MarkKind
  pulse?: boolean
  title?: string
  /** The mark lands once when it first appears, as a record being stamped. */
  stamp?: boolean
}
/** A stretch of the pencil rule line, in time, at one price level. */
export interface CurveSegment { from: number; to: number; level: number }
export interface CurveHandle {
  level: number
  text: string
  label: string
  valueNow: number
  valueText: string
  onDrag: (level: number, done: boolean) => void
  onNudge: (direction: 1 | -1) => void
}

interface Props {
  points: readonly Point[]
  segments?: readonly CurveSegment[]
  /** One rule level per point, drawn as a stepped pencil line. */
  stepLine?: readonly number[]
  dots?: readonly CurveDot[]
  /** Ink is drawn up to this time; the rest stays as a faint trace. */
  playhead?: number | null
  /** How the playhead shows: a vertical line with a tip on the price, or only the tip, like a pen on the line. */
  head?: 'line' | 'pen'
  /**
   * The rule line as agreed: solid ink instead of pencil dashes. 'draw' inks it once along its
   * length over the pencil, for the moment a rule is confirmed.
   */
  ruleInk?: boolean | 'draw'
  onScrub?: (time: number) => void
  handle?: CurveHandle | null
  drawIn?: boolean
  label: string
  endLabel?: string
  axis?: 'clock' | 'day' | 'none'
  /** Space kept clear on the left and right of the line itself. */
  inset?: number
  /** The line runs edge to edge while its labels stay on the page's text column. */
  bleed?: boolean
}

const PAD_TOP = 18
const PAD_BOTTOM = 26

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

/** Returns the previous value while the new one has the same content, so memos keyed on it hold. */
function useSameContent<T>(value: T, same: (a: T, b: T) => boolean): T {
  const kept = useRef(value)
  if (kept.current !== value && !same(kept.current, value)) kept.current = value
  return kept.current
}

function sameNumbers(a: readonly number[] | undefined, b: readonly number[] | undefined) {
  if (!a || !b || a.length !== b.length) return a === b
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameSegments(a: readonly CurveSegment[] | undefined, b: readonly CurveSegment[] | undefined) {
  if (!a || !b || a.length !== b.length) return a === b
  for (let i = 0; i < a.length; i++) {
    const p = a[i]!
    const q = b[i]!
    if (p.from !== q.from || p.to !== q.to || p.level !== q.level) return false
  }
  return true
}

/** A key per dot that survives dots being added or removed around it. */
function dotKeys(dots: readonly CurveDot[]): [string, CurveDot][] {
  const seen = new Map<string, number>()
  return dots.map((dot) => {
    const base = `${dot.time}:${dot.kind}:${dot.price}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return [n ? `${base}:${n}` : base, dot]
  })
}

/**
 * The one curve. Time and price keep their true positions: x is linear in time,
 * y is linear in price, and nothing is smoothed.
 */
export function Curve({ points, segments, stepLine, dots, playhead, head = 'line', ruleInk, onScrub, handle, drawIn, label, endLabel, axis = 'day', inset = 0, bleed }: Props) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const clip = useId()
  const frozen = useRef<{ lo: number; hi: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  // Parents often pass freshly built arrays with the same content; these keep their identity so
  // that moving a pointer does not rebuild the paths.
  const steadySegments = useSameContent(segments, sameSegments)
  const steadySteps = useSameContent(stepLine, sameNumbers)

  const extent = useMemo(() => {
    if (points.length < 2) return null
    let min = Infinity
    let max = -Infinity
    for (const p of points) { if (p.price < min) min = p.price; if (p.price > max) max = p.price }
    // The closing label sits above the highest recent price so it never crosses the line.
    let recent = -Infinity
    for (let i = Math.floor(points.length * 0.84); i < points.length; i++) recent = Math.max(recent, points[i]!.price)
    return { min, max, recent, t0: points[0]!.time, t1: points[points.length - 1]!.time }
  }, [points])

  const handleLevel = handle ? handle.level : null
  const domain = useMemo(() => {
    if (!extent) return null
    const range = Math.max(extent.max - extent.min, extent.max * 0.002)
    let lo = extent.min
    const floor = extent.min - range * 0.7
    for (const seg of steadySegments ?? []) if (seg.level < lo) lo = Math.max(floor, seg.level)
    for (const v of steadySteps ?? []) if (v < lo) lo = Math.max(floor, v)
    if (handleLevel !== null && handleLevel < lo) lo = Math.max(floor, handleLevel)
    // While the handle is held the scale stays put, so the line does not slide under the hand.
    if (dragging && frozen.current) return frozen.current
    const next = { lo: lo - range * 0.04, hi: extent.max + range * 0.04 }
    const before = frozen.current
    frozen.current = before && before.lo === next.lo && before.hi === next.hi ? before : next
    return frozen.current
  }, [extent, steadySegments, steadySteps, handleLevel, dragging])

  const geometry = useMemo(() => {
    if (!extent || !domain || w < 10 || h < 10) return null
    const { t0, t1, min, max } = extent
    const left = inset
    const right = w - inset
    const x = (t: number) => left + ((t - t0) / (t1 - t0)) * (right - left)
    const y = (p: number) => PAD_TOP + ((domain.hi - p) / (domain.hi - domain.lo)) * (h - PAD_TOP - PAD_BOTTOM)
    const yInv = (py: number) => domain.hi - ((py - PAD_TOP) / (h - PAD_TOP - PAD_BOTTOM)) * (domain.hi - domain.lo)
    const tInv = (px: number) => t0 + (Math.min(right, Math.max(left, px)) - left) / (right - left) * (t1 - t0)
    let d = ''
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!
      d += (i ? 'L' : 'M') + x(p.time).toFixed(1) + ' ' + y(p.price).toFixed(1)
    }
    // The rule line, one stroke per stretch in the order a pen would draw them, with each
    // stroke's share of the whole length so that inking can run through them in turn.
    const strokes: { d: string; span: number }[] = []
    for (const seg of steadySegments ?? []) {
      strokes.push({ d: `M${x(seg.from).toFixed(1)} ${y(seg.level).toFixed(1)}H${x(seg.to).toFixed(1)}`, span: Math.abs(x(seg.to) - x(seg.from)) })
    }
    if (steadySteps && steadySteps.length === points.length) {
      let step = ''
      for (let i = 0; i < points.length; i++) {
        const px = x(points[i]!.time).toFixed(1)
        const py = y(steadySteps[i]!).toFixed(1)
        step += i ? `H${px}V${py}` : `M${px} ${py}`
      }
      strokes.push({ d: step, span: right - left })
    }
    const whole = strokes.reduce((sum, stroke) => sum + stroke.span, 0) || 1
    let before = 0
    const rules = strokes.map((stroke) => {
      const from = before / whole
      before += stroke.span
      return { d: stroke.d, from, share: stroke.span / whole }
    })
    const gutter = bleed ? Math.min(56, Math.max(20, w * 0.04)) : 0
    return { x, y, yInv, tInv, d, rule: strokes.map((stroke) => stroke.d).join(''), rules, min, max, t0, t1, left, right, domain, labelLeft: left + gutter + 2, labelRight: right - gutter - 2, recentY: y(extent.recent) }
  }, [points, steadySegments, steadySteps, extent, domain, w, h, inset, bleed])

  const local = (e: PointerEvent<Element>) => {
    const box = ref.current!.getBoundingClientRect()
    return { px: e.clientX - box.left, py: e.clientY - box.top }
  }

  const scrubbing = useRef(false)
  const scrub = (e: PointerEvent<SVGRectElement>) => {
    if (!geometry || !onScrub) return
    onScrub(geometry.tInv(local(e).px))
  }

  const handleMove = (e: PointerEvent<SVGGElement>, done: boolean) => {
    if (!geometry || !handle) return
    const { py } = local(e)
    const clamped = Math.min(h - PAD_BOTTOM, Math.max(PAD_TOP, py))
    handle.onDrag(geometry.yInv(clamped), done)
  }
  const handleKey = (e: KeyboardEvent<SVGGElement>) => {
    if (!handle) return
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); handle.onNudge(-1) }
    if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); handle.onNudge(1) }
  }

  const g = geometry
  const last = points[points.length - 1]
  const headT = g && playhead != null ? Math.min(g.t1, Math.max(g.t0, playhead)) : null
  const headX = g && headT !== null ? g.x(headT) : null
  // Where the pen is on the line: the price at the playhead, between the two points around it.
  let headY: number | null = null
  if (g && headT !== null) {
    let lo = 0
    let hi = points.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (points[mid]!.time <= headT) lo = mid
      else hi = mid
    }
    const a = points[lo]!
    const b = points[hi]!
    const k = b.time === a.time ? 0 : (headT - a.time) / (b.time - a.time)
    headY = g.y(a.price + (b.price - a.price) * Math.min(1, Math.max(0, k)))
  }
  const fmtT = axis === 'clock' ? utcClock : utcDay

  return (
    <div className="curve" ref={ref} style={{ height: '100%' }}>
      {g && (
        <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
          {headX !== null && (
            <clipPath id={clip}><rect x={0} y={0} width={Math.max(0, headX)} height={h} /></clipPath>
          )}
          {g.rule && ruleInk !== true && <path className="rule-line" d={g.rule} />}
          {g.rule && ruleInk === true && <path className="rule-line inked" d={g.rule} />}
          {ruleInk === 'draw' && g.rules.map((stroke) => (
            <path
              key={stroke.d}
              className="rule-line inked m-ink"
              pathLength={1}
              d={stroke.d}
              style={g.rules.length > 1 ? {
                animationDelay: `calc(var(--m-draw) * ${stroke.from.toFixed(4)})`,
                animationDuration: `calc(var(--m-draw) * ${Math.max(0.02, stroke.share).toFixed(4)})`,
                animationTimingFunction: 'linear',
              } : undefined}
            />
          ))}
          {headX !== null && <path className="price ghost" d={g.d} />}
          <path
            className={`price${drawIn && headX === null ? ' draw' : ''}`}
            pathLength={drawIn && headX === null ? 1 : undefined}
            d={g.d}
            clipPath={headX !== null ? `url(#${clip})` : undefined}
          />
          {axis !== 'none' && (
            <g className="axis" aria-hidden="true">
              <text x={g.labelLeft} y={g.y(g.max) - 6}>{usd(g.max)}</text>
              <text x={g.labelLeft} y={Math.min(h - PAD_BOTTOM - 4, g.y(g.min) + 15)}>{usd(g.min)}</text>
              <text x={g.labelLeft} y={h - 6}>{fmtT(g.t0)}</text>
              <text x={g.labelRight} y={h - 6} textAnchor="end">{fmtT(g.t1)}</text>
            </g>
          )}
          {dotKeys(dots ?? []).map(([key, dot]) => {
            if (headX !== null && g.x(dot.time) > headX + 0.5) return null
            const cx = g.x(dot.time)
            const cy = g.y(dot.price)
            return (
              <g key={key} className={dot.stamp ? 'm-stamp' : undefined}>
                {dot.title && <title>{dot.title}</title>}
                {dot.pulse && <circle className="pulse" cx={cx} cy={cy} r={6} fill="none" stroke="#3157f6" strokeWidth={2} />}
                {dot.kind === 'testnet' && <circle cx={cx} cy={cy} r={6} fill="#3157f6" stroke="#fff" strokeWidth={1.5} />}
                {dot.kind === 'simulated' && <circle cx={cx} cy={cy} r={5.5} fill="#e8ecff" stroke="#3157f6" strokeWidth={2} strokeDasharray="3 2" />}
                {dot.kind === 'replay' && <circle cx={cx} cy={cy} r={5.5} fill="#fff" stroke="#3157f6" strokeWidth={2.2} />}
                {dot.kind === 'stopped' && <rect x={cx - 4.5} y={cy - 4.5} width={9} height={9} rx={1.5} fill="#fff" stroke="#171717" strokeWidth={2} />}
                {/* Pencil: something proposed or still waiting, not a record of anything that happened. */}
                {(dot.kind === 'suggestion' || dot.kind === 'waiting') && <circle className="dot-pencil" cx={cx} cy={cy} r={5.5} />}
                {dot.kind === 'watch' && <circle cx={cx} cy={cy} r={4.5} fill="#fff" stroke="#171717" strokeWidth={1.6} />}
                {dot.kind === 'problem' && <path d={`M${cx - 4.5} ${cy - 4.5}l9 9M${cx + 4.5} ${cy - 4.5}l-9 9`} fill="none" stroke="#eb593f" strokeWidth={2.2} strokeLinecap="round" />}
              </g>
            )
          })}
          {headX !== null && head === 'line' && <line x1={headX} x2={headX} y1={PAD_TOP - 8} y2={h - PAD_BOTTOM + 4} stroke="#171717" strokeWidth={1.5} />}
          {headX !== null && headY !== null && <circle className="pen-tip" cx={headX} cy={headY} r={head === 'pen' ? 5 : 4} />}
          {endLabel && last && headX === null && (
            <text
              x={g.labelRight}
              y={w < 560 ? 12 : Math.max(14, g.recentY - 12)}
              textAnchor="end"
              fontSize={14}
              fontWeight={600}
              fill="#171717"
              stroke="#fff"
              strokeWidth={6}
              paintOrder="stroke"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {endLabel}
            </text>
          )}
          {onScrub && (
            <rect
              className="scrub"
              x={g.left}
              y={0}
              width={g.right - g.left}
              height={h}
              fill="transparent"
              onPointerDown={(e) => { scrubbing.current = true; e.currentTarget.setPointerCapture(e.pointerId); scrub(e) }}
              onPointerMove={(e) => { if (scrubbing.current) scrub(e) }}
              onPointerUp={() => { scrubbing.current = false }}
              onPointerCancel={() => { scrubbing.current = false }}
            />
          )}
          {handle && (() => {
            const hy = Math.min(h - PAD_BOTTOM, Math.max(PAD_TOP, g.y(handle.level)))
            const tw = handle.text.length * 9 + 30
            const hx = g.labelRight - tw
            return (
              <g
                className="handle"
                role="slider"
                tabIndex={0}
                aria-label={handle.label}
                aria-orientation="vertical"
                aria-valuenow={handle.valueNow}
                aria-valuetext={handle.valueText}
                onPointerDown={(e) => { setDragging(true); e.currentTarget.setPointerCapture(e.pointerId) }}
                onPointerMove={(e) => { if (dragging) handleMove(e, false) }}
                onPointerUp={(e) => { if (dragging) { handleMove(e, true); setDragging(false) } }}
                onPointerCancel={() => setDragging(false)}
                onKeyDown={handleKey}
              >
                <rect x={hx - 8} y={hy - 24} width={tw + 16} height={48} fill="transparent" />
                <rect x={hx} y={hy - 14} width={tw} height={28} rx={7} fill="#e7ff73" />
                <path d={`M${hx + 10} ${hy - 4}l4 -4 4 4M${hx + 10} ${hy + 4}l4 4 4 -4`} fill="none" stroke="#3157f6" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
                <text x={hx + 25} y={hy + 5} fontSize={15} fontWeight={600} fill="#3157f6" style={{ fontVariantNumeric: 'tabular-nums' }}>{handle.text}</text>
              </g>
            )
          })()}
        </svg>
      )}
    </div>
  )
}
