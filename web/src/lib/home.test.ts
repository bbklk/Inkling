import { describe, expect, it } from 'vitest'
import type { Idea, Plan, Strategy } from '@/api/types'
import { MARKS_FROM, MARKS_TO, MAX_MARKS, along, homeLine, markPlaces, markState, marksLine, place } from './home'

const idea = (over: Partial<Idea> = {}): Idea => ({
  idea_id: 'i1', request_id: 'r1', text: 'If ETH drops 3% today, buy $100 of it.', intent: 'Conditional Order', created_at: 1000,
  understood: {}, answers: {}, question: { field: 'basis', question: 'Measure the drop from which price?', options: ['UTC open', 'Instruction price'] },
  ...over,
})

const plan = (over: Partial<Plan> = {}): Plan => ({
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Simulation', entry: { op: 'drop', value: 3 }, basis: 'utc_open', reference: null,
  reference_time: null, expires_at: null, exit_minutes: 5, stop_pct: null, take_pct: null, installments: 1, interval_days: 7, ...over,
})

const strategy = (over: Partial<Strategy> = {}): Strategy => ({
  request_id: 'r', strategy_id: 's1', version: 1, idea_id: 'i1', original_idea: 'If ETH drops 3% today, buy $100 of it.', thesis: 'ETH buy', status: 'READY',
  plan: plan(), assumptions: [], data_sources: [], confirmation: null, execution_readiness: null, created_at: 1010, ...over,
})

const biotech = idea({ idea_id: 'i2', text: 'Biotech is going to be massive.', created_at: 2000, question: { field: 'focus', question: 'How would you like exposure?', options: ['A fund'] } })
const SENTENCE = 'Buy $100 of ETH if it drops 3% from today\u2019s UTC open.'

describe('markState', () => {
  it('keeps a draft in pencil and separates what runs from what has stopped', () => {
    expect(markState('READY', 'Simulation')).toBe('open')
    expect(markState('AWAITING_CONFIRMATION', 'Testnet')).toBe('open')
    expect(markState('ACTIVE', 'Simulation')).toBe('running')
    expect(markState('MONITORING', 'Testnet')).toBe('running')
    expect(markState('PAUSED', 'Simulation')).toBe('stopped')
    expect(markState('CLOSED', 'Simulation')).toBe('stopped')
    expect(markState('SOMETHING_NEW', 'Simulation')).toBe('stopped')
  })
})

describe('homeLine: the marks', () => {
  it('is empty for a reader who has written nothing', () => {
    expect(homeLine([], [])).toEqual({ marks: [], total: 0, current: null })
  })

  it('marks an idea still being asked about in pencil, named with its words, status and time in UTC', () => {
    const { marks } = homeLine([biotech], [])
    expect(marks).toEqual([{
      key: 'idea-i2', kind: 'idea', to: '/idea/i2', title: 'Biotech is going to be massive.', status: 'Waiting for your answer', state: 'open', matter: 'pencil', written: 2000,
      name: 'Idea: \u201CBiotech is going to be massive\u201D. Waiting for your answer. Written 1970-01-01 00:33 UTC.',
    }])
    expect(homeLine([idea({ question: null })], []).marks[0]!.status).toBe('Ready for strategies')
  })

  it('cuts a very long idea short in the name of its link, and nowhere else', () => {
    const long = 'word '.repeat(80).trim()
    const { marks, current } = homeLine([idea({ text: long })], [])
    expect(marks[0]!.name.startsWith('Idea: \u201Cword word')).toBe(true)
    expect(marks[0]!.name).toContain('\u2026\u201D. Waiting for your answer.')
    expect(marks[0]!.name.length).toBeLessThan(220)
    expect(marks[0]!.title).toBe(long)
    expect(current!.words).toBe(long)
  })

  it('gives an idea with one draft one pencil mark that leads to the draft', () => {
    const { marks, total } = homeLine([idea()], [strategy()])
    expect(total).toBe(1)
    expect(marks[0]).toMatchObject({ key: 'idea-i1', kind: 'drafts', to: '/strategy/s1', title: 'If ETH drops 3% today, buy $100 of it.', status: 'Draft, not started', matter: 'pencil', written: 1000 })
    expect(marks[0]!.name).toBe('Idea: \u201CIf ETH drops 3% today, buy $100 of it\u201D. Draft, not started. Written 1970-01-01 00:16 UTC.')
  })

  it('gives an idea with several drafts one mark, not one for each proposal, and leads to the idea', () => {
    const drafts = ['a', 'b', 'c'].map((id) => strategy({ strategy_id: id }))
    const { marks, total } = homeLine([idea()], drafts)
    expect(total).toBe(1)
    expect(marks[0]).toMatchObject({ key: 'idea-i1', kind: 'drafts', to: '/idea/i1', status: '3 drafts, none started', matter: 'pencil' })
    // The one draft the reader went on to change is the way back.
    const worked = homeLine([idea()], [drafts[0]!, strategy({ strategy_id: 'b', version: 2 }), drafts[2]!])
    expect(worked.marks[0]).toMatchObject({ key: 'idea-i1', to: '/strategy/b', status: '3 drafts, none started' })
  })

  it('marks every started strategy in ink and lets it stand for its idea and that idea\u2019s other drafts', () => {
    const { marks, total } = homeLine([idea()], [strategy({ strategy_id: 'a', status: 'ACTIVE' }), strategy({ strategy_id: 'b' }), strategy({ strategy_id: 'c', status: 'CLOSED', created_at: 1020 })])
    expect(total).toBe(2)
    expect(marks.map((m) => [m.key, m.kind, m.matter, m.state, m.to])).toEqual([
      ['strategy-a', 'strategy', 'ink', 'running', '/strategy/a'],
      ['strategy-c', 'strategy', 'ink', 'stopped', '/strategy/c'],
    ])
    expect(marks[0]!.name).toBe(`Strategy: ${SENTENCE} Watching the price. Simulation. Written 1970-01-01 00:16 UTC.`)
    expect(marks[0]!.title).toBe(SENTENCE)
    // Where it runs is part of the status, so a sentence with dollars in it is never read as real money.
    expect(marks[0]!.status).toBe('Watching the price \u00b7 Simulation')
    expect(homeLine([], [strategy({ status: 'MONITORING', plan: plan({ mode: 'Testnet' }) })]).marks[0]!.status).toBe('Filled. Position open \u00b7 Hyperliquid testnet')
  })

  it('marks a draft that has no idea of the reader behind it', () => {
    const { marks } = homeLine([], [strategy({ strategy_id: 'taken', idea_id: undefined, original_idea: 'Somebody else\u2019s rule' })])
    expect(marks[0]).toMatchObject({ key: 'strategy-taken', kind: 'strategy', matter: 'pencil', state: 'open', status: 'Draft \u00b7 Simulation', to: '/strategy/taken' })
  })

  it('runs oldest first, and puts what has no time last in the server\u2019s order without inventing one', () => {
    const { marks } = homeLine(
      [biotech, idea({ idea_id: 'i9', text: 'No time on this one', created_at: undefined, question: null })],
      [strategy({ strategy_id: 'old', idea_id: 'x', status: 'ACTIVE', created_at: undefined }), strategy({ strategy_id: 'dated', idea_id: 'y', status: 'ACTIVE', created_at: 5 })],
    )
    expect(marks.map((m) => m.key)).toEqual(['strategy-dated', 'idea-i2', 'idea-i9', 'strategy-old'])
    expect(marks[2]!.name).toBe('Idea: \u201CNo time on this one\u201D. Ready for strategies.')
    expect(marks[2]!.written).toBeNull()
  })

  it('keeps only the latest marks past the limit and still counts them all', () => {
    const many = Array.from({ length: MAX_MARKS + 5 }, (_, i) => strategy({ strategy_id: `s${i}`, idea_id: `i${i}`, status: 'ACTIVE', created_at: 100 + i }))
    const { marks, total } = homeLine([], many)
    expect(total).toBe(MAX_MARKS + 5)
    expect(marks).toHaveLength(MAX_MARKS)
    expect(marks[0]!.key).toBe('strategy-s5')
    expect(marks.at(-1)!.key).toBe(`strategy-s${MAX_MARKS + 4}`)
  })
})

describe('homeLine: the current thing', () => {
  it('is nothing for a reader with nothing in progress', () => {
    expect(homeLine([], []).current).toBeNull()
    expect(homeLine([idea()], [strategy({ status: 'ACTIVE' })]).current).toBeNull()
    expect(homeLine([], [strategy({ status: 'CLOSED' })]).current).toBeNull()
  })

  it('is the most recent idea still being asked about, in the reader\u2019s own words', () => {
    const { current } = homeLine([idea(), biotech], [])
    expect(current).toEqual({
      key: 'idea-i2', to: '/idea/i2', words: 'Biotech is going to be massive.', what: 'an idea', written: 2000, action: 'Continue this idea',
      note: 'Waiting for your answer: How would you like exposure?',
    })
    expect(homeLine([idea({ question: null })], []).current!.note).toBe('Ready for strategies.')
  })

  it('is the draft of the latest idea when that idea has exactly one', () => {
    const { current } = homeLine([idea(), idea({ idea_id: 'i0', text: 'Older thought', created_at: 900 })], [strategy()])
    expect(current).toEqual({
      key: 'idea-i1', to: '/strategy/s1', words: 'If ETH drops 3% today, buy $100 of it.', what: 'a draft', written: 1000, action: 'Open this draft',
      note: `A draft for Simulation, not running: ${SENTENCE}`,
    })
  })

  it('sends the reader to the idea when it has several drafts and none was chosen', () => {
    const { current } = homeLine([idea()], ['a', 'b', 'c'].map((id) => strategy({ strategy_id: id })))
    expect(current).toMatchObject({ key: 'idea-i1', to: '/idea/i1', what: 'drafts', action: 'Compare the drafts', note: '3 drafts to compare. None is running.' })
  })

  it('prefers whatever was written last, and is never something already started', () => {
    expect(homeLine([idea(), biotech], [strategy()]).current!.key).toBe('idea-i2')
    const later = homeLine([idea(), biotech], [strategy(), strategy({ strategy_id: 'run', idea_id: 'z', status: 'ACTIVE', created_at: 3000 })])
    expect(later.marks.at(-1)!.key).toBe('strategy-run')
    expect(later.current!.key).toBe('idea-i2')
  })

  it('is always one of the pencil marks, also when the line shows only the latest', () => {
    for (const [ideas, strategies] of [[[idea(), biotech], [strategy()]], [[idea()], [strategy()]], [[], [strategy({ idea_id: undefined })]]] as [Idea[], Strategy[]][]) {
      const { marks, current } = homeLine(ideas, strategies)
      expect(marks.find((m) => m.key === current!.key)?.matter).toBe('pencil')
    }
    const crowded = homeLine([idea({ created_at: 1 })], Array.from({ length: 30 }, (_, i) => strategy({ strategy_id: `s${i}`, idea_id: `x${i}`, status: 'ACTIVE', created_at: 100 + i })))
    expect(crowded.current!.key).toBe('idea-i1')
    expect(crowded.marks.some((m) => m.key === 'idea-i1')).toBe(false)
  })
})

describe('markPlaces', () => {
  it('spreads the marks evenly, in order, and leaves the far end for today', () => {
    expect(markPlaces(0)).toEqual([])
    expect(markPlaces(1)[0]).toBeCloseTo((MARKS_FROM + MARKS_TO) / 2)
    for (const n of [2, 5, MAX_MARKS]) {
      const at = markPlaces(n)
      expect(at).toHaveLength(n)
      expect(at[0]!).toBeGreaterThan(MARKS_FROM)
      expect(at.at(-1)!).toBeLessThan(MARKS_TO)
      const steps = at.slice(1).map((v, i) => v - at[i]!)
      for (const step of steps) expect(step).toBeCloseTo(steps[0]!)
    }
  })
})

describe('place and along', () => {
  it('places unit points in a box', () => {
    expect(place([[0, 0], [0.5, 1], [1, 0.5]], { x: 10, y: 20, w: 100, h: 40 })).toEqual([[10, 20], [60, 60], [110, 40]])
  })

  it('finds a point a share of the way along, held at both ends', () => {
    const points = [[0, 0], [10, 10], [20, 0]] as const
    expect(along(points, 0)).toEqual([0, 0])
    expect(along(points, 0.25)).toEqual([5, 5])
    expect(along(points, 1)).toEqual([20, 0])
    expect(along(points, 7)).toEqual([20, 0])
    expect(along(points, -1)).toEqual([0, 0])
    expect(along([], 0.5)).toEqual([0, 0])
    expect(along([[3, 4]], 0.5)).toEqual([3, 4])
  })
})

describe('marksLine', () => {
  it('says what the marks are and never a number the server did not give', () => {
    expect(marksLine(0, 0)).toBe('Your ideas will sit on it, oldest first. The far end is today.')
    expect(marksLine(3, 3)).not.toContain('Showing')
    expect(marksLine(16, 21)).toContain('Showing the latest 16 of 21.')
  })
})
