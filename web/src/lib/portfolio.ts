// What the portfolio page decides before it draws: which strategies count as running, which
// orders are still out, which receipts stand on the first screen. Nothing here produces a
// money figure: every amount on the page is the server's own, formatted and nothing else.

import type { Account, Fill, Mode, Order, Plan, Portfolio, Position } from '@contract'
import { agreement, checkingText, isChecking, mergeFills, signatureSpec } from '@/lib/execution'
import { dollars, utcClock, utcDay } from '@/lib/format'
import { exitText } from '@/lib/plan'
import type { SignatureSpec } from '@/lib/signature'
import { statusView } from '@/lib/status'

/** Started and not finished: these are the ones the server is still acting on, or that are paused. */
export const RUNNING: ReadonlySet<string> = new Set(['ACTIVE', 'PAUSED', 'TRIGGERED', 'ORDER_SUBMITTED', 'RECONCILING', 'PARTIALLY_FILLED', 'FILLED', 'MONITORING', 'CLOSING'])
/** An order the exchange has not answered yet. Everything else is filled or refused. */
export const OPEN_ORDER: ReadonlySet<string> = new Set(['ORDER_SUBMITTED', 'RECONCILING'])

/** The two kinds of test money. Each has its own account, its own mark and its own row. */
export type Ledger = 'Simulation' | 'Testnet'
export const LEDGERS: readonly Ledger[] = ['Simulation', 'Testnet']

export const ledgerNote: Record<Ledger, string> = {
  Simulation: 'Test money, no exchange',
  Testnet: 'Test funds on an exchange test network',
}

/** How many receipts stand beside the ledger, on the first screen. The rest are listed below it. */
export const LATEST = 2

type Checked = Pick<Order, 'status' | 'reconciliation_started_at' | 'reconciliation_resolved_at'>

/** True for an order that is still out: sent and unanswered, or being checked with the venue. */
export const isOut = (order: Checked): boolean => OPEN_ORDER.has(order.status) || isChecking(order)

export interface LedgerView {
  account: Account | undefined
  positions: Position[]
  orders: Order[]
  /** How many running strategies run on this kind of money. */
  running: number
}

/** One ledger's own lines, picked out of the portfolio as the server sent it. */
export function ledgerOf(book: Portfolio | undefined, mode: Ledger, running: readonly { plan: { mode: Mode } }[]): LedgerView {
  return {
    account: book?.accounts.find((a) => a.mode === mode),
    positions: book?.positions.filter((p) => p.open && p.mode === mode) ?? [],
    orders: book?.orders.filter((o) => o.mode === mode && isOut(o)) ?? [],
    running: running.filter((s) => s.plan.mode === mode).length,
  }
}

/** The receipts, newest first: the few that stand beside the ledger, and the earlier ones. */
export function roll(fills: readonly Fill[] | undefined, latest = LATEST): { latest: Fill[]; earlier: Fill[] } {
  const all = mergeFills(fills)
  return { latest: all.slice(0, latest), earlier: all.slice(latest) }
}

/** A reader who has not started anything yet: nothing held, nothing filled, nothing out, nothing running. */
export function isNewReader(book: Pick<Portfolio, 'positions' | 'fills' | 'orders'>, running: number): boolean {
  return running === 0 && book.fills.length === 0 && !book.positions.some((p) => p.open) && !book.orders.some(isOut)
}

/** "Nothing", "1 strategy", "3 strategies". */
export const runningCount = (n: number): string => (n === 0 ? 'Nothing' : n === 1 ? '1 strategy' : `${n} strategies`)

/** "Long" for a position that was bought, "Short" for one that was sold first. */
export const directionName = (position: Pick<Position, 'side'>): string => (position.side === 'buy' ? 'Long' : 'Short')

/** What an order asks for, in the words the page has always used: "Buy $20 of ETH", "Closing order: Sell 0.0130 ETH". */
export function orderLine(order: Pick<Order, 'side' | 'symbol' | 'amount' | 'quantity' | 'reduce_only'>): string {
  const verb = order.side === 'buy' ? 'Buy' : 'Sell'
  const what = order.reduce_only && order.quantity ? `${order.quantity} ${order.symbol}` : `${dollars(order.amount)} of ${order.symbol}`
  return `${order.reduce_only ? 'Closing order: ' : ''}${verb} ${what}`
}

/**
 * Where an order stands. One whose outcome the server does not know is being checked with the
 * venue: it is never worded as filled or failed until the venue has answered.
 */
export function orderState(order: Order): string {
  return isChecking(order) ? `Checking with the venue. ${checkingText(order)}` : statusView(order.status, order.mode).label
}

/**
 * "Holding 0.0130 ETH. Sell after 5 minutes, by 19:29 UTC at the latest." The day is named once
 * the exit is no longer due today, so a clock time is never read as today's by mistake.
 */
export function heldLine(position: Pick<Position, 'quantity' | 'symbol' | 'opened_at'>, plan: Plan, now: number): string {
  const due = position.opened_at + plan.exit_minutes * 60
  const day = utcDay(due) !== utcDay(now) ? ` on ${utcDay(due)}` : ''
  return `Holding ${position.quantity} ${position.symbol}. ${exitText(plan)}, by ${utcClock(due)}${day} at the latest.`
}

type Signed = Parameters<typeof agreement>[0] & { strategy_id: string; plan: Plan }

/**
 * What a strategy's signature is drawn from here: the plan the reader agreed to and the replay
 * the strategy carries, the same two things its own page signs with, so the emblem is the same
 * in both places. A strategy that was never confirmed signs with its current plan.
 */
export function signFor(strategy: Signed, replay: Parameters<typeof signatureSpec>[1]): SignatureSpec {
  const agreed = agreement(strategy)
  return signatureSpec({ strategy_id: strategy.strategy_id, plan: agreed?.plan ?? strategy.plan }, replay)
}
