import { describe, expect, it } from 'vitest'
import type { Fill, Order, Plan, Portfolio, Position, Strategy } from '@contract'
import { signatureSpec } from './execution'
import { directionName, heldLine, isNewReader, isOut, LATEST, ledgerOf, orderLine, orderState, roll, RUNNING, runningCount, signFor } from './portfolio'

const plan = (over: Partial<Plan> = {}): Plan => ({
  symbol: 'ETH', side: 'buy', amount: '20', mode: 'Simulation', entry: { op: 'now' }, basis: 'utc_open',
  reference: null, reference_time: null, expires_at: null, exit_minutes: 5, stop_pct: null, take_pct: null, installments: 1, interval_days: 7,
  ...over,
})

const fill = (over: Partial<Fill> = {}): Fill => ({
  oid: 'sim-1', trade_id: 't1', cloid: '0xabc', time: 1798572257, price: '1529.614425', quantity: '0.0130', fee: '0.008948244386250',
  strategy_id: 's1', version: 1, symbol: 'ETH', mode: 'Simulation', side: 'buy', ...over,
})

const position = (over: Partial<Position> = {}): Position => ({
  open: true, strategy_id: 's1', version: 1, mode: 'Simulation', side: 'buy', symbol: 'ETH', quantity: '0.0130', price: '1529.614425', opened_at: 1798572257, ...over,
})

const order = (over: Partial<Order> = {}): Order => ({
  strategy_id: 's1', version: 1, mode: 'Simulation', side: 'buy', symbol: 'ETH', cloid: '0xabc', amount: '20', quantity: null, expiry: null,
  reduce_only: false, status: 'FILLED', time: 1798572257, reason: 'now', ...over,
})

const book = (over: Partial<Portfolio> = {}): Portfolio => ({
  accounts: [{ mode: 'Simulation', cash: '9980.106064230613750', realized: '0', fees: '0.008948244386250' }],
  positions: [], fills: [], orders: [], ...over,
})

describe('which orders are still out', () => {
  it('counts an unanswered order and one being checked with the venue, and nothing that is settled', () => {
    expect(isOut(order({ status: 'ORDER_SUBMITTED' }))).toBe(true)
    expect(isOut(order({ status: 'RECONCILING' }))).toBe(true)
    expect(isOut(order({ status: 'FILLED' }))).toBe(false)
    expect(isOut(order({ status: 'REJECTED' }))).toBe(false)
    // Whatever its status reads, an order whose check has started and not ended is still out.
    expect(isOut(order({ status: 'FILLED', reconciliation_started_at: 10 }))).toBe(true)
    expect(isOut(order({ status: 'FILLED', reconciliation_started_at: 10, reconciliation_resolved_at: 20 }))).toBe(false)
  })

  it('never words an order that is being checked as filled or failed', () => {
    const checking = order({ status: 'FILLED', reconciliation_started_at: 10, last_checked_at: 1798572300 })
    expect(orderState(checking)).toBe('Checking with the venue. Last checked at 19:25:00 UTC.')
    expect(orderState(order({ status: 'RECONCILING', reconciliation_started_at: 10 }))).toBe('Checking with the venue. Not checked yet.')
    expect(orderState(order({ status: 'ORDER_SUBMITTED' }))).toBe('Order sent')
  })

  it('says what an order asks for in the page\u2019s own words', () => {
    expect(orderLine(order())).toBe('Buy $20 of ETH')
    expect(orderLine(order({ side: 'sell', reduce_only: true, quantity: '0.0130' }))).toBe('Closing order: Sell 0.0130 ETH')
    expect(orderLine(order({ side: 'sell', reduce_only: true, quantity: null }))).toBe('Closing order: Sell $20 of ETH')
  })
})

describe('one ledger out of the portfolio', () => {
  const both = book({
    accounts: [
      { mode: 'Simulation', cash: '9980.10', realized: '0', fees: '0.0089' },
      { mode: 'Testnet', cash: '-20.01', realized: '0', fees: '0.009' },
    ],
    positions: [position(), position({ strategy_id: 's2', mode: 'Testnet' }), position({ strategy_id: 's3', open: false })],
    orders: [order({ status: 'ORDER_SUBMITTED', cloid: '0x1' }), order({ cloid: '0x2' }), order({ status: 'RECONCILING', mode: 'Testnet', cloid: '0x3' })],
  })
  const running = [{ plan: plan() }, { plan: plan({ mode: 'Watch' }) }, { plan: plan({ mode: 'Testnet' }) }]

  it('keeps the simulation and the testnet apart, each with its own account, positions and orders', () => {
    const sim = ledgerOf(both, 'Simulation', running)
    const net = ledgerOf(both, 'Testnet', running)
    expect(sim.account?.cash).toBe('9980.10')
    expect(net.account?.cash).toBe('-20.01')
    expect(sim.positions.map((p) => p.strategy_id)).toEqual(['s1'])
    expect(net.positions.map((p) => p.strategy_id)).toEqual(['s2'])
    expect(sim.orders.map((o) => o.cloid)).toEqual(['0x1'])
    expect(net.orders.map((o) => o.cloid)).toEqual(['0x3'])
    // A strategy that only watches runs on neither kind of money.
    expect(sim.running).toBe(1)
    expect(net.running).toBe(1)
  })

  it('passes the account through as the server sent it, without a figure of its own', () => {
    const sim = ledgerOf(both, 'Simulation', running)
    expect(sim.account).toBe(both.accounts[0])
    expect(Object.keys(sim).sort()).toEqual(['account', 'orders', 'positions', 'running'])
  })

  it('is empty, not broken, before the portfolio has been read or when a ledger has no account', () => {
    expect(ledgerOf(undefined, 'Simulation', [])).toEqual({ account: undefined, positions: [], orders: [], running: 0 })
    expect(ledgerOf(book(), 'Testnet', []).account).toBeUndefined()
  })
})

describe('the receipts on the first screen', () => {
  const fills = [
    fill({ oid: 'sim-1', trade_id: 't1', time: 100 }),
    fill({ oid: 'sim-3', trade_id: 't3', time: 300, side: 'sell' }),
    fill({ oid: 'net-2', trade_id: 't2', time: 200, mode: 'Testnet' }),
  ]

  it('puts the newest beside the ledger and the rest below, newest first, each fill once', () => {
    const { latest, earlier } = roll([...fills, fills[0]!])
    expect(latest.map((f) => f.oid)).toEqual(['sim-3', 'net-2'])
    expect(earlier.map((f) => f.oid)).toEqual(['sim-1'])
    expect(latest).toHaveLength(LATEST)
    // The fills themselves are untouched: a receipt shows what the server recorded.
    expect(latest[0]).toBe(fills[1])
  })

  it('has nothing to show before the first fill', () => {
    expect(roll(undefined)).toEqual({ latest: [], earlier: [] })
    expect(roll([])).toEqual({ latest: [], earlier: [] })
    expect(roll([fills[0]!]).earlier).toEqual([])
  })
})

describe('a new reader', () => {
  it('is someone with nothing held, filled, out or running', () => {
    expect(isNewReader(book(), 0)).toBe(true)
    expect(isNewReader(book(), 1)).toBe(false)
    expect(isNewReader(book({ fills: [fill()] }), 0)).toBe(false)
    expect(isNewReader(book({ positions: [position()] }), 0)).toBe(false)
    expect(isNewReader(book({ orders: [order({ status: 'ORDER_SUBMITTED' })] }), 0)).toBe(false)
    // A closed position and a settled order are history the fills already tell.
    expect(isNewReader(book({ positions: [position({ open: false })], orders: [order()] }), 0)).toBe(true)
  })
})

describe('small words', () => {
  it('counts running strategies in words a line can end on', () => {
    expect([0, 1, 3].map(runningCount)).toEqual(['Nothing', '1 strategy', '3 strategies'])
  })

  it('names the direction of a position', () => {
    expect(directionName(position())).toBe('Long')
    expect(directionName(position({ side: 'sell' }))).toBe('Short')
  })

  it('says what is held and when it leaves, in UTC', () => {
    const opened = position().opened_at
    expect(heldLine(position(), plan(), opened + 30)).toBe('Holding 0.0130 ETH. Sell after 5 minutes, by 19:29 UTC at the latest.')
    expect(heldLine(position({ side: 'sell' }), plan({ side: 'sell', exit_minutes: 60, stop_pct: 2 }), opened)).toBe('Holding 0.0130 ETH. Buy back after 1 hour, or at a 2% loss, by 20:24 UTC at the latest.')
    // An exit that is not due today names its day.
    expect(heldLine(position(), plan({ exit_minutes: 1440 }), opened + 30)).toBe('Holding 0.0130 ETH. Sell after 1 day, by 19:24 UTC on 2026-12-30 at the latest.')
    expect(heldLine(position(), plan({ exit_minutes: 1440 }), opened + 86400 - 60)).toBe('Holding 0.0130 ETH. Sell after 1 day, by 19:24 UTC at the latest.')
  })

  it('treats every state between a start and an end as running', () => {
    for (const status of ['ACTIVE', 'PAUSED', 'MONITORING', 'RECONCILING', 'CLOSING']) expect(RUNNING.has(status)).toBe(true)
    for (const status of ['READY', 'AWAITING_CONFIRMATION', 'CLOSED', 'CANCELLED', 'EXPIRED', 'REJECTED']) expect(RUNNING.has(status)).toBe(false)
  })
})

describe('the signature beside a strategy', () => {
  const replay = {
    start: 1000, end: 2000, total_return_pct: 1.47,
    curve: [{ time: 1000, price: 10 }, { time: 1500, price: 12 }, { time: 2000, price: 11 }],
    trades: [{ role: 'entry' as const, time: 1250, side: 'buy' }],
  }
  const strategy = (over: Partial<Strategy> = {}): Strategy => ({
    request_id: 'r', strategy_id: 's1', version: 2, original_idea: 'Buy $20 of ETH now', thesis: 'ETH buy', status: 'MONITORING',
    plan: plan({ exit_minutes: 60 }), assumptions: [], data_sources: [], confirmation: null, execution_readiness: null, ...over,
  })

  it('is drawn from the plan that was agreed, as on the strategy\u2019s own page', () => {
    const agreed = plan({ exit_minutes: 1440 })
    const confirmed = strategy({
      confirmation: { request_id: 'c', strategy_id: 's1', version: 2, confirmed_version: 2, idempotency_key: 'k', user_id: 'u', confirmed_at: 1798572250, plan: agreed, leverage: 1 } as Strategy['confirmation'],
    })
    expect(signFor(confirmed, replay)).toEqual(signatureSpec({ strategy_id: 's1', plan: agreed }, replay))
    expect(signFor(confirmed, replay).holdMinutes).toBe(1440)
  })

  it('falls back to the current plan when no confirmation is on record, and draws without a replay', () => {
    expect(signFor(strategy(), null)).toEqual(signatureSpec({ strategy_id: 's1', plan: plan({ exit_minutes: 60 }) }, null))
    expect(signFor(strategy(), null).prices).toBeUndefined()
  })
})
