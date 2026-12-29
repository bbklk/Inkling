import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQueries } from '@tanstack/react-query'
import type { Account, Fill, Mode, Order, Position } from '@contract'
import { ApiError, get } from '@/api/client'
import { keys, useHome } from '@/api/queries'
import type { Strategy, StrategyBundle } from '@/api/types'
import { Mark } from '@/components/Mark'
import { Counted, distanceLine, isSettled, Quantity, Receipt, runningHeadline, useArrivals, useLedger, useNow } from '@/components/Running'
import { ago, checkingText, fillKey, glance, isChecking, money, stamp } from '@/lib/execution'
import { usd, utcClock, utcStamp } from '@/lib/format'
import { exitText, planText } from '@/lib/plan'
import { modeMark, modeName, statusView } from '@/lib/status'
import '@/styles/execution.css'

/** Started and not finished: these are the ones the server is still acting on, or that are paused. */
const RUNNING = new Set(['ACTIVE', 'PAUSED', 'TRIGGERED', 'ORDER_SUBMITTED', 'RECONCILING', 'PARTIALLY_FILLED', 'FILLED', 'MONITORING', 'CLOSING'])
/** An order the exchange has not answered yet. Everything else is filled or refused. */
const OPEN_ORDER = new Set(['ORDER_SUBMITTED', 'RECONCILING'])

type Ledger = 'Simulation' | 'Testnet'

const ledgerNote: Record<Ledger, string> = {
  Simulation: 'Test money, no exchange',
  Testnet: 'Test funds on an exchange test network',
}

const message = (error: unknown) => (error instanceof ApiError ? error.message : 'Something went wrong.')

function RunningRow({ strategy, position, now }: { strategy: Strategy; position: Position | undefined; now: number }) {
  const check = strategy.last_check
  const where = distanceLine(strategy)
  const waiting = strategy.status === 'ACTIVE' || strategy.status === 'PAUSED'
  return (
    <li className="exec-row" data-status={strategy.status} data-mode={strategy.plan.mode}>
      <Link className="title" to={`/strategy/${strategy.strategy_id}`}>{planText(strategy.plan)}</Link>
      <p className="meta num">
        {runningHeadline(strategy).label}.{' '}
        {waiting && where ? `${where}. ` : ''}
        {waiting && check ? `Last checked ${ago(check.time, now)}.` : waiting ? 'Waiting for the first price check.' : ''}
        {position ? `Holding ${position.quantity} ${position.symbol}. ${exitText(strategy.plan)}, by ${utcClock(position.opened_at + strategy.plan.exit_minutes * 60)} at the latest.` : ''}
      </p>
      <p className="side"><Mark kind={modeMark(strategy.plan.mode)}>{modeName[strategy.plan.mode]}</Mark></p>
    </li>
  )
}

function PositionRow({ position, arrived }: { position: Position; arrived: boolean }) {
  const result = position.unrealized !== undefined ? Number(position.unrealized) : null
  return (
    <li className="exec-held">
      <Link className="title num" to={`/strategy/${position.strategy_id}`}>
        {position.side === 'buy' ? 'Long' : 'Short'} <Quantity value={position.quantity} from={arrived ? 0 : undefined} /> {position.symbol}
      </Link>
      <dl className="exec-pairs">
        <div><dt>Entry price</dt><dd>{usd(position.price)}</dd></div>
        <div><dt>Mark price</dt><dd>{position.mark !== undefined ? usd(position.mark) : 'Not checked yet'}</dd></div>
        <div><dt>Unrealised result</dt><dd className={result !== null && result < 0 ? 'neg' : undefined}>{result !== null ? money(result) : 'Not checked yet'}</dd></div>
        <div><dt>Opened</dt><dd>{utcStamp(position.opened_at)}</dd></div>
      </dl>
    </li>
  )
}

function OrderRow({ order }: { order: Order }) {
  return (
    <li className="exec-held">
      <Link className="title num" to={`/strategy/${order.strategy_id}`}>
        {order.reduce_only ? 'Closing order: ' : ''}{order.side === 'buy' ? 'Buy' : 'Sell'} {order.reduce_only && order.quantity ? `${order.quantity} ${order.symbol}` : `${usd(order.amount, 0)} of ${order.symbol}`}
      </Link>
      <dl className="exec-pairs">
        <div><dt>State</dt><dd>{isChecking(order) ? `Checking with the venue. ${checkingText(order)}` : statusView(order.status, order.mode).label}</dd></div>
        <div><dt>Sent</dt><dd>{stamp(order.time)}</dd></div>
        <div><dt>Client order id</dt><dd className="exec-id">{order.cloid}</dd></div>
      </dl>
    </li>
  )
}

/**
 * One ledger: its money, what it holds, orders still out, and its receipts. The simulation is
 * drawn in pencil dashes and the testnet in solid ink, the same way their receipts are.
 */
function LedgerColumn({ mode, account, positions, orders, fills, arrived, opened, running }: {
  mode: Ledger
  account: Account | undefined
  positions: Position[]
  orders: Order[]
  fills: Fill[]
  arrived: ReadonlySet<string>
  opened: ReadonlySet<string>
  running: number
}) {
  const sim = mode === 'Simulation'
  const empty = !account && positions.length === 0 && fills.length === 0
  return (
    <li data-mode={mode} className="exec-ledger">
      <header>
        <h2><Mark kind={modeMark(mode)}>{modeName[mode]}</Mark></h2>
        <span className="tiny quiet">{ledgerNote[mode]}</span>
      </header>

      {account ? (
        <>
          <p className="exec-money num">
            <Counted value={Number(account.cash)} wait={fills.some((f) => arrived.has(fillKey(f))) ? 1500 : 0} format={(n) => (sim ? usd(n) : money(n))} />
            {sim ? ' in cash' : ' net from your testnet fills'}
          </p>
          <dl className="exec-pairs">
            <div><dt>Realised result</dt><dd className={Number(account.realized) < 0 ? 'neg' : undefined}>{money(account.realized)}</dd></div>
            <div><dt>Fees paid</dt><dd>{money(account.fees)}</dd></div>
            <div><dt>Running</dt><dd>{running === 0 ? 'Nothing' : running === 1 ? '1 strategy' : `${running} strategies`}</dd></div>
          </dl>
          {!sim && <p className="tiny quiet">This adds up what your own testnet fills paid and received. It is not the wallet&rsquo;s buying power: the testnet wallet is shared.</p>}
        </>
      ) : (
        <p className="quiet">{sim ? 'No simulation account yet.' : 'No testnet fills yet.'}</p>
      )}

      {!empty && (
        <>
          <section aria-label={`Open positions, ${modeName[mode]}`}>
            <h3>Holding</h3>
            {positions.length === 0
              ? <p className="small quiet">Nothing. A position appears here when an order fills, and leaves when it is closed.</p>
              : <ul className="exec-holds">{positions.map((p) => <PositionRow key={p.strategy_id} position={p} arrived={opened.has(p.strategy_id)} />)}</ul>}
          </section>

          {orders.length > 0 && (
            <section aria-label={`Open orders, ${modeName[mode]}`}>
              <h3>Orders still out</h3>
              <ul className="exec-holds">{orders.map((o) => <OrderRow key={o.cloid} order={o} />)}</ul>
            </section>
          )}

          <section aria-label={`Fills, ${modeName[mode]}`}>
            <h3>{sim ? 'Simulated fills' : 'Testnet fills'}</h3>
            {fills.length === 0
              ? <p className="small quiet">None yet. Each fill lands here as a receipt with its order id, price, fee and time.</p>
              : (
                <ul className="exec-receipts">
                  {fills.map((f) => <li key={fillKey(f)}><Receipt fill={f} to={`/strategy/${f.strategy_id}`} arrived={arrived.has(fillKey(f))} /></li>)}
                </ul>
              )}
          </section>
        </>
      )}
    </li>
  )
}

export function PortfolioPage() {
  const portfolio = useLedger()
  const home = useHome()
  const now = useNow()

  const listed = useMemo(() => (home.data?.strategies ?? []).filter((s) => RUNNING.has(s.status)), [home.data])
  // The list comes with the account; each running strategy is then re-read on a timer,
  // because its last price check moves without any event being sent.
  const fresh = useQueries({
    queries: listed.map((s) => ({
      queryKey: keys.strategy(s.strategy_id),
      queryFn: () => get<StrategyBundle>(`/api/strategies/${s.strategy_id}`),
      refetchInterval: 10_000,
      staleTime: 2_000,
    })),
  })
  const running = listed
    .map((s, i) => fresh[i]?.data?.strategy ?? s)
    .filter((s) => RUNNING.has(s.status))

  const data = portfolio.data
  const settled = isSettled(portfolio)
  // A fill or a position that was not here when the page opened is stamped once, in place.
  const arrived = useArrivals(data?.fills.map(fillKey), settled)
  const opened = useArrivals(data?.positions.filter((p) => p.open).map((p) => p.strategy_id), settled)
  const said = data ? glance(data.positions, home.data ? running.map((s) => ({ mode: s.plan.mode })) : []) : null
  const of = (mode: Mode) => ({
    account: data?.accounts.find((a) => a.mode === mode),
    positions: data?.positions.filter((p) => p.open && p.mode === mode) ?? [],
    orders: data?.orders.filter((o) => o.mode === mode && (OPEN_ORDER.has(o.status) || isChecking(o))) ?? [],
    fills: data?.fills.filter((f) => f.mode === mode) ?? [],
    running: running.filter((s) => s.plan.mode === mode).length,
  })

  return (
    <main className="page">
      <h1 className="exec-title">Portfolio</h1>
      {said
        ? <p className="exec-glance serif" data-testid="glance">{said.holds} {home.data ? said.runs : ''}</p>
        : <p className="exec-glance serif quiet">What you hold and what is running.</p>}
      <p className="exec-sub">Everything here is test money. The simulation and the testnet are two separate ledgers, each with its own mark.</p>

      {portfolio.isPending && <p className="busy" role="status" style={{ marginTop: 28 }}>Loading your portfolio</p>}
      {portfolio.isError && !data && (
        <div style={{ marginTop: 28 }}>
          <p className="notice error" role="alert">Your portfolio could not be loaded. {message(portfolio.error)}</p>
          <button type="button" className="btn line" style={{ marginTop: 12 }} onClick={() => portfolio.refetch()}>Try again</button>
        </div>
      )}

      {data && (
        <>
          <section className="exec-part" aria-label="Running strategies">
            <h2>Running strategies</h2>
            {home.isPending && <p className="busy" role="status">Loading your strategies</p>}
            {home.isError && <p className="notice error" role="alert">Your strategies could not be loaded. {message(home.error)}</p>}
            {home.data && running.length === 0 && (
              <p className="empty">Nothing is running. <Link to="/home">Write an idea</Link> and it becomes a rule you can replay and start.</p>
            )}
            {running.length > 0 && <ul className="rows">{running.map((s) => <RunningRow key={s.strategy_id} strategy={s} position={data.positions.find((p) => p.strategy_id === s.strategy_id && p.open)} now={now} />)}</ul>}
          </section>

          <section className="exec-part" aria-label="Test money">
            <ul className="exec-accounts">
              <LedgerColumn mode="Simulation" {...of('Simulation')} arrived={arrived} opened={opened} />
              <LedgerColumn mode="Testnet" {...of('Testnet')} arrived={arrived} opened={opened} />
            </ul>
            <p className="tiny quiet exec-limit">Every open position is listed. Fills and orders are the most recent 100 of each.</p>
          </section>
        </>
      )}
    </main>
  )
}
