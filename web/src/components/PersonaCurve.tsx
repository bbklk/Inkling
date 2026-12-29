import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { emblemOf, emblemPath, type Answers } from '@/lib/persona'
import '@/styles/onboarding.css'

interface Props {
  username: string
  answers: Answers
  /**
   * While the questions are being answered every stroke is pencil: nothing is settled yet.
   * On the profile the answered strokes are ink.
   */
  inked?: boolean
  /** Ink the line along its length once, starting after this many milliseconds. Left out, the line is simply there. */
  inkAfter?: number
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

const PAD = 12

/**
 * The reader's own line, a sixth of it for each question: the same name and answers always
 * draw the same one. A question without an answer leaves a pencil dash across its stretch.
 * It is an emblem, so it has no axes or values and always carries its caption.
 */
export function PersonaCurve({ username, answers, inked, inkAfter, bleed }: Props) {
  const [box, { w, h }] = useBox<HTMLDivElement>()
  const id = `onb${useId().replace(/[^a-z0-9]/gi, '')}`
  const emblem = useMemo(() => emblemOf(username, answers), [username, answers])
  const ready = w > 20 && h > 20
  const drawing = inkAfter !== undefined

  // A stroke that was already there when the line first appeared is simply shown; one that is
  // added or changed afterwards is sketched in along its own path.
  const strokes = emblem.filter((s) => s.answered).map((s) => ({ key: `${s.field}:${answers[s.field]}`, stretch: s }))
  const first = useRef<Set<string> | null>(null)
  first.current ??= new Set(strokes.map((s) => s.key))

  const last = emblem[emblem.length - 1]
  const end = last?.answered ? last.points[last.points.length - 1] : undefined

  return (
    <figure className={`onb-emblem${bleed ? ' bleed' : ''}${inked ? ' inked' : ''}`}>
      <div className="onb-emblem-plot" ref={box}>
        {ready && (
          <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Your line, an emblem drawn from your name and answers. It is not price data.">
            <path className="onb-line-open" d={emblemPath(emblem, w, h, PAD, false)} />
            {(!inked || drawing) && strokes.map(({ key, stretch }, i) => {
              const d = emblemPath([stretch], w, h, PAD)
              const mask = `${id}-${i}`
              return first.current!.has(key) ? (
                <path key={key} className="onb-line-pencil" d={d} />
              ) : (
                <g key={key}>
                  <mask id={mask} maskUnits="userSpaceOnUse" x={0} y={0} width={w} height={h}>
                    <path className="m-sketch" pathLength={1} d={d} fill="none" stroke="#fff" strokeWidth={10} strokeLinecap="round" />
                  </mask>
                  <path className="onb-line-pencil" d={d} mask={`url(#${mask})`} />
                </g>
              )
            })}
            {inked && (
              <path
                className={`onb-line-ink${drawing ? ' m-ink' : ''}`}
                pathLength={drawing ? 1 : undefined}
                style={drawing ? { animationDelay: `${inkAfter}ms` } : undefined}
                d={emblemPath(emblem, w, h, PAD)}
              />
            )}
            {inked && end && (
              <circle
                className={drawing ? 'm-stamp' : undefined}
                style={drawing ? { animationDelay: `${inkAfter + 900}ms` } : undefined}
                cx={PAD + end[0] * (w - 2 * PAD)} cy={PAD + end[1] * (h - 2 * PAD)} r={5.5}
              />
            )}
          </svg>
        )}
      </div>
      <figcaption>Your line. An emblem drawn from your name and your answers, not price data.</figcaption>
    </figure>
  )
}
