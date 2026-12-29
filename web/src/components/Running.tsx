import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import type { ExplanationResponse, Fill, LastCheck, Portfolio, Position } from '@contract'
import { ApiError, get, post } from '@/api/client'
import { keys, useActivity, usePortfolio, useStrategyAction } from '@/api/queries'
import type { Activity, ActivityPage, Strategy, StrategyBundle } from '@/api/types'
import { Analysis } from '@/components/Analysis'
import { Glyph, Mark, type MarkKind } from '@/components/Mark'
import {
  actionCopy, actionDoes, actionsFor, ago, agreedLine, agreement, answer, arrivals, awayText, confirmedAt, distance, fillKey, mergeEvents, mergeFills, money,
  narrate, noActionReason, questionText, referenceName, serverAnswer, sheetRows, span, stamp, takeBaton, versionChanges, windowDays,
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
const HOLD_MS = 2600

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
export function Counted({ value, from, format }: { value: number; from?: number; format: (shown: number, settled: boolean) => string }) {
  const [target, setTarget] = useState(from ?? value)
  useEffect(() => { setTarget(value) }, [value])
  const shown = useTween(target)
  return <>{format(shown, shown === value)}</>
}

/** A quantity the way the server wrote it, with the same number of decimals while it counts. */
export function Quantity({ value, from }: { value: string; from?: number }) {
  const decimals = (value.split('.')[1] ?? '').length
  return <Counted value={Number(value)} from={from} format={(n, settled) => (settled ? value : n.toFixed(decimals))} />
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

/** One fill, exactly as it was recorded. Dashed when it is simulated, solid when the exchange filled it. */
export function Receipt({ fill, to, arrived = false }: { fill: Fill; to?: string; arrived?: boolean }) {
  const testnet = fill.mode === 'Testnet'
  const verb = fill.side === 'buy' ? 'Bought' : 'Sold'
  const value = Number(fill.price) * Number(fill.quantity)
  const orderId = (
    <>
      <dt className="exec-wide">{testnet ? 'Exchange order id' : 'Order id (simulated, no exchange)'}</dt>
      <dd className="exec-id exec-wide">{fill.oid}</dd>
    </>
  )
  return (
    <article
      className={`receipt exec-receipt${testnet ? '' : ' sim'}${arrived ? ' m-stamp m-wash' : ''}`}
      data-mode={fill.mode}
      data-arrived={arrived || undefined}
      aria-label={`${testnet ? 'Testnet' : 'Simulated'} fill: ${verb.toLowerCase()} ${fill.quantity} ${fill.symbol}`}
    >
      <header>
        <Mark kind={testnet ? 'testnet' : 'simulated'} />
        <span className="tiny quiet">{testnet ? 'Filled on the Hyperliquid testnet' : 'Test money, no exchange'}</span>
      </header>
      <p className="exec-receipt-line num">{verb} {fill.quantity} {fill.symbol} at {usd(fill.price)}</p>
      <p className="small quiet num"><time dateTime={new Date(fill.time * 1000).toISOString()}>{stamp(fill.time)}</time></p>
      <dl>
        {testnet && orderId}
        <dt>Quantity</dt><dd>{fill.quantity} {fill.symbol}</dd>
        <dt>Price</dt><dd>{usd(fill.price)}</dd>
        {Number.isFinite(value) && <><dt>Value</dt><dd>{usd(value)}</dd></>}
        <dt>Fee</dt><dd>{money(fill.fee)}</dd>
        <dt>Strategy version</dt><dd>{fill.version}</dd>
        {!testnet && orderId}
        <dt className="exec-wide">Client order id</dt><dd className="exec-id exec-wide">{fill.cloid ?? 'Not recorded'}</dd>
      </dl>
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
      <div className="gauge exec-gauge" role="img" aria-label={`${Math.round(d.progress * 100)}% of the way from ${usd(d.reference)} down to your line at ${usd(d.target)}`}>
        <div className="track">
          <span className="fill" style={{ width: `${d.progress * 100}%` }} />
          <span className="dot" style={{ left: `${d.progress * 100}%` }} />
          <span className="goal" />
        </div>
        <div className="exec-ends tiny quiet num">
          <span>Reference {usd(d.reference)}</span>
          <span>Your line {usd(d.target)}</span>
        </div>
      </div>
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

function Holding({ strategy, position, now, arrived }: { strategy: Strategy; position: Position; now: number; arrived: boolean }) {
  const plan = strategy.plan
  const due = position.opened_at + plan.exit_minutes * 60
  const result = position.unrealized !== undefined ? Number(position.unrealized) : null
  return (
    <div className="exec-wait">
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
function Agreed({ strategy, now, arriving }: { strategy: Strategy; now: number; arriving: boolean }) {
  const agreed = agreement(strategy)
  if (!agreed) return null
  return (
    <div className="exec-agreed" data-exec-travel={arriving ? 'agreed' : undefined}>
      <Outline inked />
      <details>
        <summary>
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
 *   waiting  it has just arrived and the page is settling (the sheet is folding into the record)
 *   started  the page's own moment has begun: the record is inked, then the state is stamped
 *   done     everything is in its end state and nothing is waiting to move
 * A strategy that was already running when it was opened never arrives, and has none of these.
 */
type Arrival = 'no' | 'waiting' | 'started' | 'done'

/** The page gives its own signal (`data-moment="started"` on its main element) when its ink begins. If none comes, this view starts by itself after this long. */
const PAGE_WAIT_MS = 900
/** From the start of the ink to the end of the stamp, with a little room. */
const MOMENT_MS = 2600
/** Entries shown before the reader asks for the whole timeline. */
const RECENT = 4

/**
 * A place lower on the strategy page, after the replay and its analysis, for the part of this
 * view that is a record rather than a state. The page mounts this view once, above the rule; the
 * state has to stay next to the rule's sentence, so the record is drawn further down, where the
 * review stood before the strategy was started. Without that place it simply follows the state.
 */
function useLowerPlace(root: React.RefObject<HTMLElement | null>): HTMLElement | null | undefined {
  const [place, setPlace] = useState<HTMLElement | null | undefined>(undefined)
  useLayoutEffect(() => {
    const anchor = root.current?.closest('main')?.querySelector('.studio-think')
    if (!anchor) { setPlace(null); return }
    const made = document.createElement('div')
    made.className = 'exec-rest-place'
    anchor.after(made)
    setPlace(made)
    return () => made.remove()
  }, [root])
  return place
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
  const lower = useLowerPlace(root)

  // Arriving straight from the review, as opposed to opening a strategy that was already running.
  const [arrival, setArrival] = useState<Arrival>('no')
  useLayoutEffect(() => {
    const baton = takeBaton(id, performance.now())
    const here = root.current
    if (!baton || !here) return
    const main = here.closest('main')
    if (baton.pressed) {
      // The reader confirmed at the foot of a long page; what they started is at its head. The page
      // goes to where the state and the rule's sentence are both in view, and no further than the state.
      const y = window.scrollY
      const state = here.getBoundingClientRect().top + y - 24
      const rule = main?.querySelector('[aria-label="Your rule"]')?.getBoundingClientRect()
      const sentence = rule ? rule.bottom + y - window.innerHeight + 24 : 0
      window.scrollTo({ top: Math.max(0, Math.min(state, sentence)), behavior: 'instant' })
    }
    if (reducedMotion()) { setArrival('done'); return }
    setArrival('waiting')
    const timers: ReturnType<typeof setTimeout>[] = []
    let played = false
    const play = () => {
      if (played) return
      played = true
      setArrival('started')
      timers.push(setTimeout(() => setArrival('done'), MOMENT_MS))
    }
    const signal = new MutationObserver(() => { if (main?.getAttribute('data-moment') === 'started') play() })
    if (main) signal.observe(main, { attributes: true, attributeFilter: ['data-moment'] })
    timers.push(setTimeout(play, PAGE_WAIT_MS))
    return () => { signal.disconnect(); timers.forEach(clearTimeout) }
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

  const position = portfolio.data?.positions.find((p) => p.strategy_id === id && p.open)
  const recorded = useMemo(() => portfolio.data?.fills.filter((f) => f.strategy_id === id), [portfolio.data, id])
  const fills = useMemo(() => mergeFills(recorded, explained.filter((f) => f.strategy_id === id)), [recorded, explained, id])
  // A strategy that was a draft a moment ago has no fills of its own yet, so whatever is listed now is the starting point.
  const arrived = useArrivals(recorded?.map(fillKey), isSettled(portfolio) || arrival !== 'no')
  const account = portfolio.data?.accounts.find((a) => a.mode === plan.mode)
  const latest = fills[0]
  const earlier = fills.slice(1)

  const head = runningHeadline(strategy)
  const changes = useChanges(strategy.status)
  // Stamped when the state changes in front of the reader; held back, then stamped once, when the strategy has just been started.
  const stamped = changes > 0 ? 'm-stamp' : arrival === 'waiting' ? 'exec-held' : arrival === 'started' ? 'm-stamp exec-late' : undefined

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
      <div className="exec-now">
        <header className="exec-state" data-tone={head.tone} data-status={strategy.status}>
          <span key={changes} className={stamped}><Glyph kind={head.kind} size={26} /></span>
          <div>
            <h2 className="serif" aria-live="polite"><span key={changes} className={stamped}>{head.label}</span></h2>
            <p className="exec-detail">{head.detail}</p>
            <p className="tiny quiet exec-where">
              <Mark kind={modeMark(plan.mode)}>{modeName[plan.mode]}</Mark>
              <span>{plan.mode === 'Testnet' ? 'Test funds on an exchange test network' : plan.mode === 'Simulation' ? 'Test money, no exchange' : 'Nothing will be bought'}</span>
              {account && (
                <span className="num exec-cash" data-testid="cash">
                  <Counted value={Number(account.cash)} format={(n) => (plan.mode === 'Simulation' ? usd(n) : money(n))} />
                  {plan.mode === 'Simulation' ? ' in cash' : ' net from your testnet fills'}
                </span>
              )}
            </p>
          </div>
        </header>

        {strategy.status === 'CLOSED' && <Outcome fills={fills} side={plan.side} />}
        {position && <Holding strategy={strategy} position={position} now={now} arrived={arrived.size > 0} />}

        <Agreed strategy={strategy} now={now} arriving={arrival === 'waiting' || arrival === 'started'} />
        <Actions strategy={strategy} position={position} />
      </div>

      <div className="exec-side">
        {WAITING.has(strategy.status) && <Waiting strategy={strategy} now={now} />}
        <section className="exec-slips" aria-label="Receipts">
          {portfolio.isPending && <p className="busy" role="status">Loading fills</p>}
          {portfolio.isError && !portfolio.data && (
            <p className="notice error" role="alert">
              Fills could not be loaded. <button type="button" className="btn plain" onClick={() => portfolio.refetch()}>Try again</button>
            </p>
          )}
          {latest
            ? <Receipt fill={latest} arrived={arrived.has(fillKey(latest))} />
            : portfolio.data && <p className="exec-noslip small">{noFillText(strategy)}</p>}
        </section>
      </div>

      {lower ? createPortal(record, lower) : lower === null ? record : null}
    </section>
  )
}
