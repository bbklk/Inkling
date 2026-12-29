import { describe, expect, it } from 'vitest'
import type { Activity, ExplanationResponse, Fill, Plan, Portfolio, Strategy } from '@contract'
import {
  actionsFor, ago, agreedLine, agreement, answer, arrivals, awayText, confirmationKey, distance, fillKey, glance, immediateWindow, mergeEvents, mergeFills, money,
  narrate, passBaton, refusal, serverAnswer, sheetRows, simulationRoom, sizeWarning, span, takeBaton, tell, usesReference, versionChanges, windowDays,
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

  it('tells a replay that is too old from one that is missing, and never calls either a start', () => {
    const old = refusal(409, 'Replay the exact current plan before activation', 'x')
    expect(old.kind).toBe('old-replay')
    expect(old.next).toContain('Nothing was started')
    expect(old.next).toContain('fresh replay')
    expect(refusal(409, 'Replay and confirm this version', 'x').kind).toBe('replay')
  })

  it('explains a draft that did not start as a testnet idea', () => {
    const r = refusal(409, 'Create a fresh Testnet proposal and replay it', 'x')
    expect(r.kind).toBe('origin')
    expect(r.title).toContain('testnet')
  })
})

describe('what is agreed', () => {
  it('lists every fact of a plan, one per line', () => {
    const rows = sheetRows(plan({ amount: '20', entry: { op: 'now' } }))
    expect(rows.map((r) => r.label)).toEqual(['Asset', 'Instrument', 'Direction', 'Size', 'Leverage', 'Trigger', 'Reference', 'Expires', 'Maximum entries', 'Exit', 'Runs on'])
    const by = Object.fromEntries(rows.map((r) => [r.key, r]))
    expect(by.instrument!.value).toBe('Simulated ETH, no exchange')
    expect(by.size!.value).toBe('$20.00 of test money')
    expect(by.leverage!.value).toBe('1×, fixed')
    expect(by.reference!.value).toBe('Not used by this trigger')
    expect(by.mode!.note).toBe('Test money, no exchange. Fills are simulated at the live price.')
    expect(by.mode!.mark).toBe('simulated')
  })

  it('says per entry what a plan in parts puts in, and names the testnet instrument', () => {
    const rows = sheetRows(plan({ mode: 'Testnet', amount: '90', installments: 3, interval_days: 1 }))
    const by = Object.fromEntries(rows.map((r) => [r.key, r.value]))
    expect(by.size).toBe('$90.00 of test funds, $30.00 per entry')
    expect(by.entries).toBe('3, one every 1 day')
    expect(by.instrument).toBe('ETH perpetual on the Hyperliquid testnet')
  })

  it('lists no order lines for a plan that only watches', () => {
    const keys = sheetRows(plan({ mode: 'Watch' })).map((r) => r.key)
    expect(keys).toEqual(['asset', 'instrument', 'orders', 'trigger', 'reference', 'expires', 'mode'])
  })

  const confirmed = (over: Partial<NonNullable<Strategy['confirmation']>> = {}): Strategy => ({
    ...strategy({ amount: '20', entry: { op: 'now' } }, 'MONITORING'),
    confirmation: {
      request_id: 'q', strategy_id: 's1', version: 1, confirmed_version: 1, idempotency_key: 'confirm-s1-v1', user_id: 'u', confirmed_at: 1798557274,
      plan: plan({ amount: '20', entry: { op: 'now' } }), leverage: 1,
      replay: { request_id: 'b', data_version: 'd6a3c350aa11bb22', start: 1795910400, end: 1798502400, replay_version: 2 },
      ...over,
    },
  })

  it('reads what was agreed from the stored confirmation', () => {
    const a = agreement(confirmed())!
    expect(a.version).toBe(1)
    expect(a.at).toBe(1798557274)
    expect(a.leverage).toBe(1)
    expect(a.plan.amount).toBe('20')
    expect(a.replay).toEqual({ start: 1795910400, end: 1798502400, data_version: 'd6a3c350aa11bb22' })
    expect(agreedLine(a, 1798557300)).toBe('You agreed to version 1 at 15:14:34 UTC')
    expect(agreedLine(a, 1798557274 + 86400)).toBe('You agreed to version 1 at 15:14:34 UTC on 2026-12-29')
    expect(windowDays(a.replay!.start, a.replay!.end)).toBe('2026-11-29 to 2026-12-28')
  })

  it('has no agreement for a draft, for another version, or without a stored replay window', () => {
    expect(agreement(strategy())).toBeNull()
    expect(agreement({ ...confirmed(), version: 2 })).toBeNull()
    expect(agreement(confirmed({ replay: null }))!.replay).toBeNull()
  })
})

describe('warnings before starting', () => {
  const book = (cash: string, positions: Portfolio['positions'] = []): Pick<Portfolio, 'accounts' | 'positions'> => ({
    accounts: [{ mode: 'Simulation', cash, fees: '0', realized: '0' }, { mode: 'Testnet', cash: '-20', fees: '0', realized: '0' }],
    positions,
  })
  const short = { open: true, strategy_id: 's9', version: 1, mode: 'Simulation' as const, side: 'sell' as const, symbol: 'ETH', quantity: '0.1', price: '1500', opened_at: 1 }

  it('counts free test money the way an order is checked: cash, less twice what open shorts brought in', () => {
    expect(simulationRoom(book('9980.08'))).toBeCloseTo(9980.08, 6)
    expect(simulationRoom(book('10150', [short]))).toBeCloseTo(9850, 6)
    expect(simulationRoom(book('10150', [{ ...short, open: false }]))).toBeCloseTo(10150, 6)
    expect(simulationRoom({ accounts: [], positions: [] })).toBeNull()
  })

  it('warns only when one entry does not fit, and only in the simulation', () => {
    expect(sizeWarning(plan({ amount: '100' }), book('9980'))).toBeNull()
    expect(sizeWarning(plan({ amount: '12000' }), book('9980'))).toEqual({ each: 12000, room: 9980, entries: 1 })
    expect(sizeWarning(plan({ amount: '12000', installments: 4 }), book('9980'))).toBeNull()
    expect(sizeWarning(plan({ amount: '12000', installments: 4 }), book('2500'))).toEqual({ each: 3000, room: 2500, entries: 4 })
    expect(sizeWarning(plan({ amount: '12000', mode: 'Testnet' }), book('9980'))).toBeNull()
    expect(sizeWarning(plan({ amount: '12000', mode: 'Watch' }), book('9980'))).toBeNull()
    expect(sizeWarning(plan({ amount: '12000' }), undefined)).toBeNull()
  })

  it('leaves no room for the fee on an order of exactly what is free', () => {
    expect(sizeWarning(plan({ amount: '9980' }), book('9980'))).not.toBeNull()
    expect(sizeWarning(plan({ amount: '9900' }), book('9980'))).toBeNull()
  })

  it('gives a right-away testnet order its confirm-by time, and nothing else one', () => {
    expect(immediateWindow(plan({ mode: 'Testnet', entry: { op: 'now' } }), 1000)).toEqual({ confirmBy: 1900 })
    expect(immediateWindow(plan({ mode: 'Testnet', entry: { op: 'now' } }), undefined)).toEqual({ confirmBy: null })
    expect(immediateWindow(plan({ mode: 'Testnet' }), 1000)).toBeNull()
    expect(immediateWindow(plan({ mode: 'Simulation', entry: { op: 'now' } }), 1000)).toBeNull()
  })
})

describe('from the review to the running view', () => {
  it('hands over only to the same strategy, and only for a moment', () => {
    passBaton('s1', true, 1000)
    expect(takeBaton('s2', 1100)).toBeNull()
    expect(takeBaton('s1', 1100)).toEqual({ strategy_id: 's1', at: 1000, pressed: true })
    // Reading it does not use it up: a view that is drawn twice in a row still finds it.
    expect(takeBaton('s1', 1200)?.pressed).toBe(true)
    expect(takeBaton('s1', 1000 + 3001)).toBeNull()
  })

  it('remembers that the reader pressed, when the sheet then leaves the page', () => {
    passBaton('s1', true, 5000)
    passBaton('s1', false, 5040)
    expect(takeBaton('s1', 5100)).toEqual({ strategy_id: 's1', at: 5040, pressed: true })
  })

  it('counts a draft that started somewhere else as arriving, briefly, but not as pressed', () => {
    passBaton('s3', false, 9000)
    expect(takeBaton('s3', 9100)).toEqual({ strategy_id: 's3', at: 9000, pressed: false })
    expect(takeBaton('s3', 9000 + 401)).toBeNull()
  })
})

describe('arrivals', () => {
  it('names only what was not on screen before, once', () => {
    expect(arrivals(new Set(['a', 'b']), ['a', 'b'])).toEqual([])
    expect(arrivals(new Set(['a']), ['c', 'a', 'b', 'c'])).toEqual(['c', 'b'])
    expect(arrivals(new Set<string>(), [])).toEqual([])
  })

  it('names a fill the same way wherever it is listed', () => {
    expect(fillKey(fill())).toBe('0xabc:sim-1:t1')
    expect(fillKey(fill({ oid: 'sim-2' }))).not.toBe(fillKey(fill()))
  })
})

describe('glance', () => {
  const position = { open: true, mode: 'Simulation' as const, side: 'buy' as const, symbol: 'ETH', quantity: '0.0129' }

  it('says what is held and what is running, each ledger by name', () => {
    expect(glance([], [])).toEqual({ holds: 'You hold nothing right now.', runs: 'Nothing is running.' })
    expect(glance([position], [{ mode: 'Simulation' }])).toEqual({ holds: 'You hold 0.0129 ETH in the simulation.', runs: 'One strategy is running.' })
    const two = glance([position, { ...position, mode: 'Testnet', side: 'sell', quantity: '0.01' }], [{ mode: 'Simulation' }, { mode: 'Testnet' }, { mode: 'Watch' }])
    expect(two.holds).toBe('You hold 0.0129 ETH in the simulation and are short 0.01 ETH on the testnet.')
    expect(two.runs).toBe('Three strategies are running, one of them only watching.')
  })

  it('introduces two positions in the same ledger once', () => {
    expect(glance([position, { ...position, quantity: '0.0130' }], []).holds).toBe('You hold 0.0129 ETH and 0.0130 ETH in the simulation.')
  })

  it('does not count a closed position, and says when everything only watches', () => {
    expect(glance([{ ...position, open: false }], [{ mode: 'Watch' }])).toEqual({ holds: 'You hold nothing right now.', runs: 'One strategy is running, and it only watches.' })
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

  it('uses what the event itself says before anything is guessed', () => {
    expect(tell({ time: 1, type: 'ACTIVE', action: 'resume' }).text).toBe('You resumed your strategy')
    // An older PAUSED before it no longer decides: the event names its own action.
    expect(tell({ time: 1, type: 'ACTIVE', action: 'confirm' }, {}, 'PAUSED').text).toBe('Your strategy was confirmed')
    expect(tell({ time: 1, type: 'FILLED', mode: 'Simulation', symbol: 'ETH', side: 'buy', quantity: '0.0129', price: '1543.221225', fee: '0.0089', fill_count: 1, reduce_only: false }))
      .toEqual({ text: 'Bought 0.0129 ETH at $1,543.22 with test money', kind: 'simulated' })
    expect(tell({ time: 1, type: 'FILLED', mode: 'Testnet', symbol: 'ETH', side: 'sell', quantity: '0.0129', price: '1543.078075', fill_count: 2, reduce_only: true }))
      .toEqual({ text: 'Sold 0.0129 ETH at an average of $1,543.08 in 2 fills on the testnet, closing the position', kind: 'testnet' })
    expect(tell({ time: 1, type: 'PARTIALLY_FILLED', mode: 'Testnet', symbol: 'ETH', side: 'buy', quantity: '0.005', price: '1500' }).text)
      .toBe('Partly filled: bought 0.005 ETH at $1,500.00 on the testnet')
    expect(tell({ time: 1, type: 'CLOSED', action: 'alert', symbol: 'ETH', price: '1527.1' })).toEqual({ text: 'ETH met your condition at $1,527.10. Watch only, so nothing was bought', kind: 'watch' })
    expect(tell({ time: 1, type: 'CANCELLED', action: 'cancel', side: 'sell' }).text).toBe('You cancelled it before anything was sold')
    expect(tell({ time: 1, type: 'ORDER_SUBMITTED', reduce_only: true }).text).toBe('Closing order sent to the testnet')
  })

  it('puts the newer event names in plain words', () => {
    expect(tell({ time: 1, type: 'POSITION_MISMATCH', mode: 'Testnet' })).toEqual({ text: 'The testnet wallet no longer agrees with the position recorded for this strategy. Nothing is assigned or changed automatically', kind: 'problem' })
    expect(tell({ time: 1, type: 'POSITION_RECONCILED', mode: 'Testnet' })).toEqual({ text: 'The testnet wallet agrees with this strategy\u2019s position again', kind: 'testnet' })
    expect(tell({ time: 1, type: 'MONITORING', reason: 'Installment deferred by simulation budget' }).kind).toBe('problem')
    expect(tell({ time: 1, type: 'MONITORING', reason: 'Installment deferred by simulation budget' }).text).toContain('put off')
    expect(tell({ time: 1, type: 'RECONCILING' }).text).toContain('never sent again under a new id')
  })

  it('still tells a resume from a confirmation by what came before, for records that do not say', () => {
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
  const own = (events: Activity[]) => events.map((e) => ({ ...e, strategy_id: 's1' }))
  const explanation = (over: Partial<ExplanationResponse> = {}): ExplanationResponse => ({
    request_id: 'r', strategy_id: 's1', version: 1, status: 'MONITORING', reason: '', entry: { op: 'now' },
    last_check: { time: 1798552942, price: '1545.55', reference: '1574.8' }, events: own(trail), fills: [fill()], analysis: null, summary: '', ...over,
  })

  it('prefers the sentence the server sent, and stands in only when it sent none', () => {
    expect(serverAnswer(explanation({ reason: ' Latest buy fill was 0.0129 ETH at $1543.221225. ' }))).toBe('Latest buy fill was 0.0129 ETH at $1543.221225.')
    expect(serverAnswer(explanation({ reason: '   ' }))).toBeNull()
    expect(serverAnswer(explanation())).toBeNull()
  })

  it('lists version changes on their own, for the question the server does not answer', () => {
    const v1 = strategy()
    const v2 = { ...strategy({ entry: { op: 'drop', value: 5 } }), version: 2 }
    expect(versionChanges([v1])).toEqual([])
    expect(versionChanges([v1, v2])).toEqual(['Version 2: trigger went from if it drops 3% from today\u2019s UTC open to if it drops 5% from today\u2019s UTC open.'])
  })

  it('explains a buy with the rule, the checked price and the fill', () => {
    const lines = answer('bought', explanation(), strategy({ entry: { op: 'now' }, amount: '20' }, 'MONITORING'))
    expect(lines[0]).toBe('Because your rule was to buy $20 of ETH right away, and when the price was checked at 14:02:22 UTC, ETH was at $1,545.55, which met it.')
    expect(lines[1]).toBe('Bought 0.0129 ETH at $1,546.32 on 2026-12-29 14:02:22 UTC, with test money, in the simulation. The fee was $0.0090.')
  })

  it('says how far the price is while it waits', () => {
    const x = explanation({ status: 'ACTIVE', fills: [], events: own(trail.slice(0, 2)), last_check: { time: 1798552970, price: '1545.25', reference: '1574.8' } })
    const lines = answer('waiting', x, strategy())
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('drop 3% from today\u2019s UTC open ($1,574.80)')
    expect(lines[0]).toContain('your line at $1,527.56')
    expect(lines[0]).toContain('ETH was at $1,545.25, 1.2% above the line')
  })

  it('does not claim a buy that never happened', () => {
    const x = explanation({ status: 'CANCELLED', fills: [], events: own([...trail.slice(0, 2), { cursor: 80, time: 1798552980, type: 'CANCELLED', strategy_id: 's1', version: 1 }]) })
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
    const x = explanation({ status: 'CLOSED', events: own(events), fills: [fill(), fill({ oid: 'sim-2', trade_id: 't2', side: 'sell', price: '1544.72725', time: 1798552952 })] })
    const lines = answer('bought', x, strategy({ entry: { op: 'now' } }, 'CLOSED'))
    expect(lines[lines.length - 1]).toBe('The position was closed at $1,544.73 on 2026-12-29 14:02:32 UTC, because you asked to close it.')
  })

  it('lists what changed between versions', () => {
    const v1 = strategy()
    const v2 = { ...strategy({ entry: { op: 'drop', value: 5 } }), version: 2 }
    const lines = answer('changed', explanation({ version: 2, fills: [], status: 'AWAITING_CONFIRMATION', events: own(trail.slice(0, 1)) }), v2, [v1, v2])
    expect(lines[0]).toBe('This is version 2. Version 2: trigger went from if it drops 3% from today\u2019s UTC open to if it drops 5% from today\u2019s UTC open.')
    expect(lines[1]).toBe('One thing has been recorded for it. The latest, at 14:02:10 UTC on 2026-12-29: your strategy was drafted.')
  })
})
