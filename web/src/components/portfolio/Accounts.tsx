import { Link } from 'react-router-dom'
import type { Order, Position } from '@contract'
import { Mark } from '@/components/Mark'
import { Counted, Quantity } from '@/components/Running'
import { money, stamp } from '@/lib/execution'
import { usd, utcClock, utcStamp } from '@/lib/format'
import { planText } from '@/lib/plan'
import { directionName, ledgerNote, orderLine, orderState, runningCount, type Ledger, type LedgerView } from '@/lib/portfolio'
import { modeMark, modeName } from '@/lib/status'
import { Sign, type Known } from './Sign'

/** An open position: what is held, which strategy opened it, and the server's own figures for it. */
function HeldRow({ position, known, arrived }: { position: Position; known: Known | undefined; arrived: boolean }) {
  const result = position.unrealized !== undefined ? Number(position.unrealized) : null
  return (
    <li className="pf-held">
      <Link className="pf-held-name" to={`/strategy/${position.strategy_id}`}>
        <Sign known={known} />
        <span className="pf-held-title serif num">
          {directionName(position)} <Quantity value={position.quantity} from={arrived ? 0 : undefined} /> {position.symbol}
        </span>
        {known && (
          <span className="pf-held-rule">
            <span className="sr">opened by the strategy: </span>{planText(known.strategy.plan)}
          </span>
        )}
      </Link>
      <dl className="pf-figures num">
        <div><dt>Entry price</dt><dd>{usd(position.price)}</dd></div>
        <div>
          <dt>Mark price</dt>
          <dd>
            {position.mark !== undefined ? usd(position.mark) : 'Not checked yet'}
            {position.mark !== undefined && position.market_time !== undefined && <small> at {utcClock(position.market_time)}</small>}
          </dd>
        </div>
        <div><dt>Unrealised result</dt><dd className={result !== null && result < 0 ? 'neg' : undefined}>{result !== null ? money(result) : 'Not checked yet'}</dd></div>
        <div><dt>Opened</dt><dd>{utcStamp(position.opened_at)}</dd></div>
      </dl>
    </li>
  )
}

/** An order that is still out. One being checked with the venue says so, and is never worded as filled or failed. */
function OrderRow({ order }: { order: Order }) {
  return (
    <li className="pf-held">
      <Link className="pf-held-name" to={`/strategy/${order.strategy_id}`}>
        <span className="pf-held-title serif num">{orderLine(order)}</span>
      </Link>
      <dl className="pf-figures num">
        <div><dt>State</dt><dd>{orderState(order)}</dd></div>
        <div><dt>Sent</dt><dd>{stamp(order.time)}</dd></div>
        <div><dt>Client order id</dt><dd className="exec-id">{order.cloid}</dd></div>
      </dl>
    </li>
  )
}

/**
 * One kind of test money as one row of the ledger: the account in the margin, and beside it what
 * that account holds and the orders it still has out. The simulation is ruled in pencil dashes and
 * the testnet in solid ink, the same way their receipts are.
 */
export function AccountRow({ mode, view, known, counting, opened, bare = false }: {
  mode: Ledger
  view: LedgerView
  /** The strategies the page knows, by id, for the signature and the name beside a holding. */
  known: ReadonlyMap<string, Known>
  /** True while a fill that has just arrived on this account is being stamped: the cash counts after it. */
  counting: boolean
  opened: ReadonlySet<string>
  /** For a reader who has not started anything: the account and its money, without empty lists beside it. */
  bare?: boolean
}) {
  const { account, positions, orders, running } = view
  const sim = mode === 'Simulation'
  const name = modeName[mode]
  return (
    <li data-mode={mode} className="pf-account">
      <div className="pf-account-side">
        <header>
          <h2><Mark kind={modeMark(mode)}>{name}</Mark></h2>
          <span className="tiny quiet">{ledgerNote[mode]}</span>
        </header>
        {account && (
          <>
            <p className="pf-cash num">
              <b className="serif"><Counted value={Number(account.cash)} wait={counting ? 1500 : 0} format={(n) => (sim ? usd(n) : money(n))} /></b>
              {sim ? ' in cash' : ' net from your testnet fills'}
            </p>
            <dl className="pf-pairs num">
              <dt>Realised result</dt><dd className={Number(account.realized) < 0 ? 'neg' : undefined}>{money(account.realized)}</dd>
              <dt>Fees paid</dt><dd>{money(account.fees)}</dd>
              <dt>Running</dt><dd>{runningCount(running)}</dd>
            </dl>
            {!sim && <p className="tiny quiet">This adds up what your own testnet fills paid and received. It is not the wallet&rsquo;s buying power: the testnet wallet is shared.</p>}
          </>
        )}
      </div>

      <div className="pf-lines">
        {!account && <p className="pf-none small quiet">{sim ? 'No simulation account yet.' : 'No testnet fills yet.'}</p>}
        {!bare && (account || positions.length > 0) && (
          <section aria-label={`Open positions, ${name}`}>
            <h3>Holding</h3>
            {positions.length === 0
              ? <p className="small quiet">Nothing. A position appears here when an order fills, and leaves when it is closed.</p>
              : <ul className="pf-holds">{positions.map((p) => <HeldRow key={p.strategy_id} position={p} known={known.get(p.strategy_id)} arrived={opened.has(p.strategy_id)} />)}</ul>}
          </section>
        )}
        {orders.length > 0 && (
          <section aria-label={`Open orders, ${name}`}>
            <h3>Orders still out</h3>
            <ul className="pf-holds">{orders.map((o) => <OrderRow key={o.cloid} order={o} />)}</ul>
          </section>
        )}
      </div>
    </li>
  )
}
