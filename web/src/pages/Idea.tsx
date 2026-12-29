import { startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import type { PortfolioContext } from '@contract'
import { ApiError } from '@/api/client'
import {
  answerBody, rereadIdea, sendAnswer, strategyQuery, useAnswerIdea, useIdea, useIdeaComparison, useIdeaResearch, useProposals,
  type IdeaDetail, type IdeaResearch,
} from '@/api/ideas'
import { useHome } from '@/api/queries'
import type { Idea, Strategy } from '@/api/types'
import { Analysis } from '@/components/Analysis'
import { Journey, type JourneyAnswer, type JourneyOutcome } from '@/components/journey/Journey'
import { Mark } from '@/components/Mark'
import { plural, usd, utcDay, utcStamp } from '@/lib/format'
import {
  answersKey, arrival, closedField, distinctAssets, draftText, exitGap, fieldLabel, figures, findParts, fitOf, headlineTitle,
  intentWords, MAX_ANSWER, modeNote, orderProposals, proposalRequestId, questionParts, recallProposal, recallQuestions, rememberProposal,
  rememberQuestion, rowFor, segments, sideGap, signedUsd, sourceWords, strategiesFor, understoodSlots, usableHeadlines, voiceSize,
  type IdeaReplay, type ReplayRow, type Slot,
} from '@/lib/ideas'
import { LOOKS, type LookName } from '@/lib/figure'
import { useFlags } from '@/lib/flags'
import { journeySteps, lookFor } from '@/lib/ideasJourney'
import { reducedMotion, useTween } from '@/lib/motion'
import { exitText, planText } from '@/lib/plan'
import { modeMark, readinessView, statusView } from '@/lib/status'
import { withTransition } from '@/lib/transition'
import '@/styles/ideas.css'

type Question = NonNullable<Idea['question']>

/** Server messages come with or without a full stop; shown inside a sentence they always end with one. */
const message = (error: unknown) => {
  const text = error instanceof Error && error.message ? error.message.trim() : 'Something went wrong.'
  return /[.!?]$/.test(text) ? text : `${text}.`
}
const statusOf = (error: unknown) => (error instanceof ApiError ? error.status : 0)
/** The server understood the request and will not act on it as it stands. */
const refusedBy = (error: unknown) => statusOf(error) === 422
const rewriteLink = (idea: Idea) => `/home?idea=${encodeURIComponent(idea.text)}`
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The words travel for about this long before anything is drawn on them. */
const LANDING_MS = 520
/** One ink stroke. */
const STROKE_MS = 380
/** The whole reading takes about this long, however many parts there are. */
const READING_MS = 1200
const DAY = 86_400

export function IdeaPage() {
  const { id = '' } = useParams()
  const idea = useIdea(id)

  if (idea.data) return <Workspace key={idea.data.idea_id} idea={idea.data} />
  if (idea.isPending) return <main className="page"><p className="busy" role="status">Finding your idea</p></main>
  if (statusOf(idea.error) === 404) {
    return (
      <main className="page narrow">
        <h1 className="ideas-title">This idea is not in your account.</h1>
        <p className="ideas-gap">It may belong to another account, or the link is incomplete. Your own ideas are listed on the home page.</p>
        <Link className="btn" to="/home">Back to home</Link>
      </main>
    )
  }
  return (
    <main className="page narrow">
      <p className="notice error" role="alert">Your idea could not be loaded. {message(idea.error)}</p>
      <div className="actions" style={{ marginTop: 14 }}>
        <button className="btn line small" onClick={() => idea.refetch()}>Try again</button>
        <Link className="btn plain small" to="/home">Back to home</Link>
      </div>
    </main>
  )
}

function Workspace({ idea: latest }: { idea: IdeaDetail }) {
  /** The preview in which the questions are a route. With it off this page is exactly as it was. */
  const journey = useFlags((s) => s.journeyPaths)
  // On the route the next question is shown the moment its reply is in; the rest of the page follows it.
  const following = useDeferredValue(latest)
  const idea = journey ? following : latest
  const id = idea.idea_id
  const home = useHome()
  const answer = useAnswerIdea(id)
  const [editing, setEditing] = useState<string | null>(null)
  /** The part the reader's last answer filled in: it is inked where it stands. */
  const [inked, setInked] = useState<{ key: string; n: number } | null>(null)
  /** An answer was changed on this visit, so the strategies on the server no longer follow the answers. */
  const [changed, setChanged] = useState(false)

  // The page the reader has just sent their words to plays the reading once. Any other way in,
  // a reload included, shows everything settled.
  const [arrived] = useState(() => arrival.from(id) && !reducedMotion())
  const [playing, setPlaying] = useState(arrived)
  useEffect(() => { arrival.done(id) }, [id])

  const answers = idea.answers ?? {}
  const inputs = answersKey(answers)
  const slots = useMemo(() => understoodSlots(idea), [idea])
  const parts = useMemo(() => findParts(idea.text, idea.understood), [idea.text, idea.understood])
  const size = voiceSize(idea.text)
  // A long thought is set small, where a label under a word would run into its neighbours:
  // there the parts are underlined in place and named in the list below.
  const glossed = size !== 's'
  const spoken = slots.filter((s) => s.from === 'words')
  const placed = new Set(glossed ? parts.filter((p) => spoken.some((s) => s.key === p.key)).map((p) => p.key) : [])
  const marked = parts.filter((p) => spoken.some((s) => s.key === p.key))
  const turns = spoken.length
  const step = turns > 1 ? Math.min(240, (READING_MS - STROKE_MS) / (turns - 1)) : 0
  const after = LANDING_MS + (turns ? (turns - 1) * step + STROKE_MS : 0) + 120
  const turnOf = (key: string) => Math.max(0, spoken.findIndex((s) => s.key === key))

  // The reader's hand always wins: the first click, key or scroll settles the page at once.
  useEffect(() => {
    if (!playing) return
    const stop = () => setPlaying(false)
    const key = (e: KeyboardEvent) => { if (!e.repeat) stop() }
    const timer = setTimeout(stop, after + 900)
    const acts = ['pointerdown', 'wheel', 'touchstart'] as const
    for (const act of acts) addEventListener(act, stop, { passive: true, capture: true })
    addEventListener('keydown', key, true)
    return () => {
      clearTimeout(timer)
      for (const act of acts) removeEventListener(act, stop, true)
      removeEventListener('keydown', key, true)
    }
  }, [playing, after])

  useEffect(() => { if (idea.question) rememberQuestion(id, idea.question) }, [id, idea.question])

  const open = idea.question !== null
  const settled = !open && !editing
  const profile = home.data?.profile

  // While something is still open the server replays its provisional candidates on the answers so far.
  const provisional = useIdeaComparison(id, { inputs }, open)

  // Strategies from before the server linked them to their idea are only known from the home lists.
  const linked = useMemo(() => idea.strategies ?? [], [idea.strategies])
  const legacy = useMemo(
    () => (home.data ? strategiesFor(idea, home.data.ideas, home.data.strategies).filter((s) => !s.idea_id) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [home.data, idea.idea_id, idea.text, idea.created_at],
  )
  const requestId = profile ? proposalRequestId(idea, profile) : null
  // New strategies are asked for when there are none, when this browser asked for the ones that
  // exist (the same id returns them, a new id means an answer or the investor changed), or when
  // an answer was changed here. Strategies written from somewhere else are shown as they are.
  const ask = settled && requestId !== null && ((linked.length === 0 && legacy.length === 0) || recallProposal(id) !== null || changed)
  const investor = typeof profile?.investor === 'string' ? profile.investor : ''
  const researched = useIdeaResearch(id, `${inputs}|${investor}`, settled)
  const proposed = useProposals(id, ask ? requestId : null)
  useEffect(() => { if (proposed.isSuccess && requestId && ask) rememberProposal(id, requestId) }, [proposed.isSuccess, requestId, ask, id])

  const current = ask && proposed.data ? proposed.data : null
  const strategies = useMemo(() => {
    if (!current) return orderProposals(linked.length ? linked : legacy, answers.focus)
    // The saved row wins once it has moved past the one in the proposal response.
    return current.map((p) => {
      const saved = linked.find((s) => s.strategy_id === p.strategy_id)
      return saved && saved.version > p.version ? saved : p
    })
  }, [current, linked, legacy, answers.focus])
  const earlier = current ? linked.filter((s) => !current.some((p) => p.strategy_id === s.strategy_id)) : []

  // Whatever was already written when the page opened is simply there. Only strategies that
  // appear afterwards, because of something the reader did here, are sketched in.
  const known = useRef<Set<string> | null>(null)
  const seen = (known.current ??= new Set([...linked, ...legacy].map((s) => s.strategy_id)))

  const comparable = useMemo(() => strategies.filter((s) => s.idea_id === id).slice(0, 8), [strategies, id])
  const compared = useIdeaComparison(
    id,
    { inputs, strategies: comparable.map((s) => ({ strategy_id: s.strategy_id, version: s.version })) },
    settled && comparable.length > 0,
  )

  const send = (field: string, value: string) => {
    const text = value.trim().slice(0, MAX_ANSWER)
    if (!text || answer.isPending) return
    answer.mutate({ field, answer: text }, {
      onSuccess: () => {
        setEditing(null)
        setInked((was) => ({ key: field, n: (was?.n ?? 0) + 1 }))
        if (linked.length || legacy.length) setChanged(true)
      },
    })
  }

  // The route preview sends its answers itself, so it can resend the same request and keep an old reply off the page.
  const written = useRef(false)
  written.current = linked.length + legacy.length > 0
  // An answer given on the route: the part it filled is inked in the list, and strategies written before it no longer follow the answers.
  const onRouteAnswer = useCallback((field: string) => {
    setInked((was) => ({ key: field, n: (was?.n ?? 0) + 1 }))
    if (written.current) setChanged(true)
  }, [])

  const remembered = editing ? recallQuestions(id)[editing] : undefined
  const asking: Question | null = editing
    ? remembered ?? { field: editing, question: `Change your answer for \u201c${fieldLabel(editing).toLowerCase()}\u201d`, options: [] }
    : idea.question
  // Only the method applied to what is on screen now: never one kept from an earlier answer.
  const analysis = settled && researched.data ? researched.data.analysis ?? idea.analysis : idea.analysis
  const timing = { '--ideas-step': `${step}ms`, '--ideas-after': `${after}ms`, '--ideas-landing': `${LANDING_MS}ms` } as CSSProperties

  return (
    <main className="page ideas-idea" data-arrival={playing ? '' : undefined} style={timing}>
      <header className="ideas-head">
        <h1 className="thought ideas-voice ideas-thought" data-travel="thought" data-size={size} data-glossed={placed.size > 0 ? '' : undefined}>
          {segments(idea.text, marked).map((seg, i) => seg.part ? (
            <span
              key={i} className="ideas-part" data-part={seg.part.key}
              data-label={placed.has(seg.part.key) ? fieldLabel(seg.part.key) : undefined}
              style={{ '--i': turnOf(seg.part.key) } as CSSProperties}
            >
              {seg.text}
              <Stroke />
            </span>
          ) : seg.text)}
        </h1>
        {idea.created_at ? <p className="tiny quiet num ideas-written">You wrote this {utcStamp(idea.created_at)}.</p> : null}
      </header>

      {journey && (
        <IdeaRoute idea={latest} preparing={ask && proposed.isPending} onAnswered={onRouteAnswer} />
      )}

      <div className="ideas-columns">
        <div className="ideas-main">
          <section className="ideas-read" aria-labelledby="ideas-read">
            <h2 id="ideas-read" className="sr">What was understood</h2>
            <p className="ideas-reading">
              It reads as {intentWords(idea.intent)}. <span className="quiet">{sourceWords(idea.understood?.source)}</span>
            </p>
            <dl className="ideas-slots">
              {slots.map((s) => (
                <SlotItem
                  key={s.key} slot={s} inPlace={placed.has(s.key)} turn={turnOf(s.key)}
                  asked={s.key === idea.question?.field} editing={editing} busy={answer.isPending} sketch={inked !== null} onRoute={journey}
                  fresh={inked?.key === s.key ? inked.n : 0}
                  onChange={() => { answer.reset(); setEditing(editing === s.key ? null : s.key) }}
                />
              ))}
            </dl>
            <p className="tiny quiet ideas-key">
              <span className="ideas-ink">Ink</span> is what was taken from your words and answers. <span className="ideas-blank">A dashed line</span> is still open.
            </p>
          </section>

          {!journey && asking && (
            <Ask
              key={asking.field}
              idea={idea}
              question={asking}
              current={editing ? answers[editing] : undefined}
              saving={answer.isPending ? answer.variables?.answer : undefined}
              failed={answer.isError ? { answer: answer.variables?.answer ?? '', error: answer.error } : null}
              onAnswer={(value) => send(asking.field, value)}
              onCancel={editing ? () => { answer.reset(); setEditing(null) } : undefined}
            />
          )}

          {settled && (
            <Proposals
              idea={idea}
              proposed={proposed}
              asking={ask}
              waiting={requestId === null}
              strategies={strategies}
              earlier={earlier}
              compared={compared}
              known={seen}
            />
          )}
        </div>

        <aside className="ideas-margin" aria-label="Evidence and research">
          {open && <Shape idea={idea} replay={provisional} countUp={arrived} />}
          {settled && <Checked idea={idea} researched={researched} />}
          <Analysis analysis={analysis} compact={!settled} />
          {settled && <Headlines researched={researched} />}
        </aside>
      </div>
    </main>
  )
}

/**
 * The questions of an idea as a route (preview). The server's reply to an answer is drawn here the
 * moment it arrives, in a render of the route alone; the rest of the page follows when it has
 * read the same reply.
 */
function IdeaRoute({ idea, preparing, onAnswered }: { idea: IdeaDetail; preparing: boolean; onAnswered: (field: string) => void }) {
  const client = useQueryClient()
  const id = idea.idea_id
  /** The latest reply to an answer given here. It is used only while it is newer than the idea the page holds. */
  const [ahead, setAhead] = useState<Idea | null>(null)
  const shown = ahead && typeof ahead.idea_revision === 'number' && ahead.idea_revision > (idea.idea_revision ?? -1) ? ahead : idea
  const steps = useMemo(() => journeySteps(shown, recallQuestions(id)), [shown, id])
  const compose = useCallback((field: string, value: string) => answerBody(client, id, field, value), [client, id])
  const send = useCallback(async (body: JourneyAnswer): Promise<JourneyOutcome> => {
    try {
      const reply = await sendAnswer(client, id, body)
      setAhead(reply)
      startTransition(() => onAnswered(body.field))
      return { ok: true, revision: reply.idea_revision }
    } catch (error) {
      const kind = statusOf(error) === 409 ? 'conflict' : refusedBy(error) ? 'refused' : 'failed'
      // The idea changed somewhere else: it is read again before anything is said, so the page shows where it stands.
      if (kind === 'conflict') await rereadIdea(client, id).catch(() => undefined)
      return { ok: false, kind, message: message(error) }
    }
  }, [client, id, onAnswered])
  return (
    <Journey
      steps={steps} question={shown.question} revision={shown.idea_revision} preparing={preparing}
      look={lookFor(idea.analysis?.lens, Object.keys(LOOKS) as LookName[], 'reader')}
      compose={compose} send={send}
      note={(q) => (q.field === 'mode' && q.options.length > 0 ? <RunsNote idea={shown} options={q.options} /> : null)}
      meaning={(q, option) => (q.field === 'mode' ? modeNote(q.options, eligibleFor(shown)).meanings[option] : undefined)}
    />
  )
}

const eligibleFor = (idea: Idea) => (typeof idea.understood?.testnet_eligible === 'boolean' ? idea.understood.testnet_eligible : undefined)

/** What cannot be changed later about where an idea runs, for the route preview. Each choice's meaning stands beside it. */
function RunsNote({ idea, options }: { idea: Idea; options: string[] }) {
  const note = modeNote(options, eligibleFor(idea))
  return (
    <p className="small quiet journey-note">
      {note.later}
      {note.rewrite ? <> <Link to="/home">Write a new idea</Link></> : null}
    </p>
  )
}

/** One stroke of the pen under a word. It is drawn from its first point to its last. */
function Stroke() {
  return (
    <svg className="ideas-stroke" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path pathLength={1} d="M1 3.6 C 18 2.2, 34 4.4, 52 3.2 S 84 2.4, 99 3.4" />
    </svg>
  )
}

function SlotItem({ slot, inPlace, turn, asked, editing, busy, fresh, sketch, onRoute, onChange }: {
  slot: Slot; inPlace: boolean; turn: number; asked: boolean; editing: string | null; busy: boolean; fresh: number
  /** The questions are shown as a route above: answers are changed there, at their node. */
  onRoute: boolean
  /** The reader has answered something on this visit, so a part that opens now is sketched in. */
  sketch: boolean
  onChange: () => void
}) {
  const state = slot.value === null ? 'open' : 'known'
  return (
    // A part that is labelled under its own word is not repeated for the eye; the list stays complete for a screen reader.
    <div className={inPlace ? 'sr' : undefined} data-state={state} data-from={slot.from ?? undefined} style={{ '--i': turn } as CSSProperties}>
      <dt>{slot.label}</dt>
      <dd className="num">
        {slot.value === null ? (
          <span className={asked && sketch ? 'ideas-blank ideas-sketching' : 'ideas-blank'}>{asked ? (editing ? 'not answered yet' : onRoute ? 'asked above' : 'asked below') : 'not said'}</span>
        ) : slot.from === 'answer' && !onRoute ? (
          <button
            type="button" className="ideas-answer" aria-pressed={editing === slot.key} disabled={busy}
            aria-label={`${slot.label}: ${slot.value}. ${editing === slot.key ? 'Changing this answer' : 'Change this answer'}`} onClick={onChange}
          >
            <span key={fresh} className={fresh ? 'ideas-ink ideas-inking' : 'ideas-ink'}>{slot.value}</span>
            <span className="ideas-change">{editing === slot.key ? 'Changing' : 'Change'}</span>
          </button>
        ) : slot.from === 'answer' ? (
          <span key={fresh} className={fresh ? 'ideas-ink ideas-inking' : 'ideas-ink'}>{slot.value}</span>
        ) : (
          <span className="ideas-ink ideas-said">{slot.value}</span>
        )}
      </dd>
    </div>
  )
}

/** A whole number that runs to its value when it changes. On an arrival it starts from nothing. */
function Count({ value, from }: { value: number; from?: number }) {
  const [target, setTarget] = useState(from ?? value)
  useEffect(() => { setTarget(value) }, [value])
  return <>{Math.round(useTween(target))}</>
}

function Money({ value, from }: { value: number; from?: number }) {
  const [target, setTarget] = useState(from ?? value)
  useEffect(() => { setTarget(value) }, [value])
  return <>{signedUsd(useTween(target))}</>
}

const lastDay = (replay: IdeaReplay) => utcDay(replay.end - DAY)

/** What a replayed candidate did, as one sentence. */
function Outcome({ row, days, countUp }: { row: ReplayRow; days: number; countUp: boolean }) {
  if (row.error) return <>It could not be replayed: {row.error}</>
  const f = figures(row)
  const from = countUp ? 0 : undefined
  return (
    <>
      {f.conditional
        ? f.met === null ? null : <>The condition was met on <b className="num"><Count value={f.met} from={from} /></b> of the last {days} days. </>
        : row.mode === 'Watch' ? null : <>It has no condition to wait for. </>}
      {row.mode === 'Watch'
        ? 'Watch only: nothing is bought or sold.'
        : f.resultValue === null
          ? 'No order would have filled.'
          : <>It would have ended <b className="num"><Money value={f.resultValue} from={from} /></b>{f.ofBudget ? `, ${f.ofBudget}` : ''}.</>}
    </>
  )
}

/**
 * For an idea about the reader's own holdings: the server's summary of their test portfolio first,
 * then what a fall would cost. Everything proposed after it is a hypothetical comparison.
 */
function Holdings({ context, exposure, said }: {
  context: PortfolioContext | null | undefined
  exposure: IdeaReplay['exposure'] | null | undefined
  /** The summary is already on screen, as the opening of the question being asked. */
  said?: boolean
}) {
  if (!context && !exposure) return null
  const atRisk = exposure ? Number(exposure.amount) > 0 : false
  return (
    <div className="ideas-holdings">
      {context && (
        <>
          <h3>Your test portfolio</h3>
          {said ? null : <p className="small">{context.summary}</p>}
          <p className="tiny quiet num">
            Simulation account: {usd(context.cash)} in cash, {usd(context.equity)} in total, {usd(context.net_exposure)} net
            and {usd(context.gross_exposure)} gross in the market, {plural(context.positions, 'open position')}.
          </p>
        </>
      )}
      {exposure && (!context || atRisk) ? <p className="small">{exposure.basis}</p> : null}
      {exposure && atRisk && (
        <>
          <ul className="small num">
            {exposure.scenarios.map((s) => (
              <li key={s.drop_pct}>A {s.drop_pct}% fall would cost {usd(s.loss)}, or {usd(s.half_loss)} with half of it in cash.</li>
            ))}
          </ul>
          <p className="tiny quiet">Every holding is assumed to fall by the same share, before costs and before any protective exit.</p>
        </>
      )}
    </div>
  )
}

/**
 * The strategy taking shape while questions are still open: the server's provisional candidates
 * for the answers so far, each replayed on the same 30 days. It is redrawn after every answer.
 */
function Shape({ idea, replay, countUp }: { idea: Idea; replay: UseQueryResult<IdeaReplay>; countUp: boolean }) {
  const data = replay.data
  const hypothetical = Boolean(data && (data.exposure || data.portfolio_context))
  return (
    <section className="ideas-shape" aria-labelledby="ideas-shape" aria-live="polite" aria-busy={replay.isFetching}>
      <h2 id="ideas-shape">Taking shape</h2>
      {!data && replay.isPending && <p className="busy" role="status">Replaying the last 30 days on what is known so far</p>}
      {!data && replay.isError && (refusedBy(replay.error) ? (
        <div className="notice pencil ideas-refused">
          <p>As it is written, this is not a rule the server can run yet. It says: {message(replay.error)}</p>
          <p>An answer below may settle it. If it does not, <Link to={rewriteLink(idea)}>rewrite the idea</Link>; your words will be in the line.</p>
        </div>
      ) : (
        <>
          <p className="small quiet">The 30-day replay could not be loaded. {message(replay.error)}</p>
          <button className="btn line small ideas-retry" onClick={() => replay.refetch()}>Replay again</button>
        </>
      ))}
      {data && (
        <>
          <Holdings
            context={data.portfolio_context ?? idea.portfolio_context} exposure={data.exposure}
            said={Boolean(data.portfolio_context && idea.question?.question.includes(data.portfolio_context.summary))}
          />
          <p className="small quiet ideas-shape-lede">
            {data.rows.length === 1 ? 'With what is known so far, it would be:' : `With what is known so far, it could be tested ${data.rows.length} ways:`}
          </p>
          <ul className="ideas-drafts">
            {data.rows.map((row, i) => (
              <li key={`${row.title}:${i}`} className="ideas-draft">
                <p className="ideas-draft-line">{draftText(row)}</p>
                <p className="small">
                  {data.rows.length > 1 || hypothetical ? <b>{hypothetical ? `Hypothetical. ${row.title}` : row.title}. </b> : null}
                  <Outcome row={row} days={data.days} countUp={countUp} />
                </p>
              </li>
            ))}
          </ul>
          <p className="tiny quiet ideas-shape-foot">
            <Mark kind="replay">Replay, not a trade</Mark>
            <span className="num">The {data.days} completed days from {utcDay(data.start)} to {lastDay(data)} UTC. Parts you have not answered use the server&rsquo;s defaults.</span>
          </p>
        </>
      )}
    </section>
  )
}

function Ask({ idea, question, current, saving, failed, onAnswer, onCancel }: {
  idea: Idea
  question: Question
  current?: string
  saving?: string
  failed: { answer: string; error: unknown } | null
  onAnswer: (value: string) => void
  onCancel?: () => void
}) {
  const [other, setOther] = useState('')
  const busy = saving !== undefined
  const closed = closedField(question.field)
  // Without the original choices (they are only known in the tab that saw the question) typing is the one way left.
  const free = !closed || question.options.length === 0
  const submit = (e: FormEvent) => { e.preventDefault(); onAnswer(other) }
  const refused = failed && refusedBy(failed.error) ? failed : null
  const typed = refused !== null && !question.options.includes(refused.answer)
  const asked = questionParts(question.question)
  const note = question.field === 'mode' && question.options.length > 0
    ? modeNote(question.options, typeof idea.understood?.testnet_eligible === 'boolean' ? idea.understood.testnet_eligible : undefined)
    : null

  return (
    <section className="question ideas-ask" aria-labelledby="ideas-question" aria-busy={busy}>
      <h2 id="ideas-question" data-long={asked.lead ? '' : undefined}>
        {asked.lead ? <span className="ideas-ask-lead">{asked.lead} </span> : null}
        <span className="ideas-ask-line">{asked.ask}</span>
      </h2>
      {current && !question.options.includes(current) && <p className="small quiet ideas-current">Your answer now: <b>{current}</b></p>}
      {question.options.length > 0 && (
        <div className="options" role="group" aria-labelledby="ideas-question">
          {question.options.map((option) => (
            <button key={option} type="button" className="option" disabled={busy} data-refused={refused?.answer === option ? '' : undefined} onClick={() => onAnswer(option)}>
              <span className="ideas-option">
                {option}
                {note?.meanings[option] ? <small>{note.meanings[option]}</small> : null}
              </span>
              {saving === option
                ? <span className="busy" role="status">Saving</span>
                : refused?.answer === option ? <span className="tiny ideas-no">Not accepted</span>
                : option === current ? <span className="tiny quiet">Your answer now</span> : null}
            </button>
          ))}
        </div>
      )}
      {note && (
        <p className="small quiet ideas-runs">
          {note.later}
          {note.rewrite ? <> <Link to="/home">Write a new idea</Link></> : null}
        </p>
      )}
      {refused && !typed && (
        <p className="notice error ideas-refusal" role="alert">
          &ldquo;{refused.answer}&rdquo; was not accepted. The server says: {message(refused.error)} Choose another answer, or <Link to={rewriteLink(idea)}>rewrite the idea</Link>.
        </p>
      )}
      {free ? (
        <form className="ideas-other" onSubmit={submit}>
          <div className="field">
            <label htmlFor="ideas-other">{question.options.length ? 'Something else' : 'Your new answer'}</label>
            <div className="ideas-other-row">
              <input
                id="ideas-other" value={other} maxLength={MAX_ANSWER} disabled={busy} autoComplete="off"
                onChange={(e) => setOther(e.target.value)} placeholder={question.field === 'amount' ? 'An amount in dollars' : 'Say it in your own words'}
                aria-invalid={typed ? true : undefined} aria-describedby={typed ? 'ideas-other-refused' : undefined}
              />
              <button className="btn line" type="submit" disabled={busy || !other.trim()}>Answer</button>
            </div>
            {typed && (
              <span className="error small" id="ideas-other-refused" role="alert">
                &ldquo;{refused.answer}&rdquo; was not accepted. The server says: {message(refused.error)} Your answer is still in the box to correct, or you can <Link to={rewriteLink(idea)}>rewrite the idea</Link>.
              </span>
            )}
            {busy && saving !== undefined && !question.options.includes(saving) && <span className="busy" role="status">Saving</span>}
          </div>
        </form>
      ) : (
        <p className="tiny quiet ideas-note">These are the only places this idea can run, so there is nothing to type here.</p>
      )}
      {failed && !refused ? <p className="notice error" role="alert">Your answer was not saved. {message(failed.error)} Try it again.</p> : null}
      {onCancel && <button type="button" className="btn plain small ideas-keep" disabled={busy} onClick={onCancel}>Keep my answer as it is</button>}
    </section>
  )
}

const slotValue = (idea: Idea) => understoodSlots(idea).find((s) => s.key === 'symbol')?.value ?? null

/** What the server looked up before proposing anything. It is advice for the reader, kept apart from the proposals. */
function Checked({ idea, researched }: { idea: Idea; researched: UseQueryResult<IdeaResearch> }) {
  const assets = researched.data ? distinctAssets(researched.data.assets) : []
  return (
    <section className="ideas-checked" aria-labelledby="ideas-research" aria-live="polite">
      <h2 id="ideas-research">What we checked</h2>
      {researched.isPending && <p className="busy" role="status">Checking what can be traded and which prices exist</p>}
      {researched.isError && (
        <>
          <p className="notice error" role="alert">
            The check did not finish. {message(researched.error)}{' '}
            {refusedBy(researched.error) ? <>Change an answer, or <Link to={rewriteLink(idea)}>rewrite the idea</Link>.</> : null}
          </p>
          <button className="btn line small ideas-retry" onClick={() => researched.refetch()}>Check again</button>
        </>
      )}
      {researched.isSuccess && assets.length === 0 && <p className="small quiet">Nothing tradable was found for this idea. Change an answer, or write the idea with the name of an asset.</p>}
      {assets.length > 0 && (
        <>
          {!slotValue(idea) && <p className="small ideas-gap">You did not name an asset, so these were chosen to stand for your view.</p>}
          <ul className="ideas-assets">
            {assets.map((a) => (
              <li key={a.plan.symbol}>
                <b className="ideas-symbol">{a.plan.symbol}</b>
                <span>{a.market_listed === true ? 'Listed on Hyperliquid' : a.market_listed === false ? 'Not listed on Hyperliquid' : 'Listing could not be checked'}</span>
                <span>{a.testnet_enabled ? 'The testnet can trade it' : 'The testnet cannot trade it: simulation or watch only'}</span>
                <span className="num">
                  {a.coverage ? <>Prices from <span className="ideas-date">{utcDay(a.coverage[0])}</span> to <span className="ideas-date">{utcDay(a.coverage[1])}</span></> : 'No price history found'}
                  {a.source ? <span className="quiet ideas-source">Source: {a.source}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

function Headlines({ researched }: { researched: UseQueryResult<IdeaResearch> }) {
  const news = researched.data ? usableHeadlines(researched.data.news) : []
  if (news.length === 0) return null
  return (
    <section className="ideas-related" aria-labelledby="ideas-headlines">
      <h2 id="ideas-headlines">Recent headlines</h2>
      <ul className="ideas-news">
        {news.map((h) => (
          <li key={h.url}>
            <a href={h.url} target="_blank" rel="noopener noreferrer">{headlineTitle(h)}</a>
            <span className="tiny quiet num">{h.source} &middot; {utcStamp(h.published_at)} &middot; opens the original</span>
          </li>
        ))}
      </ul>
      <p className="tiny quiet ideas-note">Public headlines the server found for this idea, listed as published. Inkling did not write or check them.</p>
    </section>
  )
}

function Proposals({ idea, proposed, asking, waiting, strategies, earlier, compared, known }: {
  idea: Idea
  proposed: UseQueryResult<Strategy[]>
  asking: boolean
  /** The reader's profile is still loading, so nothing can be asked yet. */
  waiting: boolean
  strategies: Strategy[]
  earlier: Strategy[]
  compared: UseQueryResult<IdeaReplay>
  known: Set<string>
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [chosen, setChosen] = useState<string | null>(null)
  const writing = asking && proposed.isPending
  const failed = asking && proposed.isError
  const replay = compared.data && !compared.isPlaceholderData ? compared.data : null

  /** The chosen sentence is carried to the workbench, where it becomes the strategy. */
  const choose = (e: MouseEvent, strategy: Strategy) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    if (chosen) return
    flushSync(() => setChosen(strategy.strategy_id))
    // The workbench and the strategy are fetched first, so the sentence has somewhere to land.
    const ready = Promise.all([import('@/pages/Strategy'), client.prefetchQuery(strategyQuery(strategy.strategy_id))])
    void Promise.race([ready, pause(1500)]).catch(() => undefined).then(() =>
      withTransition(() => navigate(`/strategy/${strategy.strategy_id}`), () => document.querySelector('[data-travel="plan"]') !== null),
    )
  }

  return (
    <section className="panel ideas-panel" aria-labelledby="ideas-proposals" aria-live="polite">
      <h2 id="ideas-proposals">{strategies.length === 1 ? 'One way to act on it' : 'Ways to act on it'}</h2>
      {strategies.length === 0 && (
        failed ? (
          <>
            <p className="notice error" role="alert">
              No strategies were written. {message(proposed.error)}{' '}
              {refusedBy(proposed.error) ? <>Change an answer above, or <Link to={rewriteLink(idea)}>rewrite the idea</Link>; your words will be in the line.</> : null}
            </p>
            <button className="btn line small ideas-retry" onClick={() => proposed.refetch()}>Try again</button>
          </>
        ) : proposed.isSuccess && asking ? (
          <p className="empty">The server wrote no strategy for this idea. Change an answer, or <Link to={rewriteLink(idea)}>rewrite the idea</Link>.</p>
        ) : (
          <p className="busy" role="status">{waiting ? 'Opening your profile' : 'Writing strategies from your words and answers'}</p>
        )
      )}
      {strategies.length > 0 && writing && <p className="busy ideas-rewriting" role="status">Writing strategies for your new answers</p>}
      {strategies.length > 0 && failed && (
        <p className="notice error" role="alert">
          New strategies were not written. {message(proposed.error)} The ones below follow your earlier answers.{' '}
          {refusedBy(proposed.error) ? <>Change the answer back, or <Link to={rewriteLink(idea)}>rewrite the idea</Link>.</> : null}
        </p>
      )}
      {strategies.length > 0 && (
        <>
          <p className="small quiet ideas-lede">
            <Mark kind="suggestion">{strategies.length === 1 ? 'A suggestion.' : 'Suggestions.'}</Mark>
            <span>Nothing runs until you open one, replay it and confirm it. Test money only.</span>
          </p>
          {replay && <Holdings context={replay.portfolio_context ?? idea.portfolio_context} exposure={replay.exposure} />}
          <ul className="ideas-proposals">
            {strategies.map((s, i) => (
              <li key={s.strategy_id}>
                <ProposalCard
                  strategy={s} idea={idea} index={i} sketched={!known.has(s.strategy_id)}
                  chosen={chosen === s.strategy_id} leaving={chosen !== null}
                  figuresOf={<Ledger strategy={s} compared={compared} replay={replay} hypothetical={Boolean(replay?.exposure || replay?.portfolio_context)} />}
                  onOpen={(e) => choose(e, s)}
                />
              </li>
            ))}
          </ul>
          {replay && (
            <p className="tiny quiet ideas-window num">
              Every replay above covers the same {replay.days} completed days, {utcDay(replay.start)} to {lastDay(replay)} UTC, with the fees and price slippage the server assumes.
              It is a first look. The replay that lets a strategy start is run on the strategy&rsquo;s own page.
            </p>
          )}
        </>
      )}
      {earlier.length > 0 && (
        <div className="ideas-earlier">
          <h3>Written for your earlier answers</h3>
          <ul className="rows">
            {earlier.map((s) => {
              const status = statusView(s.status, s.plan.mode)
              return (
                <li key={s.strategy_id}>
                  <Link className="row" to={`/strategy/${s.strategy_id}`}>
                    <span className="title">{planText(s.plan)}</span>
                    <span className="meta ideas-meta"><Mark kind={status.kind}>{status.label}</Mark><span className="num">Version {s.version}</span></span>
                    <span className="side ideas-go">Open</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}

/** The replay of one proposal, set beside it so proposals can be compared line by line. */
function Ledger({ strategy, compared, replay, hypothetical }: {
  strategy: Strategy; compared: UseQueryResult<IdeaReplay>; replay: IdeaReplay | null; hypothetical: boolean
}) {
  const row = rowFor(replay?.rows, strategy)
  const f = row && !row.error ? figures(row) : null
  return (
    <div className="ideas-figures">
      <p className="ideas-figures-head"><Mark kind="replay">{hypothetical ? 'Hypothetical replay, not a trade' : 'Replay, not a trade'}</Mark></p>
      {!strategy.idea_id ? (
        <p className="small quiet">Open it to replay it.</p>
      ) : !replay ? (
        compared.isError
          ? <p className="small quiet">The replay could not be loaded. {message(compared.error)} <button type="button" className="ideas-again" onClick={() => compared.refetch()}>Replay again</button></p>
          : <p className="busy" role="status">Replaying the last 30 days</p>
      ) : !row ? (
        <p className="small quiet">This version has not been replayed here. Open it to replay it.</p>
      ) : row.error ? (
        <p className="small quiet">It could not be replayed: {message(new Error(row.error))}</p>
      ) : f && replay ? (
        <>
          <dl className="num">
            <dt>Condition met</dt>
            <dd>{!f.conditional ? 'No condition to wait for' : f.met === null ? '\u2014' : `${f.met} of ${replay.days} days`}</dd>
            <dt>Simulated fills</dt>
            <dd>{f.fills}</dd>
            <dt>Result</dt>
            <dd>
              {f.result
                ? <><b>{f.result}</b>{f.ofBudget ? <span>{f.ofBudget}</span> : null}{f.ofAccount ? <span>{f.ofAccount}</span> : null}</>
                : row.mode === 'Watch' ? 'Nothing is bought or sold' : 'No order filled'}
            </dd>
            {f.held && (<><dt>Held</dt><dd>{f.held}</dd></>)}
            {f.asset && (<><dt>Same days</dt><dd>{f.asset}</dd></>)}
          </dl>
          {f.holding && row.mode !== 'Watch' && <p className="tiny quiet ideas-holding">{f.holding}</p>}
        </>
      ) : null}
    </div>
  )
}

function ProposalCard({ strategy, idea, index, sketched, chosen, leaving, figuresOf, onOpen }: {
  strategy: Strategy; idea: Idea; index: number; sketched: boolean; chosen: boolean; leaving: boolean
  figuresOf: React.ReactNode; onOpen: (e: MouseEvent) => void
}) {
  const plan = strategy.plan
  const fit = fitOf(plan, idea)
  const [why, ...rest] = strategy.assumptions
  const status = statusView(strategy.status, plan.mode)
  const moved = strategy.status !== 'READY' || strategy.version > 1
  // Only a first draft is compared with the answers: later versions are the reader's own edits.
  const gap = moved ? null : exitGap(idea.answers?.exit, plan)
  const assumed = moved ? null : sideGap(idea, plan)
  const readiness = plan.mode === 'Testnet' && strategy.execution_readiness !== undefined ? readinessView(strategy.execution_readiness) : null

  return (
    <article className="ideas-proposal" data-fit={fit.kind} data-sketched={sketched ? '' : undefined} style={{ '--i': index } as CSSProperties}>
      <p className="ideas-sentence" data-travel={chosen ? 'plan-from' : undefined}>{planText(plan)}</p>
      <div className="ideas-proposal-body">
        <div className="ideas-proposal-text">
          <p className="small num">
            {plan.mode === 'Watch' ? 'No order is placed.' : `${exitText(plan)}.`}
            {plan.installments > 1 ? ` Split into ${plan.installments} entries, ${plan.interval_days} days apart.` : ''}
            {plan.expires_at ? ` Stops waiting at ${utcStamp(plan.expires_at)}.` : ''}
            {plan.basis === 'instruction' && plan.reference ? ` Reference price $${plan.reference}${plan.reference_time ? `, taken ${utcStamp(plan.reference_time)}` : ''}.` : ''}
          </p>
          <p className="small"><b className="ideas-name">{strategy.thesis}.</b> {why}</p>
          <p className="ideas-fit"><b>{fit.label}.</b> {fit.text}{assumed ? ` ${assumed}` : ''}</p>
          {gap && <p className="small ideas-ready"><Mark kind="problem">Not what you answered</Mark> <span>{gap}</span></p>}
          {readiness && !readiness.ok && (
            <p className="small ideas-ready"><Mark kind="problem">Testnet is not ready</Mark> <span>{readiness.title} {readiness.next}</span></p>
          )}
          {rest.length > 0 && (
            <ul className="ideas-assume small quiet" aria-label="Assumptions">
              {rest.map((a) => <li key={a}>{a}</li>)}
            </ul>
          )}
        </div>
        {figuresOf}
      </div>
      <div className="actions ideas-open">
        <Link className="btn" to={`/strategy/${strategy.strategy_id}`} onClick={onOpen} aria-busy={chosen || undefined} aria-disabled={leaving && !chosen ? true : undefined}>
          {chosen ? 'Opening this strategy' : 'Open this strategy'}
        </Link>
        <Mark kind={modeMark(plan.mode)}>{plan.mode === 'Watch' ? 'Watch only' : `Would run on ${plan.mode === 'Testnet' ? 'the Hyperliquid testnet' : 'a simulation'}`}</Mark>
        {moved && <Mark kind={status.kind}>{status.label}, version {strategy.version}</Mark>}
      </div>
    </article>
  )
}
