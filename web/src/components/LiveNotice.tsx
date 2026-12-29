import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { keys } from '@/api/queries'
import type { Activity, Home, StrategyBundle } from '@/api/types'
import { Glyph } from '@/components/Mark'
import { planText } from '@/lib/plan'
import { usd, utcClock } from '@/lib/format'
import { useSession } from '@/state/session'

/** Events that change the reader's test money or end a rule, worth a line wherever they are in the app. */
const TOLD: Record<string, (testnet: boolean) => string> = {
  FILLED: (testnet) => (testnet ? 'filled on the testnet' : 'filled with test money'),
  PARTIALLY_FILLED: (testnet) => (testnet ? 'partly filled on the testnet' : 'partly filled with test money'),
  CLOSED: () => 'closed its position',
  REJECTED: () => 'was refused, and nothing was bought',
  EXPIRED: () => 'expired without trading',
}

/** An event older than this arrived as catch-up after a reconnect, not as news. */
const FRESH_SECONDS = 30

interface Told { event: Activity; id: string }

/**
 * One quiet line under the top bar when something real happens to a strategy the reader is not
 * looking at: an order filled, a position closed, a rule expired. It names the rule in its own
 * sentence, says whether the money was simulated or on the testnet, and links to the receipt.
 */
export function LiveNotice() {
  const events = useSession((s) => s.events)
  const client = useQueryClient()
  const { pathname } = useLocation()
  const [told, setTold] = useState<Told | null>(null)
  const seen = useRef(0)

  useEffect(() => {
    const fresh = events.filter((e) => e.cursor > seen.current)
    if (!fresh.length) return
    seen.current = fresh[fresh.length - 1]!.cursor
    const now = Date.now() / 1000
    const news = fresh.filter((e) => e.type in TOLD && e.strategy_id && now - e.time < FRESH_SECONDS).pop()
    if (news?.strategy_id) setTold({ event: news, id: news.strategy_id })
  }, [events])

  // On the strategy's own page the running panel already shows it.
  useEffect(() => {
    if (told && pathname.startsWith(`/strategy/${told.id}`)) setTold(null)
  }, [pathname, told])

  if (!told || pathname.startsWith(`/strategy/${told.id}`)) return null

  const plan =
    client.getQueryData<StrategyBundle>(keys.strategy(told.id))?.strategy.plan ??
    client.getQueryData<Home>(keys.home)?.strategies.find((s) => s.strategy_id === told.id)?.plan
  const testnet = plan?.mode === 'Testnet'
  const filled = told.event.type === 'FILLED' || told.event.type === 'PARTIALLY_FILLED'
  // Newer fill events say what was done; older ones only that something filled.
  const { side, quantity, price, symbol } = told.event
  const exact = filled && side && quantity && price
    ? `${told.event.type === 'PARTIALLY_FILLED' ? 'partly ' : ''}${side === 'buy' ? 'bought' : 'sold'} ${quantity} ${symbol ?? plan?.symbol ?? ''} at ${usd(price)} ${testnet ? 'on the testnet' : 'with test money'}`.replace(/\s+/g, ' ')
    : null
  const what = exact ?? TOLD[told.event.type]!(testnet)

  return (
    <aside className="live-notice m-rise" role="status" aria-label="Just now">
      <span className={filled ? 'm-stamp' : undefined}>
        <Glyph kind={filled ? (testnet ? 'testnet' : 'simulated') : told.event.type === 'REJECTED' ? 'problem' : 'stopped'} size={18} />
      </span>
      <p>
        <span className="num quiet">{utcClock(told.event.time)}</span>{' '}
        {plan ? <>Your rule <q>{planText(plan).replace(/\.$/, "")}</q> {what}.</> : <>One of your strategies {what}.</>}{' '}
        <Link to={`/strategy/${told.id}`} onClick={() => setTold(null)}>{filled ? 'See the receipt' : 'See what happened'}</Link>
      </p>
      <button type="button" className="live-notice-close" aria-label="Dismiss" onClick={() => setTold(null)}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </aside>
  )
}
