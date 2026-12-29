import { describe, expect, it } from 'vitest'
import type { Backtest, Plan } from '@/api/types'
import {
  activeFor, browse, browseDefaults, centsOrLess, copyPlan, depthOf, feePerDay, feeText, figuresOf, fineUsd, horizonOf, isReplayed, matchesText, outcomeOf,
  suggestTitle, tally, type Figures, type Post, type PostReplay,
} from './community'

const plan = (over: Partial<Plan> = {}): Plan => ({
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Simulation', entry: { op: 'drop', value: 3 }, basis: 'utc_open',
  reference: null, reference_time: null, expires_at: null, exit_minutes: 5, stop_pct: null, take_pct: null, installments: 1, interval_days: 7,
  ...over,
})

const post = (id: string, over: Partial<Post> = {}): Post => ({
  id, creator: 'alex', title: `Post ${id}`, version: 1, fee_pct: '1', plan: plan(), demo: false, created_at: 1000, ...over,
})

const snapshot = (ret: number, dd: number, trades = 2) => ({ total_return_pct: ret, max_drawdown_pct: dd, source: 'Hyperliquid Testnet', start: 0, end: 2_592_000, trade_count: trades, profit_loss: null, initial_capital: null, benchmark_return_pct: null, allocation_return_pct: null })

describe('figuresOf', () => {
  it('reads a published summary against the money put in, not the $10,000 account', () => {
    const f = figuresOf(post('a', { replay: snapshot(-0.0044, 0.0044) }))!
    expect(f.taken).toBe('published')
    expect(f.pnl).toBe(-0.44)
    expect(f.returnPct).toBeCloseTo(-0.44, 6)
    expect(f.deepestPct).toBeCloseTo(0.44, 6)
    expect(f.holdPct).toBeNull()
  })

  it('prefers a current replay and takes the deepest fall from the equity curve', () => {
    const replay = {
      source: 'Local daily OHLCV', start: 0, end: 10, trade_count: 1, trades: [], initial_capital: '10000.00', profit_loss: '2.00',
      max_drawdown_pct: 0.05, total_return_pct: 0.02, benchmark_return_pct: 0.03,
      curve: [
        { time: 1, price: 10, equity: '10004.00', benchmark: '10001.00' },
        { time: 2, price: 9, equity: '9998.00', benchmark: '10000.00' },
        { time: 3, price: 11, equity: '10002.00', benchmark: '10003.00' },
      ],
    } as unknown as PostReplay
    const f = figuresOf(post('a', { replay: snapshot(9, 9) }), replay)!
    expect(f.taken).toBe('current')
    expect(f.pnl).toBe(2)
    expect(f.returnPct).toBeCloseTo(2, 6)
    expect(f.deepestPct).toBeCloseTo(6, 6)
    expect(f.holdPct).toBeCloseTo(3, 6)
  })

  it('has nothing to say about a demo post until its replay arrives', () => {
    expect(figuresOf(post('demo-0', { demo: true }))).toBeNull()
  })
})

describe('browse', () => {
  const figures: Record<string, Figures | null | undefined> = {
    win: figuresOf(post('win', { replay: snapshot(0.05, 0.01) })),
    loss: figuresOf(post('loss', { replay: snapshot(-0.2, 0.3) })),
    idle: figuresOf(post('idle', { replay: snapshot(0, 0, 0) })),
    pending: undefined,
  }
  const wall = [
    post('loss', { created_at: 40, title: 'Catch the bounce', plan: plan({ symbol: 'BTC', exit_minutes: 43200 }) }),
    post('pending', { created_at: 30, demo: true, creator: 'Sam 02' }),
    post('idle', { created_at: 20 }),
    post('win', { created_at: 10, plan: plan({ entry: { op: 'now' } }) }),
  ]
  const lookup = (p: Post) => figures[p.id]
  const ids = (q: Partial<typeof browseDefaults>, following = new Set<string>()) =>
    browse(wall, { ...browseDefaults, ...q }, lookup, following).posts.map((p) => p.id)

  it('lists the newest first by default', () => {
    expect(ids({})).toEqual(['loss', 'pending', 'idle', 'win'])
  })

  it('ranks by result without dropping the losers', () => {
    expect(ids({ order: 'best' })).toEqual(['win', 'idle', 'loss', 'pending'])
  })

  it('ranks by the shallowest deepest loss', () => {
    expect(ids({ order: 'calm' })).toEqual(['idle', 'win', 'loss', 'pending'])
  })

  it('searches title, creator and asset', () => {
    expect(ids({ text: 'bounce' })).toEqual(['loss'])
    expect(ids({ text: 'sam' })).toEqual(['pending'])
    expect(ids({ text: 'btc' })).toEqual(['loss'])
    expect(matchesText(wall[0]!, '  ')).toBe(true)
  })

  it('filters by who posted, asset, kind of rule and holding time', () => {
    expect(ids({ scope: 'demo' })).toEqual(['pending'])
    expect(ids({ scope: 'people' })).toEqual(['loss', 'idle', 'win'])
    expect(ids({ scope: 'following' }, new Set(['idle']))).toEqual(['idle'])
    expect(ids({ asset: 'BTC' })).toEqual(['loss'])
    expect(ids({ kind: 'now' })).toEqual(['win'])
    expect(ids({ horizon: 'longer' })).toEqual(['loss'])
  })

  it('counts posts whose replay has not arrived when a figure filter is on', () => {
    const result = browse(wall, { ...browseDefaults, outcome: 'lost' }, lookup, new Set())
    expect(result.posts.map((p) => p.id)).toEqual(['loss'])
    expect(result.waiting).toBe(1)
    expect(ids({ outcome: 'idle' })).toEqual(['idle'])
    expect(ids({ depth: 'deep' })).toEqual(['loss'])
  })

  it('tallies every outcome', () => {
    const list = [figures.win, figures.loss, figures.idle].filter((f): f is Figures => !!f)
    expect(tally(list)).toEqual({ gained: 1, lost: 1, level: 0, idle: 1 })
    expect(outcomeOf(figures.loss!)).toBe('lost')
    expect(depthOf(figures.win!)).toBe('shallow')
  })
})

describe('isReplayed', () => {
  const run = (over: Record<string, unknown>) => ({ label: 'Historical replay', curve: [], trades: [], ...over }) as unknown as Backtest

  it('needs a replay at all', () => {
    expect(isReplayed({ version: 2 }, null)).toBe(false)
  })

  it('accepts the replay restored with a strategy, which names no version or length', () => {
    expect(isReplayed({ version: 2 }, run({}))).toBe(true)
  })

  it('checks a replay that was just run against this version and 30 days', () => {
    expect(isReplayed({ version: 2 }, run({ version: 2, days: 30 }))).toBe(true)
    expect(isReplayed({ version: 2 }, run({ version: 1, days: 30 }))).toBe(false)
    expect(isReplayed({ version: 2 }, run({ version: 2, days: 7 }))).toBe(false)
  })
})

describe('words', () => {
  it('suggests a title from the rule', () => {
    expect(suggestTitle(plan())).toBe('ETH on a 3% dip')
    expect(suggestTitle(plan({ entry: { op: 'now' } }))).toBe('Buying ETH now')
    expect(suggestTitle(plan({ side: 'sell', symbol: 'QQQ', entry: { op: 'now' } }))).toBe('Selling QQQ now')
    expect(suggestTitle(plan({ entry: { op: 'above_sma', period: 20 } }))).toBe('ETH above its 20-bar average')
    expect(suggestTitle(plan({ entry: { op: 'all', children: [] } })).length).toBeLessThanOrEqual(70)
  })

  it('formats fees, tiny amounts and durations', () => {
    expect(feeText('1')).toBe('1%')
    expect(feeText('2.50')).toBe('2.5%')
    expect(feePerDay('3650', '1')).toBeCloseTo(0.1, 9)
    expect(fineUsd('0.00002536529680365296803652968037')).toBe('$0.000025')
    expect(fineUsd('12.5')).toBe('$12.50')
    expect(fineUsd('0.00999998')).toBe('$0.01')
    expect(fineUsd(0.0027397)).toBe('$0.0027')
    expect(centsOrLess('0.00', true)).toBe('less than a cent')
    expect(centsOrLess('0.00', false)).toBe('$0.00')
    expect(centsOrLess('1.50', true)).toBe('$1.50')
    expect(fineUsd('0')).toBe('$0.00')
    expect(activeFor(8)).toBe('8 seconds')
    expect(activeFor(1)).toBe('1 second')
    expect(activeFor(7200)).toBe('2 hours')
  })

  it('describes the copy a follower receives', () => {
    const copy = copyPlan(plan({ mode: 'Testnet', basis: 'instruction', reference: '1650', reference_time: 5, expires_at: 9 }), 250)
    expect(copy).toMatchObject({ amount: '250', mode: 'Simulation', basis: 'utc_open', reference: null, reference_time: null, expires_at: null })
    expect(horizonOf(plan({ exit_minutes: 1440 }))).toBe('day')
    expect(horizonOf(plan({ exit_minutes: 10080 }))).toBe('week')
  })
})
