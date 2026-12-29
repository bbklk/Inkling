import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { emblemOf, emblemPath, type Answers } from '@/lib/persona'
import '@/styles/onboarding.css'

interface Props {
  username: string
  answers: Answers
  /** Draw the line in once when it first appears. */
  drawIn?: boolean
  /** Let the line run to the edges of the page while the caption stays on the text column. */
  bleed?: boolean
}

/** The rendered size of an element, kept current as the layout changes. */
export function useBox<T extends Element>() {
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

/**
 * The reader's own line: the same name and answers always draw the same one.
 * It is an emblem, so it has no axes or values and always carries its caption.
 */
export function PersonaCurve({ username, answers, drawIn, bleed }: Props) {
  const [box, { w, h }] = useBox<HTMLDivElement>()
  const emblem = useMemo(() => emblemOf(username, answers), [username, answers])
  const ready = w > 20 && h > 20
  const d = ready ? emblemPath(emblem, w, h, 12) : ''
  // Identifies the line itself, whatever size it is drawn at.
  const line = useMemo(() => emblem.knots.map((k) => `${k[0].toFixed(3)},${k[1].toFixed(3)}`).join(' ') + emblem.tension, [emblem])
  const last = emblem.knots[emblem.knots.length - 1]

  return (
    <figure className={`onb-emblem${bleed ? ' bleed' : ''}`}>
      <div className="onb-emblem-plot" ref={box}>
        {ready && (
          <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Your line, an emblem drawn from your name and answers. It is not price data.">
            {/* A different line remounts and draws in again; a resize only rescales the one already there. */}
            <path key={line} className={drawIn ? 'draw' : undefined} pathLength={drawIn ? 1 : undefined} d={d} />
            {last && <circle key={`${line}-end`} className={drawIn ? 'draw-end' : undefined} cx={12 + last[0] * (w - 24)} cy={12 + last[1] * (h - 24)} r={5.5} />}
          </svg>
        )}
      </div>
      <figcaption>Your line. An emblem drawn from your name and your answers, not price data.</figcaption>
    </figure>
  )
}
