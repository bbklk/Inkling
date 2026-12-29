import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, get } from '@/api/client'
import { keys, useActivity, useExplain, usePortfolio, useStrategyAction } from '@/api/queries'
import type { Activity, ActivityPage, Explanation, Fill, Position, Strategy, StrategyBundle } from '@/api/types'
import { Glyph, Mark, type MarkKind } from '@/components/Mark'
import {
  actionCopy, actionDoes, actionsFor, ago, answer, awayText, confirmedAt, distance, mergeEvents, mergeFills, money, narrate, noActionReason, questionText, referenceName, span, stamp,
  type Action, type Check, type Context, type Happening, type Question,
} from '@/lib/execution'
import { nowSeconds, pct, usd, utcClock, utcClockSeconds, utcDay, utcStamp } from '@/lib/format'
import { conditionText, exitText } from '@/lib/plan'
import { modeMark, modeName, statusView } from '@/lib/status'
import { useSession } from '@/state/session'
import '@/styles/execution.css'

// ── Shared pieces, also used by the portfolio and the activity page ─────────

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

export const contextOf = (s: Strategy | undefined): Context | undefined =>
  s ? { symbol: s.plan.symbol, side: s.plan.side, mode: s.plan.mode } : undefined

/** A neutral dot for events that are not one of the five kinds of record. */
export function EventGlyph({ kind }: { kind: MarkKind | null }) {
  return kind ? <Glyph kind={kind} /> : <span className="exec-dot" aria-hidden="true" />
}

/** One fill, exactly as it was recorded. Dashed when it is simulated, solid when the exchange filled it. */
export function Receipt({ fill, to }: { fill: Fill; to?: string }) {
  const testnet = fill.mode === 'Testnet'
  const verb = fill.side === 'buy' ? 'Bought' : 'Sold'
  const value = Number(fill.price) * Number(fill.quantity)
  return (
    <article className={testnet ? 'receipt exec-receipt' : 'receipt sim exec-receipt'} data-mode={fill.mode} aria-label={`${testnet ? 'Testnet' : 'Simulated'} fill: ${verb.toLowerCase()} ${fill.quantity} ${fill.symbol}`}>
      <header>
        <Mark kind={testnet ? 'testnet' : 'simulated'} />
        <span className="tiny quiet">{testnet ? 'Filled on the Hyperliquid testnet' : 'Test money, no exchange'}</span>
      </header>
      <p className="exec-receipt-line num">{verb} {fill.quantity} {fill.symbol} at {usd(fill.price)}</p>
      <dl>
        <dt>Time</dt><dd><time dateTime={new Date(fill.time * 1000).toISOString()}>{stamp(fill.time)}</time></dd>
        <dt>Side</dt><dd>{fill.side === 'buy' ? 'Buy' : 'Sell'}</dd>
        <dt>Quantity</dt><dd>{fill.quantity} {fill.symbol}</dd>
        <dt>Price</dt><dd>{usd(fill.price)}</dd>
        {Number.isFinite(value) && <><dt>Value</dt><dd>{usd(value)}</dd></>}
        <dt>Fee</dt><dd>{money(fill.fee)}</dd>
        <dt>Strategy version</dt><dd>{fill.version}</dd>
        <dt className="exec-wide">{testnet ? 'Exchange order id' : 'Order id (simulated, no exchange)'}</dt><dd className="exec-id exec-wide">{fill.oid}</dd>
        <dt className="exec-wide">Client order id</dt><dd className="exec-id exec-wide">{fill.cloid ?? 'Not recorded'}</dd>
      </dl>
      {to && <p className="exec-receipt-foot"><Link to={to}>Open the strategy</Link></p>}
    </article>
  )
}

/** "1.2% away from your line" for a list row, or the last checked price when the rule has no line. */
export function distanceLine(strategy: Strategy): string | null {
  const check = strategy.last_check as Check | null | undefined
  if (!check) return null
  const d = distance(strategy.plan, check)
  if (d) return d.reached ? `At your line of ${usd(d.target)}` : `${awayText(d)} from your line of ${usd(d.target)}`
  return `${strategy.plan.symbol} at ${usd(check.price)} when last checked`
}

/** The server checks every few seconds; a check older than this means the price feed is behind. */
const STALE_AFTER = 90

function Waiting({ strategy, now }: { strategy: Strategy; now: number }) {
  const plan = strategy.plan
  const check = strategy.last_check as Check | null | undefined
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

function Holding({ strategy, position, now }: { strategy: Strategy; position: Position; now: number }) {
  const plan = strategy.plan
  const due = position.opened_at + plan.exit_minutes * 60
  const result = position.unrealized !== undefined ? Number(position.unrealized) : null
  return (
    <div className="exec-wait">
      <p className="num">
        Holding <b>{position.quantity} {position.symbol}</b>, {position.side === 'buy' ? 'bought' : 'sold short'} at {usd(position.price)} on {utcStamp(position.opened_at)}.{' '}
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

/** What a finished run came to, worked out from its own receipts for display only. */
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

// ── Asking why ──────────────────────────────────────────────────────────────

function Facts({ x, strategy }: { x: Explanation; strategy: Strategy }) {
  const check = x.last_check as Check | null
  const lines = useMemo(() => narrate<Happening>(x.events, () => contextOf(strategy)), [x.events, strategy])
  return (
    <div className="exec-facts">
      <h4>What the record shows</h4>
      <dl className="sheet">
        <dt>State</dt><dd>{runningHeadline({ ...strategy, status: x.status }, false, x.fills.length > 0).label} (version {x.version})</dd>
        <dt>Fills recorded</dt><dd>{x.fills.length === 0 ? 'None' : x.fills.map((f) => `${f.side === 'buy' ? 'Bought' : 'Sold'} ${f.quantity} at ${usd(f.price)}, ${utcClockSeconds(f.time)}`).join('; ')}</dd>
        <dt>Last check</dt>
        <dd>{check ? `${usd(check.price)} at ${stamp(check.time)}, reference ${usd(check.reference)}` : 'No price check recorded yet'}</dd>
        <dt>Note on the rule</dt><dd className="exec-plain">{x.reason}</dd>
      </dl>
      <ol className="exec-trail num">
        {lines.map((l, i) => (
          <li key={i}>
            <time dateTime={new Date(l.event.time * 1000).toISOString()}>{utcClockSeconds(l.event.time)}</time>
            <span>{l.told.text}</span>
          </li>
        ))}
      </ol>
      <p className="tiny quiet">Server summary: {x.summary}</p>
    </div>
  )
}

function AskWhy({ strategy, versions, onFills }: { strategy: Strategy; versions: Strategy[]; onFills: (fills: Fill[]) => void }) {
  const explain = useExplain()
  const [asked, setAsked] = useState<Question | null>(null)
  const questions: Question[] = ['bought', 'waiting', 'changed']
  const x = explain.data && explain.data.strategy_id === strategy.strategy_id && explain.data.version === strategy.version ? explain.data : null

  const ask = (q: Question) => {
    setAsked(q)
    explain.mutate({ strategy_id: strategy.strategy_id, version: strategy.version }, { onSuccess: (data) => onFills(data.fills) })
  }

  return (
    <section className="exec-block" aria-label="Ask why">
      <h3>Ask why</h3>
      <div className="chips" role="group" aria-label="Questions you can ask">
        {questions.map((q) => (
          <button key={q} type="button" className="chip" aria-pressed={asked === q} disabled={explain.isPending} onClick={() => ask(q)}>
            {questionText(q, strategy.plan)}
          </button>
        ))}
      </div>
      <div aria-live="polite">
        {explain.isPending && <p className="busy" role="status" style={{ marginTop: 14 }}>Reading the record</p>}
        {explain.isError && !explain.isPending && (
          <p className="notice error" role="alert" style={{ marginTop: 14 }}>
            {explain.error instanceof ApiError && explain.error.status === 409
              ? 'This strategy changed while you were asking. The latest state is loading; ask again in a moment.'
              : `The record could not be read. ${explain.error instanceof ApiError ? explain.error.message : 'Try again.'}`}
          </p>
        )}
        {x && asked && !explain.isPending && (
          <div className="exec-answer">
            <p className="exec-asked serif">{questionText(asked, strategy.plan)}</p>
            {answer(asked, x, strategy, versions).map((line, i) => <p key={i} className="exec-said num">{line}</p>)}
            <Facts x={x} strategy={strategy} />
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

/** How the headline should look: pencil while nothing has happened, ink once something has. */
type Tone = 'pencil' | 'ink' | 'stopped' | 'problem'

export function runningHeadline(strategy: Strategy, holding: boolean, filled: boolean): { label: string; detail: string; kind: MarkKind; tone: Tone } {
  const mode = strategy.plan.mode
  const view = statusView(strategy.status, mode)
  if (strategy.status === 'MONITORING' || strategy.status === 'FILLED') {
    // The server calls an open position MONITORING: the entry has filled and it now waits for the exit.
    return {
      label: holding || filled ? 'Filled. Position open' : view.label,
      detail: `Your order filled${mode === 'Testnet' ? ' on the testnet' : ' with test money'}. The position stays open until its exit.`,
      kind: modeMark(mode),
      tone: 'ink',
    }
  }
  if (strategy.status === 'ACTIVE' && mode === 'Watch') return { ...view, label: 'Watching only', detail: 'The server checks the price for you and records an alert when your condition is met. Nothing will be bought.', kind: 'watch', tone: 'pencil' }
  if (strategy.status === 'CLOSED' && mode === 'Watch') return { ...view, label: 'Alert raised', detail: 'Your condition was met and the alert is in your activity. Nothing was bought.', kind: 'watch', tone: 'stopped' }
  const tone: Tone = view.kind === 'problem' ? 'problem' : view.final || strategy.status === 'PAUSED' ? 'stopped' : strategy.status === 'PARTIALLY_FILLED' || strategy.status === 'CLOSING' ? 'ink' : 'pencil'
  return { ...view, tone }
}

/** What stands where a receipt would be, so the reader sees the state instead of a gap. */
function noFillText(strategy: Strategy): string {
  if (strategy.plan.mode === 'Watch') {
    return strategy.status === 'CLOSED'
      ? 'Watch only, so there are no fills. The alert is in the timeline below.'
      : 'Watch only, so there will be no fills. An alert is recorded in your activity when the condition is met.'
  }
  switch (strategy.status) {
    case 'ACTIVE': return 'No fill yet. It is still watching the price, and a receipt appears here the moment an order fills.'
    case 'PAUSED': return 'No fill yet, and there will be none while it is paused.'
    case 'TRIGGERED': case 'ORDER_SUBMITTED': case 'RECONCILING': return 'No fill yet. The order has gone out and the exchange has not confirmed it.'
    case 'CANCELLED': return 'No fill. It was cancelled before anything was bought.'
    case 'EXPIRED': return 'No fill. The deadline passed before the condition was met.'
    case 'REJECTED': return 'No fill. The order was refused, so nothing was bought.'
    default: return 'No fill has been recorded for this strategy.'
  }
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
  const portfolio = usePortfolio()
  const history = useEvents()
  const [explained, setExplained] = useState<Fill[]>([])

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
  const fills = useMemo(
    () => mergeFills(portfolio.data?.fills.filter((f) => f.strategy_id === id), explained.filter((f) => f.strategy_id === id)),
    [portfolio.data, explained, id],
  )
  const head = runningHeadline(strategy, !!position, fills.length > 0)
  const since = confirmedAt(strategy)

  const lines = useMemo(
    () => narrate(history.events.filter((e) => e.strategy_id === id), () => contextOf(strategy)).reverse(),
    [history.events, id, strategy],
  )

  return (
    <section className="exec-run" aria-label="How it is running">
      <header className="exec-state" data-tone={head.tone} data-status={strategy.status}>
        <Glyph kind={head.kind} size={26} />
        <div>
          <h2 className="serif" aria-live="polite">{head.label}</h2>
          <p>{head.detail}</p>
          <p className="tiny quiet exec-where">
            <Mark kind={modeMark(plan.mode)}>{modeName[plan.mode]}</Mark>
            <span>{plan.mode === 'Testnet' ? 'Test funds on an exchange test network' : plan.mode === 'Simulation' ? 'Test money, no exchange' : 'Nothing will be bought'}</span>
            <span>Version {strategy.version}{since !== null ? `, confirmed ${utcStamp(since)}` : ''}</span>
          </p>
        </div>
      </header>

      {WAITING.has(strategy.status) && <Waiting strategy={strategy} now={now} />}
      {strategy.status === 'CLOSED' && <Outcome fills={fills} side={plan.side} />}
      {position && <Holding strategy={strategy} position={position} now={now} />}

      <section className="exec-block" aria-label="Receipts">
        <h3>Receipts</h3>
        {portfolio.isPending && <p className="busy" role="status">Loading fills</p>}
        {portfolio.isError && !portfolio.data && (
          <p className="notice error" role="alert">
            Fills could not be loaded. <button type="button" className="btn plain" onClick={() => portfolio.refetch()}>Try again</button>
          </p>
        )}
        {portfolio.data && fills.length === 0 && <p className="empty">{noFillText(strategy)}</p>}
        {fills.length > 0 && (
          <ul className="exec-receipts">
            {fills.map((f) => <li key={`${f.cloid}:${f.oid}:${f.trade_id}`}><Receipt fill={f} /></li>)}
          </ul>
        )}
      </section>

      <Actions strategy={strategy} position={position} />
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
            {lines.map((l) => (
              <li key={l.event.cursor}>
                <time className="num" dateTime={new Date(l.event.time * 1000).toISOString()}>{stamp(l.event.time)}</time>
                <span className="exec-event"><EventGlyph kind={l.told.kind} />{l.told.text}</span>
              </li>
            ))}
          </ol>
        )}
        <p className="small" style={{ marginTop: 12 }}><Link to={`/activity?strategy=${id}`}>See it in your activity</Link></p>
      </section>
    </section>
  )
}
