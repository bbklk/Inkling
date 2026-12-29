import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import type { ExplanationResponse, Fill, LastCheck, Portfolio, Position } from '@contract'
import { ApiError, get, post } from '@/api/client'
import { keys, useActivity, usePortfolio, useStrategyAction } from '@/api/queries'
import type { Activity, ActivityPage, Strategy, StrategyBundle } from '@/api/types'
import { Analysis } from '@/components/Analysis'
import { LiveLine } from '@/components/execution/LiveLine'
import { Stamp } from '@/components/execution/Stamp'
import { Glyph, Mark, type MarkKind } from '@/components/Mark'
import { Signature } from '@/components/Signature'
import {
  basisOf,
  actionCopy, actionDoes, actionsFor, ago, agreedLine, agreement, answer, arrivals, awayText, checkingText, confirmedAt, distance, fillKey, isChecking, mergeEvents, mergeFills, money,
  narrate, noActionReason, questionText, referenceName, serverAnswer, sheetRows, signatureSpec, span, stamp, takeBaton, versionChanges, windowDays,
  type Action, type Context, type Question, type SheetRow,
} from '@/lib/execution'
import { newId, nowSeconds, pct, usd, utcClock, utcClockSeconds, utcDay, utcStamp } from '@/lib/format'
import { reducedMotion, useTween } from '@/lib/motion'
import { conditionText, exitText, planText } from '@/lib/plan'
import { modeMark, modeName, statusView } from '@/lib/status'
import { useSession } from '@/state/session'
import '@/styles/execution.css'

// ── Shared pieces, also used by the review, the portfolio and the activity page ──

/** The current time in whole seconds, refreshed every second while mounted. */
export function useNow(): number {
  const [now, setNow] = useState(nowSeconds)
  useEffect(() => {
    const timer = setInterval(() => setNow(nowSeconds()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

const PAGE = 200
const MAX_PAGES = 50

/**
 * Everything that happened on this account, oldest first: the first page of the history,
 * any further pages (the server sends 200 at a time), and whatever the live stream added
 * since, with one entry per cursor.
 */
export function useEvents() {
  const first = useActivity()
  const page = first.data?.events
  const full = (page?.length ?? 0) >= PAGE
  const from = full ? page![page!.length - 1]!.cursor : 0
  const rest = useQuery({
    queryKey: [...keys.activity, 'after', from],
    enabled: full,
    staleTime: 3_000,
    queryFn: async ({ signal }) => {
      const out: Activity[] = []
      let after = from
      for (let i = 0; i < MAX_PAGES; i++) {
        const next = await get<ActivityPage>(`/api/activity?after=${after}`, { signal })
        out.push(...next.events)
        if (next.events.length < PAGE) break
        after = next.events[next.events.length - 1]!.cursor
      }
      return out
    },
  })
  const live = useSession((s) => s.events)
  const events = useMemo(() => mergeEvents(page, rest.data, live), [page, rest.data, live])
  return {
    events,
    isPending: first.isPending || (full && rest.isPending),
    error: first.error ?? rest.error,
    refetch: () => { void first.refetch(); if (full) void rest.refetch() },
  }
}

/**
 * The portfolio as the contract types it. The shared hook still carries an older copy of the
 * fill and position types, in which ids the server always sends are optional.
 */
export const useLedger = () => usePortfolio() as UseQueryResult<Portfolio>

/** For events recorded before they named their own asset and side. */
export const contextOf = (s: Strategy | undefined): Context | undefined =>
  s ? { symbol: s.plan.symbol, side: s.plan.side, mode: s.plan.mode } : undefined

/** A neutral dot for events that are not one of the five kinds of record. */
export function EventGlyph({ kind }: { kind: MarkKind | null }) {
  return kind ? <Glyph kind={kind} /> : <span className="exec-dot" aria-hidden="true" />
}

/** How long a record that has just arrived keeps the classes that stamp it. Longer than the wash, shorter than a glance away. */
const HOLD_MS = 3400

/**
 * The names that came on screen after the first settled list. Each stays in the result for a
 * moment, long enough to be stamped once, and never returns: what was there on load is never
 * in it, and nothing is stamped twice.
 */
export function useArrivals<K>(names: readonly K[] | undefined, settled: boolean): ReadonlySet<K> {
  const [track, setTrack] = useState<{ seen: Set<K> | null; fresh: Set<K> }>({ seen: null, fresh: new Set() })
  let current = track
  if (names && settled) {
    if (track.seen === null) current = { seen: new Set(names), fresh: track.fresh }
    else {
      const added = arrivals(track.seen, names)
      if (added.length) current = { seen: new Set([...track.seen, ...added]), fresh: new Set([...track.fresh, ...added]) }
    }
    // Known before this render reaches the screen, so an arrival is never shown unstamped first.
    if (current !== track) setTrack(current)
  }
  const waiting = current.fresh.size
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setTrack((t) => ({ seen: t.seen, fresh: new Set() })), HOLD_MS)
    return () => clearTimeout(timer)
  }, [waiting])
  return current.fresh
}

/** True once a list has been read from the server since this screen opened, or was already fresh when it did. */
export const isSettled = (query: { data: unknown; isFetching: boolean; isFetchedAfterMount: boolean }) =>
  query.data !== undefined && (query.isFetchedAfterMount || !query.isFetching)

/**
 * A figure that runs to its new value when it changes while it is on screen. `from` makes it
 * start there the first time, for a figure that only exists because of what just happened.
 */
export function Counted({ value, from, wait = 0, format }: { value: number; from?: number; wait?: number; format: (shown: number, settled: boolean) => string }) {
  const [target, setTarget] = useState(from ?? value)
  useEffect(() => {
    // `wait` lets the figure start counting after the mark that explains it has landed.
    if (!wait || reducedMotion()) { setTarget(value); return }
    const timer = setTimeout(() => setTarget(value), wait)
    return () => clearTimeout(timer)
  }, [value, wait])
  const moving = useTween(target)
  // A count never shows a figure outside the stretch it is counting through. (The first frame of the shared
  // tween can be stamped earlier than the moment it was started, which would put it on the wrong side.)
  const run = useRef({ from: target, to: target })
  const last = useRef(target)
  if (run.current.to !== target) run.current = { from: last.current, to: target }
  const shown = Math.min(Math.max(moving, Math.min(run.current.from, run.current.to)), Math.max(run.current.from, run.current.to))
  last.current = shown
  return <>{format(shown, shown === value)}</>
}

/**
 * For a record that has just arrived: makes sure it can be seen before it is marked. A record
 * already on screen is marked at once; one that is not is brought to the middle of the screen
 * first, and `landed` turns true when it is there.
 */
export function useLanding<T extends HTMLElement>(arrived: boolean): { ref: RefObject<T | null>; landed: boolean } {
  const ref = useRef<T>(null)
  const [landed, setLanded] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!arrived || !el) { setLanded(false); return }
    const box = el.getBoundingClientRect()
    if (box.top >= 64 && box.bottom <= window.innerHeight - 12) { setLanded(true); return }
    if (reducedMotion()) {
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      setLanded(true)
      return
    }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    let timer: ReturnType<typeof setTimeout> | undefined = undefined
    const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.intersectionRatio >= 0.6)) done() }, { threshold: [0.6] })
    function done() {
      seen.disconnect()
      clearTimeout(timer)
      setLanded(true)
    }
    seen.observe(el)
    timer = setTimeout(done, 900)
    return () => { seen.disconnect(); clearTimeout(timer) }
  }, [arrived])
  return { ref, landed: arrived && landed }
}

/** A quantity the way the server wrote it, with the same number of decimals while it counts. */
export function Quantity({ value, from, wait }: { value: string; from?: number; wait?: number }) {
  const decimals = (value.split('.')[1] ?? '').length
  return <Counted value={Number(value)} from={from} wait={wait} format={(n, settled) => (settled ? value : n.toFixed(decimals))} />
}

/** The outline of a sheet: pencil dashes until it is agreed, then one ink line along the same path. */
export function Outline({ inked = false }: { inked?: boolean }) {
  return (
    <svg className="exec-outline" data-inked={inked || undefined} aria-hidden="true" focusable="false">
      <rect className="exec-outline-pencil" width="100%" height="100%" rx="12" ry="12" />
      <rect className="exec-outline-ink" width="100%" height="100%" rx="12" ry="12" pathLength={1} />
    </svg>
  )
}

/** The facts of a plan, one per line. */
export function SheetList({ rows, children }: { rows: SheetRow[]; children?: ReactNode }) {
  return (
    <dl className="sheet exec-sheet">
      {rows.map((row) => (
        <Fragment key={row.key}>
          <dt>{row.label}</dt>
          <dd>
            {row.mark ? <Mark kind={row.mark}>{row.value}</Mark> : row.value}
            {row.note && <span className="exec-note">{row.note}</span>}
          </dd>
        </Fragment>
      ))}
      {children}
    </dl>
  )
}

/**
 * One fill, exactly as it was recorded. Dashed when it is simulated, solid when the exchange
 * filled it. One that has just arrived is marked once: `true` lands the fill's mark on it where
 * it stands (and brings it into view first), `'slip'` feeds it out like a slip from a till, for
 * the strategy's own page, where the mark has just landed on the line above it.
 */
export function Receipt({ fill, to, arrived = false, share = 1 }: { fill: Fill; to?: string; arrived?: boolean | 'slip'; share?: number }) {
  const { ref, landed } = useLanding<HTMLElement>(arrived === true)
  const slip = arrived === 'slip'
  const marked = slip || landed
  // A slip that arrives below the fold of the place this view stands in is brought into that place's view, at once and before anything moves.
  useLayoutEffect(() => { if (slip && ref.current) revealInPlace(ref.current) }, [slip, ref])
  const testnet = fill.mode === 'Testnet'
  const verb = fill.side === 'buy' ? 'Bought' : 'Sold'
  const orderId = (
    <>
      <dt className="exec-wide">{testnet ? 'Exchange order id' : 'Order id (simulated, no exchange)'}</dt>
      <dd className="exec-id exec-wide">{fill.oid}</dd>
    </>
  )
  return (
    <article
      ref={ref}
      className={`receipt exec-receipt${testnet ? '' : ' sim'}${slip ? ' exec-slip m-wash' : landed ? ' exec-landed m-wash' : ''}`}
      data-mode={fill.mode}
      data-arrived={marked ? (slip ? 'slip' : 'row') : undefined}
      aria-label={`${testnet ? 'Testnet' : 'Simulated'} fill: ${verb.toLowerCase()} ${fill.quantity} ${fill.symbol}`}
    >
      <header>
        <span className="mark exec-fillmark" data-kind={testnet ? 'testnet' : 'simulated'}>
          <Stamp mode={fill.mode} share={share} landing={marked} />
          {testnet ? 'Testnet fill' : 'Simulated fill'}
        </span>
        <span className="tiny quiet">{testnet ? 'Filled on the Hyperliquid testnet' : 'Test money, no exchange'}</span>
      </header>
      <p className="exec-receipt-line num">{verb} {fill.quantity} {fill.symbol} at {usd(fill.price)}</p>
      <p className="small quiet num"><time dateTime={new Date(fill.time * 1000).toISOString()}>{stamp(fill.time)}</time></p>
      <dl className="exec-figures">
        <div><dt>Quantity</dt><dd>{fill.quantity} {fill.symbol}</dd></div>
        <div><dt>Price</dt><dd>{usd(fill.price)}</dd></div>
        <div><dt>Fee</dt><dd>{money(fill.fee)}</dd></div>
      </dl>
      <details className="exec-ids">
        <summary><span>Order ids and version</span></summary>
        <dl>
          {testnet && orderId}
          <dt>Strategy version</dt><dd>{fill.version}</dd>
          {!testnet && orderId}
          <dt className="exec-wide">Client order id</dt><dd className="exec-id exec-wide">{fill.cloid ?? 'Not recorded'}</dd>
        </dl>
      </details>
      {to && <p className="exec-receipt-foot"><Link to={to}>Open the strategy</Link></p>}
    </article>
  )
}

/** "1.2% away from your line" for a list row, or the last checked price when the rule has no line. */
export function distanceLine(strategy: Pick<Strategy, 'plan'> & { last_check?: LastCheck | null }): string | null {
  const check = strategy.last_check
  if (!check) return null
  const d = distance(strategy.plan, check)
  if (d) return d.reached ? `At your line of ${usd(d.target)}` : `${awayText(d)} from your line of ${usd(d.target)}`
  return `${strategy.plan.symbol} at ${usd(check.price)} when last checked`
}

/** The server checks every few seconds; a check older than this means the price feed is behind. */
const STALE_AFTER = 90

function Waiting({ strategy, now }: { strategy: Strategy; now: number }) {
  const plan = strategy.plan
  const check: LastCheck | null | undefined = strategy.last_check
  const d = distance(plan, check)
  const since = confirmedAt(strategy)
  const paused = strategy.status === 'PAUSED'

  const clock = (
    <p className="small quiet exec-clock num">
      {since !== null && <span>{paused ? 'Started' : 'Watching since'} {utcClock(since)}{utcDay(since) !== utcDay(now) ? ` on ${utcDay(since)}` : ''}.</span>}{' '}
      {check && <span>Last checked {ago(check.time, now)}.</span>}{' '}
      {plan.expires_at
        ? <span>{plan.expires_at > now ? `Expires in ${span(plan.expires_at - now)}, at ${utcStamp(plan.expires_at)}.` : `The deadline of ${utcStamp(plan.expires_at)} has passed.`}</span>
        : <span>Does not expire.</span>}
    </p>
  )

  if (!check) {
    return (
      <div className="exec-wait">
        <p>{paused ? 'Paused before the first price check.' : 'The first price check happens within a few seconds.'}</p>
        {clock}
      </div>
    )
  }

  const late = !paused && now - check.time > STALE_AFTER
  const body = d ? (
    <>
      <p className="exec-away serif num" aria-live="polite">{awayText(d)}</p>
      <p className="num">
        {plan.symbol} is at <b>{usd(d.price)}</b>, {pct(d.movePct)} from {referenceName(plan)} of {usd(d.reference)}.
        Your line is <b>{usd(d.target)}</b>, a {d.drop}% drop.
      </p>
    </>
  ) : (
    <p className="num">
      {plan.symbol} was at <b>{usd(check.price)}</b> at {utcClockSeconds(check.time)}. Your rule is to {plan.mode === 'Watch' ? 'alert you' : plan.side} {conditionText(plan.entry, plan.basis)}, and that has not happened yet.
    </p>
  )

  return (
    <div className="exec-wait">
      {body}
      {clock}
      {late && <p className="notice pencil small">No new price has arrived for {span(now - check.time)}. The server keeps trying, and nothing is bought on an old price.</p>}
      {paused && <p className="small quiet">Paused: the price above is from the last check before you paused.</p>}
    </div>
  )
}

function Holding({ strategy, position, now, arrived, wait }: { strategy: Strategy; position: Position; now: number; arrived: boolean; wait: number }) {
  const plan = strategy.plan
  const due = position.opened_at + plan.exit_minutes * 60
  const result = position.unrealized !== undefined ? Number(position.unrealized) : null
  // A position that has just been opened is told after its fill has landed, so that no figure stands here before it counts.
  const [told, setTold] = useState(() => !(arrived && wait > 0) || reducedMotion())
  useEffect(() => {
    if (told) return
    const timer = setTimeout(() => setTold(true), wait)
    return () => clearTimeout(timer)
  }, [told, wait])
  if (!told) return null
  return (
    <div className="exec-wait exec-holding">
      <p className="num">
        Holding <b><Quantity value={position.quantity} from={arrived ? 0 : undefined} /> {position.symbol}</b>, {position.side === 'buy' ? 'bought' : 'sold short'} at {usd(position.price)} on {utcStamp(position.opened_at)}.{' '}
        {position.mark !== undefined && result !== null
          ? <>At the last price of {usd(position.mark)} that is <b className={result < 0 ? 'neg' : undefined}>{money(result)}</b> so far, before fees.</>
          : <>The first price check after the fill has not been recorded yet.</>}
      </p>
      <p className="small quiet num">
        Exit: {exitText(plan).toLowerCase()}. {due > now ? `That is in ${span(due - now)}, at ${utcClock(due)}.` : `The holding time ended at ${utcClock(due)}; it closes at the next price check.`}
      </p>
    </div>
  )
}

/**
 * What a finished run came to, added up from its own receipts for display only: the server
 * reports a result per account, not per strategy. Prices already include slippage and fees are
 * listed apart, so each is counted once.
 */
function Outcome({ fills, side }: { fills: Fill[]; side: 'buy' | 'sell' }) {
  const entries = fills.filter((f) => f.side === side)
  const exits = fills.filter((f) => f.side !== side)
  if (!entries.length || !exits.length) return null
  const sum = (list: Fill[], pick: (f: Fill) => number) => list.reduce((n, f) => n + pick(f), 0)
  const quantity = sum(entries, (f) => Number(f.quantity))
  if (Math.abs(quantity - sum(exits, (f) => Number(f.quantity))) > 1e-12) return null
  const paid = sum(entries, (f) => Number(f.price) * Number(f.quantity))
  const got = sum(exits, (f) => Number(f.price) * Number(f.quantity))
  const gross = side === 'buy' ? got - paid : paid - got
  const fees = sum(fills, (f) => Number(f.fee))
  const net = gross - fees
  const mode = fills[0]!.mode
  return (
    <div className="exec-wait">
      <p className="num">
        {side === 'buy' ? 'Bought' : 'Sold'} for {usd(paid)} and {side === 'buy' ? 'sold' : 'bought back'} for {usd(got)}:{' '}
        <b className={gross < 0 ? 'neg' : undefined}>{money(gross)}</b> before fees, and <b className={net < 0 ? 'neg' : undefined}>{money(net)}</b> after {money(fees)} in fees.
      </p>
      <p className="small quiet">{mode === 'Testnet' ? 'Test funds on the Hyperliquid testnet. Not real money.' : 'Test money in the simulation. Not real money.'}</p>
    </div>
  )
}

// ── What was agreed ─────────────────────────────────────────────────────────

/**
 * The review, folded: which version the reader confirmed, when, and every line of the plan as
 * the server stored it with the confirmation. It stays here for as long as the version runs
 * and after it has finished.
 */
function Agreed({ strategy, replay, now, written }: { strategy: Strategy; replay: StrategyBundle['backtest']; now: number; written: number | undefined }) {
  const agreed = agreement(strategy)
  // The signature is made from the plan that was agreed and the replay it was judged on, so it never changes afterwards.
  const spec = useMemo(
    () => (agreed ? signatureSpec({ strategy_id: strategy.strategy_id, plan: agreed.plan }, replay) : null),
    [agreed?.at, strategy.strategy_id, replay], // eslint-disable-line react-hooks/exhaustive-deps
  )
  if (!agreed || !spec) return null
  return (
    <div className="exec-agreed">
      <Outline inked />
      <details>
        <summary>
          <Signature className="exec-signature" spec={spec} matter="ink" write={written} ms={SIGN_MS} label={`The signature of version ${agreed.version}, drawn from its rule and its replay.`} />
          <span className="exec-agreed-line num">{agreedLine(agreed, now)}</span>
          <span className="exec-agreed-plan">{planText(agreed.plan)} {exitText(agreed.plan)}.</span>
          <span className="exec-agreed-more small">Every line you agreed to</span>
        </summary>
        <SheetList rows={sheetRows(agreed.plan).map((row) => (row.key === 'leverage' ? { ...row, value: `${agreed.leverage}×, fixed` } : row))}>
          <dt>Confirmed</dt>
          <dd><time dateTime={new Date(agreed.at * 1000).toISOString()}>{stamp(agreed.at)}</time>, version {agreed.version}</dd>
          {agreed.replay && (
            <>
              <dt>Judged on</dt>
              <dd>
                The 30-day replay of {windowDays(agreed.replay.start, agreed.replay.end)} UTC
                <span className="exec-note">Kept with this confirmation and no longer recalculated. Data fingerprint <span className="exec-id">{agreed.replay.data_version.slice(0, 12)}</span>.</span>
              </dd>
            </>
          )}
        </SheetList>
      </details>
    </div>
  )
}

// ── Asking why ──────────────────────────────────────────────────────────────

/** Sends the reader's own question, so the server answers that question and not a general one. */
function useAsk() {
  return useMutation({
    mutationFn: (input: { strategy_id: string; version: number; question: string }) =>
      post<ExplanationResponse>(`/api/strategies/${input.strategy_id}/explain`, { request_id: newId(), ...input }),
  })
}

function Facts({ x, strategy, versions, asked }: { x: ExplanationResponse; strategy: Strategy; versions: Strategy[]; asked: Question }) {
  const check = x.last_check
  const lines = useMemo(() => narrate(x.events, () => contextOf(strategy)), [x.events, strategy])
  const changes = asked === 'changed' ? versionChanges(versions) : []
  return (
    <div className="exec-facts">
      <h4>What the record shows</h4>
      <dl className="sheet">
        <dt>State</dt><dd>{runningHeadline({ ...strategy, status: x.status }).label} (version {x.version})</dd>
        <dt>Fills recorded</dt><dd>{x.fills.length === 0 ? 'None' : x.fills.map((f) => `${f.side === 'buy' ? 'Bought' : 'Sold'} ${f.quantity} at ${usd(f.price)}, ${utcClockSeconds(f.time)}`).join('; ')}</dd>
        <dt>Last check</dt>
        <dd>{check ? `${usd(check.price)} at ${stamp(check.time)}, reference ${usd(check.reference)}` : 'No price check recorded yet'}</dd>
        {asked === 'changed' && (
          <>
            <dt>Between versions</dt>
            <dd className="exec-plain">{changes.length ? changes.join(' ') : 'The rule has not changed since it was drafted.'}</dd>
          </>
        )}
      </dl>
      <ol className="exec-trail num">
        {lines.map((l, i) => (
          <li key={l.event.cursor ?? i}>
            <time dateTime={new Date(l.event.time * 1000).toISOString()}>{utcClockSeconds(l.event.time)}</time>
            <span>{l.told.text}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** What the server says its answer rests on. Shown only when it sent that with the answer. */
function Basis({ x, said }: { x: ExplanationResponse; said: string | null }) {
  const lines = useMemo(() => basisOf(x.evidence, said), [x.evidence, said])
  if (lines.length === 0) return null
  return (
    <div className="exec-facts exec-basis">
      <h4>What this answer rests on</h4>
      <dl className="sheet">
        {lines.map((line) => (
          <div key={line.kind} data-basis={line.kind} style={{ display: 'contents' }}>
            <dt>{line.label}</dt>
            <dd className="exec-plain">
              {line.text}
              {line.note && <span className="exec-basis-note">{line.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {x.evidence?.event_cursor != null && <p className="tiny quiet num">Read from the record up to entry {x.evidence.event_cursor}.</p>}
    </div>
  )
}

function AskWhy({ strategy, versions, onFills }: { strategy: Strategy; versions: Strategy[]; onFills: (fills: Fill[]) => void }) {
  const ask = useAsk()
  const [asked, setAsked] = useState<Question | null>(null)
  const questions: Question[] = ['bought', 'waiting', 'changed']
  const x = ask.data && ask.data.strategy_id === strategy.strategy_id && ask.data.version === strategy.version ? ask.data : null
  const said = x ? serverAnswer(x) : null

  const put = (q: Question) => {
    setAsked(q)
    ask.mutate(
      { strategy_id: strategy.strategy_id, version: strategy.version, question: questionText(q, strategy.plan) },
      { onSuccess: (data) => onFills(data.fills) },
    )
  }

  return (
    <section className="exec-block" aria-label="Ask why">
      <h3>Ask why</h3>
      <div className="chips" role="group" aria-label="Questions you can ask">
        {questions.map((q) => (
          <button key={q} type="button" className="chip" aria-pressed={asked === q} disabled={ask.isPending} onClick={() => put(q)}>
            {questionText(q, strategy.plan)}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        {ask.isPending && <p className="busy" role="status" style={{ marginTop: 14 }}>Reading the record</p>}
        {ask.isError && !ask.isPending && (
          <p className="notice error" role="alert" style={{ marginTop: 14 }}>
            {ask.error instanceof ApiError && ask.error.status === 409
              ? 'This strategy changed while you were asking. The latest state is loading; ask again in a moment.'
              : `The record could not be read. ${ask.error instanceof ApiError ? ask.error.message : 'Try again.'}`}
          </p>
        )}
        {x && asked && !ask.isPending && (
          <div className="exec-answer">
            <p className="exec-asked serif">{questionText(asked, strategy.plan)}</p>
            {said
              ? <p className="exec-said num" data-from="server">{said}</p>
              : answer(asked, x, strategy, versions).map((line, i) => <p key={i} className="exec-said num" data-from="record">{line}</p>)}
            <Basis x={x} said={said} />
            <Facts x={x} strategy={strategy} versions={versions} asked={asked} />
            {x.analysis && <div className="exec-lens"><Analysis analysis={x.analysis} compact /></div>}
          </div>
        )}
      </div>
    </section>
  )
}

// ── Actions ─────────────────────────────────────────────────────────────────

function Actions({ strategy, position }: { strategy: Strategy; position: Position | undefined }) {
  const act = useStrategyAction()
  const client = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  // A confirmation such as "Paused" is only true while the strategy is still in the state the action led to.
  const [done, setDone] = useState<{ text: string; status: string } | null>(null)
  const offered = actionsFor(strategy.status)

  useEffect(() => { setConfirming(false) }, [strategy.status])

  const run = (action: Action) => {
    setDone(null)
    act.mutate(
      { strategy_id: strategy.strategy_id, version: strategy.version, action },
      {
        onSuccess: (data) => { setDone({ text: actionCopy[action].done, status: data.status }); setConfirming(false) },
        onError: () => { void client.invalidateQueries({ queryKey: keys.activity }) },
      },
    )
  }

  const failed = act.isError && !act.isPending
    ? act.error instanceof ApiError && act.error.status === 409
      ? 'The state changed before this reached the server, so nothing was done. The latest state is shown above.'
      : `That did not go through, and nothing was changed. ${act.error instanceof ApiError ? act.error.message : 'Try again.'}`
    : null

  return (
    <section className="exec-block" aria-label="Actions">
      <h3>What you can do</h3>
      {offered.length === 0 && <p className="quiet">{noActionReason(strategy.status)}</p>}
      <ul className="exec-actions">
        {offered.map((action) => {
          const copy = actionCopy[action]
          const pending = act.isPending && act.variables?.action === action
          if (action === 'close' && confirming) {
            return (
              <li key={action} className="exec-confirm">
                <p>
                  <b>Close this position now?</b>{' '}
                  {position ? `${position.side === 'buy' ? 'Sells' : 'Buys back'} ${position.quantity} ${position.symbol} at the next price check. ` : ''}
                  It cannot be undone.
                </p>
                <div className="actions">
                  <button type="button" className="btn danger" disabled={act.isPending} onClick={() => run('close')}>{pending ? copy.doing : 'Yes, close position'}</button>
                  <button type="button" className="btn line" disabled={act.isPending} onClick={() => setConfirming(false)}>Keep it open</button>
                </div>
              </li>
            )
          }
          return (
            <li key={action}>
              <button
                type="button"
                className={action === 'resume' ? 'btn ink' : action === 'pause' ? 'btn line' : 'btn danger'}
                disabled={act.isPending}
                onClick={() => (action === 'close' ? setConfirming(true) : run(action))}
              >
                {pending ? copy.doing : copy.name}
              </button>
              <p className="small quiet">{actionDoes(action, strategy.plan.mode)}</p>
            </li>
          )
        })}
      </ul>
      <div aria-live="polite">
        {done && done.status === strategy.status && !act.isPending && !failed && <p className="notice small" role="status">{done.text}</p>}
        {failed && <p className="notice error small" role="alert">{failed}</p>}
      </div>
    </section>
  )
}

// ── The running view ────────────────────────────────────────────────────────

const WAITING = new Set(['ACTIVE', 'PAUSED'])
const LIVE = new Set(['ACTIVE', 'TRIGGERED', 'ORDER_SUBMITTED', 'RECONCILING', 'PARTIALLY_FILLED', 'FILLED', 'MONITORING', 'CLOSING'])

/** How the headline reads: plain while it waits, cobalt once an order has filled, coral when something needs attention. */
type Tone = 'waiting' | 'filled' | 'stopped' | 'problem'

export function runningHeadline(strategy: Pick<Strategy, 'status' | 'plan'>): { label: string; detail: string; kind: MarkKind; tone: Tone } {
  const mode = strategy.plan.mode
  const view = statusView(strategy.status, mode)
  if (strategy.status === 'MONITORING' || strategy.status === 'FILLED') {
    // The server calls an open position MONITORING: the entry has filled and it now waits for the exit.
    return {
      label: 'Filled. Position open',
      detail: `Your order filled${mode === 'Testnet' ? ' on the testnet' : ' with test money'}. The position stays open until its exit.`,
      kind: modeMark(mode),
      tone: 'filled',
    }
  }
  if (strategy.status === 'ACTIVE' && mode === 'Watch') return { ...view, label: 'Watching only', detail: 'The server checks the price for you and records an alert when your condition is met. Nothing will be bought.', kind: 'watch', tone: 'waiting' }
  if (strategy.status === 'CLOSED' && mode === 'Watch') return { ...view, label: 'Alert raised', detail: 'Your condition was met and the alert is in your activity. Nothing was bought.', kind: 'watch', tone: 'stopped' }
  const tone: Tone = view.kind === 'problem' ? 'problem' : view.final || strategy.status === 'PAUSED' ? 'stopped' : strategy.status === 'PARTIALLY_FILLED' || strategy.status === 'CLOSING' ? 'filled' : 'waiting'
  return { ...view, tone }
}

/** What stands where a receipt would be, so the reader sees the state instead of a gap. */
function noFillText(strategy: Strategy): string {
  if (strategy.plan.mode === 'Watch') {
    return strategy.status === 'CLOSED'
      ? 'Watch only, so there are no fills. The alert is in the timeline further down.'
      : 'Watch only, so there will be no fills. An alert is recorded in your activity when the condition is met.'
  }
  switch (strategy.status) {
    case 'ACTIVE': return 'No fill yet. A receipt appears here the moment an order fills.'
    case 'PAUSED': return 'No fill yet, and there will be none while it is paused.'
    case 'TRIGGERED': case 'ORDER_SUBMITTED': case 'RECONCILING': return 'No fill yet. The order has gone out and the exchange has not confirmed it.'
    case 'CANCELLED': return 'No fill. It was cancelled before anything was bought.'
    case 'EXPIRED': return 'No fill. The deadline passed before the condition was met.'
    case 'REJECTED': return 'No fill. The order was refused, so nothing was bought.'
    default: return 'No fill has been recorded for this strategy.'
  }
}

/** How many times a value has changed since this screen opened. Zero means it is as it was found. */
function useChanges(value: string): number {
  const [seen, setSeen] = useState({ value, count: 0 })
  if (seen.value === value) return seen.count
  setSeen({ value, count: seen.count + 1 })
  return seen.count + 1
}

/**
 * Where a view stands when it takes the place of the review:
 *   arrived  it is on the page and nothing has been drawn yet: the state stands in pencil, the signature is unwritten
 *   started  the page has painted it: the signature is being written and the state is about to be stamped
 *   done     everything is in its end state and nothing is waiting to move
 * A strategy that was already running when it was opened never arrives, and has none of these.
 */
type Arrival = 'no' | 'arrived' | 'started' | 'done'

/** How long the signature takes to write. The state is stamped as the stroke ends. */
const SIGN_MS = 1100
/** From the first stroke of the signature to the end of the stamp, with a little room. */
const MOMENT_MS = 2000
/** After a fill arrives: the pen stops, the mark lands on the line, and only then do the figures count. */
const COUNT_WAIT_MS = 2500
/** How long the page around takes to run its ink through the rule's sentence when a strategy starts. */
const SENTENCE_MS = 1400
/** Entries shown before the reader asks for the whole timeline. */
const RECENT = 4

/**
 * Brings an element into view inside the nearest place that scrolls, and nowhere else: the page itself
 * is never moved, and a place that only shows its head (it clips instead of scrolling) is left alone.
 * Measured once, when something arrives; never per frame.
 */
export function revealInPlace(el: HTMLElement): void {
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    const flow = getComputedStyle(box).overflowY
    if (flow === 'hidden' || flow === 'clip') return
    if (flow !== 'auto' && flow !== 'scroll') continue
    const inner = el.getBoundingClientRect()
    const outer = box.getBoundingClientRect()
    // A slip may be measured while it slides out: where it comes to rest is what counts.
    const slide = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
    const top = inner.top - slide
    const bottom = inner.bottom - slide
    // A state pinned to the top of the place covers what scrolls under it, so the room starts below it.
    const state = box.querySelector<HTMLElement>('.exec-state')
    const pinned = state && getComputedStyle(state).position === 'sticky' ? state.getBoundingClientRect().bottom : outer.top
    if (bottom > outer.bottom) {
      const least = bottom - outer.bottom + 4
      // The live line sits above a receipt: it is kept clear of the pinned state as long as the receipt still fits.
      const live = box.querySelector<HTMLElement>('.exec-live')
      const spare = live ? live.getBoundingClientRect().top - pinned : Infinity
      const by = least <= spare ? Math.min(least + 16, spare) : least
      box.scrollTop += Math.max(0, Math.min(by, top - pinned))
      // What stands above the receipt can still change height once the fill is told (the state's words, the
      // line's captions). When it has, the live line is uncovered again as far as the receipt leaves room,
      // unless the reader has moved the place themselves in the meantime.
      let left = box.scrollTop
      const uncover = () => {
        if (!el.isConnected || Math.abs(box.scrollTop - left) > 1) return
        const line = box.querySelector<HTMLElement>('.exec-live')
        const head = box.querySelector<HTMLElement>('.exec-state')
        if (!line || !head || getComputedStyle(head).position !== 'sticky') return
        const covered = head.getBoundingClientRect().bottom - line.getBoundingClientRect().top
        const rest = el.getBoundingClientRect().bottom - new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
        const room = box.getBoundingClientRect().bottom - 4 - rest
        if (covered > 0 && room > 0) { box.scrollTop -= Math.min(covered, room); left = box.scrollTop }
      }
      for (const ms of [320, 900]) setTimeout(uncover, ms)
    } else if (top < pinned) box.scrollTop -= pinned - top + 12
    return
  }
}

/** The value as it was when `hold` turned true, for as long as it stays true; the newest value otherwise. */
function useHeld<T>(value: T, hold: boolean): T {
  const kept = useRef(value)
  if (!hold) kept.current = value
  return kept.current
}

export interface RunningProps {
  /** Latest strategy, all versions and the last replay, straight from GET /api/strategies/{id}. */
  bundle: StrategyBundle
}

export function Running({ bundle }: RunningProps) {
  const strategy = bundle.strategy
  const plan = strategy.plan
  const id = strategy.strategy_id
  const now = useNow()
  const client = useQueryClient()
  const portfolio = useLedger()
  const history = useEvents()
  const [explained, setExplained] = useState<Fill[]>([])
  const [whole, setWhole] = useState(false)
  const root = useRef<HTMLElement>(null)

  // Arriving straight from the review, as opposed to opening a strategy that was already running.
  const [arrival, setArrival] = useState<Arrival>('no')
  // Set at the moment the reader started it, and only then: the signature is written once, in front of them.
  const [written, setWritten] = useState<number | undefined>(undefined)
  useLayoutEffect(() => {
    const baton = takeBaton(id, performance.now())
    if (!baton || !root.current) return
    // The page decides where this view stands and what is in sight: nothing is scrolled or moved from here.
    if (reducedMotion()) { setArrival('done'); return }
    setArrival('arrived')
    // The writing starts once the page has painted this view, so a busy moment does not eat the first strokes.
    let timer: ReturnType<typeof setTimeout> | undefined = undefined
    const sign = () => {
      // In one step, so the signature is never seen whole before it starts being written.
      flushSync(() => { setArrival('started'); setWritten(Date.now()) })
      timer = setTimeout(() => setArrival('done'), MOMENT_MS)
    }
    const main = root.current.closest('main')
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        // One thing moves at a time: while the page is running its ink through the rule's own
        // sentence, the signature waits for it.
        if (main?.getAttribute('data-moment') === 'started') timer = setTimeout(sign, SENTENCE_MS)
        else sign()
      })
    })
    return () => { cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [id])

  // While the server is acting on this strategy its last check moves every few seconds
  // without any event being sent, so the strategy is re-read on a timer.
  const live = LIVE.has(strategy.status)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void client.invalidateQueries({ queryKey: keys.strategy(id) })
    }, 5000)
    return () => clearInterval(timer)
  }, [live, id, client])

  // Starting is one moment and a fill is another. While the signature is being written the ledger stands as it
  // was, so a fill that arrives in that time lands, with its figures, once the writing is done.
  const signing = arrival === 'arrived' || arrival === 'started'
  const book = useHeld(portfolio.data, signing)
  // The state the headline and the actions read from is held with it, so "Filled" is said, and what can be
  // done changes, when the fill lands and not before.
  const stated = useHeld(strategy, signing)
  const position = book?.positions.find((p) => p.strategy_id === id && p.open)
  const recorded = useMemo(() => book?.fills.filter((f) => f.strategy_id === id), [book, id])
  const fills = useMemo(() => mergeFills(recorded, explained.filter((f) => f.strategy_id === id)), [recorded, explained, id])
  // A strategy that was a draft a moment ago has no fills of its own yet, so whatever is listed now is the starting point.
  const arrived = useArrivals(recorded?.map(fillKey), isSettled(portfolio) || arrival !== 'no')
  const account = book?.accounts.find((a) => a.mode === plan.mode)
  const latest = fills[0]
  const earlier = fills.slice(1)

  // An order whose outcome the server does not know yet is neither filled nor failed: it says so, and is read again.
  const unknown = book?.orders.find((o) => o.strategy_id === id && isChecking(o))
  const head: ReturnType<typeof runningHeadline> = unknown
    ? {
      label: 'Checking with the venue',
      detail: `The answer to this order never arrived, so it is being read again from the venue. It counts as neither filled nor failed until the venue has answered. ${checkingText(unknown)}`,
      kind: 'waiting',
      tone: 'waiting',
    }
    : runningHeadline(stated)
  const rereading = !!unknown
  useEffect(() => {
    if (!rereading) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void client.invalidateQueries({ queryKey: keys.portfolio })
    }, 5000)
    return () => clearInterval(timer)
  }, [rereading, client])
  const changes = useChanges(stated.status)
  // Stamped when the state changes in front of the reader. Just started, it stands in pencil while the signature is written, then is stamped once.
  const stamped = changes > 0 ? 'm-stamp' : arrival === 'arrived' ? 'exec-early' : arrival === 'started' ? 'exec-late' : undefined
  // The orders whose fill arrived while the page was open: their mark lands on the line.
  const landing = useMemo(() => new Set(fills.filter((f) => arrived.has(fillKey(f))).map((f) => f.cloid || fillKey(f))), [fills, arrived])
  const filling = landing.size > 0
  const check = strategy.last_check
  const target = distance(plan, check)?.target ?? null
  // The line is there from the start, as the replay's end, and the pen joins it at the first price check.
  const drawn = live || strategy.status === 'PAUSED' || !!check || fills.length > 0

  const lines = useMemo(
    () => narrate(history.events.filter((e) => e.strategy_id === id), () => contextOf(strategy)).reverse(),
    [history.events, id, strategy],
  )
  const shown = whole ? lines : lines.slice(0, RECENT)

  const record = (
    <section className="exec-rest" aria-label="The record of this run">
      <h2>The record</h2>

      {earlier.length > 0 && (
        <section className="exec-block" aria-label="Earlier receipts">
          <h3>Earlier receipts</h3>
          <ul className="exec-receipts">
            {earlier.map((f) => <li key={fillKey(f)}><Receipt fill={f} arrived={arrived.has(fillKey(f))} /></li>)}
          </ul>
        </section>
      )}

      <AskWhy strategy={strategy} versions={bundle.versions} onFills={setExplained} />

      <section className="exec-block" aria-label="Timeline">
        <h3>Timeline</h3>
        {history.isPending && <p className="busy" role="status">Loading what happened</p>}
        {history.error && lines.length === 0 && (
          <p className="notice error" role="alert">
            The timeline could not be loaded. <button type="button" className="btn plain" onClick={history.refetch}>Try again</button>
          </p>
        )}
        {lines.length > 0 && (
          <ol className="timeline exec-timeline">
            {shown.map((l) => (
              <li key={l.event.cursor}>
                <time className="num" dateTime={new Date(l.event.time * 1000).toISOString()}>{stamp(l.event.time)}</time>
                <span className="exec-event"><EventGlyph kind={l.told.kind} />{l.told.text}</span>
              </li>
            ))}
          </ol>
        )}
        <p className="small exec-timeline-foot">
          {lines.length > RECENT && (
            <button type="button" className="btn plain" aria-expanded={whole} onClick={() => setWhole(!whole)}>
              {whole ? 'Show the latest only' : `Show all ${lines.length} entries`}
            </button>
          )}
          <Link to={`/activity?strategy=${id}`}>See it in your activity</Link>
        </p>
      </section>
    </section>
  )

  return (
    <section className="exec-run" aria-label="How it is running" ref={root} data-moment={arrival === 'no' ? undefined : arrival}>
      <header className="exec-state" data-tone={head.tone} data-status={strategy.status}>
        <span key={changes} className={stamped}><Glyph kind={head.kind} size={22} /></span>
        <div>
          <h2 className="serif" aria-live="polite"><span key={changes} className={stamped}>{head.label}</span></h2>
          <p className="exec-detail">{head.detail}</p>
          <p className="tiny quiet exec-where">
            <Mark kind={modeMark(plan.mode)}>{modeName[plan.mode]}</Mark>
            <span>{plan.mode === 'Testnet' ? 'Test funds on an exchange test network' : plan.mode === 'Simulation' ? 'Test money, no exchange' : 'Nothing will be bought'}</span>
            {account && (
              <span className="num exec-cash" data-testid="cash">
                <Counted value={Number(account.cash)} wait={filling ? COUNT_WAIT_MS : 0} format={(n) => (plan.mode === 'Simulation' ? usd(n) : money(n))} />
                {plan.mode === 'Simulation' ? ' in cash' : ' net from your testnet fills'}
              </span>
            )}
          </p>
        </div>
      </header>

      <Agreed strategy={strategy} replay={bundle.backtest} now={now} written={written} />
      {strategy.status === 'CLOSED' && <Outcome fills={fills} side={plan.side} />}

      {drawn && (
        <LiveLine
          symbol={plan.symbol}
          check={check}
          replay={bundle.backtest?.curve}
          target={target}
          fills={fills}
          orders={book?.orders}
          landing={landing}
          live={live}
        />
      )}

      <section className="exec-slips" aria-label="Receipts">
        {portfolio.isPending && <p className="busy" role="status">Loading fills</p>}
        {portfolio.isError && !portfolio.data && (
          <p className="notice error" role="alert">
            Fills could not be loaded. <button type="button" className="btn plain" onClick={() => portfolio.refetch()}>Try again</button>
          </p>
        )}
        {latest
          ? <Receipt key={fillKey(latest)} fill={latest} arrived={arrived.has(fillKey(latest)) ? 'slip' : false} />
          : book && !signing && <p className="exec-noslip small">{noFillText(strategy)}</p>}
      </section>

      {WAITING.has(stated.status) && <Waiting strategy={stated} now={now} />}
      {position && <Holding strategy={strategy} position={position} now={now} arrived={filling} wait={COUNT_WAIT_MS} />}
      <Actions strategy={stated} position={position} />

      {record}
    </section>
  )
}
