import { describe, expect, it } from 'vitest'
import type { Activity, Idea, Plan, Proposal, Strategy } from '@/api/types'
import {
  answersKey, closedField, distinctAssets, draftText, eventText, exitGap, figures, findParts, fitOf, headlineTitle, intentWords,
  lastWaiting, modeNote, newsSince, orderProposals, proposalRequestId, questionParts, rowFor, segments, sideGap, sourceWords,
  strategiesFor, understoodSlots, unfinishedIdeas, usableHeadlines, voiceSize, type ReplayRow,
} from './ideas'

/** What the server returns as `understood`, in the order it lists the parts. */
const read = (over: Record<string, unknown> = {}): Idea['understood'] => ({
  intent: 'Market Opinion', expression: null, theme: null, symbol: null, amount: null, drop_pct: null, side: null, today: false,
  mode: null, testnet_eligible: false, source: 'Rules', thesis: '', ...over,
})

const idea = (over: Partial<Idea> = {}): Idea => ({
  idea_id: 'i1', request_id: 'r1', text: 'If ETH drops 3% today, buy $100 of it.', intent: 'Conditional Order', created_at: 1000,
  understood: read({ intent: 'Conditional Order', symbol: 'ETH', amount: '100', drop_pct: 3, side: 'buy', today: true }),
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
  understood: read({ intent: 'Company Opinion' }),
  question: { field: 'focus', question: 'What does overvalued mean to you?', options: ['Valuation watch'] },
})

describe('understoodSlots', () => {
  it('lists what was read in the order the server lists it, then the open question', () => {
    const slots = understoodSlots(idea())
    expect(slots.map((s) => [s.label, s.value])).toEqual([
      ['Asset', 'ETH'], ['Amount', '$100'], ['Drop', '3%'], ['Direction', 'Buy'], ['When', 'Today only'], ['Measured from', null],
    ])
    expect(slots.filter((s) => s.value).every((s) => s.from === 'words')).toBe(true)
  })

  it('leaves asset, direction and amount open for a vague view', () => {
    expect(understoodSlots(vague).map((s) => [s.label, s.value])).toEqual([
      ['Asset', null], ['Amount', null], ['Direction', null], ['Approach', null],
    ])
  })

  it('shows answers as known and prefers them over what was read', () => {
    const slots = understoodSlots(idea({ answers: { basis: 'UTC open', amount: '$20', mode: 'Testnet' }, question: null }))
    expect(slots.find((s) => s.key === 'amount')).toMatchObject({ value: '$20', from: 'answer' })
    expect(slots.find((s) => s.key === 'basis')).toMatchObject({ label: 'Measured from', value: 'UTC open', from: 'answer' })
    expect(slots.find((s) => s.key === 'mode')).toMatchObject({ label: 'Runs on', value: 'Testnet', from: 'answer' })
    expect(slots.some((s) => s.value === null)).toBe(false)
  })

  it('keeps a free-text amount as written when it holds no number', () => {
    expect(understoodSlots(idea({ answers: { amount: 'a little' } })).find((s) => s.key === 'amount')?.value).toBe('a little')
  })

  it('shows a place to run that was read from the words as understood, not as an answer or an open part', () => {
    const simulated = idea({
      text: 'Simulate buying $50 of ETH now', understood: read({ symbol: 'ETH', amount: '50', mode: 'Simulation' }), answers: { mode: 'Simulation' },
      question: { field: 'side', question: 'What is your instinct?', options: ['Buy', 'Sell'] },
    })
    const slots = understoodSlots(simulated)
    expect(slots.find((s) => s.key === 'mode')).toEqual({ key: 'mode', label: 'Runs on', value: 'Simulation', from: 'words' })
    expect(slots.filter((s) => s.value === null).map((s) => s.key)).toEqual(['side'])
    // Once the reader picks another place, it is their answer.
    expect(understoodSlots({ ...simulated, answers: { mode: 'Watch' } }).find((s) => s.key === 'mode')).toMatchObject({ value: 'Watch', from: 'answer' })
    // With neither, nothing about the place is listed until the server asks.
    expect(understoodSlots(idea()).some((s) => s.key === 'mode')).toBe(false)
  })
})

describe('findParts', () => {
  const marked = (text: string, understood: Record<string, unknown>) =>
    findParts(text, read(understood)).map((p) => [p.key, text.slice(p.start, p.end)])

  it('finds each returned part in the sentence, in the order the server lists them', () => {
    expect(marked('If ETH drops 3% today, buy $100 of it.', { symbol: 'ETH', amount: '100', drop_pct: 3, side: 'buy', today: true })).toEqual([
      ['symbol', 'ETH'], ['amount', '$100'], ['drop', '3%'], ['side', 'buy'], ['when', 'today'],
    ])
  })

  it('reads Chinese wording, with or without spaces', () => {
    expect(marked('如果 ETH 今天跌 3%，就买入 100 美元', { symbol: 'ETH', amount: '100', drop_pct: 3, side: 'buy', today: true })).toEqual([
      ['symbol', 'ETH'], ['amount', '100 美元'], ['drop', '3%'], ['side', '买入'], ['when', '今天'],
    ])
    expect(marked('以太坊跌5%的时候买入50刀', { symbol: 'ETH', amount: '50', drop_pct: 5, side: 'buy' })).toEqual([
      ['symbol', '以太坊'], ['amount', '50刀'], ['drop', '5%'], ['side', '买入'],
    ])
  })

  it('reads full-width characters as the server does and points back at the original text', () => {
    const text = '如果ＥＴＨ跌３％，买入＄１００'
    expect(marked(text, { symbol: 'ETH', amount: '100', drop_pct: 3, side: 'buy' })).toEqual([
      ['symbol', 'ＥＴＨ'], ['amount', '＄１００'], ['drop', '３％'], ['side', '买入'],
    ])
  })

  it('tells repeated numbers apart by what is written around them', () => {
    // 100 is the amount only where it is written as money; 3 is the drop only where it is a percentage.
    expect(marked('If ETH falls 100 points or 3%, buy $100, not 3 times.', { symbol: 'ETH', amount: '100', drop_pct: 3, side: 'buy' })).toEqual([
      ['symbol', 'ETH'], ['amount', '$100'], ['drop', '3%'], ['side', 'buy'],
    ])
    // The same percentage twice: the one next to the word for falling is the drop.
    const twice = 'Take 5% profit, and buy $20 of ETH if it drops 5%.'
    const drop = findParts(twice, read({ symbol: 'ETH', amount: '20', drop_pct: 5, side: 'buy' })).find((p) => p.key === 'drop')!
    expect(drop.start).toBe(twice.lastIndexOf('5%'))
    // An amount that only appears as a bare number is not marked at all.
    expect(marked('Buy 100 ETH worth of dip at 3%', { symbol: 'ETH', amount: '100', side: 'buy' })).toEqual([['symbol', 'ETH'], ['side', 'Buy']])
  })

  it('never marks a part the server did not return', () => {
    expect(marked('If ETH drops 3% today, buy $100 of it.', {})).toEqual([])
    expect(marked('If ETH drops 3% today, buy $100 of it.', { symbol: 'ETH', today: false })).toEqual([['symbol', 'ETH']])
    expect(findParts('Buy $20 of ETH now', null)).toEqual([])
  })

  it('leaves out a part whose words are not in the sentence, and never marks inside another word', () => {
    expect(marked('I think Anthropic is overvalued.', { symbol: 'AMZN', side: 'sell' })).toEqual([])
    expect(marked('Something ethereal about method', { symbol: 'ETH' })).toEqual([])
    expect(marked('A short-term view: sell $50 of BTC', { symbol: 'BTC', amount: '50', side: 'sell' })).toEqual([
      ['symbol', 'BTC'], ['amount', '$50'], ['side', 'sell'],
    ])
    expect(marked('I want some Ethereum', { symbol: 'ETH' })).toEqual([['symbol', 'Ethereum']])
  })

  it('marks where the reader said to only watch or to simulate', () => {
    expect(marked('Watch ETH and tell me if it drops 5%', { symbol: 'ETH', drop_pct: 5, side: 'watch', mode: 'Watch' })).toEqual([
      ['symbol', 'ETH'], ['drop', '5%'], ['side', 'Watch'],
    ])
    expect(marked('Simulate buying $50 of ETH now', { symbol: 'ETH', amount: '50', mode: 'Simulation' })).toEqual([
      ['symbol', 'ETH'], ['amount', '$50'], ['mode', 'Simulate'],
    ])
  })

  it('cuts the sentence into plain and marked stretches that add up to the original', () => {
    const text = 'If ETH drops 3% today, buy $100 of it.'
    const parts = findParts(text, read({ symbol: 'ETH', amount: '100', drop_pct: 3, side: 'buy', today: true }))
    const cut = segments(text, parts)
    expect(cut.map((s) => s.text).join('')).toBe(text)
    expect(cut.filter((s) => s.part).map((s) => [s.text, s.order])).toEqual([['ETH', 0], ['3%', 2], ['today', 4], ['buy', 3], ['$100', 1]])
    expect(segments(text, [])).toEqual([{ text }])
  })
})

describe('voiceSize', () => {
  it('sets a short thought large and a long one small, counting Chinese characters as wide', () => {
    expect(voiceSize('If ETH drops 3% today, buy $100 of it.')).toBe('l')
    expect(voiceSize('如果 ETH 今天跌 3%，就买入 100 美元')).toBe('l')
    expect(voiceSize('x'.repeat(120))).toBe('m')
    expect(voiceSize('字'.repeat(40))).toBe('m')
    expect(voiceSize('x'.repeat(400))).toBe('s')
  })
})

describe('strategiesFor', () => {
  it('uses the link the server puts on a strategy, whatever its words or time say', () => {
    const first = idea()
    const second = idea({ idea_id: 'i9', created_at: 3000 })
    const edited = strategy({ strategy_id: 'edited', created_at: 3500, idea_id: first.idea_id })
    const other = strategy({ strategy_id: 'other', created_at: 3600, idea_id: 'i9' })
    const reworded = strategy({ strategy_id: 'reworded', original_idea: 'Other words', created_at: 5, idea_id: first.idea_id })
    expect(strategiesFor(first, [first, second], [edited, other, reworded]).map((s) => s.strategy_id)).toEqual(['edited', 'reworded'])
    expect(strategiesFor(second, [first, second], [edited, other, reworded]).map((s) => s.strategy_id)).toEqual(['other'])
  })

  it('never matches a linked strategy on its words', () => {
    const elsewhere = strategy({ strategy_id: 'elsewhere', idea_id: 'another-idea' })
    expect(strategiesFor(idea(), [idea()], [elsewhere])).toEqual([])
  })

  it('still finds rows saved before the link existed, on the original words and on time', () => {
    const list = [strategy(), strategy({ strategy_id: 's0', created_at: 900 }), strategy({ strategy_id: 's9', original_idea: 'Other words' })]
    expect(strategiesFor(idea(), [idea()], list).map((s) => s.strategy_id)).toEqual(['s1'])
    // Two ideas with the same words each keep their own unlinked rows.
    const first = idea()
    const second = idea({ idea_id: 'i9', created_at: 3000 })
    const old = [strategy({ strategy_id: 'early', created_at: 1500 }), strategy({ strategy_id: 'late', created_at: 3005 })]
    expect(strategiesFor(first, [first, second], old).map((s) => s.strategy_id)).toEqual(['early'])
    expect(strategiesFor(second, [first, second], old).map((s) => s.strategy_id)).toEqual(['late'])
  })

  it('lists ideas without strategies, newest first', () => {
    const done = idea()
    const older = idea({ idea_id: 'i3', text: 'Biotech is going to be massive.', created_at: 1500 })
    expect(unfinishedIdeas([done, older, vague], [strategy({ idea_id: 'i1' })]).map((i) => i.idea_id)).toEqual(['i2', 'i3'])
  })
})

describe('proposalRequestId', () => {
  const answered = idea({ answers: { basis: 'UTC open', mode: 'Simulation', exit: 'After 5 minutes' }, question: null })

  it('is the same on every ask for the same idea, answers and investor', () => {
    const id = proposalRequestId(answered, { investor: 'Jim Simons' })
    expect(proposalRequestId({ ...answered }, { investor: 'Jim Simons' })).toBe(id)
    // The order the answers were given in does not matter.
    expect(proposalRequestId({ ...answered, answers: { exit: 'After 5 minutes', mode: 'Simulation', basis: 'UTC open' } }, { investor: 'Jim Simons' })).toBe(id)
    // Profile fields that do not change what is proposed do not change it either.
    expect(proposalRequestId(answered, { investor: 'Jim Simons', experience: 'new', philosophy: 'ignored unless Custom' })).toBe(id)
    expect(id.startsWith('proposals-i1-')).toBe(true)
    expect(id.length).toBeLessThanOrEqual(100)
    expect(proposalRequestId({ idea_id: 'f'.repeat(32), answers: {} }, null).length).toBeLessThanOrEqual(100)
  })

  it('changes only when an answer, the investor or their own approach changes', () => {
    const id = proposalRequestId(answered, { investor: 'Jim Simons' })
    expect(proposalRequestId({ ...answered, answers: { ...answered.answers, basis: 'Instruction price' } }, { investor: 'Jim Simons' })).not.toBe(id)
    expect(proposalRequestId(answered, { investor: 'Warren Buffett' })).not.toBe(id)
    expect(proposalRequestId(answered, {})).not.toBe(id)
    expect(proposalRequestId({ ...answered, idea_id: 'i2' }, { investor: 'Jim Simons' })).not.toBe(id)
    const own = proposalRequestId(answered, { investor: 'Custom', philosophy: 'Buy fear' })
    expect(proposalRequestId(answered, { investor: 'Custom', philosophy: 'Buy fear' })).toBe(own)
    expect(proposalRequestId(answered, { investor: 'Custom', philosophy: 'Sell greed' })).not.toBe(own)
  })

  it('reads the answers the same way whatever their order', () => {
    expect(answersKey({ b: '2', a: '1' })).toBe(answersKey({ a: '1', b: '2' }))
    expect(answersKey(undefined)).toBe(answersKey({}))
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

describe('welcome back', () => {
  const events: Activity[] = [
    { cursor: 1, time: 1, type: 'REGISTERED' }, { cursor: 2, time: 2, type: 'FILLED', strategy_id: 's1' }, { cursor: 3, time: 3, type: 'READY' },
    { cursor: 4, time: 4, type: 'CLOSED' },
  ]

  it('counts what was waiting on arrival and never the sign-up', () => {
    expect(newsSince(events, 0, 3).map((e) => e.cursor)).toEqual([2, 3])
    expect(newsSince([events[0]!], 0, 1)).toEqual([])
  })

  it('leaves out what the server was already told was seen, and what happened after arrival', () => {
    expect(newsSince(events, 2, 3).map((e) => e.cursor)).toEqual([3])
    expect(newsSince(events, 3, 3)).toEqual([])
    expect(newsSince(events, 0, 1)).toEqual([])
  })

  it('takes the mark from the server, or from the newest event of an older response', () => {
    expect(lastWaiting({ since_last_visit: events, since_last_visit_cursor: 9 })).toBe(9)
    expect(lastWaiting({ since_last_visit: events })).toBe(4)
    expect(lastWaiting({ since_last_visit: [] })).toBe(0)
  })
})

describe('replay figures', () => {
  const row = (over: Partial<ReplayRow> = {}): ReplayRow => ({
    title: 'ETH buy', rationale: '', strategy_id: null, version: null, symbol: 'ETH', mode: 'Simulation', amount: '100', side: 'buy',
    entry: { op: 'drop', value: 3 }, error: null, trigger_days: 11, trade_count: 2, profit_loss: '-0.44', allocation_return_pct: -0.4368,
    benchmark_price_return_pct: -4.689, total_return_pct: -0.0044, ...over,
  })

  it('writes a candidate as a sentence without deciding what a drop is measured from', () => {
    expect(draftText(row())).toBe('Buy $100 of ETH if it drops 3%.')
    expect(draftText(row({ entry: { op: 'now' }, side: 'sell', amount: '20.5' }))).toBe('Sell $20.50 of ETH right away.')
    expect(draftText(row({ mode: 'Watch' }))).toBe('Watch ETH and tell me if it drops 3%.')
  })

  it('leads with money and names what a percentage is a share of', () => {
    const f = figures(row())
    expect(f).toMatchObject({ conditional: true, met: 11, fills: '2 fills', result: '\u2212$0.44', resultValue: -0.44 })
    expect(f.ofBudget).toBe('\u22120.44% of the $100 it sets aside')
    expect(f.asset).toBe('ETH itself moved \u22124.69%')
    expect(f.ofAccount).toBeNull()
  })

  it('prefers the more exact figures when the server sends them', () => {
    const f = figures(row({
      account_impact_usd: '0.35584818', allocation_usd: '100.00', allocation_return_pct: 0.35584818, portfolio_return_pct: 0.00355848,
      entry_count: 1, exit_count: 0, round_trip_count: 0, fill_count: 1, position_status: 'open', requested_hold_minutes: 43200,
      actual_hold_minutes: null, elapsed_hold_minutes: 39270, holding_note: 'Open at the last sampled close.', entry: { op: 'now' },
    }))
    expect(f).toMatchObject({ conditional: false, fills: '1 buy, still held at the end', result: '+$0.36', resultValue: 0.35584818 })
    expect(f.ofBudget).toBe('+0.36% of the $100 it sets aside')
    expect(f.ofAccount).toBe('+0.004% of the whole test account')
    expect(figures(row({ profit_loss: '0.02', portfolio_return_pct: 0.0002 })).ofAccount).toBeNull()
    expect(f.held).toBe('Still held after 27 days, of the 30 days asked for')
    expect(f.holding).toBe('Open at the last sampled close.')

    const closed = figures(row({ entry_count: 1, exit_count: 1, round_trip_count: 1, fill_count: 2, position_status: 'closed', requested_hold_minutes: 43200, actual_hold_minutes: 14400, holding_rounded_up: true }))
    expect(closed.fills).toBe('1 buy, 1 sell')
    expect(closed.held).toBe('10 days, rounded up to the next price bar. It was asked to hold for 30 days')
  })

  it('shows no money for a plan that only watches or never filled', () => {
    expect(figures(row({ mode: 'Watch', trade_count: 0, profit_loss: '0.00' }))).toMatchObject({ fills: 'None, it only watches', result: null, ofBudget: null })
    expect(figures(row({ trade_count: 0, trigger_days: 0, profit_loss: '0.00' }))).toMatchObject({ fills: 'None', result: null, met: 0 })
  })

  it('takes a row only for the same strategy and the same version', () => {
    const rows = [row({ strategy_id: 's1', version: 1 }), row({ strategy_id: 's2', version: 3 })]
    expect(rowFor(rows, { strategy_id: 's1', version: 1 })).toBe(rows[0])
    expect(rowFor(rows, { strategy_id: 's1', version: 2 })).toBeNull()
    expect(rowFor(rows, { strategy_id: 's2', version: 3 })).toBe(rows[1])
    expect(rowFor(undefined, { strategy_id: 's1', version: 1 })).toBeNull()
  })
})

describe('questions', () => {
  it('says what each place to run means for the choices the server sent, and what cannot be changed later', () => {
    const offered = modeNote(['Testnet', 'Simulation', 'Watch'], true)
    expect(Object.keys(offered.meanings)).toEqual(['Testnet', 'Simulation', 'Watch'])
    expect(offered.meanings.Testnet).toContain('Hyperliquid test exchange')
    expect(offered.later).toContain('cannot be switched to the testnet later')
    expect(offered.later).toContain('ready again when you confirm')
    expect(offered.rewrite).toBe(false)

    // Only the choices the server sent are explained: nothing is added or hidden here.
    const closed = modeNote(['Simulation', 'Watch'], false)
    expect(Object.keys(closed.meanings)).toEqual(['Simulation', 'Watch'])
    expect(closed.later).toContain('can run as a simulation or be watched')
    expect(closed.later).toContain('explicit ETH order')
    expect(closed.later).toContain('cannot be switched')
    expect(closed.rewrite).toBe(true)

    // An older server does not say whether the wording qualifies: nothing is claimed about why.
    expect(modeNote(['Simulation', 'Watch'], undefined).later).not.toContain('ETH order')
    expect(modeNote(['Simulation', 'Watch'], true).rewrite).toBe(false)
    // No explanation is invented for a place this page does not know.
    expect(modeNote(['Paper'], false).meanings).toEqual({})
  })

  it('keeps a long question whole and finds where the asking starts', () => {
    expect(questionParts('Where should it run?')).toEqual({ lead: null, ask: 'Where should it run?' })
    const long = 'Your simulation holds only cash ($10,000.00). There are no open positions and market exposure is $0.00. The SPY comparison is hypothetical. How much exposure should the hypothetical SPY comparison use?'
    const parts = questionParts(long)
    expect(parts.ask).toBe('How much exposure should the hypothetical SPY comparison use?')
    expect(`${parts.lead} ${parts.ask}`).toBe(long)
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
