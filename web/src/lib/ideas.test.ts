import { describe, expect, it } from 'vitest'
import type { Activity, Idea, Plan, Proposal, Strategy } from '@/api/types'
import {
  awayEvents, closedField, distinctAssets, eventText, exitGap, fitOf, headlineTitle, intentWords, orderProposals, sourceWords,
  sideGap, strategiesFor, understoodSlots, unfinishedIdeas, usableHeadlines,
} from './ideas'

const idea = (over: Partial<Idea> = {}): Idea => ({
  idea_id: 'i1', request_id: 'r1', text: 'If ETH drops 3% today, buy $100 of it.', intent: 'Conditional Order', created_at: 1000,
  understood: { intent: 'Conditional Order', symbol: 'ETH', amount: '100', drop_pct: 3, side: 'buy', today: true, source: 'Rules' },
  answers: {}, question: { field: 'basis', question: 'Measure the drop from which price?', options: ['UTC open', 'Instruction price'] },
  ...over,
})

const plan = (over: Partial<Plan> = {}): Plan => ({
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Simulation', entry: { op: 'drop', value: 3 }, basis: 'utc_open', reference: null,
  reference_time: null, expires_at: null, exit_minutes: 5, stop_pct: null, take_pct: null, installments: 1, interval_days: 7, ...over,
})

const strategy = (over: Partial<Strategy> = {}): Strategy => ({
  request_id: 'r', strategy_id: 's1', version: 1, original_idea: 'If ETH drops 3% today, buy $100 of it.', thesis: 'ETH buy', status: 'READY',
  plan: plan(), assumptions: [], data_sources: [], confirmation: null, execution_readiness: null, created_at: 1010, ...over,
})

const vague = idea({
  idea_id: 'i2', text: 'I think Anthropic is overvalued.', intent: 'Company Opinion', created_at: 2000,
  understood: { intent: 'Company Opinion', symbol: null, amount: null, drop_pct: null, side: null, today: false, source: 'Rules' },
  question: { field: 'focus', question: 'What does overvalued mean to you?', options: ['Valuation watch'] },
})

describe('understoodSlots', () => {
  it('reads a clear instruction as known values and lists the open question', () => {
    const slots = understoodSlots(idea())
    expect(slots.map((s) => [s.label, s.value])).toEqual([
      ['Asset', 'ETH'], ['Direction', 'Buy'], ['Amount', '$100'], ['Drop', '3%'], ['When', 'Today only'], ['Measured from', null],
    ])
    expect(slots.filter((s) => s.value).every((s) => s.from === 'words')).toBe(true)
  })

  it('leaves asset, direction and amount open for a vague view', () => {
    expect(understoodSlots(vague).map((s) => [s.label, s.value])).toEqual([
      ['Asset', null], ['Direction', null], ['Amount', null], ['Approach', null],
    ])
  })

  it('shows answers as known and prefers them over what was read', () => {
    const slots = understoodSlots(idea({ answers: { basis: 'UTC open', amount: '$20', mode: 'Testnet' }, question: null }))
    expect(slots.find((s) => s.key === 'amount')).toMatchObject({ value: '$20', from: 'answer' })
    expect(slots.find((s) => s.key === 'basis')).toMatchObject({ label: 'Measured from', value: 'UTC open', from: 'answer' })
    expect(slots.find((s) => s.key === 'mode')).toMatchObject({ label: 'Runs on', value: 'Testnet' })
    expect(slots.some((s) => s.value === null)).toBe(false)
  })

  it('keeps a free-text amount as written when it holds no number', () => {
    expect(understoodSlots(idea({ answers: { amount: 'a little' } })).find((s) => s.key === 'amount')?.value).toBe('a little')
  })
})

describe('strategiesFor', () => {
  it('matches on the original words and on time', () => {
    const list = [strategy(), strategy({ strategy_id: 's0', created_at: 900 }), strategy({ strategy_id: 's9', original_idea: 'Other words' })]
    expect(strategiesFor(idea(), [idea()], list).map((s) => s.strategy_id)).toEqual(['s1'])
  })

  it('gives each of two ideas with the same words its own strategies', () => {
    const first = idea()
    const second = idea({ idea_id: 'i9', created_at: 3000 })
    const list = [strategy({ strategy_id: 'early', created_at: 1500 }), strategy({ strategy_id: 'late', created_at: 3005 })]
    expect(strategiesFor(first, [first, second], list).map((s) => s.strategy_id)).toEqual(['early'])
    expect(strategiesFor(second, [first, second], list).map((s) => s.strategy_id)).toEqual(['late'])
  })

  it('prefers the idea id the API puts on a strategy, even after an edit moved its time', () => {
    const first = idea()
    const second = idea({ idea_id: 'i9', created_at: 3000 })
    const edited = { ...strategy({ strategy_id: 'edited', created_at: 3500 }), idea_id: first.idea_id }
    const other = { ...strategy({ strategy_id: 'other', created_at: 3600 }), idea_id: 'i9' }
    expect(strategiesFor(first, [first, second], [edited, other]).map((s) => s.strategy_id)).toEqual(['edited'])
    expect(strategiesFor(second, [first, second], [edited, other]).map((s) => s.strategy_id)).toEqual(['other'])
  })

  it('lists ideas without strategies, newest first', () => {
    const done = idea()
    const older = idea({ idea_id: 'i3', text: 'Biotech is going to be massive.', created_at: 1500 })
    expect(unfinishedIdeas([done, older, vague], [strategy()]).map((i) => i.idea_id)).toEqual(['i2', 'i3'])
  })
})

describe('orderProposals', () => {
  it('puts the chosen approach first and is stable otherwise', () => {
    const list = [strategy({ strategy_id: 'b', thesis: 'QQQ proxy' }), strategy({ strategy_id: 'a', thesis: 'AMZN proxy' }), strategy({ strategy_id: 'w', thesis: 'Valuation watch' })]
    expect(orderProposals(list, 'valuation watch').map((s) => s.strategy_id)).toEqual(['w', 'a', 'b'])
    expect(orderProposals(list, undefined).map((s) => s.strategy_id)).toEqual(['a', 'b', 'w'])
  })
})

describe('fitOf', () => {
  it('calls the named asset direct', () => {
    expect(fitOf(plan(), idea())).toMatchObject({ kind: 'direct', standIn: false, label: 'Direct' })
  })

  it('calls anything the reader did not name a proxy and says so', () => {
    const fit = fitOf(plan({ symbol: 'AMZN', side: 'sell' }), vague)
    expect(fit).toMatchObject({ kind: 'proxy', standIn: true, label: 'Proxy' })
    expect(fit.text).toContain('You did not name AMZN')
  })

  it('keeps watch only apart, and still names the stand-in', () => {
    const fit = fitOf(plan({ symbol: 'AMZN', mode: 'Watch' }), vague)
    expect(fit.kind).toBe('watch')
    expect(fit.text).toContain('Nothing is bought or sold')
    expect(fit.text).toContain('You did not name AMZN')
    expect(fitOf(plan({ mode: 'Watch' }), idea()).text).not.toContain('did not name')
  })

  it('treats an asset given as an answer as named', () => {
    expect(fitOf(plan({ symbol: 'BTC' }), idea({ understood: { symbol: null }, answers: { symbol: 'btc' } })).kind).toBe('direct')
  })
})

describe('headlines', () => {
  it('drops the repeated publisher from a title', () => {
    expect(headlineTitle({ title: 'ETH holds its range - Reuters', source: 'Reuters' })).toBe('ETH holds its range')
    expect(headlineTitle({ title: 'A - B', source: 'Reuters' })).toBe('A - B')
  })

  it('keeps only dated headlines with a secure link', () => {
    const news = [
      { title: 'Good', source: 'Reuters', url: 'https://example.com/a', published_at: 10 },
      { title: 'No link', source: 'Reuters', published_at: 10 },
      { title: 'Plain http', source: 'Reuters', url: 'http://example.com/b', published_at: 10 },
      { title: 'Script', source: 'Reuters', url: 'javascript:alert(1)', published_at: 10 },
      { title: 'Undated', source: 'Reuters', url: 'https://example.com/c' },
    ]
    expect(usableHeadlines(news).map((h) => h.title)).toEqual(['Good'])
    expect(usableHeadlines(undefined)).toEqual([])
  })
})

describe('words', () => {
  it('names intents and sources plainly', () => {
    expect(intentWords('Conditional Order')).toBe('an instruction with a condition')
    expect(intentWords('Something New')).toBe('something new')
    expect(sourceWords('Rules')).toContain('No language model')
    expect(sourceWords('Agno')).toContain('language model')
    expect(sourceWords(undefined)).toContain('not reported')
  })

  it('describes events without jargon', () => {
    const event = (over: Partial<Activity>): Activity => ({ cursor: 1, time: 1, type: 'READY', ...over })
    expect(eventText(event({ version: 1 }))).toBe('A draft strategy was written')
    expect(eventText(event({ version: 3 }))).toBe('Version 3 was saved as a draft')
    expect(eventText(event({ type: 'FILLED' }))).toBe('An order filled')
    expect(eventText(event({ type: 'SOMETHING_NEW' }))).toBe('Something new')
  })

  it('only closes the field whose answers are a fixed set', () => {
    expect(closedField('mode')).toBe(true)
    expect(closedField('amount')).toBe(false)
  })
})

describe('awayEvents', () => {
  it('keeps the first batch of a session and never counts the sign-up', () => {
    const first: Activity[] = [{ cursor: 1, time: 1, type: 'REGISTERED' }, { cursor: 2, time: 2, type: 'FILLED', strategy_id: 's1' }]
    expect(awayEvents('session-a', first).map((e) => e.cursor)).toEqual([2])
    expect(awayEvents('session-a', []).map((e) => e.cursor)).toEqual([2])
    expect(awayEvents('session-a', [{ cursor: 3, time: 3, type: 'READY' }]).map((e) => e.cursor)).toEqual([2])
    expect(awayEvents('session-b', [{ cursor: 9, time: 9, type: 'REGISTERED' }])).toEqual([])
  })
})

describe('exitGap', () => {
  it('speaks up when the plan does not keep the exit that was answered', () => {
    expect(exitGap('After 5 minutes', plan({ symbol: 'SPY', exit_minutes: 43200 }))).toBe('You answered \u201cAfter 5 minutes\u201d, but this one exits after 30 days.')
    expect(exitGap('After 5 minutes', plan({ exit_minutes: 5 }))).toBeNull()
    expect(exitGap('At a 3% stop or time limit', plan({ exit_minutes: 43200 }))).toBeNull()
    expect(exitGap('After 5 minutes', plan({ mode: 'Watch', exit_minutes: 43200 }))).toBeNull()
    expect(exitGap(undefined, plan())).toBeNull()
  })
})

describe('sideGap', () => {
  it('names the assumed direction only when none was given', () => {
    expect(sideGap(vague, plan({ symbol: 'AMZN', side: 'sell' }))).toBe('You did not say whether to buy or sell. This one assumes you would sell.')
    expect(sideGap(idea(), plan())).toBeNull()
    expect(sideGap(idea({ understood: { side: null }, answers: { side: 'Buy' } }), plan())).toBeNull()
    expect(sideGap(vague, plan({ mode: 'Watch' }))).toBeNull()
  })
})

describe('distinctAssets', () => {
  it('lists each asset once', () => {
    const assets: Proposal[] = [
      { title: 'Valuation watch', rationale: '', plan: plan({ symbol: 'AMZN', mode: 'Watch' }) },
      { title: 'AMZN proxy', rationale: '', plan: plan({ symbol: 'AMZN' }) },
      { title: 'QQQ proxy', rationale: '', plan: plan({ symbol: 'QQQ' }) },
    ]
    expect(distinctAssets(assets).map((a) => a.plan.symbol)).toEqual(['AMZN', 'QQQ'])
  })
})
