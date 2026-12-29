import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { emblemOf, emblemPath, type Answers } from '@/lib/persona'
import '@/styles/onboarding.css'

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

const PAD = 12

/**
 * The reader's own line, still and in ink, for a place that only shows it: a sixth of it for
 * each question, a pencil dash where a question has no answer. The same name and answers
 * always draw the same one. It is an emblem, so it has no axes or values and carries its caption.
 */
export function PersonaCurve({ username, answers }: { username: string; answers: Answers }) {
  const [box, { w, h }] = useBox<HTMLDivElement>()
  const emblem = useMemo(() => emblemOf(username, answers), [username, answers])
  return (
    <figure className="onb-emblem">
      <div className="onb-emblem-plot" ref={box}>
        {w > 20 && h > 20 && (
          <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Your line, an emblem drawn from your name and answers. It is not price data.">
            <path className="onb-line-open" d={emblemPath(emblem, w, h, PAD, false)} />
            <path className="onb-line-ink" d={emblemPath(emblem, w, h, PAD)} />
          </svg>
        )}
      </div>
      <figcaption>Your line. An emblem drawn from your name and your answers, not price data.</figcaption>
    </figure>
  )
}
