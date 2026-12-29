import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { skipToken, useQuery } from '@tanstack/react-query'
import { keys, useAnswer, useHome, useProposeStrategies, useResearch } from '@/api/queries'
import type { Home, Idea, Research, Strategy } from '@/api/types'
import { Mark } from '@/components/Mark'
import { utcDay, utcStamp } from '@/lib/format'
import {
  askedRecently, closedField, distinctAssets, exitGap, fieldLabel, fitOf, headlineTitle, intentWords, markAsked, MAX_ANSWER,
  orderProposals, recallQuestions, rememberQuestion, sideGap, sourceWords, strategiesFor, understoodSlots, usableHeadlines,
} from '@/lib/ideas'
import { exitText, planText } from '@/lib/plan'
import { modeMark, readinessView, statusView } from '@/lib/status'
import '@/styles/ideas.css'
import { Analysis } from '@/components/Analysis'

type Question = NonNullable<Idea['question']>

/** Server messages come with or without a full stop; shown inside a sentence they always end with one. */
const message = (error: unknown) => {
  const text = error instanceof Error && error.message ? error.message.trim() : 'Something went wrong.'
  return /[.!?]$/.test(text) ? text : `${text}.`
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Requests that must not be sent twice, shared by every mount of the page. A remount
 * (leaving and coming back, or a development double render) joins the request already
 * in flight. A failed request is forgotten so that "Try again" starts a new one.
 */
const jobs = new Map<string, Promise<unknown>>()

type Job<T> = { status: 'idle' | 'pending' | 'done' | 'error'; data?: T; error?: unknown; retry: () => void }

function useJob<T>(key: string | null, run: () => Promise<T>): Job<T> {
  const [state, setState] = useState<{ key: string | null; status: 'pending' | 'done' | 'error'; data?: T; error?: unknown }>({ key: null, status: 'pending' })
  const [attempt, setAttempt] = useState(0)
  const latest = useRef(run)
  latest.current = run

  useEffect(() => {
    if (!key) return
    let live = true
    let job = jobs.get(key) as Promise<T> | undefined
    if (!job) {
      job = latest.current()
      jobs.set(key, job)
      job.catch(() => { if (jobs.get(key) === job) jobs.delete(key) })
    }
    setState({ key, status: 'pending' })
    job.then(
      (data) => { if (live) setState({ key, status: 'done', data }) },
      (error: unknown) => { if (live) setState({ key, status: 'error', error }) },
    )
    return () => { live = false }
  }, [key, attempt])

  const retry = () => setAttempt((n) => n + 1)
  if (!key) return { status: 'idle', retry }
  if (state.key !== key) return { status: 'pending', retry }
  return { status: state.status, data: state.data, error: state.error, retry }
}

export function IdeaPage() {
  const { id = '' } = useParams()
  const home = useHome()
  // Written by creating or answering in this tab. There is no endpoint that returns one idea.
  const cached = useQuery<Idea>({ queryKey: keys.idea(id), queryFn: skipToken })
  const fromHome = home.data?.ideas.find((i) => i.idea_id === id)
  // The list from the server wins once it has been fetched after the last local write.
  const idea = cached.data && (!fromHome || cached.dataUpdatedAt >= home.dataUpdatedAt) ? cached.data : fromHome

  if (!idea) {
    if (home.isPending) return <main className="page"><p className="busy" role="status">Finding your idea</p></main>
    if (home.isError) {
      return (
        <main className="page narrow">
          <p className="notice error" role="alert">Your idea could not be loaded. {message(home.error)}</p>
          <div className="actions" style={{ marginTop: 14 }}>
            <button className="btn line small" onClick={() => home.refetch()}>Try again</button>
            <Link className="btn plain small" to="/home">Back to home</Link>
          </div>
        </main>
      )
    }
    return (
      <main className="page narrow">
        <h1 className="ideas-title">This idea is not in your account.</h1>
        <p className="ideas-gap">It may belong to another account, or the link is incomplete. Your own ideas are listed on the home page.</p>
        <Link className="btn" to="/home">Back to home</Link>
      </main>
    )
  }
  return <Workspace key={idea.idea_id} idea={idea} home={home.data ?? null} refetchHome={async () => (await home.refetch()).data ?? null} />
}

function Workspace({ idea, home, refetchHome }: { idea: Idea; home: Home | null; refetchHome: () => Promise<Home | null> }) {
  const id = idea.idea_id
  const answer = useAnswer(id)
  const research = useResearch(id)
  const propose = useProposeStrategies(id)
  const [editing, setEditing] = useState<string | null>(null)
  /** The answers the reader last asked a fresh set of strategies for, after changing one. */
  const [rewrite, setRewrite] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)

  const answers = idea.answers ?? {}
  const answersKey = JSON.stringify(Object.entries(answers).sort(([a], [b]) => a.localeCompare(b)))
  const existing = useMemo(
    () => (home ? orderProposals(strategiesFor(idea, home.ideas, home.strategies), answers.focus) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [home, idea.idea_id, idea.text, idea.created_at, answers.focus],
  )

  useEffect(() => { if (idea.question) rememberQuestion(id, idea.question) }, [id, idea.question])

  const specific = idea.question === null
  const settled = specific && !editing

  // Research is stored per idea on the server and can be asked for again safely, so every visit runs it.
  const researched = useJob<Research>(settled ? `research:${id}:${answersKey}` : null, () => research.mutateAsync())

  // Asking for strategies always writes new ones, so it happens once: only when the server
  // has none for this idea, or when the reader asks for a fresh set after changing an answer.
  const wanted = settled && researched.status === 'done' && home !== null && (existing.length === 0 || rewrite === answersKey)
  const proposed = useJob<Strategy[]>(wanted ? `propose:${id}:${answersKey}:${rewrite === answersKey ? 'again' : 'first'}` : null, async () => {
    if (rewrite !== answersKey) {
      // A reload can land while an earlier request is still being answered. Look again before writing more.
      for (let tries = 0; ; tries++) {
        const fresh = await refetchHome()
        const found = fresh ? strategiesFor(idea, fresh.ideas, fresh.strategies) : []
        if (found.length) return orderProposals(found, answers.focus)
        if (!askedRecently(id) || tries >= 8) break
        await pause(1500)
      }
    }
    markAsked(id, true)
    try {
      return (await propose.mutateAsync()).strategies
    } catch (error) {
      markAsked(id, false)
      throw error
    }
  })

  // A fresh response carries the testnet readiness check; the saved list does not, so it is kept for this visit.
  const kept = useRef<Strategy[]>([])
  if (proposed.status === 'done' && proposed.data) kept.current = proposed.data
  const fresh = kept.current
  const strategies = existing.length
    ? existing.map((s) => fresh.find((f) => f.strategy_id === s.strategy_id && f.version === s.version) ?? s)
    : fresh

  const send = (field: string, value: string) => {
    const text = value.trim().slice(0, MAX_ANSWER)
    if (!text || answer.isPending) return
    answer.mutate({ field, answer: text }, {
      onSuccess: () => {
        setEditing(null)
        if (existing.length) setChanged(true)
      },
    })
  }

  // Clarifying answers are listed once, under "Your answers"; asset, direction and amount stay in the reading.
  const slots = understoodSlots(idea).filter((s) => s.from !== 'answer' || s.key === 'symbol' || s.key === 'side' || s.key === 'amount')
  const answered = Object.entries(answers).filter(([, v]) => typeof v === 'string' && v)
  const remembered = editing ? recallQuestions(id)[editing] : undefined
  const asking: Question | null = editing
    ? remembered ?? { field: editing, question: `Change your answer for \u201c${fieldLabel(editing).toLowerCase()}\u201d`, options: [] }
    : idea.question

  return (
    <main className="page ideas-idea">
      <h1 className="thought ideas-thought" data-travel="thought" data-long={idea.text.length > 160 ? '' : undefined}>{idea.text}</h1>
      {idea.created_at ? <p className="tiny quiet num ideas-written">You wrote this {utcStamp(idea.created_at)}.</p> : null}

      <section className="ideas-read" aria-labelledby="ideas-read">
        <h2 id="ideas-read">What was understood</h2>
        <p className="small">
          It reads as {intentWords(idea.intent)}. <span className="quiet">{sourceWords(idea.understood?.source)}</span>
        </p>
        <dl className="understood ideas-slots">
          {slots.map((s) => (
            <div key={s.key} data-state={s.value ? 'known' : 'open'}>
              <dt>{s.label}</dt>
              <dd className="num">
                {s.value ? <span className="ideas-ink">{s.value}</span> : <span className="tok pending">{s.key !== idea.question?.field ? 'not said' : editing ? 'not answered yet' : 'asked below'}</span>}
              </dd>
            </div>
          ))}
        </dl>
        <p className="tiny quiet ideas-key">
          <span className="ideas-ink">Blue</span> is what Inkling took from your words and answers. <span className="tok pending">Dashed grey</span> is still open.
        </p>
      </section>

      <Analysis analysis={idea.analysis} compact={Boolean(idea.question)} />

      {answered.length > 0 && (
        <section className="ideas-answers" aria-labelledby="ideas-answers">
          <h2 id="ideas-answers">Your answers</h2>
          <ul className="answered">
            {answered.map(([field, value]) => (
              <li key={field}>
                <button type="button" aria-pressed={editing === field} disabled={answer.isPending} onClick={() => { answer.reset(); setEditing(editing === field ? null : field) }}>
                  {fieldLabel(field)}: <b>{value}</b> <span className="ideas-change">{editing === field ? 'Changing' : 'Change'}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {asking && (
        <Ask
          key={asking.field}
          question={asking}
          current={editing ? answers[editing] : undefined}
          saving={answer.isPending ? answer.variables?.answer : undefined}
          error={answer.isError ? answer.error : null}
          onAnswer={(value) => send(asking.field, value)}
          onCancel={editing ? () => { answer.reset(); setEditing(null) } : undefined}
        />
      )}

      {settled && (
        <Outcome
          idea={idea}
          researched={researched}
          proposed={proposed}
          strategies={strategies}
          stale={changed && rewrite !== answersKey && existing.length > 0}
          onRewrite={() => { setRewrite(answersKey); setChanged(false) }}
          homeReady={home !== null}
        />
      )}
    </main>
  )
}

function Ask({ question, current, saving, error, onAnswer, onCancel }: {
  question: Question
  current?: string
  saving?: string
  error: unknown
  onAnswer: (value: string) => void
  onCancel?: () => void
}) {
  const [other, setOther] = useState('')
  const [hint, setHint] = useState<string | null>(null)
  const busy = saving !== undefined
  const closed = closedField(question.field)
  // Without the original choices (they are only known in the tab that saw the question) typing is the one way left.
  const free = !closed || question.options.length === 0
  const submit = (e: FormEvent) => {
    e.preventDefault()
    // The server keeps only the digits of an amount; an answer without any cannot become a rule later.
    if (question.field === 'amount' && !/\d/.test(other)) { setHint('Give the amount as a number of dollars, for example 75.'); return }
    setHint(null)
    onAnswer(other)
  }

  return (
    <section className="question ideas-ask" aria-labelledby="ideas-question" aria-busy={busy}>
      <h2 id="ideas-question">{question.question}</h2>
      {current && !question.options.includes(current) && <p className="small quiet ideas-current">Your answer now: <b>{current}</b></p>}
      {question.options.length > 0 && (
        <div className="options" role="group" aria-labelledby="ideas-question">
          {question.options.map((option) => (
            <button key={option} type="button" className="option" disabled={busy} onClick={() => onAnswer(option)}>
              <span>{option}</span>
              {saving === option ? <span className="busy" role="status">Saving</span> : option === current ? <span className="tiny quiet">Your answer now</span> : null}
            </button>
          ))}
        </div>
      )}
      {free ? (
        <form className="ideas-other" onSubmit={submit}>
          <div className="field">
            <label htmlFor="ideas-other">{question.options.length ? 'Something else' : 'Your new answer'}</label>
            <div className="ideas-other-row">
              <input
                id="ideas-other" value={other} maxLength={MAX_ANSWER} disabled={busy} autoComplete="off"
                onChange={(e) => { setOther(e.target.value); setHint(null) }} placeholder={closed ? 'Simulation, Testnet or Watch' : question.field === 'amount' ? 'An amount in dollars' : 'Say it in your own words'}
                aria-invalid={hint ? true : undefined} aria-describedby={hint ? 'ideas-other-hint' : undefined}
              />
              <button className="btn line" type="submit" disabled={busy || !other.trim()}>Answer</button>
            </div>
            {hint && <span className="error small" id="ideas-other-hint" role="alert">{hint}</span>}
            {busy && saving !== undefined && !question.options.includes(saving) && <span className="busy" role="status">Saving</span>}
          </div>
        </form>
      ) : (
        <p className="tiny quiet ideas-note">These are the only places a strategy can run, so there is no free answer here.</p>
      )}
      {error ? <p className="notice error" role="alert">Your answer was not saved. {message(error)} Choose again.</p> : null}
      {onCancel && <button type="button" className="btn plain small ideas-keep" disabled={busy} onClick={onCancel}>Keep my answer as it is</button>}
    </section>
  )
}

function Outcome({ idea, researched, proposed, strategies, stale, onRewrite, homeReady }: {
  idea: Idea
  researched: Job<Research>
  proposed: Job<Strategy[]>
  strategies: Strategy[]
  stale: boolean
  onRewrite: () => void
  homeReady: boolean
}) {
  const assets = researched.data ? distinctAssets(researched.data.assets) : []
  const news = researched.data ? usableHeadlines(researched.data.news) : []
  const named = slotValue(idea)

  return (
    <>
      <section className="panel ideas-panel" aria-labelledby="ideas-research" aria-live="polite">
        <h2 id="ideas-research">What we checked</h2>
        {researched.status === 'pending' && <p className="busy" role="status">Checking what can be traded and which prices exist</p>}
        {researched.status === 'error' && (
          <>
            <p className="notice error" role="alert">
              The check did not finish. {message(researched.error)}{' '}
              {isUnprocessable(researched.error) ? 'One of your answers cannot be turned into a rule. Change it under \u201cYour answers\u201d and the check runs again.' : ''}
            </p>
            <button className="btn line small ideas-retry" onClick={researched.retry}>Check again</button>
          </>
        )}
        {researched.status === 'done' && assets.length === 0 && <p className="empty">Nothing tradable was found for this idea. Change an answer, or write the idea with the name of an asset.</p>}
        {assets.length > 0 && (
          <>
            {!named && <p className="small ideas-gap">You did not name an asset, so these were chosen to stand for your view.</p>}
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

      <section className="panel ideas-panel" aria-labelledby="ideas-proposals" aria-live="polite">
        <h2 id="ideas-proposals">{strategies.length === 1 ? 'One way to act on it' : 'Ways to act on it'}</h2>
        {stale && (
          <div className="notice pencil ideas-stale">
            <p>You changed an answer after these were written, so they still follow your earlier answers.</p>
            <button className="btn small" onClick={onRewrite}>Write new strategies</button>
          </div>
        )}
        {strategies.length === 0 && (
          <>
            {proposed.status === 'error' ? (
              <>
                <p className="notice error" role="alert">
                  No strategies were written. {message(proposed.error)}{' '}
                  {isUnprocessable(proposed.error) ? 'Change the answer that does not fit under \u201cYour answers\u201d.' : ''}
                </p>
                <button className="btn line small ideas-retry" onClick={proposed.retry}>Try again</button>
              </>
            ) : proposed.status === 'done' ? (
              <p className="empty">The server wrote no strategy for this idea. Change an answer, or <Link to="/home">start a new idea</Link>.</p>
            ) : researched.status === 'error' ? (
              <p className="quiet small">Strategies are written once the check above succeeds.</p>
            ) : (
              <p className="busy" role="status">{!homeReady || researched.status !== 'done' ? 'Waiting for the check above' : 'Writing strategies from your words and answers'}</p>
            )}
          </>
        )}
        {strategies.length > 0 && proposed.status === 'pending' && <p className="busy" role="status">Writing new strategies</p>}
        {strategies.length > 0 && proposed.status === 'error' && (
          <p className="notice error" role="alert">New strategies were not written. {message(proposed.error)} The ones below are unchanged.</p>
        )}
        {strategies.length > 0 && (
          <>
            <p className="small quiet ideas-lede">
              <Mark kind="suggestion">Suggestions.</Mark> Nothing runs until you open one, replay it and confirm it. Test money only.
            </p>
            <ul className="ideas-proposals">
              {strategies.map((s) => <li key={s.strategy_id}><ProposalCard strategy={s} idea={idea} /></li>)}
            </ul>
          </>
        )}
      </section>

      {news.length > 0 && (
        <section className="section ideas-related" aria-labelledby="ideas-headlines">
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
      )}
    </>
  )
}

const slotValue = (idea: Idea) => understoodSlots(idea).find((s) => s.key === 'symbol')?.value ?? null
const isUnprocessable = (error: unknown) => typeof error === 'object' && error !== null && (error as { status?: number }).status === 422

function ProposalCard({ strategy, idea }: { strategy: Strategy; idea: Idea }) {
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
    <article className="proposal ideas-proposal" data-fit={fit.kind}>
      <p className="line1">{planText(plan)}</p>
      <p className="small num">
        {plan.mode === 'Watch' ? 'No order is placed.' : `${exitText(plan)}.`}
        {plan.installments > 1 ? ` Split into ${plan.installments} entries, ${plan.interval_days} days apart.` : ''}
        {plan.expires_at ? ` Stops waiting at ${utcStamp(plan.expires_at)}.` : ''}
        {plan.basis === 'instruction' && plan.reference ? ` Reference price $${plan.reference}${plan.reference_time ? `, taken ${utcStamp(plan.reference_time)}` : ''}.` : ''}
      </p>
      {gap && <p className="small ideas-ready"><Mark kind="problem">Not what you answered</Mark> <span>{gap}</span></p>}
      <div className="foot">
        <Mark kind={modeMark(plan.mode)}>{plan.mode === 'Watch' ? 'Watch only' : `Would run on ${plan.mode === 'Testnet' ? 'the Hyperliquid testnet' : 'a simulation'}`}</Mark>
        {moved && <Mark kind={status.kind}>{status.label}, version {strategy.version}</Mark>}
      </div>
      <p className="ideas-fit"><b>{fit.label}.</b> {fit.text}{assumed ? ` ${assumed}` : ''}</p>
      <p className="small"><b className="ideas-name">{strategy.thesis}.</b> {why}</p>
      {readiness && !readiness.ok && (
        <p className="small ideas-ready"><Mark kind="problem">Testnet is not ready</Mark> <span>{readiness.title} {readiness.next}</span></p>
      )}
      {rest.length > 0 && (
        <ul className="ideas-assume small quiet" aria-label="Assumptions">
          {rest.map((a) => <li key={a}>{a}</li>)}
        </ul>
      )}
      <div className="actions">
        <Link className="btn" to={`/strategy/${strategy.strategy_id}`}>Open this strategy</Link>
      </div>
    </article>
  )
}
