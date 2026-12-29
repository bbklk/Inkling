import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { dayLabel, type Tape } from '@/lib/replay'

export interface WheelHandle {
  /** Draw the wheel with this bar under its index mark. `speed` is how fast its surface is passing, in px per second. */
  paint(pos: number, speed: number): void
}

export interface WheelProps {
  tape: Tape
  /** The time of every bar, for the dates written on the wheel. */
  times: readonly number[]
  label: string
  valueNow: number
  valueText: string
  disabled?: boolean
  onGrab: () => void
  /** The hand has moved the surface this far since it took hold, in px. Positive is to the right. */
  onTurn: (px: number) => void
  /** Let go, with the speed of the surface under the hand in px per second. */
  onRelease: (pxPerSecond: number) => void
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void
}

const HEIGHT = 60
/** The wheel is a drum seen from the side: its radius as a share of the width that shows. */
const RADIUS = 0.56
/** Dates that can be on the visible part of the drum at once. */
const LABELS = 12
/** How long before letting go the hand's movement still counts as a throw. */
const THROW_MS = 90

/**
 * The jog wheel: a knurled drum with one tick per bar and a longer one, with its date, where a
 * UTC day begins. Ticks crowd together towards its two ends, as they do on a drum that turns
 * away from the eye. It only draws and reports the hand; what the wheel does once let go is
 * decided by its owner.
 */
export const Wheel = forwardRef<WheelHandle, WheelProps>(function Wheel({ tape, times, label, valueNow, valueText, disabled, onGrab, onTurn, onRelease, onKeyDown }, ref) {
  const root = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const fine = useRef<SVGPathElement>(null)
  const coarse = useRef<SVGPathElement>(null)
  const firm = useRef<SVGPathElement>(null)
  const ends = useRef<SVGPathElement>(null)
  const names = useRef<SVGGElement>(null)
  const width = useRef(0)
  const last = useRef({ pos: tape.count - 1, speed: 0 })

  const dates = useMemo(() => tape.days.map((d) => dayLabel(times[d] ?? 0)), [tape, times])
  const isDay = useMemo(() => new Set(tape.days), [tape])
  // Between the bars and the days: every hour when a day has many bars, nothing when it has few.
  const perDay = tape.days.length > 1 ? tape.days[1]! - tape.days[0]! : tape.count
  const every = perDay >= 48 ? Math.round(perDay / 24) : 0

  const paint = (pos: number, speed: number) => {
    last.current = { pos, speed }
    const w = width.current
    if (w < 20 || !fine.current || !coarse.current || !firm.current || !names.current || !ends.current) return
    const cx = w / 2
    const r = w * RADIUS
    const reach = Math.asin(Math.min(0.999, cx / r))
    const span = (reach * r) / tape.barPx
    const from = Math.max(0, Math.ceil(pos - span))
    const to = Math.min(tape.count - 1, Math.floor(pos + span))
    let f = ''
    let c = ''
    let d = ''
    let slot = 0
    const texts = names.current.children
    for (let b = from; b <= to; b++) {
      const angle = ((b - pos) * tape.barPx) / r
      const x = (cx + r * Math.sin(angle)).toFixed(1)
      if (isDay.has(b)) {
        d += `M${x} 7V${HEIGHT - 4}`
        if (slot < LABELS) {
          const text = texts[slot++] as SVGTextElement
          const name = dates[tape.days.indexOf(b)] ?? ''
          if (text.textContent !== name) text.textContent = name
          text.setAttribute('transform', `translate(${(cx + r * Math.sin(angle) + 5).toFixed(1)} 21) scale(${Math.cos(angle).toFixed(3)} 1)`)
          text.removeAttribute('visibility')
        }
      } else if (every && (b - tape.days[0]!) % every === 0) {
        c += `M${x} ${HEIGHT - 22}V${HEIGHT - 4}`
      } else {
        f += `M${x} ${HEIGHT - 15}V${HEIGHT - 4}`
      }
    }
    for (; slot < LABELS; slot++) (texts[slot] as SVGTextElement).setAttribute('visibility', 'hidden')
    // Where the tape ends the drum is bare, and the last bar is marked so the end can be seen coming.
    let e = ''
    for (const b of [0, tape.count - 1]) {
      const angle = ((b - pos) * tape.barPx) / r
      if (Math.abs(angle) < reach) {
        const x = cx + r * Math.sin(angle)
        const out = (b === 0 ? -4 : 4) * Math.cos(angle)
        e += `M${x.toFixed(1)} 4V${HEIGHT - 4}M${(x + out).toFixed(1)} 4V${HEIGHT - 4}`
      }
    }
    fine.current.setAttribute('d', f)
    coarse.current.setAttribute('d', c)
    firm.current.setAttribute('d', d)
    ends.current.setAttribute('d', e)
    // Knurling that passes quickly blurs into a tone, as it does on a real wheel; the days stay readable.
    fine.current.style.opacity = String(Math.min(1, Math.max(0.22, 1.2 - speed / 700)))
  }

  useImperativeHandle(ref, () => ({ paint }), [tape, dates, isDay, every])

  useLayoutEffect(() => {
    const el = svg.current
    if (!el) return
    const measure = () => {
      width.current = el.clientWidth
      el.setAttribute('viewBox', `0 0 ${Math.max(1, width.current)} ${HEIGHT}`)
      paint(last.current.pos, 0)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [tape, dates])

  // ── The hand ──────────────────────────────────────────────────────────────
  const grip = useRef<{ x: number; trail: { t: number; x: number }[] } | null>(null)
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    grip.current = { x: e.clientX, trail: [{ t: e.timeStamp, x: e.clientX }] }
    e.currentTarget.dataset.held = ''
    onGrab()
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const g = grip.current
    if (!g) return
    g.trail.push({ t: e.timeStamp, x: e.clientX })
    while (g.trail.length > 2 && e.timeStamp - g.trail[0]!.t > THROW_MS) g.trail.shift()
    onTurn(e.clientX - g.x)
  }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const g = grip.current
    if (!g) return
    grip.current = null
    delete e.currentTarget.dataset.held
    const first = g.trail[0]!
    const end = g.trail[g.trail.length - 1]!
    // A hand that stopped before letting go has not thrown the wheel.
    const recent = e.timeStamp - end.t < THROW_MS && end.t > first.t
    onRelease(recent ? ((end.x - first.x) / (end.t - first.t)) * 1000 : 0)
  }

  // A wheel or trackpad turns it too. The page itself never scrolls sideways, so nothing is taken from it.
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null)
  const spun = useRef(0)
  const handlers = useRef({ onGrab, onTurn, onRelease })
  handlers.current = { onGrab, onTurn, onRelease }
  useEffect(() => {
    const el = root.current
    if (!el || disabled) return
    const wheel = (e: WheelEvent) => {
      const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (!by) return
      e.preventDefault()
      if (settle.current === null) { spun.current = 0; handlers.current.onGrab() }
      else clearTimeout(settle.current)
      spun.current -= by
      handlers.current.onTurn(spun.current)
      settle.current = setTimeout(() => { settle.current = null; handlers.current.onRelease(0) }, 140)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel)
      if (settle.current !== null) clearTimeout(settle.current)
      settle.current = null
    }
  }, [disabled])

  return (
    <div
      className="studio-wheel"
      ref={root}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, tape.count - 1)}
      aria-valuenow={valueNow}
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={onKeyDown}
    >
      <svg ref={svg} height={HEIGHT} preserveAspectRatio="none" aria-hidden="true">
        <path ref={fine} className="studio-wheel-fine" />
        <path ref={coarse} className="studio-wheel-hour" />
        <path ref={firm} className="studio-wheel-day" />
        <path ref={ends} className="studio-wheel-end" />
        <g ref={names} className="studio-wheel-names">
          {Array.from({ length: LABELS }, (_, i) => <text key={i} visibility="hidden" />)}
        </g>
      </svg>
      <span className="studio-wheel-index" aria-hidden="true" />
    </div>
  )
})
