import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject, type SVGProps } from 'react'
import { LivingLine, type LineOptions, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'

// One frame loop for the whole page. Every line on screen is stepped once per frame and every
// path that draws a line is rewritten in place, so React does not re-render while a line moves.

type Frame = (dt: number, now: number) => void

const lines = new Map<LivingLine, number>()
const frames = new Set<Frame>()
let running = 0
let last = 0

function tick(now: number) {
  const dt = Math.min((now - last) / 1000, 1 / 20)
  last = now
  for (const line of lines.keys()) line.step(dt)
  for (const frame of frames) frame(dt, now / 1000)
  running = lines.size || frames.size ? requestAnimationFrame(tick) : 0
}

function wake() {
  if (running || typeof requestAnimationFrame !== 'function') return
  last = performance.now()
  running = requestAnimationFrame(tick)
}

function enrol(line: LivingLine): () => void {
  lines.set(line, (lines.get(line) ?? 0) + 1)
  wake()
  return () => {
    const n = (lines.get(line) ?? 1) - 1
    if (n <= 0) lines.delete(line)
    else lines.set(line, n)
  }
}

/** Run a function on every frame while the component is mounted and `active`. It runs after the lines have moved. */
export function useFrame(frame: Frame, active = true): void {
  const latest = useRef(frame)
  latest.current = frame
  useEffect(() => {
    if (!active) return
    const run: Frame = (dt, now) => latest.current(dt, now)
    frames.add(run)
    wake()
    return () => {
      frames.delete(run)
    }
  }, [active])
}

/**
 * A living line that lasts as long as the component. For a reader who asked for less motion it
 * is created still: changes arrive at once and nothing breathes, rings or loops.
 */
export function useLine(options: LineOptions = {}): LivingLine {
  const still = useReducedMotion()
  const line = useMemo(() => new LivingLine({ ...options, still }), []) // eslint-disable-line react-hooks/exhaustive-deps
  line.still = still
  return line
}

export interface LinePathProps extends Omit<SVGProps<SVGPathElement>, 'd'> {
  line: LivingLine
  /**
   * What the stroke is once it is ink: a market price (cobalt) or the reader's own rule (black).
   * While the line is pencil this is ignored and it is drawn in graphite.
   */
  ink?: 'market' | 'rule' | 'loss'
}

/**
 * Draws a living line. Pencil is graphite with a slightly rough edge; ink is flat and exact.
 * The element carries `data-matter="pencil" | "ink"` for styling and for tests.
 */
export function LinePath({ line, ink = 'market', className, ...rest }: LinePathProps) {
  const ref = useRef<SVGPathElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let wasInk: boolean | null = null
    let written = ''
    let grown = -1
    const draw = () => {
      const turned = line.ink !== wasInk
      if (turned) {
        wasInk = line.ink
        el.dataset.matter = line.ink ? 'ink' : 'pencil'
      }
      // Ink does not move, so it is written when the line turns to ink (what is on screen
      // then is still the last pencil stroke) and again only when more of it is shown.
      if (line.ink && written && !turned && line.grow === grown) return
      grown = line.grow
      const d = line.path()
      if (d !== written) {
        el.setAttribute('d', d)
        written = d
      }
    }
    draw()
    const leave = enrol(line)
    const frame: Frame = () => {
      if (!line.ink) written = written && '' // pencil is redrawn every frame
      draw()
    }
    frames.add(frame)
    return () => {
      frames.delete(frame)
      leave()
    }
  }, [line])
  return <path ref={ref} className={['line', `line-${ink}`, className].filter(Boolean).join(' ')} fill="none" {...rest} />
}

/** Converts a pointer position on the page to the coordinates of an SVG's own drawing. */
export function toSvg(svg: SVGSVGElement, clientX: number, clientY: number): Pt {
  const m = svg.getScreenCTM()
  if (!m) return [clientX, clientY]
  const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse())
  return [p.x, p.y]
}

/**
 * Lets the pointer pluck the given lines as it moves over an SVG: it catches a pencil line,
 * carries it a little and lets it ring. Ink ignores the pointer by its nature.
 */
export function usePluck(svg: RefObject<SVGSVGElement | null>, pluckable: readonly LivingLine[], enabled = true): void {
  const list = useRef(pluckable)
  list.current = pluckable
  useEffect(() => {
    const el = svg.current
    if (!el || !enabled) return
    let px = 0
    let py = 0
    let seen = false
    const move = (e: PointerEvent) => {
      const [x, y] = toSvg(el, e.clientX, e.clientY)
      if (seen) for (const line of list.current) line.pluck(x, y, x - px, y - py)
      px = x
      py = y
      seen = true
    }
    const leave = () => {
      seen = false
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
    }
  }, [svg, enabled])
}

/** The rough edge of graphite. Mount once per page (the shell does); pencil lines refer to it by id. */
export function GraphiteDefs() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
      <defs>
        <filter id="graphite" x="-5%" y="-40%" width="110%" height="180%">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="3" result="grain" />
          <feDisplacementMap in="SourceGraphic" in2="grain" scale="1.5" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
  )
}
