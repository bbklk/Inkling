import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Analysis as AnalysisData, CouncilView, PlanPatch } from '@/api/lab'
import { useInvestors } from '@/api/queries'
import type { Plan } from '@/api/types'
import { Analysis } from './Analysis'
import { DotPortrait, PortraitCaption } from './DotPortrait'
import { PencilMark, type MarkPhase } from './lab/Marks'
import { useFrame, usePluck } from './Line'
import { Mark } from './Mark'
import { utcDay } from '@/lib/format'
import {
  REPLAY_DAYS, describePatch, exampleQuestion, handOf, inWords, offer, reduce, signed, turnTo, writtenBy,
  type Backing, type DiffRow, type Ground, type Hand, type Line,
} from '@/lib/lab'
import { Spring, exactPath, resample, type LivingLine, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'

/** Everything a "Try this change" button needs to know about saving. */
export interface Saving {
  /** Only a draft can take a new version. */
  allowed: boolean
  /** Why saving is off, in words, when it is. */
  locked: string | null
  /** The button whose change is being saved right now. */
  busy: string | null
  failed: { key: string; message: string } | null
  onTry: (key: string, patch: PlanPatch) => void
}

interface TryProps {
  id: string
  patch: PlanPatch
  name: string
  saving: Saving
  /** Something to do first, which then saves the patch itself. */
  onTake?: (id: string, patch: PlanPatch) => void
  /** True while that something is under way. */
  pending?: boolean
}

/** Posts one of the server's patches, untouched, as the next version of the draft. */
export function TryChange({ id, patch, name, saving, onTake, pending = false }: TryProps) {
  if (!saving.allowed) return null
  return (
    <>
      <button type="button" className="btn small ink" disabled={saving.busy !== null || pending} onClick={() => (onTake ?? saving.onTry)(id, patch)}>
        Try this change<span className="sr">: {name}</span>
      </button>
      {(saving.busy === id || pending) && <span className="busy" role="status">Saving it as a new version</span>}
    </>
  )
}

export const Failed = ({ id, saving }: { id: string; saving: Saving }) =>
  saving.failed?.key === id ? <p className="notice error lab-failnote" role="alert">{saving.failed.message}</p> : null

/** What a patch changes, field by field: the new value, then the one it replaces. */
export function Diff({ rows }: { rows: readonly DiffRow[] }) {
  if (rows.length === 0) return null
  return (
    <dl className="lab-diff diff num">
      {rows.map((row) => (
        <div key={row.key}>
          <dt>{row.label}</dt>
          <dd><ins>{row.after}</ins> <span className="sr">instead of </span><del>{row.before}</del></dd>
        </div>
      ))}
    </dl>
  )
}

const possessive = (name: string) => `${name}\u2019s`

/** Why a change is offered: every part of the server that sent it. */
export function Because({ backing }: { backing: readonly Backing[] }) {
  const reasons = backing.filter((b) => b.reason)
  const said: string[] = []
  for (const b of backing) {
    if (b.origin !== 'method' || !b.investor) continue
    said.push(b.investor === 'Custom'
      ? `Your own approach asks for it (written by ${writtenBy(b.source)})`
      : `${possessive(b.investor)} method asks for it (written by ${writtenBy(b.source)}, not ${possessive(b.investor)} words)`)
  }
  if (backing.some((b) => b.origin === 'stress')) said.push('The stress test below suggests it')
  if (reasons.some((b) => b.origin === 'server')) said.push(`The reason given was written by ${writtenBy('Rules')} from the replay`)
  return (
    <>
      {reasons.map((b) => <p key={b.reason} className="lab-copy small lab-reason num">{b.reason}</p>)}
      {said.length > 0 && <p className="tiny quiet">{said.join('. ')}.</p>}
    </>
  )
}

type View = CouncilView | AnalysisData

const own = (view: View) => view.investor === 'Custom'
const method = (investor: string) => (investor === 'Custom' ? 'Your own approach' : `${possessive(investor)} method`)

interface Seat {
  investor: string
  /** The catalogue's id for the method, which decides the hand that draws its mark. */
  id: string | null
  lens: string | null
  view: View | null
  /** A preset question for a seat the server sent no view for. It is never about this strategy. */
  example: string | null
}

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

/** True once most of an element has been on screen: a mark is drawn when the reader is there to see it. */
function useSeen<T extends Element>(ref: React.RefObject<T | null>): boolean {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    if (typeof IntersectionObserver !== 'function') { setSeen(true); return }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setSeen(true)
    }, { threshold: 0.45 })
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, seen])
  return seen
}

export interface CouncilProps {
  plan: Plan
  /** The server's views, the reader's chosen investor first. */
  views: readonly View[]
  /** How the server labels the views as a set. */
  label: string | null
  /** The investor saved in the reader's profile, if any. */
  chosen: string | null
  /** The server's own sentence against the plan, drawn from the replay. */
  replay: string | null
  /** The reader's own plan as the server replayed it, to lie on the table. */
  line: Line | null
  /** The window that replay covers. */
  window: { start: number; end: number } | null
  /** The lowest and highest account value any rule reached on the stage, so the line is drawn to the same scale here. */
  scale: { lo: number; hi: number } | null
  /** True while the server's views have not arrived yet. */
  waiting: boolean
  saving: Saving
  /** Where the views are still loading or could not be loaded, that state. */
  children?: ReactNode
}

/** How long the pencil-to-ink pass along a mark takes before the change is saved. */
const ABSORB_MS = 900
const LIFT_MS = 460

/**
 * The council sits round a table with the reader's own replayed line in the middle. One method
 * speaks at a time: it makes its mark on the line in pencil, in its own hand, and asks its
 * question. The words are the server's, complete. Turning the table brings the next method round.
 */
export function Council({ plan, views, label, chosen, replay, line, window: span, scale, waiting, saving, children }: CouncilProps) {
  const still = useReducedMotion()
  const catalogue = useInvestors().data
  const [table, { w, h }] = useSize<HTMLDivElement>()
  const svg = useRef<SVGSVGElement>(null)
  const seen = useSeen(table)
  const pluckable = useRef<LivingLine[]>([]).current
  usePluck(svg, pluckable)

  // The methods the server sent a view for sit first, in its order. The rest of the catalogue follows:
  // those seats hold a preset example question, marked as illustrative, or stay empty.
  const seats = useMemo<Seat[]>(() => {
    const answered: Seat[] = views.map((view) => {
      const entry = catalogue?.find((c) => c.investor === view.investor)
      return { investor: view.investor, id: entry?.id ?? null, lens: entry?.lens ?? view.lens ?? null, view, example: null }
    })
    // While the server's views are still on their way a seat only waits: an example is not shown in a view's place.
    const others: Seat[] = (catalogue ?? [])
      .filter((c) => c.id !== 'custom' && !views.some((v) => v.investor === c.investor))
      .map((c) => ({ investor: c.investor, id: c.id, lens: c.lens, view: null, example: waiting ? null : exampleQuestion(c.id) }))
    return [...answered, ...others]
  }, [catalogue, views, waiting])

  const [speaker, setSpeaker] = useState<string | null>(null)
  const heard = (seat: Seat) => Boolean(seat.view || seat.example)
  const speakingAt = Math.max(0, seats.findIndex((s) => heard(s) && s.investor === (speaker ?? views[0]?.investor)))
  const speaking = seats[speakingAt] && heard(seats[speakingAt]!) ? seats[speakingAt]! : seats.find(heard) ?? null
  const view = speaking?.view ?? null

  const [epoch, setEpoch] = useState(0)
  const [lifting, setLifting] = useState<{ key: number; hand: Hand }[]>([])
  const [absorbing, setAbsorbing] = useState(false)
  const timers = useRef<number[]>([])
  useEffect(() => () => { for (const t of timers.current) window.clearTimeout(t) }, [])
  const later = (run: () => void, ms: number) => { timers.current.push(window.setTimeout(run, ms)) }

  const speak = (investor: string) => {
    if (!speaking || investor === speaking.investor || absorbing) return
    const leaving = { key: epoch, hand: handOf(speaking.id) }
    setLifting((l) => [...l, leaving])
    later(() => setLifting((l) => l.filter((m) => m.key !== leaving.key)), still ? 0 : LIFT_MS)
    setEpoch((e) => e + 1)
    setSpeaker(investor)
  }
  const filled = seats.filter((s) => s.view)
  const voices = seats.filter(heard)
  const turnOn = () => {
    if (!speaking || voices.length < 2) return
    speak(voices[(voices.indexOf(speaking) + 1) % voices.length]!.investor)
  }

  // The table turns on a spring until the speaking seat faces the words.
  const turn = useRef(new Spring(0, { stiffness: 52, damping: 11 })).current
  const places = useRef(new Map<string, HTMLLIElement>())
  const placed = useRef('')
  const geo = useMemo(() => {
    if (w < 200 || h < 200) return null
    // The seats sit outside the rim, so the rim is whatever the seats and the caption under the table leave room for.
    // A seat above the table needs room for its caption between the portrait and the rim; one below does not.
    const cx = w / 2
    const rx = Math.min(Math.max(w / 2 - 146, 120), 300)
    const ry = Math.max(70, Math.min((h - 392) / 2, rx * 0.8))
    const cy = ry + 162
    return { cx, cy, rx, ry, seatX: rx + 72, above: ry + 116, below: ry + 62 }
  }, [w, h])
  turn.target = turnTo(turn.target, speakingAt, seats.length)
  // The table only turns when the reader asks: seats that arrive or leave are simply put in place.
  const seated = useRef(-1)
  if (seated.current !== seats.length) {
    seated.current = seats.length
    turn.set(turn.target)
  }
  useFrame((dt) => {
    if (!geo) return
    // The turn takes the time that really passed, in steps small enough to stay steady on a slow frame.
    if (still) turn.set(turn.target); else for (let left = Math.min(dt, 0.1); left > 1e-4; left -= 1 / 60) turn.step(Math.min(left, 1 / 60))
    const key = `${turn.value.toFixed(4)}|${w}|${h}|${seats.map((seat) => seat.investor).join()}`
    if (key === placed.current) return
    placed.current = key
    const step = (Math.PI * 2) / Math.max(1, seats.length)
    seats.forEach((seat, i) => {
      const el = places.current.get(seat.investor)
      if (!el) return
      const a = i * step + turn.value
      const up = Math.sin(a)
      el.style.transform = `translate(calc(${(geo.cx + Math.cos(a) * geo.seatX).toFixed(1)}px - 50%), ${(geo.cy + up * (up < 0 ? geo.above : geo.below) - 46).toFixed(1)}px)`
    })
  })

  // The reader's line as it lies on the table: exact where it is drawn, and a gist of it for the marks.
  const lay = useMemo(() => {
    if (!geo) return null
    const x0 = geo.cx - geo.rx * 0.76
    const x1 = geo.cx + geo.rx * 0.14
    const y = geo.cy - 4
    const half = Math.min(30, geo.ry * 0.2)
    let points: Pt[] = [[x0, y], [x1, y]]
    if (line && line.points.length > 1) {
      const t0 = line.points[0]!.time
      const t1 = line.points[line.points.length - 1]!.time
      // The same proportions as on the stage above, so a plan that barely moved lies nearly flat here too.
      const lo = scale?.lo ?? line.start
      const hi = scale?.hi ?? line.start
      const flat = hi - lo < 1e-9
      points = reduce(line.points, t0, t1, Math.max(1, Math.round(x1 - x0))).map((p) => [
        x0 + ((p.time - t0) / (t1 - t0 || 1)) * (x1 - x0),
        flat ? y : y + half - ((Math.min(hi, Math.max(lo, p.value)) - lo) / (hi - lo)) * half * 2,
      ] as Pt)
    }
    // A mark keeps to the room the line really takes, so it sits on a flat line as closely as on a lively one.
    const taken = Math.max(10, ...points.map((p) => Math.abs(p[1] - y)))
    const ground: Ground = { x0, x1, y, half: taken, far: geo.cx + geo.rx * 0.84, gist: resample(points, 9) }
    const lead = points.slice(0, Math.max(2, Math.ceil(points.length * 0.25)))
    return { d: exactPath(points), ground, nameY: Math.min(...lead.map((p) => p[1])) - 10 }
  }, [geo, line, scale])

  // A change that could not be saved gives the mark back.
  const failedHere = Boolean(view && saving.failed?.key === `method:${view.investor}`)
  useEffect(() => {
    if (failedHere && absorbing) { setAbsorbing(false); setEpoch((e) => e + 1) }
  }, [failedHere, absorbing])

  const patch = view && 'suggested_patch' in view ? view.suggested_patch : undefined
  const words = view && patch !== undefined ? describePatch(plan, patch) : null
  const takeable = patch != null && offer(plan, patch) === 'change'
  const take = (id: string, taken: PlanPatch) => {
    if (still) { saving.onTry(id, taken); return }
    // The mark is taken into the line first, pencil to ink along it; then the patch is saved as it came.
    setAbsorbing(true)
    later(() => saving.onTry(id, taken), ABSORB_MS)
  }

  const marks: { key: number; hand: Hand; phase: MarkPhase }[] = [
    ...lifting.map((m) => ({ ...m, phase: 'leaving' as const })),
    ...(speaking && seen ? [{ key: epoch, hand: handOf(speaking.id), phase: absorbing ? 'absorbing' as const : 'drawing' as const }] : []),
  ]
  const examples = voices.length - filled.length

  return (
    <div className="council">
      <div className="council-table" ref={table} data-speaking={speaking?.investor ?? ''}>
        <svg ref={svg} viewBox={`0 0 ${Math.max(1, w)} ${Math.max(1, h)}`} aria-hidden="true">
          {geo && <ellipse className="council-rim" cx={geo.cx} cy={geo.cy} rx={geo.rx} ry={geo.ry} />}
          {lay && <path className={`line line-market council-line${line ? '' : ' is-waiting'}`} data-matter={line ? 'ink' : 'pencil'} d={lay.d} />}
          {lay && <text className="council-line-name" x={lay.ground.x0} y={lay.nameY}>your plan</text>}
          <g className="council-marks">
            {lay && marks.map((m) => <PencilMark key={m.key} hand={m.hand} ground={lay.ground} phase={m.phase} pluckable={pluckable} />)}
          </g>
        </svg>
        <ul className="council-seats" aria-label="The methods at this table">
          {seats.map((seat) => {
            const on = seat === speaking
            return (
              <li
                key={seat.investor}
                className={`council-seat${seat.view ? '' : seat.example ? ' is-example' : ' is-empty'}${on ? ' is-speaking' : ''}`}
                ref={(el) => { if (el) places.current.set(seat.investor, el); else places.current.delete(seat.investor) }}
              >
                {seat.view || seat.example ? (
                  <button type="button" aria-pressed={on} disabled={absorbing} onClick={() => speak(seat.investor)}>
                    <span className="council-face"><DotPortrait investor={seat.investor} size={72} /></span>
                    {seat.view && own(seat.view)
                      ? <span className="cmp-caption"><b>Your own approach</b>{seat.lens && <span>{seat.lens}</span>}</span>
                      : <PortraitCaption investor={seat.investor} />}
                    {!seat.view && <span className="council-example-tag">Illustrative data</span>}
                    <span className="sr">{on ? ', speaking now' : ', hear this method'}</span>
                  </button>
                ) : (
                  <div className="council-vacant">
                    <span className="council-chair" aria-hidden="true" />
                    <span className="cmp-caption"><b>{seat.investor}</b>{seat.lens && <span>{seat.lens}</span>}</span>
                    <span className="sr">, no view at this table</span>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        <div className="council-under tiny">
          <p>
            {line && span ? (
              <>
                The line in the middle is your plan from {utcDay(span.start)} to {utcDay(span.end - 1)} UTC: <b className="num">{signed(line.pnl)}</b>.{' '}
                <Mark kind="replay">Replay, not a trade.</Mark>
              </>
            ) : (
              <>Your plan{'\u2019'}s own {REPLAY_DAYS} days will lie in the middle once they have been replayed.</>
            )}
          </p>
          {examples > 0 && filled.length > 0 && (
            <p>
              Inkling worked out {filled.length === 1 ? 'one view' : `${inWords(filled.length)} views`} for this plan. The other seats ask a preset example,
              marked <Mark kind="suggestion">Illustrative data</Mark>.
            </p>
          )}
        </div>
      </div>

      <div className="council-words" aria-live="polite">
        {voices.length > 1 && (
          <p className="council-turn">
            <button type="button" className="btn small line" disabled={absorbing} onClick={turnOn}>Turn the table</button>
            <span className="tiny quiet">Brings the next method round. A portrait can also be clicked.</span>
          </p>
        )}
        {view && speaking && (
          <div className="council-voice" key={speaking.investor}>
            <p className="council-who small">
              <Mark kind="suggestion">{label ?? 'Illustrative research perspective'}</Mark>
              {view.investor === chosen ? <span className="quiet"> The method you chose.</span> : null}
            </p>
            <Analysis analysis={view} />
            {'review' in view && typeof view.review === 'string' && view.review && view.review !== view.summary && <p className="lab-copy small">{view.review}</p>}
            {words && takeable && (
              <div className="council-change">
                <h3 className="lab-label">What this method would change</h3>
                <p className="council-change-title">{words.title}</p>
                <Diff rows={words.rows} />
                <p className="tiny quiet">
                  Suggested through {method(view.investor)}, written by {writtenBy(view.source)}. Taking it saves the next version of your draft. Nothing runs
                  until that version has been replayed and you have confirmed it.
                </p>
                <div className="actions">
                  <TryChange id={`method:${view.investor}`} patch={patch!} name={words.title} saving={saving} onTake={take} pending={absorbing} />
                </div>
                {!saving.allowed && saving.locked && <p className="tiny quiet">{saving.locked}</p>}
                <Failed id={`method:${view.investor}`} saving={saving} />
              </div>
            )}
            {words && !takeable && <p className="small quiet council-change">This method asks for no change to the plan as it stands.</p>}
          </div>
        )}
        {children}
        {!view && speaking?.example && (
          <div className="council-voice is-example" key={speaking.investor}>
            <p className="council-who small">
              <Mark kind="suggestion">Illustrative data</Mark>
              <span className="quiet"> A preset example, not worked out for your plan.</span>
            </p>
            <section className="ana">
              <h2>A question {method(speaking.investor)} tends to ask</h2>
              <p className="ana-ask">{speaking.example}</p>
              <p className="small ana-summary">
                {speaking.lens ? `${speaking.lens}. ` : ''}This is an example of how the method questions any plan. Inkling did not apply it to yours, so it
                comes with no figures and no change to take. These are not {possessive(speaking.investor)} words.
              </p>
            </section>
          </div>
        )}
        {replay && (
          <div className="council-replay">
            <h3 className="lab-label">What your own replay adds</h3>
            <p className="council-replay-text num">{replay}</p>
            <p className="tiny quiet">
              Written by fixed rules from the replay above. It covers the same {REPLAY_DAYS} days as the plan itself, so it is not independent validation.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
