import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Figure } from '@/components/Figure'
import { LinePath, useFrame, useLine, usePluck } from '@/components/Line'
import { lookOfInvestor, type Stance } from '@/lib/figure'
import { useFlags } from '@/lib/flags'
import { along, markPlaces, marksLine, place, type LineMark } from '@/lib/home'
import type { Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'
import { FIELDS, STRETCH_POINTS, emblemOf, investorKey, linePoints, type Answers } from '@/lib/persona'

/**
 * The air kept between the line and the edges of its plot. The line starts on the left edge of
 * the page's column, like the text above it; the right keeps room for the mark at its end, and
 * the top for a head.
 */
const PAD_LEFT = 1
const PAD_RIGHT = 9
const PAD_TOP = 26
const PAD_BOTTOM = 14
const N = FIELDS.length * STRETCH_POINTS + 1
/** How long the line takes to draw itself across the page on arrival, in seconds. */
const DRAW_S = 0.9
/** The person on the line: how tall, and how far before the open end they stand. */
const PERSON = 48
const PERSON_INSET = 40
/** On arrival they walk the last few steps to where they stand: this many of their own heights. */
const WALK_IN = 3.2
const TODAY = 'today'
/** The room the word "Today" keeps for itself under the far end. */
const TODAY_ROOM = 72

const ease = (t: number) => 1 - Math.pow(1 - t, 3)

/** The rendered size of an element, kept current as the layout changes. */
function useBox<T extends Element>() {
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

interface Props {
  username: string
  answers: Answers
  /** The reader's ideas in progress and strategies, oldest first. */
  marks: readonly LineMark[]
  /** How many there are in all, when only the latest are on the line. */
  total: number
  /** The mark that is the idea offered at the top of the page, if one is. */
  currentKey: string | null
  /** What the reader is doing with the writing line: nothing, writing, or waiting for the server. */
  doing: 'idle' | 'writing' | 'sending'
  /** The reader is at the way back into the current idea, so its mark is the one to look at. */
  lookBack?: boolean
  /** The far end was pressed: the next idea is written on the line above. */
  onToday: () => void
}

/**
 * The reader's own line across the home page. It is the emblem drawn from their name and their
 * profile answers, in pencil, so it breathes and rings when the pointer crosses it. On it sit
 * their ideas and strategies in the order they were written, each a way back to itself; the far
 * end is today, where the next idea goes. Nothing on it is a price, a return or a forecast.
 */
export function HomeLine({ username, answers, marks, total, currentKey, doing, lookBack = false, onToday }: Props) {
  const [plot, { w, h }] = useBox<HTMLDivElement>()
  const svg = useRef<SVGSVGElement>(null)
  const still = useReducedMotion()
  const line = useLine({ n: N, stiffness: 150, damping: 5, tension: 1500, viscosity: 24, breath: 1.5, seed: username.length + 3 })
  const ready = w > 40 && h > 40

  const unit = useMemo(() => linePoints(emblemOf(username, answers)), [username, answers])
  const places = useMemo(() => markPlaces(marks.length), [marks.length])

  // The line arrives by being drawn once, left to right, towards today. A reader who asked for
  // less motion finds it already there.
  const drawn = useRef(still ? 1 : 0)
  const begun = useRef(false)
  if (!begun.current) {
    begun.current = true
    line.grow = drawn.current
  }
  const [grown, setGrown] = useState(false)
  const arrived = grown || still

  const placed = useRef(false)
  useLayoutEffect(() => {
    if (!ready) return
    // A new size or a changed answer is taken on the springs; only the first placing is at once.
    line.setTarget(place(unit, { x: PAD_LEFT, y: PAD_TOP, w: w - PAD_LEFT - PAD_RIGHT, h: h - PAD_TOP - PAD_BOTTOM }), { immediate: !placed.current || still })
    placed.current = true
  }, [line, unit, w, h, ready, still])

  const span = Math.max(1, w - PAD_LEFT - PAD_RIGHT)
  /** The whole line as it is this frame, also while only part of it has been drawn. */
  const whole = useCallback((): readonly Pt[] => {
    const grown = line.grow
    line.grow = 1
    const points = line.points()
    line.grow = grown
    return points
  }, [line])

  const markEls = useRef(new Map<string, HTMLElement>())
  const todayEl = useRef<HTMLButtonElement>(null)
  const put = (el: HTMLElement | null | undefined, p: Pt, on: boolean) => {
    if (!el) return
    const to = `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px)`
    if (el.dataset.at !== to) {
      el.dataset.at = to
      el.style.transform = to
      el.style.setProperty('--drop', `${Math.max(0, h - p[1]).toFixed(1)}px`)
    }
    if (on !== (el.dataset.on === '')) {
      if (on) el.dataset.on = ''
      else delete el.dataset.on
    }
  }
  const lay = () => {
    const points = whole()
    const reach = still ? 1 : line.grow
    marks.forEach((mark, i) => put(markEls.current.get(mark.key), along(points, places[i]!), places[i]! <= reach))
    put(todayEl.current, along(points, 1), reach >= 1)
  }
  useFrame((dt) => {
    if (!ready) return
    if (still) {
      line.grow = 1
    } else if (drawn.current < 1) {
      drawn.current = Math.min(1, drawn.current + dt / DRAW_S)
      line.grow = ease(drawn.current)
      if (drawn.current >= 1) setGrown(true)
    }
    lay()
  }, ready)
  // Marks are on the line in the same paint as the line itself, not a frame later.
  useLayoutEffect(() => { if (ready) lay() }) // eslint-disable-line react-hooks/exhaustive-deps

  usePluck(svg, [line], ready && !still)

  // Which mark the reader is at. Its words are shown under the line; with none, the current idea's are.
  const [hot, setHot] = useState<string | null>(null)
  const shownKey = hot && hot !== TODAY ? hot : hot === TODAY ? null : currentKey
  const shownIndex = shownKey ? marks.findIndex((m) => m.key === shownKey) : -1
  const shown = shownIndex >= 0 ? marks[shownIndex]! : null
  const shownAt = shown ? PAD_LEFT + places[shownIndex]! * span : 0
  // The words hang from their mark: to its right on the left half of the line, to its left on the right half.
  const rightward = shownAt <= w * 0.55
  // They never reach past the column, nor into the word at the far end.
  const room = Math.max(120, rightward ? w - shownAt - TODAY_ROOM : shownAt)

  // With the figures preview on, a small person stands just before the open end of the line. Once
  // the line has been drawn they walk the last steps to that place, towards today, and stop.
  const figures = useFlags((s) => s.figures)
  const ground = useCallback((s: number): Pt => along(whole(), s / span), [whole, span])
  const looking = lookBack || (hot !== null && hot !== TODAY)
  const stance: Stance = doing === 'sending' ? 'wait' : doing === 'writing' ? 'read' : looking ? 'look' : 'stand'
  const look = lookOfInvestor(investorKey(answers.investor))

  const at = (key: string) => ({
    onPointerEnter: () => setHot(key),
    onPointerLeave: () => setHot((was) => (was === key ? null : was)),
    onFocus: () => setHot(key),
    onBlur: () => setHot((was) => (was === key ? null : was)),
  })

  return (
    <figure className="home-line" data-arrived={arrived || undefined}>
      <div className="home-line-plot" ref={plot}>
        {ready && (
          <>
            <svg ref={svg} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Your line, an emblem drawn from your name and answers. It is not price data.">
              <LinePath line={line} ink="rule" />
              {figures && arrived && (
                <Figure ground={ground} at={span - PERSON_INSET} from={Math.max(0, span - PERSON_INSET - WALK_IN * PERSON)} height={PERSON} look={look} stance={stance} gaze={looking && doing === 'idle' ? -1 : 1} leap={9} alive />
              )}
            </svg>
            <ol className="home-marks" aria-label="Your ideas and strategies on your line, oldest first">
              {marks.map((mark) => (
                <li key={mark.key}>
                  <Link
                    className="home-mark"
                    to={mark.to}
                    ref={(el) => { if (el) markEls.current.set(mark.key, el); else markEls.current.delete(mark.key) }}
                    data-matter={mark.matter}
                    data-state={mark.state}
                    data-shown={shown?.key === mark.key || undefined}
                    aria-label={mark.name}
                    aria-current={mark.key === currentKey ? 'true' : undefined}
                    {...at(mark.key)}
                  >
                    <i className="home-mark-dot" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ol>
            <button type="button" className="home-today" ref={todayEl} onClick={onToday} aria-label="Today. Write your next idea" {...at(TODAY)}>
              <i className="home-mark-dot" aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      <div className="home-line-under" aria-hidden="true">
        {shown && (
          <p className="home-line-words" data-side={rightward ? 'right' : 'left'} style={rightward ? { left: shownAt, maxWidth: room } : { right: w - shownAt, maxWidth: room }}>
            <b>{shown.kind === 'strategy' ? shown.title : `\u201C${shown.title}\u201D`}</b>
            <span>{shown.status}</span>
          </p>
        )}
        <p className="home-line-today" data-hot={hot === TODAY || undefined}>Today</p>
      </div>
      <figcaption className="home-line-note">
        <span>Your line. An emblem drawn from your name and answers, not price data. {marksLine(marks.length, total)}</span>
        {marks.length > 0 && (
          <span className="home-key">
            <span><i className="home-mark-dot" data-state="open" aria-hidden="true" />Open</span>
            <span><i className="home-mark-dot" data-state="running" aria-hidden="true" />Running</span>
            <span><i className="home-mark-dot" data-state="stopped" aria-hidden="true" />Paused or finished</span>
          </span>
        )}
      </figcaption>
    </figure>
  )
}
