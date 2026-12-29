import { describe, expect, it } from 'vitest'
import type { Activity, Explanation, Fill, Plan, Strategy } from '@/api/types'
import {
  actionsFor, ago, answer, awayText, confirmationKey, distance, mergeEvents, mergeFills, money, narrate, refusal, span, tell, usesReference,
} from './execution'

const plan = (over: Partial<Plan> = {}): Plan => ({
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Simulation', entry: { op: 'drop', value: 3 }, basis: 'utc_open',
  reference: null, reference_time: null, expires_at: null, exit_minutes: 5, stop_pct: null, take_pct: null, installments: 1, interval_days: 7,
  ...over,
})

const strategy = (over: Partial<Plan> = {}, status = 'ACTIVE'): Strategy => ({
  request_id: 'r', strategy_id: 's1', version: 1, original_idea: 'If ETH drops 3% today, buy $100 of it.', thesis: 'ETH buy', status,
  plan: plan(over), assumptions: [], data_sources: [], confirmation: null, execution_readiness: null,
})

const fill = (over: Partial<Fill> = {}): Fill => ({
  oid: 'sim-1', trade_id: 't1', cloid: '0xabc', time: 1798552942, price: '1546.322775', quantity: '0.0129', fee: '0.008976403708875',
  strategy_id: 's1', version: 1, symbol: 'ETH', mode: 'Simulation', side: 'buy', ...over,
})

function memory() {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, data }
}

describe('confirmationKey', () => {
  it('is the same for one strategy and version, across calls and across a cleared store', () => {
    const store = memory()
    const first = confirmationKey('abc123', 2, store)
    expect(confirmationKey('abc123', 2, store)).toBe(first)
    expect(confirmationKey('abc123', 2, memory())).toBe(first)
    expect(confirmationKey('abc123', 2, null)).toBe(first)
    expect(first.length).toBeGreaterThanOrEqual(8)
    expect(first.length).toBeLessThanOrEqual(120)
  })

  it('differs between versions and between strategies', () => {
    const store = memory()
    expect(confirmationKey('abc123', 2, store)).not.toBe(confirmationKey('abc123', 3, store))
    expect(confirmationKey('abc123', 2, store)).not.toBe(confirmationKey('abc124', 2, store))
  })

  it('keeps sending a key that was stored earlier in the session', () => {
    const store = memory()
    store.setItem('inkling.confirm.abc123.2', 'earlier-key-0001')
    expect(confirmationKey('abc123', 2, store)).toBe('earlier-key-0001')
  })

  it('survives blocked storage', () => {
    const blocked = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
    expect(confirmationKey('abc123', 2, blocked)).toBe(confirmationKey('abc123', 2, null))
  })
})

describe('refusal', () => {
  it('reads fresh readiness out of a 409', () => {
    const r = refusal(409, { execution_readiness: { ready: false, reason_code: 'CONFIG_PENDING', leverage: null, checked_at: 1 } }, 'x')
    expect(r.kind).toBe('readiness')
    expect(r.readiness?.reason_code).toBe('CONFIG_PENDING')
  })

  it('tells the fixed server messages apart', () => {
    expect(refusal(409, 'Reload the latest version', 'x').kind).toBe('version')
    expect(refusal(409, 'Replay and confirm this version', 'x').kind).toBe('replay')
    expect(refusal(409, 'Expired', 'x').kind).toBe('expired')
    expect(refusal(409, 'Cooldown active', 'x').kind).toBe('cooldown')
    expect(refusal(409, 'Immediate order proposal expired. Refresh the version and review it again.', 'x').kind).toBe('stale')
    expect(refusal(409, 'Testnet strategy already active', 'x').kind).toBe('in-use')
    expect(refusal(422, 'Invalid plan or venue limits', 'x').kind).toBe('limits')
    expect(refusal(500, null, 'The server had a problem.').title).toBe('The server had a problem.')
  })
})

describe('distance', () => {
  it('measures a plain drop against the reference', () => {
    const d = distance(plan(), { time: 1, price: '1545.25', reference: '1574.8' })!
    expect(d.target).toBeCloseTo(1527.556, 3)
    expect(d.movePct).toBeCloseTo(-1.8764, 3)
    expect(d.awayPct).toBeCloseTo(1.15832, 4)
    expect(d.progress).toBeCloseTo(0.6255, 3)
    expect(d.reached).toBe(false)
    expect(awayText(d)).toBe('1.2% away')
  })

  it('uses the line and distance the server worked out when it sends them', () => {
    const d = distance(plan(), { time: 1, price: '1545.25', reference: '1574.8', target: '1527.556', distance_pct: 0.61 })!
    expect(d.target).toBe(1527.556)
    expect(awayText(d)).toBe('0.61% away')
  })

  it('stays at the ends of the gauge', () => {
    expect(distance(plan(), { time: 1, price: '1600', reference: '1574.8' })!.progress).toBe(0)
    const hit = distance(plan(), { time: 1, price: '1500', reference: '1574.8' })!
    expect(hit.progress).toBe(1)
    expect(hit.reached).toBe(true)
    expect(awayText(hit)).toBe('At your line')
  })

  it('invents nothing for other rules or missing checks', () => {
    expect(distance(plan({ entry: { op: 'rsi_below', value: 30, period: 14 } }), { time: 1, price: '1545', reference: '1574' })).toBeNull()
    expect(distance(plan({ entry: { op: 'all', children: [{ op: 'drop', value: 3 }, { op: 'friday' }] } }), { time: 1, price: '1545', reference: '1574' })).toBeNull()
    expect(distance(plan(), null)).toBeNull()
  })
})

describe('usesReference', () => {
  it('finds a drop anywhere in the rule', () => {
    expect(usesReference({ op: 'now' })).toBe(false)
    expect(usesReference({ op: 'drop', value: 3 })).toBe(true)
    expect(usesReference({ op: 'all', children: [{ op: 'friday' }, { op: 'not', children: [{ op: 'drop', value: 2 }] }] })).toBe(true)
  })
})

describe('actionsFor', () => {
  it('offers only what the server accepts in each state', () => {
    expect(actionsFor('ACTIVE')).toEqual(['pause', 'cancel'])
    expect(actionsFor('PAUSED')).toEqual(['resume', 'cancel'])
    expect(actionsFor('MONITORING')).toEqual(['close'])
    expect(actionsFor('PARTIALLY_FILLED')).toEqual(['close'])
    for (const s of ['READY', 'AWAITING_CONFIRMATION', 'TRIGGERED', 'ORDER_SUBMITTED', 'RECONCILING', 'FILLED', 'CLOSING', 'CLOSED', 'CANCELLED', 'EXPIRED', 'REJECTED']) {
      expect(actionsFor(s)).toEqual([])
    }
  })
})

describe('formatting', () => {
  it('keeps small fees readable', () => {
    expect(money('0.008976403708875')).toBe('$0.0090')
    expect(money('1546.322775')).toBe('$1,546.32')
    expect(money('0')).toBe('$0.00')
  })

  it('writes spans with two units at most and never negative', () => {
    expect(span(45)).toBe('45 seconds')
    expect(span(61)).toBe('1 minute')
    expect(span(9 * 3600 + 12 * 60 + 5)).toBe('9 hours 12 minutes')
    expect(span(86400 * 2 + 3600)).toBe('2 days 1 hour')
    expect(ago(100, 97)).toBe('0 seconds ago')
  })
})

const trail: Activity[] = [
  { cursor: 69, time: 1798552930, type: 'READY', strategy_id: 's1', version: 1 },
  { cursor: 71, time: 1798552940, type: 'ACTIVE', strategy_id: 's1', version: 1, mode: 'Simulation' },
  { cursor: 72, time: 1798552942, type: 'TRIGGERED', strategy_id: 's1', version: 1, mode: 'Simulation', reason: 'now', price: '1545.55' },
  { cursor: 73, time: 1798552942, type: 'FILLED', strategy_id: 's1', version: 1, mode: 'Simulation', cloid: '0xabc', reason: 'now' },
  { cursor: 74, time: 1798552942, type: 'MONITORING', strategy_id: 's1', version: 1, mode: 'Simulation' },
]

describe('narrate', () => {
  const context = () => ({ symbol: 'ETH', side: 'buy' as const, mode: 'Simulation' as const })

  it('puts each record in plain words', () => {
    const lines = narrate(trail, context).map((l) => l.told.text)
    expect(lines).toEqual([
      'Your strategy was drafted',
      'Your strategy was confirmed',
      'Your rule said right away: ETH was at $1,545.55',
      'Order filled with test money',
      'Position open. Watching for the exit',
    ])
  })

  it('tells a resume from a confirmation by what came before', () => {
    const events: Activity[] = [
      { cursor: 1, time: 1, type: 'ACTIVE', strategy_id: 's1', version: 1, mode: 'Simulation' },
      { cursor: 2, time: 2, type: 'PAUSED', strategy_id: 's1', version: 1 },
      { cursor: 3, time: 3, type: 'ACTIVE', strategy_id: 'other', version: 1, mode: 'Simulation' },
      { cursor: 4, time: 4, type: 'ACTIVE', strategy_id: 's1', version: 1 },
    ]
    expect(narrate(events, context).map((l) => l.told.text)).toEqual([
      'Your strategy was confirmed', 'You paused new trades', 'Your strategy was confirmed', 'You resumed your strategy',
    ])
  })

  it('names the kind of fill and the reason for an exit', () => {
    expect(tell({ time: 1, type: 'FILLED', mode: 'Testnet', reason: 'drop' }).kind).toBe('testnet')
    expect(tell({ time: 1, type: 'FILLED', mode: 'Simulation', reason: 'Holding limit' })).toEqual({ text: 'Closing order filled with test money', kind: 'simulated' })
    expect(tell({ time: 1, type: 'TRIGGERED', reason: 'drop', price: '1527.1' }, { symbol: 'ETH' }).text).toBe('ETH reached your line at $1,527.10')
    expect(tell({ time: 1, type: 'TRIGGERED', reason: 'Stop loss', price: '1500' }, { symbol: 'ETH' }).text).toBe('Closing the position because the price hit your stop (ETH at $1,500.00)')
    expect(tell({ time: 1, type: 'REJECTED', reason: 'Simulation budget' }).kind).toBe('problem')
    expect(tell({ time: 1, type: 'CLOSED', reason: 'Alert triggered', price: '1527.1' }, { symbol: 'ETH' }).kind).toBe('watch')
    expect(tell({ time: 1, type: 'SOMETHING_NEW' }).text).toBe('Something new')
  })

  it('tells a close the reader asked for from one the server had to repeat', () => {
    expect(tell({ time: 1, type: 'CLOSING' })).toEqual({ text: 'You asked to close the position', kind: 'waiting' })
    expect(tell({ time: 1, type: 'CLOSING', reason: 'Residual quantity after partial close' })).toEqual({ text: 'Part of the position is still open. Closing the rest', kind: 'waiting' })
    expect(tell({ time: 1, type: 'CLOSING', reason: 'PRECHECK_FAILED' }).kind).toBe('problem')
    expect(tell({ time: 1, type: 'CLOSING', reason: 'Venue rejected the order' }).text).toContain('still open')
    expect(tell({ time: 1, type: 'REJECTED', reason: 'PRECHECK_FAILED' }).text).toContain('never sent')
    expect(tell({ time: 1, type: 'REJECTED', reason: 'REJECTED' }).text).toBe('The exchange refused the order. Nothing was bought')
  })
})

describe('merging', () => {
  it('keeps one entry per cursor, oldest first', () => {
    const live: Activity[] = [{ cursor: 74, time: 1798552942, type: 'MONITORING' }, { cursor: 77, time: 1798552949, type: 'CLOSING' }]
    const merged = mergeEvents(trail, undefined, live)
    expect(merged.map((e) => e.cursor)).toEqual([69, 71, 72, 73, 74, 77])
  })

  it('keeps one receipt per fill, newest first', () => {
    const sell = fill({ oid: 'sim-2', trade_id: 't2', cloid: '0xdef', side: 'sell', time: 1798552952 })
    expect(mergeFills([fill()], [sell, fill()]).map((f) => f.oid)).toEqual(['sim-2', 'sim-1'])
  })
})

describe('answer', () => {
  const explanation = (over: Partial<Explanation> = {}): Explanation => ({
    request_id: 'r', strategy_id: 's1', version: 1, status: 'MONITORING', reason: 'Proposed interpretation.', entry: { op: 'now' },
    last_check: { time: 1798552942, price: '1545.55', reference: '1574.8' }, events: trail, fills: [fill()], summary: '', ...over,
  })

  it('explains a buy with the rule, the checked price and the fill', () => {
    const lines = answer('bought', explanation(), strategy({ entry: { op: 'now' }, amount: '20' }, 'MONITORING'))
    expect(lines[0]).toBe('Because your rule was to buy $20 of ETH right away, and when the price was checked at 14:02:22 UTC, ETH was at $1,545.55, which met it.')
    expect(lines[1]).toBe('Bought 0.0129 ETH at $1,546.32 on 2026-12-29 14:02:22 UTC, with test money, in the simulation. The fee was $0.0090.')
  })

  it('says how far the price is while it waits', () => {
    const x = explanation({ status: 'ACTIVE', fills: [], events: trail.slice(0, 2), last_check: { time: 1798552970, price: '1545.25', reference: '1574.8' } })
    const lines = answer('waiting', x, strategy())
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('drop 3% from today\u2019s UTC open ($1,574.80)')
    expect(lines[0]).toContain('your line at $1,527.56')
    expect(lines[0]).toContain('ETH was at $1,545.25, 1.2% above the line')
  })

  it('does not claim a buy that never happened', () => {
    const x = explanation({ status: 'CANCELLED', fills: [], events: [...trail.slice(0, 2), { cursor: 80, time: 1798552980, type: 'CANCELLED', strategy_id: 's1', version: 1 }] })
    const lines = answer('bought', x, strategy({}, 'CANCELLED'))
    expect(lines[0]).toBe('Nothing has been bought for this version.')
    expect(lines[1]).toBe('You cancelled it at 14:03:00 UTC, before the condition was met.')
  })

  it('reports the exit and its reason', () => {
    const events: Activity[] = [
      ...trail,
      { cursor: 79, time: 1798552952, type: 'TRIGGERED', strategy_id: 's1', version: 1, reason: 'Requested close', price: '1545.5' },
      { cursor: 80, time: 1798552952, type: 'FILLED', strategy_id: 's1', version: 1, reason: 'Requested close' },
    ]
    const x = explanation({ status: 'CLOSED', events, fills: [fill(), fill({ oid: 'sim-2', trade_id: 't2', side: 'sell', price: '1544.72725', time: 1798552952 })] })
    const lines = answer('bought', x, strategy({ entry: { op: 'now' } }, 'CLOSED'))
    expect(lines[lines.length - 1]).toBe('The position was closed at $1,544.73 on 2026-12-29 14:02:32 UTC, because you asked to close it.')
  })

  it('lists what changed between versions', () => {
    const v1 = strategy()
    const v2 = { ...strategy({ entry: { op: 'drop', value: 5 } }), version: 2 }
    const lines = answer('changed', explanation({ version: 2, fills: [], status: 'AWAITING_CONFIRMATION', events: trail.slice(0, 1) }), v2, [v1, v2])
    expect(lines[0]).toBe('This is version 2. Version 2: trigger went from if it drops 3% from today\u2019s UTC open to if it drops 5% from today\u2019s UTC open.')
    expect(lines[1]).toBe('One thing has been recorded for it. The latest, at 14:02:10 UTC on 2026-12-29: your strategy was drafted.')
  })
})
