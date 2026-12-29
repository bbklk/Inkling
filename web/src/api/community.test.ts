import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import type { Backtest, Plan } from '@/api/types'
import {
  accountWords, activeFor, attemptIds, browse, browseDefaults, budgetWords, copyPlan, deal, dipText, draftSpec, entryKind, exampleAudience, feeText, finePct,
  fineUsd, followersText, isReplayed, matchesText, openingOf, outcomeOf, refusal, registered, remixesText, resultWords, seenIn, signatureSpec, stillOpen,
  suggestTitle, tally, themesOf, tradesText, windowText,
  type Figures, type Post, type Summary,
} from './community'

const plan = (over: Partial<Plan> = {}): Plan => ({
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Simulation', entry: { op: 'drop', value: 3 }, basis: 'utc_open',
  reference: null, reference_time: null, expires_at: null, exit_minutes: 5, stop_pct: null, take_pct: null, installments: 1, interval_days: 7,
  ...over,
})

/** A summary as the server sends it with a post: dollars, and both kinds of percentage. */
const summary = (over: Partial<Summary> = {}): Summary => ({
  total_return_pct: -0.00436798, max_drawdown_pct: 0.004368, source: 'Hyperliquid Testnet', start: 1795910400, end: 1798502400, trade_count: 2,
  profit_loss: '-0.44', initial_capital: '10000.00', benchmark_return_pct: -0.04689296, allocation_return_pct: -0.43679813,
  replay_version: 2, fees: '0.08980967', slippage: '0.09978846', closed_trade_count: 1,
  ...over,
})

/** A post published before the server recorded dollars: one percentage, on the account. */
const older = (over: Partial<Summary> = {}): Summary => ({
  total_return_pct: -0.0044, max_drawdown_pct: 0.0044, source: 'Hyperliquid Testnet', start: 1795910400, end: 1798502400, trade_count: 2,
  profit_loss: null, initial_capital: null, benchmark_return_pct: null, allocation_return_pct: null,
  ...over,
})

const post = (id: string, over: Partial<Post> = {}): Post => ({
  id, creator: 'alex', title: `Post ${id}`, version: 1, fee_pct: '1', plan: plan(), demo: false, created_at: 1000, theme: 'Crypto',
  activity_label: 'Registered users \u00b7 simulated allocations', simulated_activity: false,
  registered_activity: { follower_count: 0, following_amount: '0.00', remix_count: 0 },
  ...over,
})

describe('reading a replay', () => {
  it('names the outcome from the sign of the server\u2019s own figure', () => {
    expect(outcomeOf(summary())).toBe('lost')
    expect(outcomeOf(summary({ profit_loss: '2.26', allocation_return_pct: 2.26, total_return_pct: 0.0226 }))).toBe('gained')
    expect(outcomeOf(summary({ profit_loss: '0.00', allocation_return_pct: 0, total_return_pct: 0 }))).toBe('level')
    expect(outcomeOf(summary({ trade_count: 0, profit_loss: '0.00', allocation_return_pct: 0, total_return_pct: 0 }))).toBe('idle')
    expect(outcomeOf(older())).toBe('lost')
  })

  it('trusts the exact figure where cents round a small result to zero', () => {
    const tiny: Figures = { ...summary({ profit_loss: '-0.00', allocation_return_pct: -0.004, total_return_pct: -0.00004 }), profit_loss_exact: '-0.00400000' }
    expect(outcomeOf(tiny)).toBe('lost')
    expect(resultWords(tiny, plan())).toEqual({ lead: 'Lost $0.0040', rest: ' on the $100 this rule uses (\u22120.0040% of that $100)', negative: true })
    expect(outcomeOf(summary({ profit_loss: '-0.00', allocation_return_pct: -0.004 }))).toBe('lost')
  })

  it('says a result in dollars on the money the rule uses, with the percentage of that same money', () => {
    expect(resultWords(summary(), plan())).toEqual({ lead: 'Lost $0.44', rest: ' on the $100 this rule uses (\u22120.44% of that $100)', negative: true })
    expect(resultWords(summary({ profit_loss: '18.30', allocation_return_pct: 1.83 }), plan({ amount: '1000' })))
      .toEqual({ lead: 'Gained $18.30', rest: ' on the $1,000 this rule uses (+1.83% of that $1,000)', negative: false })
    expect(resultWords(summary({ profit_loss: '0.00', allocation_return_pct: 0, total_return_pct: 0 }), plan()).lead).toBe('Broke even')
    expect(resultWords(summary({ trade_count: 0 }), plan())).toEqual({ lead: 'Never traded', rest: ' in these days', negative: false })
  })

  it('gives an older post the one percentage it has, against the account it was measured on', () => {
    expect(resultWords(older(), plan())).toEqual({ lead: 'Ended lower', rest: ': \u22120.0044% of the replay\u2019s starting test account', negative: true })
    expect(resultWords(older({ total_return_pct: 0.02, initial_capital: '10000.00' }), plan()).rest).toBe(': +0.020% of the $10,000 test account')
    expect(resultWords(older({ allocation_return_pct: -0.44 }), plan()).rest).toBe(': \u22120.44% of the $100 this rule uses')
  })

  it('names each denominator in words', () => {
    expect(accountWords(summary())).toBe('the $10,000 test account')
    expect(accountWords(older())).toBe('the replay\u2019s starting test account')
    expect(budgetWords(plan({ amount: '250' }))).toBe('the $250 this rule uses')
    expect(dipText(summary({ max_drawdown_pct: 0.269659 }))).toBe('the test account fell 0.27% from its high point')
  })

  it('knows a position that was still open at the end of the window', () => {
    expect(stillOpen(summary({ trade_count: 1, closed_trade_count: 0 }))).toBe(true)
    expect(stillOpen(summary())).toBe(false)
    expect(stillOpen(summary({ trade_count: 0, closed_trade_count: 0 }))).toBe(false)
    expect(stillOpen(older())).toBe(false)
  })

  it('formats windows, trades, small percentages and small amounts', () => {
    expect(windowText(summary())).toBe('2026-11-29 to 2026-12-28')
    expect(tradesText(summary())).toBe('2 trades')
    expect(tradesText(summary({ trade_count: 1 }))).toBe('1 trade')
    expect(finePct(-0.43679813)).toBe('\u22120.44%')
    expect(finePct(-0.04689296)).toBe('\u22120.047%')
    expect(finePct(-0.00436798)).toBe('\u22120.0044%')
    expect(finePct(-4.6892963)).toBe('\u22124.69%')
    expect(finePct(0.269659, false)).toBe('0.27%')
    expect(finePct(0)).toBe('0.00%')
    expect(fineUsd('0.00000052')).toBe('$0.00000052')
    expect(fineUsd('0.00410959')).toBe('$0.0041')
    expect(fineUsd('0.08980967')).toBe('$0.09')
    expect(fineUsd('12.5')).toBe('$12.50')
    expect(fineUsd('0.00000000')).toBe('$0.00')
  })
})

describe('browse', () => {
  const wall = [
    post('loss', { title: 'Catch the bounce', plan: plan({ symbol: 'BTC' }), replay: summary({ allocation_return_pct: -14.5, max_drawdown_pct: 0.33 }) }),
    post('none', { demo: true, creator: 'Sam 02', theme: 'Utilities', replay: null, replay_error: 'Replay not available yet. Retry later.' }),
    post('idle', { is_owner: true, replay: summary({ trade_count: 0, allocation_return_pct: 0, total_return_pct: 0, max_drawdown_pct: 0 }) }),
    post('old', { replay: older({ total_return_pct: 0.9, max_drawdown_pct: 0.2 }) }),
    post('win', { theme: 'Gold', replay: summary({ profit_loss: '2.26', allocation_return_pct: 2.26, total_return_pct: 0.0226, max_drawdown_pct: 0.03 }) }),
  ]
  const ids = (q: Partial<typeof browseDefaults>, following = new Set<string>()) =>
    browse(wall, { ...browseDefaults, ...q }, following).map((p) => p.id)

  it('keeps the server\u2019s order for the newest', () => {
    expect(ids({})).toEqual(['loss', 'none', 'idle', 'old', 'win'])
  })

  it('puts the seeded samples first and drops nobody, each group in the server\u2019s order', () => {
    expect(ids({ order: 'cast' })).toEqual(['none', 'loss', 'idle', 'old', 'win'])
    expect(ids({ order: 'cast', scope: 'people' })).toEqual(['loss', 'idle', 'old', 'win'])
  })

  it('orders by the result on the money each rule uses, never dropping a loser or a post without that figure', () => {
    expect(ids({ order: 'result' })).toEqual(['win', 'idle', 'loss', 'none', 'old'])
  })

  it('orders by the smallest dip, with unreplayed posts last', () => {
    expect(ids({ order: 'calm' })).toEqual(['idle', 'win', 'old', 'loss', 'none'])
  })

  it('searches title, creator, asset and theme', () => {
    expect(ids({ text: 'bounce' })).toEqual(['loss'])
    expect(ids({ text: 'sam' })).toEqual(['none'])
    expect(ids({ text: 'btc' })).toEqual(['loss'])
    expect(ids({ text: 'gold' })).toEqual(['win'])
    expect(matchesText(wall[0]!, '  ')).toBe(true)
  })

  it('filters by who posted, by the server\u2019s theme and by how the replay ended', () => {
    expect(ids({ scope: 'demo' })).toEqual(['none'])
    expect(ids({ scope: 'people' })).toEqual(['loss', 'idle', 'old', 'win'])
    expect(ids({ scope: 'following' }, new Set(['old']))).toEqual(['old'])
    expect(ids({ scope: 'mine' })).toEqual(['idle'])
    expect(ids({ theme: 'Gold' })).toEqual(['win'])
    expect(ids({ outcome: 'lost' })).toEqual(['loss'])
    expect(ids({ outcome: 'gained' })).toEqual(['old', 'win'])
    expect(ids({ outcome: 'idle' })).toEqual(['idle'])
    expect(themesOf(wall)).toEqual(['Crypto', 'Gold', 'Utilities'])
  })

  it('tallies every outcome and the posts that came without a replay', () => {
    expect(tally(wall)).toEqual({ gained: 2, lost: 1, level: 0, idle: 1, unreplayed: 1 })
  })
})

describe('request ids', () => {
  it('keeps one id for an attempt and takes a new one when the details change or the attempt is done', () => {
    let n = 0
    const attempt = attemptIds(() => `id-${++n}`)
    expect(attempt.idFor({ amount: '150' })).toBe('id-1')
    expect(attempt.idFor({ amount: '150' })).toBe('id-1')
    expect(attempt.idFor({ amount: '200' })).toBe('id-2')
    attempt.done()
    expect(attempt.idFor({ amount: '200' })).toBe('id-3')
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

  it('formats fees and durations', () => {
    expect(feeText('1')).toBe('1%')
    expect(feeText('2.50')).toBe('2.5%')
    expect(activeFor(8)).toBe('8 seconds')
    expect(activeFor(1)).toBe('1 second')
    expect(activeFor(7200)).toBe('2 hours')
  })

  it('says the server\u2019s counts and stays quiet when a post carries none', () => {
    expect(followersText({ follower_count: 1, following_amount: '150.00' })).toBe('1 follower with $150.00 of test money')
    expect(followersText({ follower_count: 3, following_amount: '1250.00' })).toBe('3 followers with $1,250.00 of test money')
    expect(followersText({ follower_count: 0, following_amount: '0.00' })).toBe('No followers yet')
    expect(followersText({})).toBeNull()
    expect(remixesText({ remix_count: 1 })).toBe('1 remix')
    expect(remixesText({ remix_count: 3 })).toBe('3 remixes')
    expect(remixesText({ remix_count: 0 })).toBeNull()
  })

  it('describes the copy a follower receives', () => {
    const copy = copyPlan(plan({ mode: 'Testnet', basis: 'instruction', reference: '1650', reference_time: 5, expires_at: 9 }), 250)
    expect(copy).toMatchObject({ amount: '250', mode: 'Simulation', basis: 'utc_open', reference: null, reference_time: null, expires_at: null })
  })

  it('shows a refusal in the server\u2019s own words', () => {
    const said = (status: number, detail: string) => refusal(new ApiError(status, detail, detail), 'You are not following this post.')
    expect(said(409, 'Public version mismatch. Refresh the post'))
      .toBe('You are not following this post. The server says: \u201CPublic version mismatch. Refresh the post\u201D. The post is shown again as it stands now.')
    expect(said(409, 'Following budget exceeded')).toContain('\u201CFollowing budget exceeded\u201D')
    expect(said(404, 'Post not found')).toBe('This post is no longer public. You are not following this post.')
    expect(said(422, 'amount: String should match pattern')).toBe('You are not following this post. amount: String should match pattern')
    expect(refusal(new Error('offline'), 'Nothing was copied.')).toBe('Something went wrong. Nothing was copied. Try again.')
  })
})

/** A seeded example as the server sends it: a fictional audience on top, registered people apart. */
const demo = (id: string, over: Partial<Post> = {}): Post => post(id, {
  demo: true, creator: 'EmberGauge', simulated_activity: true,
  activity_label: 'Fictional creator. Followers, allocations, remixes and fee earnings are simulated.',
  follower_count: 147, following_amount: '49980.00', remix_count: 34, creator_earnings: '111.78', activity_as_of: 1798502400,
  registered_activity: { follower_count: 1, following_amount: '100.00', remix_count: 0 },
  creator_profile: { username: 'EmberGauge', personality: 'Contrarian', bio: 'A bio.', avatar: { initials: 'EG', color: '#7A3020', background: '#F9DFCF', motif: 'pulse' } },
  ...over,
})

describe('audience', () => {
  it('counts only registered people as followers of an example', () => {
    expect(registered(demo('demo-0'))).toEqual({ follower_count: 1, following_amount: '100.00', remix_count: 0 })
    expect(followersText(demo('demo-0'))).toBe('1 follower with $100.00 of test money')
    expect(remixesText(demo('demo-0'))).toBeNull()
    expect(followersText(demo('demo-1', { registered_activity: { follower_count: 0, following_amount: '0.00', remix_count: 2 } }))).toBe('No followers yet')
    expect(remixesText(demo('demo-1', { registered_activity: { follower_count: 0, following_amount: '0.00', remix_count: 2 } }))).toBe('2 remixes')
  })

  it('keeps an example\u2019s fictional audience under the server\u2019s own label, and gives a person\u2019s post none', () => {
    expect(exampleAudience(demo('demo-0'))).toEqual({
      label: 'Fictional creator. Followers, allocations, remixes and fee earnings are simulated.',
      text: '147 followers with $49,980.00, 34 remixes, $111.78 in fees',
      asOf: 1798502400,
    })
    expect(exampleAudience(post('a', { follower_count: 3, following_amount: '300.00', remix_count: 1 }))).toBeNull()
  })

  it('reads a person\u2019s post from its registered totals', () => {
    const p = post('a', { follower_count: 2, following_amount: '250.00', remix_count: 1, registered_activity: { follower_count: 2, following_amount: '250.00', remix_count: 1 } })
    expect(followersText(p)).toBe('2 followers with $250.00 of test money')
    expect(remixesText(p)).toBe('1 remix')
  })
})

describe('signatures', () => {
  const curve = Array.from({ length: 2880 }, (_, i) => ({ time: 1000 + i * 900, price: 100 + (i % 7), equity: 10000 }))
  const trades = [{ time: 1000 + 648_000 }, { time: 1000 + 2_592_000 + 50 }] as never
  const replay = { curve, trades, start: 1000, end: 1000 + 2_592_000 } as never

  it('maps every entry the server knows onto an opening the drawing has', () => {
    expect(openingOf({ op: 'drop', value: 3 })).toBe('drop')
    expect(openingOf({ op: 'bounce', value: 3 })).toBe('drop')
    expect(openingOf({ op: 'breakout', period: 14 })).toBe('above_sma')
    expect(openingOf({ op: 'rsi_recovery', value: 30 })).toBe('rsi_above')
    expect(openingOf({ op: 'friday' })).toBe('volume')
    expect(openingOf({ op: 'all', children: [{ op: 'rsi_below', value: 30 }, { op: 'volume', value: 2 }] })).toBe('rsi_below')
    expect(openingOf({ op: 'any', children: [] })).toBe('now')
  })

  it('says how a rule begins', () => {
    expect(entryKind({ op: 'now' })).toBe('now')
    expect(entryKind({ op: 'rsi_below', value: 30 })).toBe('fall')
    expect(entryKind({ op: 'bounce', value: 3 })).toBe('fall')
    expect(entryKind({ op: 'above_sma', period: 14 })).toBe('strength')
    expect(entryKind({ op: 'rsi_recovery', value: 30 })).toBe('strength')
    expect(entryKind({ op: 'volume', value: 2 })).toBe('signal')
  })

  it('picks observed prices without averaging them, and places each trade in the period', () => {
    const seen = seenIn(replay)
    expect(seen.prices).toHaveLength(240)
    expect(seen.prices[0]).toBe(100)
    expect(seen.prices[1]).toBe(100 + (12 % 7))
    expect(seen.acted).toEqual([0.25, 1])
  })

  it('draws from the summary alone until the full replay is read, and from the observed prices after', () => {
    const p = post('a', { replay: summary({ entry_count: 1, benchmark_return_pct: -0.04 }) })
    const rough = signatureSpec(p)
    expect(rough).toMatchObject({ id: 'a', side: 'buy', entry: 'drop', holdMinutes: 5, acted: [0.5] })
    expect(rough.outcome).toBeCloseTo(-0.0043679813)
    expect(rough.prices).toHaveLength(12)
    expect(rough.prices![0]).toBeGreaterThan(rough.prices![11]!)

    const seen = seenIn(replay)
    const full = signatureSpec(p, seen)
    expect(full.prices).toBe(seen.prices)
    expect(full.acted).toBe(seen.acted)
    expect(full.outcome).toBe(rough.outcome)
    expect({ id: full.id, entry: full.entry, holdMinutes: full.holdMinutes }).toEqual({ id: rough.id, entry: rough.entry, holdMinutes: rough.holdMinutes })
  })

  it('starts the first loop of a rule that acts at once at the beginning, and ends a rule that never traded without an outcome', () => {
    const p = post('b', { plan: plan({ entry: { op: 'now' }, installments: 4 }), replay: summary({ entry_count: 4 }) })
    expect(signatureSpec(p).acted).toEqual([0, 0.25, 0.5, 0.75])
    const idle = post('c', { replay: summary({ trade_count: 0, entry_count: 0, profit_loss: '0.00', allocation_return_pct: 0, total_return_pct: 0 }) })
    expect(signatureSpec(idle)).toMatchObject({ acted: [], outcome: null })
  })

  it('gives a post without a replay, and a private draft, the rule alone', () => {
    expect(signatureSpec(post('d'))).toEqual({ id: 'd', side: 'buy', entry: 'drop', holdMinutes: 5 })
    expect(draftSpec({ strategy_id: 's1', plan: plan({ side: 'sell', entry: { op: 'friday' } }) })).toEqual({ id: 's1', side: 'sell', entry: 'volume', holdMinutes: 5 })
  })
})

describe('dealing the wall', () => {
  const posts = [
    post('a', { theme: 'Crypto', replay: summary() }),
    demo('demo-1', { theme: 'Utilities', plan: plan({ entry: { op: 'now' }, exit_minutes: 43200 }), replay: summary({ profit_loss: '2.26', allocation_return_pct: 2.26, total_return_pct: 0.0226 }) }),
    post('b', { theme: 'Crypto', plan: plan({ entry: { op: 'above_sma', period: 14 }, exit_minutes: 43200 }) }),
    post('c', { theme: undefined, replay: summary({ trade_count: 0 }) }),
  ]
  const ids = (piles: ReturnType<typeof deal>) => piles.map((pile) => [pile.name, pile.posts.map((p) => p.id)])

  it('leaves the wall whole when nothing is dealt', () => {
    expect(ids(deal(posts, 'none'))).toEqual([['', ['a', 'demo-1', 'b', 'c']]])
    expect(deal([], 'none')).toEqual([])
  })

  it('deals by how a rule begins, in a fixed order, keeping each post\u2019s place in its pile', () => {
    expect(ids(deal(posts, 'entry'))).toEqual([['Acts at once', ['demo-1']], ['Waits for a fall', ['a', 'c']], ['Waits for strength', ['b']]])
  })

  it('deals by how the replay ended, with losses and posts without a replay kept', () => {
    expect(ids(deal(posts, 'result'))).toEqual([
      ['Gained in the replay', ['demo-1']], ['Lost in the replay', ['a']], ['Never traded in the replay', ['c']], ['No replay yet', ['b']],
    ])
  })

  it('deals by hold, shortest first, and by theme', () => {
    expect(ids(deal(posts, 'hold'))).toEqual([['Holds for 5 minutes', ['a', 'c']], ['Holds for 30 days', ['demo-1', 'b']]])
    expect(ids(deal(posts, 'theme'))).toEqual([['No theme', ['c']], ['Crypto', ['a', 'b']], ['Utilities', ['demo-1']]])
  })

  it('never drops a post', () => {
    for (const by of ['theme', 'entry', 'hold', 'result'] as const) expect(deal(posts, by).flatMap((pile) => pile.posts)).toHaveLength(posts.length)
  })
})
