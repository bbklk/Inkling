import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { Figure } from '@/components/Figure'
import { LinePath, useFrame, useLine, usePluck } from '@/components/Line'
import type { Idea } from '@/api/types'
import type { LookName } from '@/lib/figure'
import { closedField, fieldLabel, MAX_ANSWER, questionParts } from '@/lib/ideas'
import { CHOICE, FAN, fanRows, routeLayout, stageSize, type RouteStep } from '@/lib/ideasJourney'
import { segment, strand, type LivingLine, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'

type Question = NonNullable<Idea['question']>

/** What is sent for one answer. A retry sends the same body again. */
export interface JourneyAnswer { request_id: string; field: string; answer: string; expected_revision?: number }

export type JourneyOutcome =
  | { ok: true }
  /** refused: the server will not take this answer. conflict: the idea changed elsewhere and was read again. failed: it never got an answer. */
  | { ok: false; kind: 'refused' | 'conflict' | 'failed'; message: string }

export interface JourneyProps {
  /** The confirmed answers, in the order they were given. */
  steps: RouteStep[]
  /** The question the server is asking now, exactly as it sent it. null when nothing is open. */
  question: Question | null
  look: LookName
  /** Strategies are being written from the answers. */
  preparing: boolean
  compose: (field: string, answer: string) => JourneyAnswer
  send: (body: JourneyAnswer) => Promise<JourneyOutcome>
  /** A line of explanation for a question, such as what each place to run means. */
  note?: (question: Question) => ReactNode
  /** What one of the choices means, in a few words, set beside it. */
  meaning?: (question: Question, option: string) => string | undefined
}

interface Pending {
  body: JourneyAnswer
  /** The step being answered: an earlier node, or `steps.length` for the open question. */
  at: number
  /** The row that was chosen; the last row when the answer was typed. */
  row: number
  turn: number
}

/** After this long without a reply the page says it is waiting. */
const SLOW_MS = 600
/** After this long the same request can be sent again. */
const LATE_MS = 8000
const N = 28

/**
 * One choice's way out of the fork: a pencil strand to the choice at its end. When its choice is
 * taken it pulls straight into the route and becomes ink; when another is taken it draws back.
 */
function Strand({ from, to, into, state, dashed, hot, skip, seed, register }: {
  from: Pt; to: Pt; into: Pt; state: 'open' | 'taken' | 'gone'; dashed: boolean; hot: boolean; skip: number; seed: number
  register: (line: LivingLine) => () => void
}) {
  const still = useReducedMotion()
  const line = useLine({ n: N, breath: 1, stiffness: 160, damping: 8, seed })
  const drawn = useRef(still ? 1 : 0)
  const inkAt = useRef(0)
  const [busy, setBusy] = useState(!still)
  const [fx, fy, tx, ty, ix, iy] = [from[0], from[1], to[0], to[1], into[0], into[1]]

  useEffect(() => register(line), [line, register])

  // The shape follows the state. A strand first appears already in place and is then drawn out from the fork.
  const first = useRef(true)
  useLayoutEffect(() => {
    if (state === 'taken') {
      line.breath = 0
      line.setTarget(segment([fx, fy], [ix, iy], N))
      inkAt.current = performance.now() + 420
    } else {
      line.setTarget(strand([fx, fy], [tx, ty], N), { immediate: first.current })
    }
    first.current = false
    line.grow = still ? 1 : drawn.current
    setBusy(true)
  }, [line, still, state, fx, fy, tx, ty, ix, iy])

  const settle = useCallback(() => {
    drawn.current = state === 'gone' ? 0 : 1
    line.grow = drawn.current
    if (state === 'taken') {
      line.setTarget(segment([fx, fy], [ix, iy], N), { immediate: true })
      line.toInk([[fx, fy], [ix, iy]])
    }
    setBusy(false)
  }, [line, state, fx, fy, ix, iy])

  // "Skip animation" and reduced motion both mean: be in the final state now.
  const skipped = useRef(skip)
  useEffect(() => {
    if (skip !== skipped.current || still) { skipped.current = skip; settle() }
  }, [skip, still, settle])

  useFrame((dt) => {
    const want = state === 'gone' ? 0 : 1
    const step = dt / (state === 'gone' ? 0.24 : 0.3)
    drawn.current = want > drawn.current ? Math.min(want, drawn.current + step) : Math.max(want, drawn.current - step)
    line.grow = drawn.current
    const inked = state === 'taken' && (line.ink || performance.now() >= inkAt.current || line.distance() < 0.6)
    if (inked && !line.ink) line.toInk([[fx, fy], [ix, iy]])
    if (drawn.current === want && (state !== 'taken' || inked)) setBusy(false)
  }, busy && !still)

  return <LinePath line={line} ink="rule" className={`journey-strand${dashed ? ' is-free' : ''}${hot && state === 'open' ? ' is-hot' : ''}`} data-state={state} />
}

/**
 * The follow-up questions of an idea as a route. Confirmed answers are nodes on the ink behind
 * the frontier; the open question stands above the frontier with its choices at the ends of pencil
 * strands. A small person walks the route when the "figures" preview is on; the route is complete
 * without them.
 */
export function Journey({ steps, question, look, preparing, compose, send, note, meaning }: JourneyProps) {
  const still = useReducedMotion()
  const titleId = useId()
  const stage = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const asked = useRef<HTMLHeadingElement>(null)
  const [width, setWidth] = useState(0)
  const [big, setBig] = useState(() => typeof innerWidth === 'number' && innerWidth >= 1400)
  const [askedHeight, setAskedHeight] = useState(40)

  /** The earlier node that is open, if any. */
  const [open, setOpen] = useState<number | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [slow, setSlow] = useState(false)
  const [late, setLate] = useState(false)
  const [fault, setFault] = useState<{ at: number; kind: 'refused' | 'conflict' | 'failed'; message: string; answer: string; body: JourneyAnswer; row: number } | null>(null)
  const [typed, setTyped] = useState('')
  const [hot, setHot] = useState<number | null>(null)
  const [skip, setSkip] = useState(0)
  const [agreed, setAgreed] = useState(0)
  const [moving, setMoving] = useState(false)
  /** Bumped to draw the strands afresh, after an answer was not taken. */
  const [fan, setFan] = useState(0)
  const turn = useRef(0)
  const alive = useRef(true)
  const walkedHere = useRef(false)
  /** The person has somewhere to go, so the motion lasts as long as a walk and not just a strand. */
  const walking = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const measure = () => { setWidth(el.clientWidth); setBig(innerWidth >= 1400) }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const n = steps.length
  // A node that no longer exists cannot stay open.
  const opened = open !== null && open < n ? open : null
  const reopened = opened !== null ? steps[opened]! : null
  /** What is being asked on the stage: an earlier step again, or the question the server has open. */
  const active: { at: number; field: string; question: Question | null; chosen: string | null } | null =
    reopened ? { at: opened!, field: reopened.field, question: reopened.question, chosen: reopened.answer }
      : question ? { at: n, field: question.field, question, chosen: null } : null
  const options = active?.question?.options ?? []
  // Typing is offered where the answer is not one of a fixed set, and always when the choices are not known.
  const free = active !== null && (!closedField(active.field) || options.length === 0)
  const rows = options.length + (free ? 1 : 0)
  const words = active?.question ? questionParts(active.question.question) : null

  const person = big ? 56 : 48
  const layout = routeLayout(width, n, Math.round(person * 2.3))
  const answering = pending !== null
  const settled = !question && !answering
  const { height: full, route, lift: up } = stageSize(Math.max(rows, 1), active && !pending ? askedHeight : 40, person)
  // With nothing left to ask and no step open, the stage is only the route: what follows moves up.
  const height = settled && opened === null ? route + 44 : full
  const fork = active ? (active.at === n ? layout.frontier : layout.nodes[active.at]!) : layout.frontier
  const ys = fanRows(Math.max(rows, 1), route)

  // The question is measured so the stage can make room for a long one.
  useLayoutEffect(() => {
    const el = asked.current
    if (!el) return
    const measure = () => setAskedHeight(el.offsetHeight)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [active?.at, active?.field, pending === null])

  const settleMotion = useCallback(() => { setSkip((s) => s + 1); setMoving(false) }, [])
  const startMotion = useCallback(() => { if (!still) setMoving(true) }, [still])
  // Nothing here moves for longer than a short walk; the offer to skip never outstays it.
  useEffect(() => {
    if (!moving || pending) return
    const timer = setTimeout(() => setMoving(false), walking.current ? 1800 : 520)
    return () => clearTimeout(timer)
  }, [moving, pending, n, opened])

  const dispatch = useCallback((body: JourneyAnswer, at: number, row: number) => {
    const mine = ++turn.current
    setFault(null)
    setSlow(false)
    setLate(false)
    setPending({ body, at, row, turn: mine })
    walking.current = true
    startMotion()
    void send(body).then((outcome) => {
      // A newer answer was sent after this one, or the page was left: this reply is not painted.
      if (turn.current !== mine || !alive.current) return
      setPending(null)
      if (outcome.ok) {
        walkedHere.current = true
        setOpen(null)
        setTyped('')
        return
      }
      setFault({ at, kind: outcome.kind, message: outcome.message, answer: body.answer, body, row })
      setFan((f) => f + 1)
    })
  }, [send, startMotion])

  const choose = (answer: string, row: number) => {
    const value = answer.trim().slice(0, MAX_ANSWER)
    if (!active || !value || pending) return
    // The same answer again changes nothing: the step is simply closed.
    if (active.chosen !== null && value === active.chosen) { close(); return }
    dispatch(compose(active.field, value), active.at, row)
  }

  useEffect(() => {
    if (!pending) return
    const waiting = setTimeout(() => setSlow(true), SLOW_MS)
    const overdue = setTimeout(() => setLate(true), LATE_MS)
    return () => { clearTimeout(waiting); clearTimeout(overdue) }
  }, [pending])

  const close = useCallback(() => { setOpen(null); setFault(null); setHot(null); walking.current = false; startMotion() }, [startMotion])
  const toggle = (k: number) => {
    if (pending) return
    setFault(null)
    setHot(null)
    setOpen((was) => (was === k ? null : k))
    walking.current = false
    startMotion()
  }

  // Escape closes an open step, or else ends whatever is moving. A click anywhere else closes the step too.
  useEffect(() => {
    if (opened === null && !moving) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (opened !== null && !pending) close()
      else settleMotion()
    }
    const away = (e: PointerEvent) => {
      if (opened === null || pending) return
      if (!(e.target instanceof Element) || !e.target.closest('[data-journey-keep]')) close()
    }
    addEventListener('keydown', key)
    addEventListener('pointerdown', away)
    return () => { removeEventListener('keydown', key); removeEventListener('pointerdown', away) }
  }, [opened, moving, pending, close, settleMotion])

  // Pencil strands can be touched; ink cannot.
  const lines = useRef<LivingLine[]>([])
  const register = useCallback((line: LivingLine) => {
    lines.current.push(line)
    return () => { const i = lines.current.indexOf(line); if (i >= 0) lines.current.splice(i, 1) }
  }, [])
  usePluck(svg, lines.current, !still)

  const ahead = answering && pending.at === n
  // Where the person should be: at the frontier, or already on the way to the next one while the answer is sent.
  const personAt = ahead ? layout.frontier + layout.gap : layout.frontier
  const asking = active ? `${active.at}:${active.field}` : ''
  useEffect(() => { setHot(null) }, [asking])
  const stance = answering && slow ? 'wait' : opened !== null ? 'look' : settled && preparing ? 'read' : 'stand'
  const arrived = () => {
    if (!pending) { walking.current = false; setMoving(false) }
    // At the end of the route the reader's answers are all in: one small sign of agreement, once.
    if (settled && walkedHere.current) { walkedHere.current = false; setAgreed((a) => a + 1) }
  }

  const submit = (e: FormEvent) => { e.preventDefault(); choose(typed, rows - 1) }
  const provisional = pending && pending.at === n ? pending.body : null
  const shown = active && !answering
  const place = (x: number, y: number): CSSProperties => ({ transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)` })
  // A node's name ends at its dot: it stands over the stretch of route that led there, clear of the person and of any fan.
  const before = (x: number): CSSProperties => ({ transform: `translate(calc(${Math.round(x + 5)}px - 100%), 0)` })
  const faultHere = fault && active && fault.at === active.at ? fault : null
  const refusedTyped = faultHere?.kind === 'refused' && !options.includes(faultHere.answer)

  return (
    <section className="journey" aria-labelledby={titleId} aria-busy={answering} data-figure-height={person}>
      <div ref={stage} className="journey-stage" style={{ height }} data-open={opened !== null ? '' : undefined} data-answering={answering ? '' : undefined}>
        <svg ref={svg} className="journey-lines" width={width} height={height} viewBox={`0 0 ${Math.max(width, 1)} ${height}`} aria-hidden="true" focusable="false">
          {/* Behind the frontier the route is held, in ink. */}
          <path className="journey-held" d={`M0 ${route}H${opened !== null ? fork : layout.frontier}`} />
          {/* While an earlier step is open, what follows it may be undone: that stretch is pencil again. */}
          {opened !== null ? <path className="journey-undone" d={`M${fork} ${route}H${layout.frontier}`} /> : null}
          {active && width > 0 && Array.from({ length: rows }, (_, i) => {
            const typedRow = free && i === rows - 1
            const state = !answering ? 'open' : pending.at === active.at && pending.row === i ? 'taken' : 'gone'
            return (
              <Strand
                key={`${active.at}:${active.field}:${fan}:${i}`} seed={i + 2}
                from={[fork, route]} to={[fork + FAN, ys[i]!]} into={[fork + layout.gap, route]}
                state={active.at === n ? state : state === 'taken' ? 'gone' : state}
                dashed={typedRow} hot={hot === i} skip={skip} register={register}
              />
            )
          })}
          {steps.map((s, k) => {
            const x = layout.nodes[k]!
            // A later dot that would sit behind the open step's choices is left out until the step is closed.
            const under = opened !== null && k > opened && x > fork + FAN - 6 && x < fork + FAN + CHOICE
            return under ? null : <circle key={s.id} className="journey-dot" cx={x} cy={route} r={4.5} data-away={opened !== null && k > opened ? '' : undefined} />
          })}
          {provisional ? <circle className="journey-dot is-provisional" cx={layout.frontier} cy={route} r={4.5} /> : null}
          {width > 0 && (
            <Figure
              ground={(s) => [s, route]} at={personAt} height={person} look={look} stance={stance}
              gaze={opened !== null ? -1 : 1} agreed={agreed} skip={skip} onArrive={arrived}
            />
          )}
        </svg>

        {/* The question, then its choices, then typing, then the earlier steps: the order a keyboard meets them in. */}
        {shown && width > 0 ? (
          <div className="journey-asked" data-journey-keep="" style={{ left: Math.round(fork), bottom: Math.round(height - route + up), maxWidth: Math.max(240, width - Math.round(fork) - 8) }}>
            <h2 ref={asked} id={titleId} data-long={words?.lead ? '' : undefined}>
              {words ? (
                <>
                  {words.lead ? <span className="journey-lead">{words.lead} </span> : null}
                  <span className="journey-line">{words.ask}</span>
                </>
              ) : <span className="journey-line">Change your answer for &ldquo;{reopened?.label.toLowerCase()}&rdquo;</span>}
            </h2>
          </div>
        ) : answering && slow ? (
          <div className="journey-asked" style={{ left: Math.round(personAt), bottom: Math.round(height - route + up), maxWidth: Math.max(240, width - Math.round(personAt) - 8) }}>
            <p id={titleId} className="journey-thinking" role="status">Thinking it through&hellip;</p>
            {late ? <button type="button" className="journey-text" onClick={() => dispatch(pending.body, pending.at, pending.row)}>Try again</button> : null}
          </div>
        ) : (
          <h2 id={titleId} className="sr">{settled ? 'Every question is answered' : 'Your answer is being read'}</h2>
        )}

        {shown && width > 0 && (
          <div className="journey-choices" role="group" aria-labelledby={titleId} data-journey-keep="">
            {options.map((option, i) => {
              const hint = active.question && meaning ? meaning(active.question, option) : undefined
              return (
              <div key={option} className="journey-row" style={{ ...place(fork + FAN + 8, ys[i]! - 19), maxWidth: Math.max(CHOICE, width - fork - FAN - 8) }}>
              <button
                type="button" className="journey-choice" aria-describedby={hint ? `${titleId}-hint-${i}` : undefined}
                data-current={option === active.chosen ? '' : undefined} data-refused={faultHere?.kind === 'refused' && faultHere.answer === option ? '' : undefined}
                aria-pressed={active.chosen === null ? undefined : option === active.chosen}
                onClick={() => choose(option, i)}
                onPointerEnter={() => setHot(i)} onPointerLeave={() => setHot((h) => (h === i ? null : h))}
                onFocus={() => setHot(i)} onBlur={() => setHot((h) => (h === i ? null : h))}
              >
                <span>{option}</span>
              </button>
              {hint ? <small id={`${titleId}-hint-${i}`}>{hint}</small> : null}
              </div>
              )
            })}
            {free && (
              <form className="journey-other" style={{ ...place(fork + FAN + 8, ys[rows - 1]! - 19), width: CHOICE - 16 }} onSubmit={submit}>
                <input
                  value={typed} maxLength={MAX_ANSWER} autoComplete="off" aria-label={options.length ? 'Something else' : 'Your new answer'}
                  placeholder={options.length ? 'Something else' : 'Your new answer'}
                  onChange={(e) => setTyped(e.target.value)} onFocus={() => setHot(rows - 1)} onBlur={() => setHot((h) => (h === rows - 1 ? null : h))}
                  aria-invalid={refusedTyped ? true : undefined}
                />
                <button type="submit" className="journey-send" disabled={!typed.trim()}>Answer</button>
              </form>
            )}
          </div>
        )}

        <ol className="journey-nodes" aria-label="Your answers so far">
          {width > 0 && steps.map((s, k) => {
            const changing = pending && pending.at === k ? pending.body.answer : null
            return (
              <li key={s.id} style={{ ...before(layout.nodes[k]!), bottom: height - route + 12, maxWidth: Math.max(60, layout.gap - 8) }} data-away={opened !== null && k > opened ? '' : undefined}>
                <button
                  type="button" className="journey-node" data-journey-keep="" aria-expanded={opened === k} disabled={answering} tabIndex={opened !== null && k > opened ? -1 : undefined}
                  aria-label={`${s.label}: ${changing ?? s.answer}. ${opened === k ? 'Close' : 'Change'}`} onClick={() => toggle(k)}
                >
                  <span className="journey-field">{s.label}</span>
                  <span className="journey-answer" data-provisional={changing ? '' : undefined}>{changing ?? s.answer}</span>
                </button>
              </li>
            )
          })}
          {provisional && (
            <li style={{ ...before(layout.frontier), bottom: height - route + 12, maxWidth: Math.max(60, layout.gap - 8) }}>
              <span className="journey-node is-provisional">
                <span className="journey-field">{fieldLabel(provisional.field)}</span>
                <span className="journey-answer" data-provisional="">{provisional.answer}</span>
              </span>
            </li>
          )}
        </ol>

        {settled && opened === null && (
          <p className="journey-end" style={{ ...place(layout.frontier + 26, 0), bottom: height - route + 12 }}>
            {preparing ? 'Every question is answered. Strategies are being written below.' : 'Every question is answered.'}
          </p>
        )}

        {moving && !still ? (
          <button type="button" className="journey-text journey-skip" style={{ top: route + 14 }} onClick={settleMotion}>Skip animation</button>
        ) : null}
      </div>

      {faultHere?.kind === 'refused' && (
        <p className="journey-said is-refused" role="alert">
          &ldquo;{faultHere.answer}&rdquo; was not accepted. The server says: {sentence(faultHere.message)}{' '}
          {refusedTyped ? 'Your answer is still in the box to correct.' : 'Choose another answer.'}
        </p>
      )}
      {faultHere?.kind === 'conflict' && (
        <p className="journey-said" role="status">
          This idea changed somewhere else, so it was read again and &ldquo;{faultHere.answer}&rdquo; was not sent. What you see now is where it stands{typed.trim() ? '; your typing is still in the box' : ''}.
        </p>
      )}
      {faultHere?.kind === 'failed' && (
        <p className="journey-said is-refused" role="alert">
          Your answer was not saved. {sentence(faultHere.message)}{' '}
          <button type="button" className="journey-text" onClick={() => dispatch(faultHere.body, faultHere.at, faultHere.row)}>Try again</button>
        </p>
      )}
      {shown && active.question && note ? note(active.question) : null}
    </section>
  )
}

const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)
