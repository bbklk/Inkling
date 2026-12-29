import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFrame } from '@/components/Line'
import { RequestInk } from '@/lib/execution'

// The control that starts a strategy is clicked once. The request goes out on the click, and ink
// runs along the control for as long as the request is on its way. The same progress is published
// on the page, so the rule's own sentence and its line on the chart are inked in step with it:
//
//   on the page's <main>   --hold          a number from 0 to 1, written every frame while the ink moves.
//                                          It stays below 1 until the server has agreed.
//                          data-holding    "held" while the request is on its way and the ink is running;
//                                          "sent" once the server has agreed and the stroke is complete;
//                                          absent otherwise
//
// When the server refuses, or its answer is lost, the attribute is removed at once and the number
// runs back to 0 in about a quarter of a second. When the review leaves the page (the strategy has
// started, or the reader went elsewhere) both are cleared; the request itself is never cancelled.
// With reduced motion nothing is published until the server agrees, and then the whole stroke at once.

/** The element the progress is published on: the page's main element, or the given element when there is none. */
const stage = (from: HTMLElement): HTMLElement => from.closest('main') ?? from

/** Publishes how far the ink has run, and whether the request is on its way or has been agreed. */
export function publishHold(from: HTMLElement, value: number, state: 'held' | 'sent' | null): void {
  const on = stage(from)
  on.style.setProperty('--hold', value <= 0 ? '0' : value >= 1 ? '1' : value.toFixed(4))
  if (state) on.setAttribute('data-holding', state)
  else on.removeAttribute('data-holding')
}

/**
 * Returns a function that clears everything published. Call this while the control is on the
 * page and keep the result for when it leaves: by then it can no longer find the page around it.
 */
export function holdClearer(from: HTMLElement): () => void {
  const on = stage(from)
  return () => {
    on.style.removeProperty('--hold')
    on.removeAttribute('data-holding')
  }
}

/** Where the one request to start stands. */
export type Asked = 'no' | 'sent' | 'agreed' | 'refused'

export interface StartProps {
  /** The named action: what starts, and with what. */
  label: string
  /** What the control reads once the server has agreed. */
  doneLabel: string
  /** Why it cannot be pressed, when it cannot. The control stays focusable so the reason can be read. */
  disabled?: boolean
  asked: Asked
  /** The reader asked for less motion: no ink runs, and the stroke appears whole when the server agrees. */
  still: boolean
  onPress: () => void
  /** The ink has reached the end after the server agreed. Called once. */
  onLanded: () => void
  describedBy?: string
}

const RADIUS = 14

/** The two halves of the control's outline, each running from the middle of the left edge to the middle of the right. */
function edges(w: number, h: number): { top: string; bottom: string } {
  const a = 1
  const r = Math.min(RADIUS, h / 2 - a)
  const x0 = a
  const x1 = w - a
  const y0 = a
  const y1 = h - a
  const mid = h / 2
  return {
    top: `M${x0} ${mid}L${x0} ${y0 + r}A${r} ${r} 0 0 1 ${x0 + r} ${y0}L${x1 - r} ${y0}A${r} ${r} 0 0 1 ${x1} ${y0 + r}L${x1} ${mid}`,
    bottom: `M${x0} ${mid}L${x0} ${y1 - r}A${r} ${r} 0 0 0 ${x0 + r} ${y1}L${x1 - r} ${y1}A${r} ${r} 0 0 0 ${x1} ${y1 - r}L${x1} ${mid}`,
  }
}

export function Start({ label, doneLabel, disabled = false, asked, still, onPress, onLanded, describedBy }: StartProps) {
  const button = useRef<HTMLButtonElement>(null)
  const ink = useRef<RequestInk>(null)
  if (!ink.current) ink.current = new RequestInk()
  const [moving, setMoving] = useState(false)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const last = useRef<number | null>(null)
  const landed = useRef(onLanded)
  landed.current = onLanded

  // Measured when the control changes size, never per frame.
  useLayoutEffect(() => {
    const el = button.current
    if (!el) return
    const read = () => setSize({ w: el.offsetWidth, h: el.offsetHeight })
    read()
    const watch = new ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  useEffect(() => (button.current ? holdClearer(button.current) : undefined), [])

  // The ink follows the request.
  useEffect(() => {
    const el = button.current
    const pen = ink.current!
    if (!el) return
    if (asked === 'agreed') {
      if (still) {
        // The whole stroke at once. It stands for one frame before the page moves on, so it is seen.
        pen.fill()
        publishHold(el, 1, 'sent')
        const frame = requestAnimationFrame(() => landed.current())
        return () => cancelAnimationFrame(frame)
      }
      pen.agree()
    } else if (asked === 'sent') {
      if (still) return
      pen.send()
      publishHold(el, pen.value, 'held')
    } else {
      if (pen.phase === 'rest') return
      pen.refuse()
      publishHold(el, pen.value, null)
    }
    last.current = null
    setMoving(true)
  }, [asked, still])

  useFrame((_, now) => {
    const el = button.current
    const pen = ink.current!
    if (!el) return
    // Real elapsed time, so a slow frame does not stretch what the ink says about the request.
    const dt = last.current === null ? 0 : now - last.current
    last.current = now
    if (pen.phase === 'full') {
      // The complete stroke was drawn on the frame before this one: now the page may move on.
      setMoving(false)
      landed.current()
      return
    }
    if (pen.step(dt)) {
      publishHold(el, 1, 'sent')
      return
    }
    publishHold(el, pen.value, pen.phase === 'flight' || pen.phase === 'landing' ? 'held' : null)
    if (pen.resting) setMoving(false)
  }, moving)

  const busy = asked === 'sent'
  const done = asked === 'agreed'
  const d = size ? edges(size.w, size.h) : null

  return (
    <button
      ref={button}
      type="button"
      className="exec-start"
      data-testid="start"
      data-asked={asked}
      aria-disabled={disabled || busy || done || undefined}
      aria-busy={busy || undefined}
      aria-describedby={describedBy}
      onClick={() => { if (!disabled && !busy && !done) onPress() }}
    >
      {size && d && size.w > 0 && size.h > 0 && (
        <svg className="exec-start-edge" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden="true" focusable="false">
          <rect className="exec-start-pencil" x="1" y="1" width={size.w - 2} height={size.h - 2} rx={RADIUS} ry={RADIUS} />
          <path className="exec-start-ink" d={d.top} pathLength={1} />
          <path className="exec-start-ink" d={d.bottom} pathLength={1} />
        </svg>
      )}
      <span className="exec-start-tip" aria-hidden="true"><i /></span>
      <span className="exec-start-label">{done ? doneLabel : label}</span>
    </button>
  )
}
