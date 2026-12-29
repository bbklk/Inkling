import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Investor as Lens } from '@contract'
import { ApiError, get } from '@/api/client'
import { keys, useHome, useSaveProfile } from '@/api/queries'
import type { Home } from '@/api/types'
import { Mark } from '@/components/Mark'
import { PersonaCurve, useBox } from '@/components/PersonaCurve'
import { usd } from '@/lib/format'
import {
  DROP_SCENE, FIELDS, OWN_APPROACH, WORDS_LIMIT, answeredCount, firstUnanswered, investorName, isStep, nextStep, ownWords,
  personaFor, questionFor, readAnswers, sentence, wordsOf, type Answers, type Choice, type Field, type Step,
} from '@/lib/persona'
import '@/styles/onboarding.css'

/** An answer given here that the server has not confirmed yet. Null clears the answer. */
interface Draft { value: string | null; state: 'saving' | 'failed' }
type Drafts = Partial<Record<Field, Draft>>
type Change = readonly [field: Field, value: string | null]
/** A value the server would not take, and the question where the reader gave it. */
interface Refusal { step: Field; message: string }

/** How long a chosen answer stays on screen, inked, before the next question takes its place. */
const PAUSE_MS = 260
const SCENE_HOLD_MS = 450
const SCENE_FALL_MS = 2400
/** Answers longer than this may wrap inside the profile paragraph; shorter ones stay on one line. */
const LONG_ANSWER = 30

/** The count of characters appears once this many have been written. */
const COUNT_FROM = WORDS_LIMIT - 100

const stepUrl = (step: Step) => `/onboarding?step=${step}`

/** The server's public catalogue of research lenses: what it checks and asks for each investor. */
const useLenses = () =>
  useQuery({ queryKey: ['investors'], queryFn: () => get<Lens[]>('/api/investors'), staleTime: 3_600_000, retry: 1 })
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function Onboarding() {
  const home = useHome()
  if (home.data) return <Flow username={home.data.user.username} stored={home.data.profile} />
  if (home.isError) {
    return (
      <main className="page narrow onb">
        <h1>Your profile could not be opened</h1>
        <p className="notice error" role="alert">
          {home.error instanceof ApiError ? home.error.message : 'The server could not be reached.'} Nothing was lost.
        </p>
        <div className="actions">
          <button className="btn line" onClick={() => home.refetch()}>Try again</button>
          <Link className="btn plain" to="/home">Skip for now</Link>
        </div>
      </main>
    )
  }
  return <main className="page"><p className="busy" role="status">Opening your profile</p></main>
}

function Flow({ username, stored }: { username: string; stored: Record<string, unknown> }) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const { mutateAsync } = useSaveProfile()

  const server = useMemo(() => readAnswers(stored), [stored])
  const [drafts, setDrafts] = useState<Drafts>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [savedHere, setSavedHere] = useState(false)

  const answers = useMemo<Answers>(() => {
    const merged: Answers = { ...server }
    for (const field of FIELDS) {
      const draft = drafts[field]
      if (!draft) continue
      if (draft.value === null) delete merged[field]
      else merged[field] = draft.value
    }
    return merged
  }, [server, drafts])

  // Where to pick up is decided once, from what was stored when the page opened:
  // the first question without an answer, or the profile when all six have one.
  const [resume] = useState<Step>(() => firstUnanswered(server) ?? 'profile')
  const asked = params.get('step')
  const step: Step = isStep(asked) ? asked : resume

  const heading = useRef<HTMLElement | null>(null)
  const shownStep = useRef(step)
  const advancing = useRef<number | null>(null)
  const stay = useCallback(() => {
    if (advancing.current !== null) { window.clearTimeout(advancing.current); advancing.current = null }
  }, [])
  useEffect(() => {
    if (shownStep.current === step) return
    shownStep.current = step
    stay()
    // A new question is a new screen: start at its top and hand it to the keyboard and screen reader.
    window.scrollTo({ top: 0 })
    heading.current?.focus({ preventScroll: true })
  }, [step, stay])
  useEffect(() => stay, [stay])

  // Saves go out one field at a time and in order, so a quick change of mind can never be overtaken by the
  // answer before it, and another device's newer answers to other questions stay untouched (the server merges).
  // Changes that belong together are one job: if one of them fails, the ones after it are not sent.
  const queue = useRef<Promise<void>>(Promise.resolve())
  const persist = useCallback((changes: readonly Change[], from: Field) => {
    if (!changes.length) return
    setDrafts((d) => {
      const next = { ...d }
      for (const [field, value] of changes) next[field] = { value, state: 'saving' }
      return next
    })
    setSaveError(null)
    /** Marks each of these changes as failed, or drops it, if it is still the latest one for its field. */
    const mark = (these: readonly Change[], state: 'failed' | null) =>
      setDrafts((d) => {
        const next = { ...d }
        for (const [field, value] of these) {
          if (next[field]?.value !== value) continue
          if (state) next[field] = { value, state }
          else delete next[field]
        }
        return next
      })
    queue.current = queue.current.then(async () => {
      for (let i = 0; i < changes.length; i++) {
        const change = changes[i]!
        const [field, value] = change
        try {
          await mutateAsync({ [field]: value })
        } catch (error) {
          const unsent = changes.slice(i)
          if (error instanceof ApiError && error.status === 422) {
            // The server will not take this value, so sending it again cannot help:
            // the answer goes back to what is stored and the reader is told where they gave it.
            mark(unsent, null)
            stay()
            setRefusal({ step: from, message: error.message })
            navigate(stepUrl(from), { replace: true })
          } else {
            mark(unsent, 'failed')
            setSaveError(error instanceof ApiError ? error.message : 'Something went wrong.')
          }
          return
        }
        client.setQueryData<Home | null>(keys.home, (old) => (old ? { ...old, profile: { ...old.profile, [field]: value } } : old))
        mark([change], null)
        setSavedHere(true)
      }
    })
  }, [client, mutateAsync, navigate, stay])

  /** Records the reader's answer to `from`, then moves on unless told to stay on the question. */
  const answer = (from: Field, changes: readonly Change[], moveOn = true) => {
    if (advancing.current !== null) return
    setRefusal(null)
    persist(changes.filter(([field, value]) => {
      const draft = drafts[field]
      return draft ? draft.value !== value || draft.state === 'failed' : (server[field] ?? null) !== value
    }), from)
    if (!moveOn) return
    const after: Answers = { ...answers }
    for (const [field, value] of changes) {
      if (value === null) delete after[field]
      else after[field] = value
    }
    const next = nextStep(from, after)
    advancing.current = window.setTimeout(() => { advancing.current = null; navigate(stepUrl(next)) }, PAUSE_MS)
  }

  const failed = FIELDS.filter((f) => drafts[f]?.state === 'failed')
  const saving = FIELDS.some((f) => drafts[f]?.state === 'saving')
  const retry = () => persist(failed.map((f) => [f, drafts[f]!.value] as const), failed[0]!)

  const notSaved = failed.length > 0 && (
    <div className="notice error onb-unsaved" role="alert">
      <p>
        {failed.length === 1 ? 'One answer was not saved.' : `${failed.length} answers were not saved.`} {saveError} Your choice is kept on this page until it is.
      </p>
      <button className="btn line small" onClick={retry}>Save again</button>
    </div>
  )

  if (step === 'profile') {
    return <Reveal username={username} answers={answers} drafts={drafts} heading={heading} notice={notSaved} />
  }

  const index = FIELDS.indexOf(step)
  const question = questionFor(step)
  const previous = FIELDS[index - 1]
  const answered = answeredCount(answers)
  const words = wordsOf(answers)
  const own = answers.investor === OWN_APPROACH
  const refused = refusal?.step === step && (
    <p className="notice error onb-refused" role="alert">That answer was not accepted, so nothing changed. The server said: {refusal.message.replace(/Value error, /g, '')}</p>
  )

  const options = (choices: readonly Choice[]) =>
    choices.map((c) => (
      <OptionButton
        key={c.key}
        choice={c}
        chosen={answers[step] === c.key}
        onChoose={() => answer(step, [[step, c.key]])}
      />
    ))

  return (
    <main className="page onb">
      <div className="onb-head">
        <p className="onb-progress">
          <span className="num">{index + 1} of {FIELDS.length}</span>
          <span className="onb-ticks" aria-hidden="true">
            {FIELDS.map((f) => <i key={f} data-state={f === step ? 'here' : answers[f] ? 'done' : 'open'} />)}
          </span>
          <span role="status">{failed.length ? '' : saving ? 'Saving' : savedHere ? 'Saved' : ''}</span>
        </p>
        <Link className="btn plain small" to="/home">Skip for now</Link>
      </div>

      {notSaved}

      <div className="onb-layout">
        <section className="onb-q" aria-labelledby="onb-question" key={step}>
          {step === 'reaction' ? (
            <RiskScene heading={heading} ask={question.ask}>{options(question.choices)}</RiskScene>
          ) : (
            <>
              <h1 id="onb-question" tabIndex={-1} ref={heading as Ref<HTMLHeadingElement>}>{question.ask.replace('{username}', username)}</h1>
              {question.note && <p className="onb-note">{question.note}</p>}
              <div className={`onb-options${step === 'investor' ? ' two' : ''}`} role="group" aria-labelledby="onb-question">
                {options(question.choices)}
                {step === 'investor' && (
                  <OwnApproach
                    chosen={own}
                    words={own ? answers.philosophy ?? '' : words}
                    onUse={(text) => answer('investor', [['philosophy', text], ['investor', OWN_APPROACH]])}
                  />
                )}
              </div>
              {step === 'philosophy' && (own || words) && (
                // With an approach of their own, the reader's sentence is the answer here and stays editable.
                <WordsForm
                  id="onb-words"
                  label="In my own words"
                  help={own ? 'Inkling holds each proposal up to this sentence and quotes it back to you.' : 'You wrote this yourself. Choosing an answer above replaces it.'}
                  initial={words}
                  chosen={!!words}
                  submit="Save my words"
                  onSubmit={(text) => answer('philosophy', [['philosophy', text]])}
                />
              )}
            </>
          )}
          {refused}
          <div className="onb-foot">
            {previous && <Link className="btn plain small" to={stepUrl(previous)}>Back</Link>}
            <Link className="btn plain small" to={stepUrl(nextStep(step, answers))}>
              {answers[step] ? 'Keep this answer' : 'Skip this question'}
            </Link>
            {step === 'investor' && answers.investor && (
              <button type="button" className="btn plain small" onClick={() => answer('investor', [['investor', null]], false)}>Clear my choice</button>
            )}
          </div>
        </section>

        <aside className="onb-sofar" aria-labelledby="onb-sofar-title">
          <h2 id="onb-sofar-title">Your profile so far</h2>
          {answered === 0 ? (
            <p className="small quiet">Your answers collect here as one short paragraph. Each is saved the moment you give it, and you can change any of them later.</p>
          ) : (
            <>
              <Said answers={answers} drafts={drafts} />
              <div><Link className="btn line small" to={stepUrl('profile')}>See my profile</Link></div>
            </>
          )}
        </aside>
      </div>
    </main>
  )
}

function OptionButton({ choice, chosen, onChoose }: { choice: Choice; chosen: boolean; onChoose: () => void }) {
  return (
    <button type="button" className="option onb-option" aria-pressed={chosen} onClick={onChoose}>
      <span className="onb-option-text">
        <span>{choice.label}</span>
        {choice.line && <span className="onb-option-line">{choice.line}</span>}
      </span>
      <Check on={chosen} />
    </button>
  )
}

/** A pencil ring until the answer is chosen, then an inked tick. */
function Check({ on }: { on: boolean }) {
  return (
    <svg className="onb-check" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      {on ? (
        <>
          <circle cx="11" cy="11" r="10" fill="#3157f6" />
          <path d="M6.4 11.4l3.1 3.1 6.1-6.6" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <circle cx="11" cy="11" r="9" fill="none" stroke="#8a8f98" strokeWidth="1.5" strokeDasharray="2.4 3" />
      )}
    </svg>
  )
}

/**
 * The eighth choice: no listed investor, but the reader's own approach in a sentence.
 * The server keeps it as their preference and compares each proposal with it.
 */
function OwnApproach({ chosen, words, onUse }: { chosen: boolean; words: string; onUse: (words: string) => void }) {
  const [open, setOpen] = useState(chosen)
  if (!open) {
    return (
      <button type="button" className="option onb-option" aria-expanded={false} onClick={() => setOpen(true)}>
        <span className="onb-option-text">
          <span>My own approach</span>
          <span className="onb-option-line">Write how you invest in a sentence, and go by that.</span>
        </span>
        <Check on={false} />
      </button>
    )
  }
  return (
    <WordsForm
      id="onb-own"
      label="My own approach"
      help="How you invest, in a sentence. Inkling holds each proposal up to it and quotes it back to you."
      initial={words}
      chosen={chosen}
      submit="Use my own approach"
      autoFocus={!chosen}
      onSubmit={onUse}
    />
  )
}

/** A few lines for the reader's own words, kept within what the server stores. */
function WordsForm({ id, label, help, initial, chosen, submit, autoFocus, onSubmit }: {
  id: string
  label: string
  help: string
  initial: string
  /** The stored answer is what this form holds. */
  chosen: boolean
  submit: string
  autoFocus?: boolean
  onSubmit: (words: string) => void
}) {
  const [text, setText] = useState(initial)
  const words = ownWords(text)
  const current = chosen && !!words && words === initial
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (words) onSubmit(words)
  }
  return (
    <form className="onb-other" data-chosen={current} onSubmit={send}>
      <div className="onb-other-top">
        <label htmlFor={id}>{label}</label>
        {current && <Check on />}
      </div>
      <textarea
        id={id} rows={3} maxLength={WORDS_LIMIT} autoFocus={autoFocus} placeholder="I buy what I understand and hold it for years."
        value={text} onChange={(e) => setText(e.target.value)} aria-describedby={`${id}-help`}
      />
      <div className="onb-other-row">
        <span id={`${id}-help`} className="onb-option-line">
          {help}
          {text.length >= COUNT_FROM && <span className="num" role="status"> {text.length} of {WORDS_LIMIT} characters.</span>}
        </span>
        <button className="btn small" type="submit" disabled={!words}>{submit}</button>
      </div>
    </form>
  )
}

/**
 * The fifth question starts with a scene: an invented $1,000 position loses 15%.
 * The question and its answers take their place once the fall has been seen.
 */
function RiskScene({ heading, ask, children }: { heading: Ref<HTMLElement>; ask: string; children: ReactNode }) {
  const [seen, setSeen] = useState(reducedMotion)
  const onEnd = useCallback(() => setSeen(true), [])
  return (
    <>
      <p className="onb-setup" tabIndex={-1} ref={heading as Ref<HTMLParagraphElement>}>You put $1,000 into something you believe in.</p>
      <DropScene onEnd={onEnd} />
      <div className="onb-after" data-shown={seen}>
        <h1 id="onb-question">{ask}</h1>
        <div className="onb-options pair" role="group" aria-labelledby="onb-question">{children}</div>
      </div>
      <p className="sr" role="status">{seen ? ask : ''}</p>
    </>
  )
}

const SCENE_PAD = { top: 26, right: 84, bottom: 26, left: 2 }

function DropScene({ onEnd }: { onEnd: () => void }) {
  const [box, { w, h }] = useBox<HTMLDivElement>()
  const still = useMemo(reducedMotion, [])
  const [progress, setProgress] = useState(still ? 1 : 0)
  const [run, setRun] = useState(0)

  useEffect(() => {
    if (still) { onEnd(); return }
    let frame = 0
    let began: number | null = null
    const tick = (now: number) => {
      began ??= now
      const p = Math.min(1, Math.max(0, (now - began - SCENE_HOLD_MS) / SCENE_FALL_MS))
      setProgress(p)
      if (p < 1) frame = requestAnimationFrame(tick)
      else onEnd()
    }
    setProgress(0)
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [run, still, onEnd])

  const values = DROP_SCENE.values
  const steps = values.length - 1
  const ready = w > 40 && h > 40
  // True scale: the height of the plot is the distance from $1,000 to $850, plus a sliver of air.
  const span = DROP_SCENE.start - DROP_SCENE.end
  const hi = DROP_SCENE.start + span * 0.05
  const lo = DROP_SCENE.end - span * 0.05
  const x = (i: number) => SCENE_PAD.left + (i / steps) * (w - SCENE_PAD.left - SCENE_PAD.right)
  const y = (v: number) => SCENE_PAD.top + ((hi - v) / (hi - lo)) * (h - SCENE_PAD.top - SCENE_PAD.bottom)

  const at = progress * steps
  const whole = Math.min(steps, Math.floor(at))
  const part = at - whole
  const from = values[whole]!
  const value = from + ((values[whole + 1] ?? from) - from) * part
  let d = ''
  for (let i = 0; i <= whole; i++) d += `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(values[i]!).toFixed(1)}`
  if (part > 0) d += `L${x(at).toFixed(1)} ${y(value).toFixed(1)}`
  const done = progress >= 1
  const headX = x(at)
  const headY = y(value)

  return (
    <figure className="onb-scene">
      <div className="onb-scene-plot" ref={box}>
        {ready && (
          <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="An example, not real prices: $1,000 falls to $850 over three weeks, a loss of 15%.">
            <line className="onb-scene-ref" x1={x(0)} x2={x(steps)} y1={y(DROP_SCENE.start)} y2={y(DROP_SCENE.start)} />
            <text x={x(0) + 2} y={y(DROP_SCENE.start) - 8}>{usd(DROP_SCENE.start, 0)} put in</text>
            {done && <line className="onb-scene-ref" x1={x(0)} x2={x(steps)} y1={y(DROP_SCENE.end)} y2={y(DROP_SCENE.end)} />}
            <text x={x(0) + 2} y={h - 6}>Day 1</text>
            <text x={x(steps)} y={h - 6} textAnchor="end">Day {values.length}</text>
            <path className="onb-scene-line" d={d} />
            <circle cx={headX} cy={headY} r={5.5} fill="#3157f6" stroke="#fff" strokeWidth={1.5} />
            <text className="onb-scene-now" x={headX + 12} y={headY + 5}>{usd(Math.round(value), 0)}</text>
            {done && <text className="onb-scene-down" x={headX + 12} y={headY - 14}>Down 15%</text>}
          </svg>
        )}
      </div>
      <figcaption>
        <span>Example, not real prices.</span>
        {!still && <button type="button" className="btn line small" onClick={() => setRun((n) => n + 1)}>Play again</button>}
      </figcaption>
    </figure>
  )
}

/** A long answer may wrap, but its last word stays with the mark that says it can be changed. */
function Wrapped({ text }: { text: string }) {
  const cut = text.lastIndexOf(' ') + 1
  return <>{text.slice(0, cut)}<span className="onb-tail">{text.slice(cut)}</span></>
}

/** The reader's answers as their own short paragraph. Every answer is a way back to its question. */
function Said({ answers, drafts }: { answers: Answers; drafts: Drafts }) {
  const said = sentence(answers)
  const open = said.filter((s) => !s.answered)
  return (
    <div className="onb-said">
      <p>
        {said.filter((s) => s.answered).map((s) => (
          <span key={s.field}>
            {s.before}
            <Link
              className={`tok pick onb-tok${drafts[s.field] ? ' unsaved' : ''}${s.text.length > LONG_ANSWER ? ' long' : ''}`}
              to={stepUrl(s.field)}
              aria-label={`${s.before}${s.text}${s.after} Change this answer.`}
            >
              {s.text.length > LONG_ANSWER ? <Wrapped text={s.text} /> : s.text}
            </Link>
            {s.after}{' '}
          </span>
        ))}
      </p>
      {open.length > 0 && (
        <p className="onb-open">
          Still open:{' '}
          {open.map((s, i) => (
            <span key={s.field}>
              <Link className="tok pending onb-tok" to={stepUrl(s.field)}>{s.text}</Link>
              {i < open.length - 1 ? ', ' : '.'}
            </span>
          ))}
        </p>
      )}
    </div>
  )
}

function Reveal({ username, answers, drafts, heading, notice }: {
  username: string
  answers: Answers
  drafts: Drafts
  heading: Ref<HTMLElement>
  notice: ReactNode
}) {
  const persona = useMemo(() => personaFor(username, answers), [username, answers])
  const open = firstUnanswered(answers)
  const lenses = useLenses()
  const lens = Array.isArray(lenses.data) ? lenses.data.find((l) => l.investor === answers.investor) : undefined
  const source = lens?.sources.find((src) => /^https:\/\//.test(src.url))

  if (persona.answered === 0) {
    return (
      <main className="page narrow onb">
        <h1 tabIndex={-1} ref={heading as Ref<HTMLHeadingElement>}>No profile yet, {username}</h1>
        <p className="onb-note">Six short questions, about half a minute. Each answer is saved the moment you give it, and any of them can be skipped.</p>
        <div className="actions">
          <Link className="btn ink" to={stepUrl('experience')}>Start the questions</Link>
          <Link className="btn plain" to="/home">Skip for now</Link>
        </div>
      </main>
    )
  }

  return (
    <main className="page onb onb-reveal">
      {notice}
      <div className="onb-top">
        <div className="onb-who">
          <h1 tabIndex={-1} ref={heading as Ref<HTMLHeadingElement>} aria-live="polite">{persona.headline}</h1>
          <p className="onb-lede">{persona.description}</p>
          {persona.words && <p className="onb-words">{'\u201c'}{persona.words}{'\u201d'}</p>}
          <p className="small onb-reason">
            {persona.reason}
            {open && <> This is drawn from {persona.answered} of {FIELDS.length} answers. <Link to={stepUrl(open)}>Answer the rest</Link></>}
          </p>
        </div>
        <PersonaCurve username={username} answers={answers} drawIn />
      </div>

      <div className="onb-reveal-grid">
        <section aria-labelledby="onb-idea-title">
          <h2 id="onb-idea-title">A first idea for {persona.title.replace(/^The /, 'the ')}</h2>
          <p className="onb-idea">{'\u201c'}{persona.idea}{'\u201d'}</p>
          <p className="small onb-idea-note">{persona.ideaNote}</p>
          <div className="actions">
            <Link className="btn" to={`/home?idea=${encodeURIComponent(persona.idea)}`}>Start with this idea</Link>
            <Link className="btn plain" to="/home">Write my own</Link>
          </div>
          <p className="tiny onb-fine">
            <Mark kind="suggestion">Suggestion.</Mark> Nothing is bought until you have seen its replay and confirmed it, and then only with test money.
          </p>
        </section>

        <section aria-labelledby="onb-how-title">
          <h2 id="onb-how-title">How you invest</h2>
          <dl className="sheet onb-sheet">
            <dt>Core idea</dt>
            <dd>{persona.core}</dd>
            <dt>You favour</dt>
            <dd>{persona.favours}</dd>
            <dt>Keywords</dt>
            <dd><ul className="onb-keywords">{persona.keywords.map((k) => <li key={k}>{k}</li>)}</ul></dd>
            <dt>With risk</dt>
            <dd><b>{persona.risk.label}</b><span className="onb-risk-note">{persona.risk.note}</span></dd>
            {lens && (
              <>
                <dt>On each idea</dt>
                <dd>
                  {lens.description}
                  <span className="onb-risk-note">
                    Inkling will ask: {lens.question}
                    {source && <> From <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a>.</>}
                  </span>
                </dd>
              </>
            )}
          </dl>
        </section>
      </div>

      <section className="onb-answers" aria-labelledby="onb-answers-title">
        <h2 id="onb-answers-title">Your answers</h2>
        <Said answers={answers} drafts={drafts} />
        <p className="small onb-fine">
          Every highlighted answer can be changed.
          {investorName(answers.investor)
            ? ` Your persona follows ${investorName(answers.investor)}: pick someone else and it changes with them.`
            : answers.investor
              ? ' Your persona follows your own approach: pick an investor and it changes with them.'
              : ' Your persona follows the investor you pick, or your style until you pick one.'}
        </p>
      </section>
    </main>
  )
}
