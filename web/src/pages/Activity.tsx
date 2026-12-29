import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { Fill, Mode, Order } from '@contract'
import { ApiError } from '@/api/client'
import { useActivity, useHome } from '@/api/queries'
import type { Activity, Money, Strategy } from '@/api/types'
import { contextOf, EventGlyph, isSettled, Receipt, useArrivals, useEvents, useLanding, useLedger } from '@/components/Running'
import { Stamp } from '@/components/execution/Stamp'
import { fillKey, isClosingFill, money, narrate, stampsOf, type Line } from '@/lib/execution'
import { usd, utcClockSeconds, utcDay, utcStamp } from '@/lib/format'
import { opNames, planText, type Op } from '@/lib/plan'
import { modeName } from '@/lib/status'
import '@/styles/execution.css'
import '@/styles/portfolio.css'

/** The server's reason, which is either the rule that fired or why a position was closed. */
function reasonText(reason: string): string {
  if (reason in opNames) return `Your rule: ${opNames[reason as Op].toLowerCase()}`
  const known: Record<string, string> = {
    'Requested close': 'You asked to close the position',
    'Holding limit': 'The holding time ended',
    'Stop loss': 'The price hit your stop',
    'Take profit': 'The price hit your target',
    'Scheduled entry': 'The next scheduled entry was due',
    'Alert triggered': 'Your condition was met (watch only)',
    'Shared wallet capacity': 'The shared testnet wallet was in use or at its limit for today',
    'Simulation budget': 'Not enough test money left for this size',
    'Installment deferred by simulation budget': 'Not enough test money for the next scheduled entry, so it was put off',
    'Venue rejected the order': 'The exchange refused the order',
    REJECTED: 'The exchange refused the order',
    PRECHECK_FAILED: 'The order did not pass the checks made before sending, so it was not sent',
    'Residual quantity after partial close': 'Part of the position was still open after a closing fill',
    'Immediate order window elapsed': 'The 60 seconds for an immediate testnet order ran out',
  }
  return known[reason] ?? reason
}

const FILL = new Set(['FILLED', 'PARTIALLY_FILLED'])
const NO_ORDERS: Order[] = []
const isMode = (value: unknown): value is Mode => value === 'Simulation' || value === 'Testnet' || value === 'Watch'

function Entry({ line, strategy, fills, orders, named, arrived }: { line: Line<Activity>; strategy: Strategy | undefined; fills: Fill[]; orders: Order[]; named: boolean; arrived: boolean }) {
  const e = line.event
  const reason = typeof e.reason === 'string' ? e.reason : ''
  const cloid = typeof e.cloid === 'string' ? e.cloid : ''
  const isFill = FILL.has(e.type)
  // The event says what was done; the receipt is joined on only to show the exchange's own order id.
  const receipts = isFill && cloid ? fills.filter((f) => f.cloid === cloid) : []
  const mode = isMode(e.mode) ? e.mode : strategy?.plan.mode
  const symbol = e.symbol ?? strategy?.plan.symbol ?? ''
  // A fill that arrives while the page is open is brought into view, then its mark lands on its own line.
  const { ref, landed: stamped } = useLanding<HTMLLIElement>(arrived && isFill)
  const fillMode = mode === 'Testnet' ? 'Testnet' : 'Simulation'
  // The ring is as complete as the order. For a part fill that comes from the order's own quantity; when that
  // is not known the ring is drawn half open, which claims no figure: the line beside it has the figures.
  const known = e.type === 'PARTIALLY_FILLED' ? stampsOf(receipts, orders)[0]?.share : undefined
  const share = e.type !== 'PARTIALLY_FILLED' ? 1 : known !== undefined && known < 1 ? known : 0.5
  return (
    <li ref={ref} data-type={e.type} data-cursor={e.cursor} data-arrived={stamped || undefined} className={stamped ? 'm-wash' : undefined}>
      <time className="num" dateTime={new Date(e.time * 1000).toISOString()}>{utcClockSeconds(e.time)}</time>
      <details>
        <summary>
          <span className="exec-glyph">
            {isFill
              ? <Stamp mode={fillMode} share={share} landing={stamped} size={18} />
              : <EventGlyph kind={line.told.kind} />}
          </span>
          <span className="exec-told">{line.told.text}</span>
          {named && strategy && <small>{planText(strategy.plan)}</small>}
        </summary>
        <div className="exec-more">
          <dl className="sheet">
            {e.strategy_id && (
              <>
                <dt>Strategy</dt>
                <dd>{strategy ? planText(strategy.plan) : 'A strategy that is no longer listed'}</dd>
              </>
            )}
            {e.version !== undefined && <><dt>Version</dt><dd>{e.version}</dd></>}
            {mode && <><dt>Runs on</dt><dd>{modeName[mode]}</dd></>}
            {isFill && e.side && e.quantity && e.price ? (
              <>
                <dt>{isClosingFill(e) ? 'Closing fill' : 'Fill'}</dt>
                <dd>{e.side === 'buy' ? 'Bought' : 'Sold'} {e.quantity} {symbol} at {usd(e.price)}{(e.fill_count ?? 1) > 1 ? `, the average of ${e.fill_count} fills` : ''}</dd>
                {e.fee !== undefined && <><dt>Fee</dt><dd>{money(e.fee)}</dd></>}
              </>
            ) : e.price !== undefined && <><dt>Price checked</dt><dd>{usd(e.price)}</dd></>}
            {e.amount !== undefined && <><dt>Amount</dt><dd>{usd(e.amount as Money)}</dd></>}
            {reason && <><dt>Reason</dt><dd>{reasonText(reason)}</dd></>}
            {receipts.length === 0 && cloid && <><dt>Client order id</dt><dd className="exec-id">{cloid}</dd></>}
            {typeof e.post_id === 'string' && <><dt>Shared strategy</dt><dd><Link to={`/post/${e.post_id}`}>Open the post</Link></dd></>}
            <dt>Recorded</dt><dd>{utcStamp(e.time)}, entry {e.cursor}, as {e.type}</dd>
          </dl>
          {receipts.map((f) => <Receipt key={fillKey(f)} fill={f} />)}
          {e.strategy_id && <p className="small"><Link to={`/strategy/${e.strategy_id}`}>Open the strategy</Link></p>}
        </div>
      </details>
    </li>
  )
}

export function ActivityPage() {
  const [params, setParams] = useSearchParams()
  const chosen = params.get('strategy') ?? ''
  const history = useEvents()
  const first = useActivity()
  const home = useHome()
  const portfolio = useLedger()

  const byId = useMemo(() => new Map((home.data?.strategies ?? []).map((s) => [s.strategy_id, s])), [home.data])
  const fills = portfolio.data?.fills ?? []
  // An entry the live stream adds while the page is open is stamped once, where it lands.
  const arrived = useArrivals(history.events.map((e) => e.cursor), isSettled(first) && !history.isPending)

  // Told oldest first, because the oldest records only mean something after what came before them, then shown newest first.
  const lines = useMemo(() => narrate(history.events, (id) => contextOf(id ? byId.get(id) : undefined)), [history.events, byId])

  const options = useMemo(() => {
    const seen = new Map<string, number>()
    for (const e of history.events) if (e.strategy_id) seen.set(e.strategy_id, e.time)
    return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => {
      const s = byId.get(id)
      const name = s ? planText(s.plan) : `Strategy ${id.slice(0, 6)}`
      return { id, label: s?.created_at ? `${name} (drafted ${utcStamp(s.created_at)})` : name }
    })
  }, [history.events, byId])

  const days = useMemo(() => {
    const shown = (chosen ? lines.filter((l) => l.event.strategy_id === chosen) : lines).slice().reverse()
    const out: { day: string; lines: Line<Activity>[] }[] = []
    for (const line of shown) {
      const day = utcDay(line.event.time)
      const last = out[out.length - 1]
      if (last && last.day === day) last.lines.push(line)
      else out.push({ day, lines: [line] })
    }
    return out
  }, [lines, chosen])

  const choose = (id: string) => {
    const next = new URLSearchParams(params)
    if (id) next.set('strategy', id)
    else next.delete('strategy')
    setParams(next, { replace: true })
  }

  const count = days.reduce((n, d) => n + d.lines.length, 0)

  return (
    <main className="page pf pf-activity">
      {/* The same head as the portfolio: the two pages are the two halves of one record. */}
      <header className="pf-head">
        <div>
          <h1 className="pf-title serif">Activity</h1>
          <p className="pf-glance serif">The ledger of everything that happened, newest first.</p>
        </div>
        <p className="pf-terms tiny quiet">Open a line to see what was recorded. Times are UTC.</p>
      </header>

      {options.length > 0 && (
        <div className="exec-filter">
          <label htmlFor="activity-strategy">Show</label>
          <select id="activity-strategy" value={options.some((o) => o.id === chosen) ? chosen : ''} onChange={(e) => choose(e.target.value)}>
            <option value="">Everything</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          <span className="small quiet num" aria-live="polite">{count === 1 ? '1 entry' : `${count} entries`}</span>
        </div>
      )}

      {history.isPending && <p className="busy" role="status" style={{ marginTop: 28 }}>Loading what happened</p>}
      {history.error && count === 0 && (
        <div style={{ marginTop: 28 }}>
          <p className="notice error" role="alert">
            Your activity could not be loaded. {history.error instanceof ApiError ? history.error.message : 'Something went wrong.'}
          </p>
          <button type="button" className="btn line" style={{ marginTop: 12 }} onClick={history.refetch}>Try again</button>
        </div>
      )}
      {!history.isPending && !history.error && count === 0 && (
        <p className="empty" style={{ marginTop: 28 }}>
          {chosen ? 'Nothing has been recorded for this strategy. ' : 'Nothing has happened yet. '}
          <Link to="/home">Write an idea</Link> and every step it takes is recorded here.
        </p>
      )}

      <div>
        {days.map((d) => (
          <section key={d.day} className="exec-day" aria-label={d.day}>
            <h2>{d.day}</h2>
            <ol className="timeline exec-feed">
              {d.lines.map((l) => (
                <Entry
                  key={l.event.cursor}
                  line={l}
                  strategy={l.event.strategy_id ? byId.get(l.event.strategy_id) : undefined}
                  fills={fills}
                  orders={portfolio.data?.orders ?? NO_ORDERS}
                  named={!chosen}
                  arrived={arrived.has(l.event.cursor)}
                />
              ))}
            </ol>
          </section>
        ))}
      </div>
    </main>
  )
}
