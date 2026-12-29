import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ARRIVED_LIVE } from '@/api/events'
import { keys } from '@/api/queries'
import type { Activity, Home, StrategyBundle } from '@/api/types'
import { Glyph } from '@/components/Mark'
import { planText } from '@/lib/plan'
import { usd, utcClock } from '@/lib/format'
import { useSession } from '@/state/session'

const FILLS = new Set(['FILLED', 'PARTIALLY_FILLED'])
const TOLD = new Set([...FILLS, 'CLOSED', 'REJECTED', 'EXPIRED'])

/** A close that follows its own fill within this time is the same piece of news as the fill. */
const SAME_NEWS_MS = 8000

/** Pages that already show the event where it belongs, stamped in place. */
const SHOWN_IN_PLACE = ['/portfolio', '/activity']

interface Told {
  event: Activity
  id: string
  /** The fill ended the position: a CLOSED arrived with it. */
  closing: boolean
  at: number
}

type Money = 'testnet' | 'simulated' | 'unknown'

/** What happened, in words. `money` is where the order ran; unknown says neither. */
export function tell(event: Activity, money: Money, closing: boolean, symbolOfPlan?: string): string {
  const where = money === 'testnet' ? ' on the testnet' : money === 'simulated' ? ' with test money' : ''
  if (FILLS.has(event.type)) {
    const { side, quantity, price, symbol } = event
    const partly = event.type === 'PARTIALLY_FILLED' ? 'partly ' : ''
    const end = closing ? ', closing its position' : ''
    if (side && quantity && price) {
      return `${partly}${side === 'buy' ? 'bought' : 'sold'} ${quantity} ${symbol ?? symbolOfPlan ?? ''} at ${usd(price)}${where}${end}`.replace(/\s+/g, ' ')
    }
    return `${partly}filled${where}${end}`
  }
  if (event.type === 'CLOSED') {
    // A watch-only rule holds nothing: its condition was met and the reader was told, nothing was traded.
    if (event.action === 'alert') return 'met its condition. It only watches, so nothing was traded'
    return 'closed its position'
  }
  if (event.type === 'REJECTED') return 'was refused, and nothing was traded'
  return 'expired without trading'
}

/**
 * One line, floating under the top bar, when something real happens to a strategy the reader is
 * not looking at: an order filled, a position closed, a watched condition was met, a rule expired.
 * It names the rule in its own sentence, says where the order ran when that is known, and links
 * to the receipt. It never moves the page and stays away from pages that show the event in place.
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
    const news = fresh.filter((e) => TOLD.has(e.type) && e.strategy_id && e[ARRIVED_LIVE] === true)
    if (!news.length) return
    setTold((before) => {
      let next = before
      for (const event of news) {
        const id = event.strategy_id!
        const sameNews = next && next.id === id && FILLS.has(next.event.type) && performance.now() - next.at < SAME_NEWS_MS
        // The close that comes with a fill is told as part of the fill, which says more.
        if (event.type === 'CLOSED' && event.action !== 'alert' && sameNews) next = { ...next!, closing: true }
        else next = { event, id, closing: false, at: performance.now() }
      }
      return next
    })
  }, [events])

  const hidden = !told || pathname.startsWith(`/strategy/${told.id}`) || SHOWN_IN_PLACE.some((p) => pathname === p)

  // Once the reader is on a page that shows it in place, it has been told.
  useEffect(() => {
    if (told && hidden) setTold(null)
  }, [told, hidden])

  if (!told || hidden) return null

  const plan =
    client.getQueryData<StrategyBundle>(keys.strategy(told.id))?.strategy.plan ??
    client.getQueryData<Home>(keys.home)?.strategies.find((s) => s.strategy_id === told.id)?.plan
  const mode = typeof told.event.mode === 'string' ? told.event.mode : plan?.mode
  const money: Money = mode === 'Testnet' ? 'testnet' : mode === 'Simulation' ? 'simulated' : 'unknown'
  const filled = FILLS.has(told.event.type)
  const what = tell(told.event, money, told.closing, plan?.symbol)
  const glyph = filled ? (money === 'testnet' ? 'testnet' : 'simulated') : told.event.type === 'REJECTED' ? 'problem' : told.event.action === 'alert' ? 'watch' : 'stopped'

  return (
    <aside className="live-notice m-rise" role="status" aria-label="Just now">
      <span className={filled ? 'm-stamp' : undefined}>
        <Glyph kind={glyph} size={18} />
      </span>
      <p>
        <span className="num quiet">{utcClock(told.event.time)}</span>{' '}
        {plan ? <>Your rule <q>{planText(plan).replace(/\.$/, '')}</q> {what}.</> : <>One of your strategies {what}.</>}{' '}
        <Link to={`/strategy/${told.id}`} onClick={() => setTold(null)}>{filled ? 'See the receipt' : 'See what happened'}</Link>
      </p>
      <button type="button" className="live-notice-close" aria-label="Dismiss" onClick={() => setTold(null)}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </aside>
  )
}
