import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ApiError, get } from '@/api/client'
import { acknowledgeVisit, useCreateIdea, useHome } from '@/api/queries'
import type { Activity, Fill, Home as HomeData, Idea, Strategy } from '@/api/types'
import { HomeLine } from '@/components/home/HomeLine'
import { Mark } from '@/components/Mark'
import { plural, usd, utcStamp } from '@/lib/format'
import { homeLine } from '@/lib/home'
import {
  arrival, eventText, EXAMPLE_VIEWS, headlineTitle, lastWaiting, MAX_IDEA, newsSince, questionParts, unfinishedIdeas, usableHeadlines, voiceSize,
  type Headline,
} from '@/lib/ideas'
import { readAnswers } from '@/lib/persona'
import { planText } from '@/lib/plan'
import { modeName, statusView } from '@/lib/status'
import { withTransition } from '@/lib/transition'
import { useSession } from '@/state/session'
import '@/styles/ideas.css'
import '@/styles/home.css'

/** Public headlines chosen by the server from the reader's own ideas. Never written here. */
function useBrief() {
  return useQuery({
    queryKey: ['brief'] as const,
    queryFn: async () => usableHeadlines((await get<{ news?: unknown }>('/api/me/brief')).news),
    staleTime: 10 * 60_000,
    retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
  })
}

type Spark = { kind: 'headline'; item: Headline } | { kind: 'example' }

/** Server messages come with or without a full stop; shown inside a sentence they always end with one. */
const message = (error: unknown) => {
  const text = error instanceof Error && error.message ? error.message.trim() : 'Something went wrong.'
  return /[.!?]$/.test(text) ? text : `${text}.`
}

// ── Coming back ──────────────────────────────────────────────────────────────
// The server keeps every event since the last visit it was told about, and goes on listing them
// until this page says they were seen. What counts as "while you were away" is whatever was
// already waiting when the reader arrived: at page load, after logging in, or on coming back to a
// tab that sat in the background. Events after that happened in front of them.

/** A tab in the background for this long is a reader who left. */
const AWAY_MS = 60_000
/** The summary has been read, or at least seen, once it has been on screen this long. */
const SHOWN_MS = 2_000

const visit = {
  /** The signed-in session the marks below belong to. */
  token: '',
  /** The last event that was waiting on arrival. */
  upTo: 0,
  /** The last event the server has been told was seen. */
  seen: 0,
  /** When the reader came back to the tab; the next fresh answer from the server sets `upTo` again. */
  back: 0,
  hiddenAt: 0,
  sending: false,
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') visit.hiddenAt = Date.now()
    else if (visit.hiddenAt && Date.now() - visit.hiddenAt >= AWAY_MS) visit.back = Date.now()
  })
}

/** Tells the server the reader has seen everything up to `cursor`. A failed call is simply made again on the next visit. */
function acknowledge(cursor: number) {
  if (cursor <= visit.seen || visit.sending) return
  visit.sending = true
  acknowledgeVisit(cursor)
    .then(() => { visit.seen = Math.max(visit.seen, cursor) })
    .catch(() => undefined)
    .finally(() => { visit.sending = false })
}

export function Home() {
  const user = useSession((s) => s.user)
  const home = useHome()
  const brief = useBrief()
  const create = useCreateIdea()
  const navigate = useNavigate()
  const [leaving, setLeaving] = useState(false)
  const [params] = useSearchParams()
  const [text, setText] = useState(() => (params.get('idea') ?? '').slice(0, MAX_IDEA))
  const [spark, setSpark] = useState<Spark | null>(null)
  const line = useRef<HTMLTextAreaElement>(null)
  const turn = useRef({ inspire: 0, interesting: 0 })

  // Another screen can link here with a suggested first idea, also while this page is already open.
  const suggested = params.get('idea')
  useEffect(() => { if (suggested) setText(suggested.slice(0, MAX_IDEA)) }, [suggested])

  const size = voiceSize(text)
  const data = home.data ?? null
  const name = user?.username ?? data?.user.username ?? ''
  const headlines = brief.data ?? []
  const waiting = useMemo(() => (data ? unfinishedIdeas(data.ideas, data.strategies) : []), [data])

  // What was waiting on arrival. The marks are plain values kept for the page load; setting them
  // again from the same answer gives the same result.
  const last = data ? lastWaiting(data) : 0
  if (data && visit.token !== data.csrf_token) Object.assign(visit, { token: data.csrf_token, upTo: last, seen: 0, back: 0 })
  else if (data && visit.back && home.dataUpdatedAt >= visit.back) Object.assign(visit, { upTo: last, back: 0 })
  const upTo = visit.upTo
  const fresh = useMemo(() => (data ? newsSince(data.since_last_visit, visit.seen, upTo) : []), [data, upTo])
  // Once shown, the summary stays for this visit to the page, also after the server was told it was seen.
  const [held, setHeld] = useState<Activity[] | null>(null)
  useEffect(() => { if (fresh.length) setHeld((was) => was ?? fresh) }, [fresh])
  const away = held ?? fresh
  const returning = away.length > 0

  // The reader's own line, what sits on it, and the one idea to go back into. With a summary of
  // what happened on the page, that summary offers the way back and the idea is not offered twice.
  const answers = useMemo(() => readAnswers(data?.profile), [data?.profile])
  const onLine = useMemo(() => (data ? homeLine(data.ideas, data.strategies) : { marks: [], total: 0, current: null }), [data])
  const current = returning ? null : onLine.current
  const [writing, setWriting] = useState(false)
  const [atCurrent, setAtCurrent] = useState(false)

  // The line grows with what is written, so a long view is never hidden behind a scrollbar.
  // After the summary of a return visit, as beside an idea in progress, the writing line is not the loudest thing.
  const quiet = current !== null || returning
  useLayoutEffect(() => {
    const el = line.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text, size, quiet])

  const shownAt = useRef(0)
  useEffect(() => {
    if (!data || last <= visit.seen || visit.back) return
    const seen = () => { if (document.visibilityState === 'visible') acknowledge(last) }
    // Nothing to tell: what is waiting happened in front of the reader, or is only the account being opened.
    if (!returning) return seen()
    shownAt.current ||= Date.now()
    const timer = setTimeout(seen, Math.max(0, SHOWN_MS - (Date.now() - shownAt.current)))
    return () => clearTimeout(timer)
  }, [data, last, returning])

  const focusLine = (value?: string) => {
    if (value !== undefined) setText(value.slice(0, MAX_IDEA))
    const el = line.current
    if (!el) return
    el.focus()
    el.scrollIntoView({ block: 'center', behavior: 'auto' })
    // The caret goes to the end once the new value has been rendered.
    requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length))
  }

  // The seed words alone are not an idea yet.
  const ready = text.trim().length > 0 && text.trim().toLowerCase() !== 'i think'

  const submit = () => {
    const value = text.trim()
    if (!ready || create.isPending) return
    create.mutate(value, {
      // The words travel from the line to the head of their own page, where they are read.
      onSuccess: (idea) => {
        arrival.mark(idea.idea_id)
        flushSync(() => setLeaving(true))
        void import('@/pages/Idea').finally(() =>
          withTransition(() => navigate(`/idea/${idea.idea_id}`), () => document.querySelector('[data-travel="thought"]') !== null),
        )
      },
    })
  }

  const onSubmit = (e: FormEvent) => { e.preventDefault(); submit() }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an input method is composing (pinyin, kana), Enter picks a candidate and must not send.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
    e.preventDefault()
    submit()
  }

  /** Real headlines when the server has any; otherwise an example view to start from. */
  const offer = (which: 'inspire' | 'interesting') => {
    const n = turn.current[which]++
    if (headlines.length) {
      // The two buttons walk the same list from opposite ends, so they rarely land on the same story.
      const index = which === 'inspire' ? n % headlines.length : (headlines.length - 1 - (n % headlines.length))
      setSpark({ kind: 'headline', item: headlines[index]! })
      focusLine(text.trim() ? undefined : 'I think ')
      return
    }
    const list = which === 'inspire' ? EXAMPLE_VIEWS : [...EXAMPLE_VIEWS].reverse()
    setSpark({ kind: 'example' })
    focusLine(list[n % list.length])
  }

  const left = MAX_IDEA - text.length

  return (
    <main className="page ideas-home">
      {returning && data ? (
        <Away name={name} data={data} events={away} continueWith={waiting[0]} onNew={() => focusLine()} onActed={() => acknowledge(last)} />
      ) : (
        <h1 className="ideas-hello">
          Hey, {name}. <span>{current ? `You have ${current.what} open.` : 'What\u2019s your take today?'}</span>
        </h1>
      )}

      {current && (
        <section className="home-current" aria-labelledby="home-current-title">
          <h2 className="sr" id="home-current-title">{current.what === 'an idea' ? 'Your current idea' : current.what === 'a draft' ? 'Your current draft' : 'Your current drafts'}</h2>
          <p className="ideas-voice ideas-words home-current-words" data-size="m">{current.words}</p>
          <div className="home-current-go">
            {/* Once a new idea is ready to send, that is the one thing to do and this steps back. */}
            <Link
              className={ready ? 'btn line' : 'btn ink'}
              to={current.to}
              onPointerEnter={() => setAtCurrent(true)}
              onPointerLeave={() => setAtCurrent(false)}
              onFocus={() => setAtCurrent(true)}
              onBlur={() => setAtCurrent(false)}
            >
              {current.action}
            </Link>
            <span className="tiny quiet home-current-note">
              {current.note}
              {current.written ? <span className="num ideas-when">Written {utcStamp(current.written)}</span> : null}
            </span>
          </div>
        </section>
      )}

      <form className="ideas-compose" data-quiet={quiet ? '' : undefined} onSubmit={onSubmit} aria-busy={create.isPending}>
        {quiet && <h2 className="home-new">{returning ? 'What\u2019s your take today?' : 'Or write a new one'}</h2>}
        <label className="sr" htmlFor="ideas-line">Your idea, in your own words</label>
        <div className="take ideas-line">
          <textarea
            id="ideas-line"
            ref={line}
            className="ideas-voice"
            data-size={size}
            data-travel={leaving ? 'thought-from' : undefined}
            rows={1}
            value={text}
            maxLength={MAX_IDEA}
            placeholder="I think&hellip;"
            readOnly={create.isPending}
            onChange={(e) => { setText(e.target.value); if (create.isError) create.reset() }}
            onKeyDown={onKeyDown}
            onFocus={() => setWriting(true)}
            onBlur={() => setWriting(false)}
            aria-describedby="ideas-line-help"
            autoCapitalize="sentences"
            enterKeyHint="send"
          />
        </div>
        <div className="ideas-send">
          <button className="btn ink" type="submit" disabled={create.isPending || !ready}>Shape it</button>
          {create.isPending ? (
            <span className="busy" role="status">Reading your words</span>
          ) : (
            <span className="tiny quiet" id="ideas-line-help">
              English or Chinese. Enter sends it, Shift+Enter starts a new line.
              {left <= 200 && <span className="num"> {left === 0 ? 'That is the 1,500 character limit.' : `${plural(left, 'character')} left.`}</span>}
            </span>
          )}
        </div>
        {create.isError && (
          <p className="notice error" role="alert">
            Your idea was not saved. {message(create.error)} Your words are still in the line, so you can change them and try again.
          </p>
        )}

        <div className="ideas-ways" role="group" aria-label="Ways to start">
          <span className="tiny quiet" aria-hidden="true">Or start from</span>
          <button type="button" className="chip" onClick={() => focusLine(text.trim() ? undefined : 'I think ')}>I have an idea</button>
          <button type="button" className="chip" onClick={() => { setSpark(null); focusLine('Buy $20 of ETH now') }}>I want to trade</button>
          <button type="button" className="chip" onClick={() => offer('inspire')}>Inspire me</button>
          <button type="button" className="chip" onClick={() => { setSpark(null); focusLine('I\u2019m nervous about the market this month.') }}>I&rsquo;m worried</button>
          <button type="button" className="chip" onClick={() => offer('interesting')}>Show me something interesting</button>
        </div>
        <div className="ideas-spark" aria-live="polite">
          {spark?.kind === 'headline' && (
            <p>
              In the news:{' '}
              <a href={spark.item.url} target="_blank" rel="noopener noreferrer">{headlineTitle(spark.item)}</a>{' '}
              <span className="quiet num">{spark.item.source}, {utcStamp(spark.item.published_at)}.</span>{' '}
              What do you think happens next?
            </p>
          )}
          {spark?.kind === 'example' && <p className="quiet">An example view, not advice. Change it until it says what you think.</p>}
        </div>
      </form>

      {data && (
        <HomeLine
          username={name}
          answers={answers}
          marks={onLine.marks}
          total={onLine.total}
          currentKey={onLine.current?.key ?? null}
          doing={create.isPending || leaving ? 'sending' : writing && text.trim() ? 'writing' : 'idle'}
          lookBack={atCurrent}
          onToday={() => focusLine()}
        />
      )}

      {home.isPending && <p className="busy section" role="status">Loading your ideas and strategies</p>}
      {home.isError && (
        <div className="section">
          <p className="notice error" role="alert">Your ideas and strategies could not be loaded. {message(home.error)}</p>
          <button className="btn line small" style={{ marginTop: 12 }} onClick={() => home.refetch()}>Try again</button>
        </div>
      )}

      {data && (
        <div className="ideas-shelf" data-news={headlines.length > 0 ? '' : undefined}>
          <div>
            {waiting.length > 0 && (
              <section className="section" aria-labelledby="ideas-waiting">
                <h2 id="ideas-waiting">Pick up where you left off</h2>
                <ul className="rows">
                  {waiting.map((idea) => <li key={idea.idea_id}><WaitingIdea idea={idea} /></li>)}
                </ul>
              </section>
            )}
            <section className="section" aria-labelledby="ideas-strategies">
              <h2 id="ideas-strategies">Your strategies</h2>
              {data.strategies.length === 0 ? (
                <p className="empty">
                  {waiting.length > 0
                    ? 'No strategies yet. Finish an idea above and its strategies appear here.'
                    : 'No strategies yet. Write what you think in the line above and it becomes your first one.'}
                </p>
              ) : (
                <ul className="rows">
                  {data.strategies.map((s) => <li key={s.strategy_id}><StrategyRow strategy={s} /></li>)}
                </ul>
              )}
            </section>
          </div>

          {headlines.length > 0 && (
            <section className="section ideas-papers" aria-labelledby="ideas-news">
              <h2 id="ideas-news">In the news</h2>
              <ul className="ideas-news">
                {headlines.slice(0, 5).map((h) => (
                  <li key={h.url}>
                    <a href={h.url} target="_blank" rel="noopener noreferrer">{headlineTitle(h)}</a>
                    <span className="tiny quiet num">{h.source} &middot; {utcStamp(h.published_at)} &middot; opens the original</span>
                  </li>
                ))}
              </ul>
              <p className="tiny quiet ideas-note">Public headlines, listed as published. Inkling did not write or check them.</p>
            </section>
          )}
        </div>
      )}
    </main>
  )
}

function WaitingIdea({ idea }: { idea: Idea }) {
  return (
    <Link className="row" to={`/idea/${idea.idea_id}`}>
      <span className="title ideas-words">{idea.text}</span>
      <span className="meta">
        {idea.question ? <>Waiting for your answer: {questionParts(idea.question.question).ask}</> : 'Ready for strategies'}
        {idea.created_at ? <span className="num ideas-when">Written {utcStamp(idea.created_at)}</span> : null}
      </span>
      <span className="side ideas-go">Continue</span>
    </Link>
  )
}

function StrategyRow({ strategy }: { strategy: Strategy }) {
  const view = statusView(strategy.status, strategy.plan.mode)
  return (
    <Link className="row" to={`/strategy/${strategy.strategy_id}`}>
      <span className="title">{planText(strategy.plan)}</span>
      <span className="meta ideas-meta">
        <Mark kind={view.kind}>{view.label}</Mark>
        <span className="num">Version {strategy.version}</span>
        <span>{modeName[strategy.plan.mode]}</span>
        <span className="ideas-from">From &ldquo;{strategy.original_idea}&rdquo;</span>
      </span>
      <span className="side ideas-go">Open</span>
    </Link>
  )
}

const fillWords = (f: Fill) => `${f.side === 'buy' ? 'Bought' : 'Sold'} ${f.quantity} ${f.symbol} at ${usd(f.price)}`

function Away({ name, data, events, continueWith, onNew, onActed }: {
  name: string; data: HomeData; events: Activity[]; continueWith: Idea | undefined; onNew: () => void
  /** The reader used the summary, so it has certainly been seen. */
  onActed: () => void
}) {
  const sentence = (id: string | undefined) => {
    const s = id ? data.strategies.find((x) => x.strategy_id === id) : undefined
    return s ? planText(s.plan) : null
  }
  const since = events.reduce((t, e) => Math.min(t, e.time), Infinity)
  const fills = data.portfolio.fills.filter((f) => f.time >= since)
  // Long absences can hold many events; the newest are the ones worth leading with.
  const shown = events.slice(-5).reverse()

  return (
    <div className="ideas-away" onClickCapture={onActed}>
      <h1 className="ideas-back">Welcome back, {name}.</h1>
      <p className="ideas-back-lead">Here&rsquo;s what happened while you were away</p>
      <div className="ideas-away-body">
        <div>
          <ul className="timeline ideas-events">
            {shown.map((e) => (
              <li key={e.cursor}>
                <time className="num" dateTime={new Date(e.time * 1000).toISOString()}>{utcStamp(e.time)}</time>
                <span>
                  {eventText(e)}
                  {e.strategy_id && <>: <Link to={`/strategy/${e.strategy_id}`}>{sentence(e.strategy_id) ?? 'open the strategy'}</Link></>}
                </span>
              </li>
            ))}
          </ul>
          {events.length > shown.length && (
            <p className="tiny quiet ideas-note">Showing the latest {shown.length} of {events.length} events. The rest are under Activity.</p>
          )}
        </div>
        <div className="ideas-away-side">
          <p className="small ideas-ledger num">
            {fills.length === 0 ? 'No orders filled in that time.' : `${plural(fills.length, 'order')} filled in that time.`}{' '}
            {data.portfolio.accounts.map((a) => `${usd(a.cash)} of test money in ${modeName[a.mode] ?? a.mode}`).join(', ')}.
          </p>
          {fills.length > 0 && (
            <ul className="ideas-fills small num">
              {fills.slice(0, 4).map((f) => (
                <li key={f.oid}>
                  <Mark kind={f.mode === 'Testnet' ? 'testnet' : 'simulated'} />
                  <span>{fillWords(f)}, {utcStamp(f.time)}</span>
                </li>
              ))}
            </ul>
          )}
          <nav className="actions ideas-next" aria-label="What to do next">
            <Link className="btn line small" to="/activity">See what happened</Link>
            {continueWith && <Link className="btn line small" to={`/idea/${continueWith.idea_id}`}>Continue my idea</Link>}
            <Link className="btn line small" to="/portfolio">Check my portfolio</Link>
            <button type="button" className="btn line small" onClick={onNew}>Start something new</button>
          </nav>
        </div>
      </div>
    </div>
  )
}
