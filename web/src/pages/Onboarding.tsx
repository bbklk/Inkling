import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode, type Ref } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { InvestorOverview, PersonaResponse } from '@contract'
import { ApiError } from '@/api/client'
import { keys, useHome, useInvestors, usePersona, useSaveProfile } from '@/api/queries'
import type { Home } from '@/api/types'
import { nudge } from '@/components/Companion'
import { DotPortrait, usePortraitName } from '@/components/DotPortrait'
import { useFrame } from '@/components/Line'
import { Mark } from '@/components/Mark'
import { Card, CARD_PER, CARD_W, LINE, type CardData, type CardHandle, type CardTimes } from '@/components/onboarding/Card'
import { prepareFace, useFace } from '@/components/onboarding/faces'
import { Bends, Figures, LineBand, inkPath, place, type Box } from '@/components/onboarding/LineBand'
import { cardImage, download, fileName } from '@/components/onboarding/saveCard'
import { useBox } from '@/components/PersonaCurve'
import { usd } from '@/lib/format'
import { Spring } from '@/lib/line'
import { reducedMotion } from '@/lib/motion'
import {
  DROP_SCENE, FIELDS, OWN_APPROACH, WORDS_LIMIT, adoptCatalogue, answeredCount, dayKey, emblemOf, firstUnanswered, investorChoices, isStep, lensOf,
  linePoints, nextStep, ownWords, portray, profileCode, questionFor, readAnswers, sentence, serialOf, suggestedInvestor, wordsOf,
  type Answers, type Choice, type Emblem, type Field, type Step,
} from '@/lib/persona'
import '@/styles/onboarding.css'

/** An answer given here that the server has not confirmed yet. Null clears the answer. */
interface Draft { value: string | null; state: 'saving' | 'failed' }
type Drafts = Partial<Record<Field, Draft>>
type Change = readonly [field: Field, value: string | null]
/** A value the server would not take, and the question where the reader gave it. */
interface Refusal { step: Field; message: string }

/** A place in the window, in CSS pixels. */
interface Point { x: number; y: number }
/**
 * What the profile plays when the reader gets there: the whole reveal the first time they
 * finish the questions, or only the portrait and the name after they change the investor.
 * The point is where they last clicked, which the lemon ground spreads from; the band is
 * where their inked line was on the question page, which it lifts off from.
 */
interface Play extends Point { kind: 'arrive' | 'change'; band?: Box }
/** The reader has finished and is on the way to the profile: it opens once everything is saved and the server has answered. */
interface Leaving { at: number; pause: number; play: Play | null }

/** How long a chosen answer stays on screen, inked, before the next question takes its place. */
const PAUSE_MS = 260
const SCENE_HOLD_MS = 450
const SCENE_FALL_MS = 2400
/** The count of characters appears once this many have been written. */
const COUNT_FROM = WORDS_LIMIT - 100
/** The companion says something this long after the reveal has come to rest. */
const MEET_AFTER_MS = 3000

const stepUrl = (step: Step) => `/onboarding?step=${step}`

/** Where a control was clicked, or its middle when it was pressed from the keyboard. */
function pointOf(e: { clientX?: number; clientY?: number }, control: Element): Point {
  if (e.clientX || e.clientY) return { x: e.clientX ?? 0, y: e.clientY ?? 0 }
  const box = control.getBoundingClientRect()
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
}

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
  const lenses = useInvestors()
  const persona = usePersona()
  const catalogue = lenses.data
  useEffect(() => adoptCatalogue(catalogue), [catalogue])

  const server = useMemo(() => readAnswers(stored, catalogue), [stored, catalogue])
  const [drafts, setDrafts] = useState<Drafts>({})
  /** Saves under way, each counted until the server's reading of the new profile has come back too. */
  const [settling, setSettling] = useState(0)
  const [leaving, setLeaving] = useState<Leaving | null>(null)
  /** The reader has finished and everything is in: ink is running along their line. */
  const [inking, setInking] = useState(false)
  const [play, setPlay] = useState<Play | null>(null)
  const settled = useCallback(() => setPlay(null), [])
  const [saveError, setSaveError] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [savedHere, setSavedHere] = useState(false)

  // What the server has accepted while saves are still going out. A reading of the profile taken
  // between two saves can be a step behind; until the saves have settled, an accepted answer stands.
  const [held, setHeld] = useState<Partial<Record<Field, string | null>>>({})
  const answers = useMemo<Answers>(() => {
    const merged: Answers = { ...server }
    for (const field of FIELDS) {
      const value = drafts[field] ? drafts[field].value : held[field]
      if (value === undefined) continue
      if (value === null) delete merged[field]
      else merged[field] = value
    }
    return merged
  }, [server, drafts, held])

  // Where to pick up is decided once, from what was stored when the page opened:
  // the first question without an answer, or the profile when all six have one.
  const [resume] = useState<Step>(() => firstUnanswered(server) ?? 'profile')
  const asked = params.get('step')
  const step: Step = isStep(asked) ? asked : resume

  // The reveal is earned once, by a reader whose profile still had a question open when the page did.
  const earned = useRef(firstUnanswered(server) === null)
  /** The investor the profile page last showed. */
  const seenInvestor = useRef<string | null>(server.investor ?? null)
  useEffect(() => {
    if (step === 'profile') seenInvestor.current = answers.investor ?? null
  }, [step, answers.investor])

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
    setSettling((n) => n + 1)
    queue.current = queue.current.then(async () => {
      try {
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
              setLeaving(null)
              setInking(false)
              setRefusal({ step: from, message: error.message })
              navigate(stepUrl(from), { replace: true })
            } else {
              mark(unsent, 'failed')
              setSaveError(error instanceof ApiError ? error.message : 'Something went wrong.')
            }
            return
          }
          client.setQueryData<Home | null>(keys.home, (old) => (old ? { ...old, profile: { ...old.profile, [field]: value } } : old))
          setHeld((h) => ({ ...h, [field]: value }))
          mark([change], null)
          setSavedHere(true)
        }
        // Each save asks the server to read the profile again. Wait for that reading, so the
        // profile page never shows the risk label or first idea of the answers before these.
        await client.refetchQueries({ queryKey: keys.persona, fetchStatus: 'fetching' }, { cancelRefetch: false })
      } finally {
        setSettling((n) => n - 1)
      }
    })
  }, [client, mutateAsync, navigate, stay])

  useEffect(() => {
    if (settling === 0) setHeld((h) => (Object.keys(h).length ? {} : h))
  }, [settling])

  const failed = FIELDS.filter((f) => drafts[f]?.state === 'failed')
  const saving = FIELDS.some((f) => drafts[f]?.state === 'saving')
  const retry = () => persist(failed.map((f) => [f, drafts[f]!.value] as const), failed[0]!)
  // The card's portrait is worked out away from the page, ahead of the moment it is needed:
  // for every choice while the reader is choosing, and for the one they have chosen.
  const face = useFace(answers.investor, username)
  useEffect(() => {
    if (step !== 'investor') return
    for (const choice of investorChoices(catalogue)) prepareFace(choice.key, username)
    prepareFace(OWN_APPROACH, username)
  }, [step, catalogue, username])
  /** Everything the profile page shows is in, and belongs to the answers as they now stand. */
  const ready = settling === 0 && !persona.isPending && !lenses.isPending && face !== null

  /** The reader has dealt with the last open question: the profile opens as soon as it can be shown whole. */
  const finish = (point: Point, investor: string | null, pause: number) => {
    const kind = !earned.current ? 'arrive' : investor !== seenInvestor.current ? 'change' : null
    setLeaving({ at: performance.now(), pause, play: kind && { kind, ...point } })
    prepareFace(investor, username)
    // The line is at the top of the page: bring it back into view, so the reader sees it take its ink.
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }
  const unsaved = failed.length > 0
  useEffect(() => {
    if (!leaving) return
    // An answer that did not reach the server keeps the reader here, where they can send it again.
    if (unsaved) { setLeaving(null); setInking(false); return }
    if (!ready) return
    const timer = window.setTimeout(() => {
      // The first arrival is inked on this page first; the profile opens when the ink has run.
      if (leaving.play?.kind === 'arrive' && !reducedMotion()) { setInking(true); return }
      if (leaving.play?.kind === 'arrive') earned.current = true
      setPlay(leaving.play)
      setLeaving(null)
      navigate(stepUrl('profile'))
    }, Math.max(0, leaving.pause - (performance.now() - leaving.at)))
    return () => window.clearTimeout(timer)
  }, [leaving, unsaved, ready, navigate])
  const inked = (band: Box) => {
    if (!leaving?.play) return
    earned.current = true
    setPlay({ ...leaving.play, band: band.w > 0 ? band : undefined })
    setLeaving(null)
    setInking(false)
    navigate(stepUrl('profile'))
  }

  // Like the rest of the reveal, the inking can be cut short: a press or a key opens the finished card at once.
  useEffect(() => {
    if (!inking) return
    const skip = () => {
      earned.current = true
      setPlay(null)
      setLeaving(null)
      setInking(false)
      navigate(stepUrl('profile'))
    }
    const quiet = { capture: true, passive: true } as const
    window.addEventListener('pointerdown', skip, quiet)
    window.addEventListener('keydown', skip, quiet)
    return () => {
      window.removeEventListener('pointerdown', skip, quiet)
      window.removeEventListener('keydown', skip, quiet)
    }
  }, [inking, navigate])

  /** Records the reader's answer to `from`, then moves on from `point`, or stays on the question when there is none. */
  const answer = (from: Field, changes: readonly Change[], point: Point | null) => {
    if (advancing.current !== null || leaving) return
    setRefusal(null)
    persist(changes.filter(([field, value]) => {
      const draft = drafts[field]
      return draft ? draft.value !== value || draft.state === 'failed' : (server[field] ?? null) !== value
    }), from)
    if (!point) return
    const after: Answers = { ...answers }
    for (const [field, value] of changes) {
      if (value === null) delete after[field]
      else after[field] = value
    }
    const next = nextStep(from, after)
    if (next === 'profile') finish(point, after.investor ?? null, PAUSE_MS)
    else advancing.current = window.setTimeout(() => { advancing.current = null; navigate(stepUrl(next)) }, PAUSE_MS)
  }

  const notSaved = failed.length > 0 && (
    <div className="notice error onb-unsaved" role="alert">
      <p>
        {failed.length === 1 ? 'One answer was not saved.' : `${failed.length} answers were not saved.`} {saveError} Your choice is kept on this page until it is.
      </p>
      <button className="btn line small" onClick={retry}>Save again</button>
    </div>
  )

  if (step === 'profile') {
    return (
      <Reveal
        username={username} answers={answers} drafts={drafts} heading={heading} notice={notSaved}
        catalogue={catalogue} persona={persona.data} ready={ready} play={play} onSettled={settled}
      />
    )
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

  const onward = nextStep(step, answers)
  const picking = step === 'investor'
  const nearest = picking ? suggestedInvestor(answers) : null

  const options = (choices: readonly Choice[]) =>
    choices.map((c) => (
      <OptionButton
        key={c.key}
        choice={c}
        chosen={answers[step] === c.key}
        onChoose={(point) => answer(step, [[step, c.key]], point)}
        face={picking ? <DotPortrait investor={c.key} size={FACE_SMALL} /> : undefined}
        lens={picking ? lensOf(c.key, catalogue)?.lens : undefined}
        hint={c.key === nearest ? `Nearest to \u201c${answers.philosophy}\u201d` : undefined}
      />
    ))

  return (
    <main className="page onb onb-asking" data-tight={step === 'reaction' || step === 'investor' ? '' : undefined}>
      <div className="onb-head">
        <p className="onb-progress">
          <span className="num">{index + 1} of {FIELDS.length}</span>
          <span role="status">{unsaved ? '' : saving ? 'Saving' : leaving ? 'Drawing your profile' : savedHere ? 'Saved' : ''}</span>
        </p>
        <div className="onb-head-links">
          {answered > 0 && <Link className="btn plain small" to={stepUrl('profile')}>See my profile</Link>}
          <Link className="btn plain small" to="/home">Skip for now</Link>
        </div>
      </div>

      <aside className="onb-band" aria-label="Your profile so far">
        <LineBand username={username} answers={answers} step={step} thinking={!!leaving && !ready} inking={inking} onInked={inked} />
        <Bends said={sentence(answers)} step={step} unsaved={(field) => !!drafts[field]} urlOf={stepUrl} />
        <p className="onb-band-note">
          {answered === 0
            ? 'Each answer bends one stretch of this line. It is saved the moment you give it, and you can change any of them later. The line is an emblem of your answers, not price data.'
            : 'Your line. An emblem drawn from your name and your answers, not price data.'}
        </p>
      </aside>

      {notSaved}

      <section className="onb-q" aria-labelledby="onb-question" key={step}>
        {step === 'reaction' ? (
          <RiskScene heading={heading} ask={question.ask}>{options(question.choices)}</RiskScene>
        ) : (
          <>
            <h1 id="onb-question" tabIndex={-1} ref={heading as Ref<HTMLHeadingElement>}><Figures text={question.ask.replace('{username}', username)} /></h1>
            {question.note && <p className="onb-note">{question.note}</p>}
            <div className="onb-options" data-count={picking ? 8 : question.choices.length} role="group" aria-labelledby="onb-question">
              {options(picking ? investorChoices(catalogue) : question.choices)}
              {picking && (
                <OwnApproach
                  chosen={own}
                  words={own ? answers.philosophy ?? '' : words}
                  face={<DotPortrait investor={OWN_APPROACH} reader={username} size={FACE_SMALL} />}
                  lens={lensOf(OWN_APPROACH, catalogue)?.lens}
                  onUse={(text, point) => answer('investor', [['philosophy', text], ['investor', OWN_APPROACH]], point)}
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
                onSubmit={(text, point) => answer('philosophy', [['philosophy', text]], point)}
              />
            )}
          </>
        )}
        {refused}
        <div className="onb-foot">
          {previous && <Link className="btn plain small" to={stepUrl(previous)}>Back</Link>}
          <Link
            className="btn plain small" to={stepUrl(onward)}
            onClick={onward === 'profile' ? (e) => {
              // The last open question: the profile waits for the server's reading before it opens.
              e.preventDefault()
              if (!leaving) finish(pointOf(e, e.currentTarget), answers.investor ?? null, 0)
            } : undefined}
          >
            {answers[step] ? 'Keep this answer' : 'Skip this question'}
          </Link>
          {picking && answers.investor && (
            <button type="button" className="btn plain small" onClick={() => answer('investor', [['investor', null]], null)}>Clear my choice</button>
          )}
        </div>
      </section>
    </main>
  )
}

/** The width of the small portrait on each investor option. */
const FACE_SMALL = 48

function OptionButton({ choice, chosen, onChoose, face, lens, hint }: {
  choice: Choice
  chosen: boolean
  onChoose: (point: Point) => void
  /** A portrait, for an option that is a person. Their name and the name of their method go beside it. */
  face?: ReactNode
  lens?: string
  /** A pencil note: why this option might suit the reader. A suggestion, never a choice made for them. */
  hint?: string
}) {
  return (
    <button type="button" className={`option onb-option${face ? ' person' : ''}`} aria-pressed={chosen} onClick={(e) => onChoose(pointOf(e, e.currentTarget))}>
      {face}
      <span className="onb-option-text">
        <span className="onb-option-who">
          <span>{choice.label}</span>
          {lens && <span className="onb-option-lens">{lens}</span>}
        </span>
        {choice.line && <span className="onb-option-line">{choice.line}</span>}
        {hint && <Mark kind="suggestion">{hint}</Mark>}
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
function OwnApproach({ chosen, words, face, lens, onUse }: {
  chosen: boolean
  words: string
  /** The reader's initial in dots, and what the catalogue calls an approach of one's own. */
  face: ReactNode
  lens?: string
  onUse: (words: string, point: Point) => void
}) {
  const [open, setOpen] = useState(chosen)
  if (!open) {
    return (
      <button type="button" className="option onb-option person" aria-expanded={false} onClick={() => setOpen(true)}>
        {face}
        <span className="onb-option-text">
          <span className="onb-option-who">
            <span>My own approach</span>
            {lens && <span className="onb-option-lens">{lens}</span>}
          </span>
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
      face={face}
      lens={lens}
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
function WordsForm({ id, label, face, lens, help, initial, chosen, submit, autoFocus, onSubmit }: {
  id: string
  label: string
  face?: ReactNode
  lens?: string
  help: string
  initial: string
  /** The stored answer is what this form holds. */
  chosen: boolean
  submit: string
  autoFocus?: boolean
  onSubmit: (words: string, point: Point) => void
}) {
  const [text, setText] = useState(initial)
  const words = ownWords(text)
  const current = chosen && !!words && words === initial
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (words) onSubmit(words, pointOf({}, e.currentTarget.querySelector('button[type="submit"]') ?? e.currentTarget))
  }
  return (
    <form className="onb-other" data-chosen={current} onSubmit={send}>
      <div className="onb-other-top">
        {face}
        <span className="onb-option-who">
          <label htmlFor={id}>{label}</label>
          {lens && <span className="onb-option-lens">{lens}</span>}
        </span>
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
    // A reader in a hurry can cut the fall short: a press or a key shows its end, and the question with it.
    const skip = () => {
      cancelAnimationFrame(frame)
      setProgress(1)
      onEnd()
    }
    const quiet = { capture: true, passive: true } as const
    window.addEventListener('pointerdown', skip, quiet)
    window.addEventListener('keydown', skip, quiet)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointerdown', skip, quiet)
      window.removeEventListener('keydown', skip, quiet)
    }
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

/** When each part of the reveal starts, in milliseconds from arrival. Left out, a part is simply there. */
interface Times { card: CardTimes; name?: number; sides?: number; end: number }

const timesFor = (kind: Play['kind'], face: boolean, flight: boolean): Times =>
  kind === 'arrive'
    ? face
      ? { card: { flight, paper: 420, accent: 1000, face: 950, extras: 1400, caption: 2050, lead: 2150, name: 2350, words: 2650, details: 2850, serial: 3200 }, sides: 3300, end: 3750 }
      : { card: { flight, paper: 420, lead: 1050, name: 1250, extras: 1400, details: 1850, serial: 2200 }, sides: 2300, end: 2750 }
    : face
      ? { card: { accent: 0, face: 0, extras: 300, caption: 1100, name: 1000, words: 1250 }, name: 1000, end: 1950 }
      : { card: { name: 0, extras: 0 }, name: 0, end: 950 }

/** The props that give an element its place in the sequence: a shared motion class and when it starts. */
const at = (ms: number | undefined, motion: string, base?: string) =>
  ms === undefined ? { className: base } : { className: base ? `${base} ${motion}` : motion, style: { animationDelay: `${ms}ms` } }

/**
 * The day a card was drawn. The server keeps no date for a profile, so this browser remembers
 * the day it first drew the card for these answers; other answers, or another browser, start from today.
 */
function useCardDate(username: string, answers: Answers): Date {
  const code = profileCode(username, answers)
  const key = `inkling.card.${username}`
  const date = useMemo(() => {
    try {
      const kept = JSON.parse(localStorage.getItem(key) ?? 'null') as { code?: unknown; day?: unknown } | null
      if (kept && kept.code === code && typeof kept.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(kept.day)) return new Date(`${kept.day}T00:00:00Z`)
    } catch {
      // Storage can be switched off; the card is then dated today on every visit.
    }
    return new Date()
  }, [key, code])
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify({ code, day: dayKey(date) }))
    } catch {
      // See above.
    }
  }, [key, code, date])
  return date
}

function Reveal({ username, answers, drafts, heading, notice, catalogue, persona, ready, play, onSettled }: {
  username: string
  answers: Answers
  drafts: Drafts
  heading: Ref<HTMLElement>
  notice: ReactNode
  /** The server's investors and what it calls each method. Absent when it could not be loaded. */
  catalogue: InvestorOverview[] | undefined
  /** The server's reading of the profile: risk label, first idea and explanation. Absent when it could not be loaded. */
  persona: PersonaResponse | undefined
  /** False while a save, the server's reading after it, or the portrait is still on its way. */
  ready: boolean
  play: Play | null
  onSettled: () => void
}) {
  // The page opens once, when everything is in, so nothing on it changes after it appears.
  const [open, setOpen] = useState(ready)
  useEffect(() => { if (ready) setOpen(true) }, [ready])
  const [playing, setPlaying] = useState<Play | null>(() => (play && !reducedMotion() ? play : null))
  const [arrived] = useState(play?.kind === 'arrive')
  const [flipped, setFlipped] = useState(false)
  const [image, setImage] = useState<{ state: 'idle' | 'busy' | 'failed' } | { state: 'saved'; name: string }>({ state: 'idle' })
  const card = useRef<CardHandle>(null)

  const chosen = answers.investor
  const dots = useFace(chosen, username)
  const who = usePortraitName(chosen)
  const answered = answeredCount(answers)
  const date = useCardDate(username, answers)
  const shown = useMemo(() => portray(username, answers, catalogue), [username, answers, catalogue])
  const emblem = useMemo(() => emblemOf(username, answers), [username, answers])
  const said = useMemo(() => sentence(answers), [answers])
  const face = !!chosen && !!who

  // One sequence, then stillness. A press, a key or a scroll ends it at once, at its end state.
  useEffect(() => {
    if (!open) return
    if (!playing) { onSettled(); return }
    const end = () => setPlaying(null)
    const timer = window.setTimeout(end, timesFor(playing.kind, face, !!playing.band).end)
    const quiet = { capture: true, passive: true } as const
    const inputs = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const input of inputs) window.addEventListener(input, end, quiet)
    return () => {
      window.clearTimeout(timer)
      for (const input of inputs) window.removeEventListener(input, end, quiet)
    }
  }, [open, playing, face, onSettled])

  // The reader meets their companion here, once the page has been still for a moment.
  useEffect(() => {
    if (!arrived || !open || playing) return
    const timer = window.setTimeout(() => nudge('patience'), MEET_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [arrived, open, playing])

  const data = useMemo<CardData>(() => ({
    username, emblem, lead: shown.lead, name: shown.name, id: shown.id, keywords: shown.keywords,
    who: face ? { name: who.name, lens: who.lens } : null,
    dots: face && dots ? dots : [],
    riskLabel: persona?.risk_label ?? null, idea: persona?.first_idea ?? null, explanation: persona?.explanation ?? null,
    date, serial: serialOf(username, answers, date), said,
  }), [username, emblem, shown, face, who?.name, who?.lens, dots, persona, date, answers, said])

  if (answered === 0) {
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
  if (!open || dots === null) return <main className="page onb"><p className="busy" role="status">Drawing your profile</p></main>

  const times = playing ? timesFor(playing.kind, face, !!playing.band) : null
  const entry = catalogue?.find((i) => i.investor === chosen)
  const source = entry?.sources.find((src) => /^https:\/\//.test(src.url))
  const words = shown.id === 'custom' || !chosen ? wordsOf(answers) : ''
  const nearest = suggestedInvestor(answers)
  const unanswered = firstUnanswered(answers)
  const origin = playing ? ({ '--onb-fx': `${playing.x}px`, '--onb-fy': `${playing.y}px` } as CSSProperties) : undefined

  const save = async () => {
    const front = card.current?.front()
    if (!front || image.state === 'busy') return
    setImage({ state: 'busy' })
    try {
      const name = fileName(username, shown.name)
      download(await cardImage(front), name)
      setImage({ state: 'saved', name })
    } catch {
      setImage({ state: 'failed' })
    }
  }

  return (
    <main className="page onb onb-reveal" data-play={playing?.kind} style={origin}>
      <div className="onb-ground" aria-hidden="true" />
      {notice}
      {playing?.band && <Flight emblem={emblem} from={playing.band} to={() => card.current?.band() ?? null} onLanded={() => card.current?.showBand()} />}
      <div className="onb-stage">
        <div {...at(times?.sides, 'm-rise', 'onb-side')}>
          <h1 tabIndex={-1} ref={heading as Ref<HTMLHeadingElement>} aria-live="polite">
            <span className="onb-h-lead"><Figures text={shown.lead} /> </span>
            <span className="onb-h-name"><span {...at(times?.name, 'm-ink-text')}>{shown.name}</span></span>
          </h1>
          {shown.description && <p className="onb-lede">{shown.description}</p>}
          {words && <p className="onb-words">{'\u201c'}{words}{'\u201d'}</p>}
          {!chosen && (
            <p className="notice pencil onb-neutral">
              No investor is chosen, so Inkling reviews your ideas without one method in mind.
              {nearest && <> Your answer {'\u201c'}{answers.philosophy}{'\u201d'} sits nearest to {nearest}.</>}{' '}
              <Link to={stepUrl('investor')}>Choose an investor</Link>
            </p>
          )}
          {unanswered && (
            <p className="small onb-reason">
              This is drawn from {answered} of {FIELDS.length} answers. <Link to={stepUrl(unanswered)}>Answer the rest</Link>
            </p>
          )}
          <section className="onb-answers" aria-labelledby="onb-answers-title">
            <h2 id="onb-answers-title">Your answers</h2>
            <Bends said={said} unsaved={(field) => !!drafts[field]} urlOf={stepUrl} list />
            <p className="tiny onb-fine">
              Each one is a bend in your line and can be changed.
              {!chosen ? ' Choose an investor and the card takes the name of their method.'
                : chosen === OWN_APPROACH ? ' The card is named for your own approach: choose an investor and it changes with them.'
                : ` The card is named for ${chosen}\u2019s method: choose someone else and it changes with them.`}
            </p>
          </section>
        </div>

        <div className="onb-hold">
          <Card ref={card} data={data} times={times?.card ?? null} flipped={flipped} onFlip={setFlipped} />
          <div {...at(times?.sides, 'm-rise', 'onb-tools')}>
            <button type="button" className="btn line small" aria-pressed={flipped} onClick={() => setFlipped((f) => !f)}>{flipped ? 'Show the front' : 'Turn the card over'}</button>
            <button type="button" className="btn line small" onClick={save} disabled={image.state === 'busy'}>{image.state === 'busy' ? 'Drawing the image' : 'Save as image'}</button>
          </div>
          <p className="tiny onb-saved" role="status">
            {image.state === 'saved' ? <>Saved as <span className="num">{image.name}</span>. It was drawn in this browser and sent nowhere.</>
              : image.state === 'failed' ? 'The image could not be drawn in this browser. Nothing was lost: try again, or take a screenshot of the card.'
              : ''}
          </p>
        </div>

        <div {...at(times?.sides, 'm-rise', 'onb-side')}>
          <section aria-labelledby="onb-idea-title">
            <h2 id="onb-idea-title">A first idea</h2>
            {persona ? (
              <>
                <p className="onb-idea">{'\u201c'}<Figures text={persona.first_idea} />{'\u201d'}</p>
                <div className="actions">
                  <Link className="btn" to={`/home?idea=${encodeURIComponent(persona.first_idea)}`}>Start with this idea</Link>
                  <Link className="btn plain" to="/home">Write my own</Link>
                </div>
              </>
            ) : (
              <>
                <p className="onb-lede">The first idea and the risk label could not be loaded. Your answers are saved. Start with an idea of your own, or open this page again later.</p>
                <div className="actions"><Link className="btn" to="/home">Write my own</Link></div>
              </>
            )}
            <p className="tiny onb-fine">
              <Mark kind="suggestion">Suggestion.</Mark> Nothing is bought until you have seen its replay and confirmed it, and then only with test money.
            </p>
          </section>

          {(entry || persona) && (
            <section aria-labelledby="onb-how-title">
              <h2 id="onb-how-title">How you invest</h2>
              <dl className="onb-how">
                {entry && (
                  <>
                    <dt>Method</dt>
                    <dd>
                      <b>{entry.lens}</b> {entry.description}
                      <span className="onb-how-note">
                        Inkling will ask: {entry.question}
                        {source && <> From <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a>.</>}
                      </span>
                    </dd>
                  </>
                )}
                {persona && (
                  <>
                    <dt>When prices fall</dt>
                    <dd>
                      <b>{persona.risk_label}</b>
                      <span className="onb-how-note">{persona.explanation}</span>
                    </dd>
                  </>
                )}
              </dl>
            </section>
          )}
        </div>
      </div>
    </main>
  )
}

/**
 * The inked line on its way from the question page to the card. It is carried whole, as an
 * object: its box travels on springs and the line keeps its shape, so nothing about it wobbles.
 */
function Flight({ emblem, from, to, onLanded }: { emblem: Emblem; from: Box; to: () => Box | null; onLanded: () => void }) {
  const svg = useRef<SVGSVGElement>(null)
  const path = useRef<SVGPathElement>(null)
  const tip = useRef<SVGCircleElement>(null)
  const unit = useMemo(() => linePoints(emblem, CARD_PER), [emblem])
  const state = useRef({
    x: new Spring(from.x, { stiffness: 95, damping: 15 }),
    y: new Spring(from.y, { stiffness: 95, damping: 15 }),
    w: new Spring(from.w, { stiffness: 95, damping: 17 }),
    h: new Spring(from.h, { stiffness: 95, damping: 17 }),
    weight: new Spring(2.4, { stiffness: 95, damping: 17 }),
    waited: 0,
    aimed: false,
    landed: false,
  })
  const landed = useRef(onLanded)
  landed.current = onLanded
  const aim = useRef(to)
  aim.current = to

  useFrame((dt) => {
    const s = state.current
    if (s.landed) return
    s.waited += dt
    // A breath on the page first, then the lift.
    if (!s.aimed && s.waited > 0.16) {
      const end = aim.current()
      if (!end) { s.landed = true; landed.current(); return }
      s.aimed = true
      s.x.target = end.x
      s.y.target = end.y
      s.w.target = end.w
      s.h.target = end.h
      s.weight.target = (LINE * end.w) / (CARD_W - 80)
    }
    const springs = [s.x, s.y, s.w, s.h, s.weight]
    for (const spring of springs) spring.step(dt)
    const points = place(unit, { x: s.x.value, y: s.y.value, w: s.w.value, h: s.h.value })
    const end = points[points.length - 1]!
    path.current?.setAttribute('d', inkPath(points))
    path.current?.setAttribute('stroke-width', s.weight.value.toFixed(2))
    tip.current?.setAttribute('transform', `translate(${end[0].toFixed(1)} ${end[1].toFixed(1)})`)
    tip.current?.setAttribute('r', (s.weight.value * 2).toFixed(2))
    if (s.aimed && (springs.every((spring) => Math.abs(spring.value - spring.target) < 0.4 && Math.abs(spring.velocity) < 6) || s.waited > 2.4)) {
      s.landed = true
      landed.current()
      if (svg.current) svg.current.style.visibility = 'hidden'
    }
  })

  return (
    <svg ref={svg} className="onb-flight" aria-hidden="true">
      <path ref={path} d={inkPath(place(unit, from))} strokeWidth={2.4} />
      <circle ref={tip} r={0} />
    </svg>
  )
}
