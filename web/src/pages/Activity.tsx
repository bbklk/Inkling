import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { useHome, usePortfolio } from '@/api/queries'
import type { Activity, Fill, Money, Strategy } from '@/api/types'
import { contextOf, EventGlyph, useEvents } from '@/components/Running'
import { isExitReason, money, narrate, type Line } from '@/lib/execution'
import { usd, utcClockSeconds, utcDay, utcStamp } from '@/lib/format'
import { opNames, planText, type Op } from '@/lib/plan'
import { modeName } from '@/lib/status'
import '@/styles/execution.css'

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
    'Venue rejected the order': 'The exchange refused the order',
    REJECTED: 'The exchange refused the order',
    PRECHECK_FAILED: 'The order did not pass the checks made before sending, so it was not sent',
    'Residual quantity after partial close': 'Part of the position was still open after a closing fill',
    'Immediate order window elapsed': 'The 60 seconds for an immediate testnet order ran out',
  }
  return known[reason] ?? reason
}

function Entry({ line, strategy, fills, named }: { line: Line<Activity>; strategy: Strategy | undefined; fills: Fill[]; named: boolean }) {
  const e = line.event
  const reason = typeof e.reason === 'string' ? e.reason : ''
  const cloid = typeof e.cloid === 'string' ? e.cloid : ''
  const filled = cloid ? fills.filter((f) => f.cloid === cloid) : []
  const mode = (e.mode as Strategy['plan']['mode'] | undefined) ?? strategy?.plan.mode
  return (
    <li data-type={e.type} data-cursor={e.cursor}>
      <time className="num" dateTime={new Date(e.time * 1000).toISOString()}>{utcClockSeconds(e.time)}</time>
      <details>
        <summary>
          <EventGlyph kind={line.told.kind} />
          <span>{line.told.text}{named && strategy && <small>{planText(strategy.plan)}</small>}</span>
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
            {e.price !== undefined && <><dt>Price checked</dt><dd>{usd(e.price as Money)}</dd></>}
            {e.amount !== undefined && <><dt>Amount</dt><dd>{usd(e.amount as Money)}</dd></>}
            {reason && <><dt>Reason</dt><dd>{reasonText(reason)}</dd></>}
            {filled.map((f) => (
              <FillFacts key={`${f.oid}:${f.trade_id}`} fill={f} closing={isExitReason(reason)} />
            ))}
            {cloid && <><dt>Client order id</dt><dd className="exec-id">{cloid}</dd></>}
            {typeof e.post_id === 'string' && <><dt>Shared strategy</dt><dd><Link to={`/post/${e.post_id}`}>Open the post</Link></dd></>}
            <dt>Recorded</dt><dd>{utcStamp(e.time)}, entry {e.cursor}, as {e.type}</dd>
          </dl>
          {e.strategy_id && <p className="small"><Link to={`/strategy/${e.strategy_id}`}>Open the strategy</Link></p>}
        </div>
      </details>
    </li>
  )
}

function FillFacts({ fill, closing }: { fill: Fill; closing: boolean }) {
  return (
    <>
      <dt>{closing ? 'Closing fill' : 'Fill'}</dt>
      <dd>{fill.side === 'buy' ? 'Bought' : 'Sold'} {fill.quantity} {fill.symbol} at {usd(fill.price)}, fee {money(fill.fee)}</dd>
      <dt>{fill.mode === 'Testnet' ? 'Exchange order id' : 'Order id (simulated)'}</dt>
      <dd className="exec-id">{fill.oid}</dd>
    </>
  )
}

export function ActivityPage() {
  const [params, setParams] = useSearchParams()
  const chosen = params.get('strategy') ?? ''
  const history = useEvents()
  const home = useHome()
  const portfolio = usePortfolio()

  const byId = useMemo(() => new Map((home.data?.strategies ?? []).map((s) => [s.strategy_id, s])), [home.data])
  const fills = portfolio.data?.fills ?? []

  // Sentences are worked out oldest first (a resume is only a resume after a pause), then shown newest first.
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
    <main className="page">
      <h1 className="exec-title">Activity</h1>
      <p className="exec-sub">Everything that happened, newest first. Open an entry to see what was recorded. Times are UTC.</p>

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
                <Entry key={l.event.cursor} line={l} strategy={l.event.strategy_id ? byId.get(l.event.strategy_id) : undefined} fills={fills} named={!chosen} />
              ))}
            </ol>
          </section>
        ))}
      </div>
    </main>
  )
}
