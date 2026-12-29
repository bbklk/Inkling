import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQueries } from '@tanstack/react-query'
import { ApiError, get } from '@/api/client'
import { keys, useHome, usePortfolio } from '@/api/queries'
import type { Account, Fill, Mode, Order, Position, Strategy, StrategyBundle } from '@/api/types'
import { Mark } from '@/components/Mark'
import { distanceLine, Receipt, runningHeadline, useNow } from '@/components/Running'
import { ago, money, stamp, type Check } from '@/lib/execution'
import { usd, utcClock, utcStamp } from '@/lib/format'
import { exitText, planText } from '@/lib/plan'
import { modeMark, modeName, statusView } from '@/lib/status'
import '@/styles/execution.css'

/** Started and not finished: these are the ones the server is still acting on, or that are paused. */
const RUNNING = new Set(['ACTIVE', 'PAUSED', 'TRIGGERED', 'ORDER_SUBMITTED', 'RECONCILING', 'PARTIALLY_FILLED', 'FILLED', 'MONITORING', 'CLOSING'])
/** An order the exchange has not answered yet. Everything else is filled or refused. */
const OPEN_ORDER = new Set(['ORDER_SUBMITTED', 'RECONCILING'])

const modeNote: Record<Mode, string> = {
  Simulation: 'Test money, no exchange',
  Testnet: 'Test funds on an exchange test network',
  Watch: 'Nothing is bought',
}

const message = (error: unknown) => (error instanceof ApiError ? error.message : 'Something went wrong.')

function AccountLine({ account }: { account: Account }) {
  const sim = account.mode === 'Simulation'
  return (
    <li data-mode={account.mode}>
      <p><Mark kind={modeMark(account.mode)}>{modeName[account.mode]}</Mark> <span className="tiny quiet">{modeNote[account.mode]}</span></p>
      <p className="exec-money num">{sim ? `${usd(account.cash)} in cash` : `${money(account.cash)} moved by your testnet fills`}</p>
      <dl className="exec-pairs">
        <div><dt>Realised result</dt><dd className={Number(account.realized) < 0 ? 'neg' : undefined}>{money(account.realized)}</dd></div>
        <div><dt>Fees paid</dt><dd>{money(account.fees)}</dd></div>
      </dl>
      {!sim && <p className="tiny quiet">The testnet wallet is shared, so its balance is not shown. This is only what your own fills added or took.</p>}
    </li>
  )
}

function RunningRow({ strategy, position, now }: { strategy: Strategy; position: Position | undefined; now: number }) {
  const check = strategy.last_check as Check | null | undefined
  const where = distanceLine(strategy)
  const waiting = strategy.status === 'ACTIVE' || strategy.status === 'PAUSED'
  return (
    <li className="exec-row" data-status={strategy.status}>
      <Link className="title" to={`/strategy/${strategy.strategy_id}`}>{planText(strategy.plan)}</Link>
      <p className="meta num">
        {runningHeadline(strategy, strategy.status === 'MONITORING', false).label}.{' '}
        {waiting && where ? `${where}. ` : ''}
        {waiting && check ? `Last checked ${ago(check.time, now)}.` : waiting ? 'Waiting for the first price check.' : ''}
        {position ? `Holding ${position.quantity} ${position.symbol}. ${exitText(strategy.plan)}, by ${utcClock(position.opened_at + strategy.plan.exit_minutes * 60)} at the latest.` : ''}
      </p>
      <p className="side"><Mark kind={modeMark(strategy.plan.mode)}>{modeName[strategy.plan.mode]}</Mark></p>
    </li>
  )
}

function PositionRow({ position }: { position: Position }) {
  const result = position.unrealized !== undefined ? Number(position.unrealized) : null
  return (
    <li className="exec-row" data-mode={position.mode}>
      <Link className="title num" to={`/strategy/${position.strategy_id}`}>
        {position.side === 'buy' ? 'Long' : 'Short'} {position.quantity} {position.symbol}
      </Link>
      <dl className="exec-pairs meta">
        <div><dt>Entry price</dt><dd>{usd(position.price)}</dd></div>
        <div><dt>Mark price</dt><dd>{position.mark !== undefined ? usd(position.mark) : 'Not checked yet'}</dd></div>
        <div><dt>Unrealised result</dt><dd className={result !== null && result < 0 ? 'neg' : undefined}>{result !== null ? money(result) : 'Not checked yet'}</dd></div>
        <div><dt>Opened</dt><dd>{utcStamp(position.opened_at)}</dd></div>
      </dl>
      <p className="side"><Mark kind={modeMark(position.mode)}>{modeName[position.mode]}</Mark></p>
    </li>
  )
}

function OrderRow({ order }: { order: Order }) {
  return (
    <li className="exec-row" data-mode={order.mode}>
      <Link className="title num" to={`/strategy/${order.strategy_id}`}>
        {order.reduce_only ? 'Closing order: ' : ''}{order.side === 'buy' ? 'Buy' : 'Sell'} {order.reduce_only && order.quantity ? `${order.quantity} ${order.symbol}` : `${usd(order.amount, 0)} of ${order.symbol}`}
      </Link>
      <dl className="exec-pairs meta">
        <div><dt>State</dt><dd>{statusView(order.status, order.mode).label}</dd></div>
        <div><dt>Sent</dt><dd>{stamp(order.time)}</dd></div>
        <div><dt>Client order id</dt><dd className="exec-id">{order.cloid}</dd></div>
      </dl>
      <p className="side"><Mark kind={modeMark(order.mode)}>{modeName[order.mode]}</Mark></p>
    </li>
  )
}

function FillGroup({ mode, fills }: { mode: 'Simulation' | 'Testnet'; fills: Fill[] }) {
  return (
    <div className="exec-group" data-mode={mode}>
      <h3>
        <Mark kind={mode === 'Testnet' ? 'testnet' : 'simulated'}>{mode === 'Testnet' ? 'Testnet fills' : 'Simulated fills'}</Mark>
        <span>{mode === 'Testnet' ? 'Filled by the Hyperliquid testnet. Each has the exchange order id.' : 'Test money, no exchange. Filled at the live price when the rule was met.'}</span>
      </h3>
      <ul className="exec-receipts">
        {fills.map((f) => <li key={`${f.cloid}:${f.oid}:${f.trade_id}`}><Receipt fill={f} to={`/strategy/${f.strategy_id}`} /></li>)}
      </ul>
    </div>
  )
}

export function PortfolioPage() {
  const portfolio = usePortfolio()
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
  const accounts = data?.accounts ?? []
  const simulated = data?.fills.filter((f) => f.mode !== 'Testnet') ?? []
  const testnet = data?.fills.filter((f) => f.mode === 'Testnet') ?? []
  const openOrders = data?.orders.filter((o) => OPEN_ORDER.has(o.status)) ?? []
  const hasTestnet = accounts.some((a) => a.mode === 'Testnet')

  return (
    <main className="page">
      <h1 className="exec-title">Portfolio</h1>
      <p className="exec-sub">Everything here is test money. Simulated records and testnet records are kept apart, each with its own mark.</p>

      {portfolio.isPending && <p className="busy" role="status" style={{ marginTop: 28 }}>Loading your portfolio</p>}
      {portfolio.isError && !data && (
        <div style={{ marginTop: 28 }}>
          <p className="notice error" role="alert">Your portfolio could not be loaded. {message(portfolio.error)}</p>
          <button type="button" className="btn line" style={{ marginTop: 12 }} onClick={() => portfolio.refetch()}>Try again</button>
        </div>
      )}

      {data && (
        <>
          <section className="section" aria-label="Test money">
            <h2>Test money</h2>
            <ul className="exec-accounts">
              {accounts.map((a) => <AccountLine key={a.mode} account={a} />)}
              {!hasTestnet && (
                <li data-mode="Testnet">
                  <p><Mark kind="testnet">{modeName.Testnet}</Mark> <span className="tiny quiet">{modeNote.Testnet}</span></p>
                  <p className="quiet">No testnet fills yet.</p>
                </li>
              )}
            </ul>
          </section>

          <section className="section" aria-label="Running strategies">
            <h2>Running strategies</h2>
            {home.isPending && <p className="busy" role="status">Loading your strategies</p>}
            {home.isError && <p className="notice error" role="alert">Your strategies could not be loaded. {message(home.error)}</p>}
            {home.data && running.length === 0 && (
              <p className="empty">Nothing is running yet. <Link to="/home">Write an idea</Link> and it becomes a rule you can replay and start.</p>
            )}
            {running.length > 0 && <ul className="rows">{running.map((s) => <RunningRow key={s.strategy_id} strategy={s} position={data.positions.find((p) => p.strategy_id === s.strategy_id)} now={now} />)}</ul>}
          </section>

          <section className="section" aria-label="Open positions">
            <h2>Open positions</h2>
            {data.positions.length === 0
              ? <p className="empty">No open positions. One appears here when an order fills, and leaves when it is closed.</p>
              : <ul className="rows">{data.positions.map((p) => <PositionRow key={p.strategy_id} position={p} />)}</ul>}
          </section>

          <section className="section" aria-label="Open orders">
            <h2>Open orders</h2>
            {openOrders.length === 0
              ? <p className="empty">No open orders. An order is filled or refused within seconds, so this is usually empty.</p>
              : <ul className="rows">{openOrders.map((o) => <OrderRow key={o.cloid} order={o} />)}</ul>}
          </section>

          <section className="section" aria-label="Fills">
            <h2>Fills</h2>
            {data.fills.length === 0 && (
              <p className="empty">No fills yet. Each fill lands here as a receipt with its order id, price, fee and time. <Link to="/home">Write an idea</Link> to get started.</p>
            )}
            {simulated.length > 0 && <FillGroup mode="Simulation" fills={simulated} />}
            {testnet.length > 0 && <FillGroup mode="Testnet" fills={testnet} />}
          </section>
        </>
      )}
    </main>
  )
}
