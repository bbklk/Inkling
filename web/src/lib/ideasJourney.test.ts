import { describe, expect, it } from 'vitest'
import type { Idea } from '@/api/types'
import { CHOICE, FAN, fanRows, journeySteps, lookFor, routeLayout, stageSize, supersedes } from './ideasJourney'

const ask = (field: string, question: string, options: string[]) => ({ field, question, options })
const base = { idea_id: 'i1', text: 'I want to buy ETH when everyone panics.', intent: 'expression', understood: {}, answers: {}, question: null } as unknown as Idea
const step = (field: string, answer: string, revision: number, more: Record<string, unknown> = {}) => ({
  step_id: `s-${field}-${revision}`, field, answer, revision, valid: true, question: ask(field, `About ${field}?`, [answer, 'Other']), ...more,
})

describe('journeySteps from the server\'s steps', () => {
  it('lists the valid steps in the order they were answered', () => {
    const idea = { ...base, idea_revision: 2, steps: [step('amount', '$20', 2), step('focus', 'Oversold', 1)], question: ask('mode', 'Where should it run?', ['Simulation', 'Watch']) } as unknown as Idea
    const route = journeySteps(idea)
    expect(route.map((s) => [s.field, s.answer])).toEqual([['focus', 'Oversold'], ['amount', '$20']])
    expect(route[0]?.id).toBe('s-focus-1')
    expect(route[0]?.question?.options).toEqual(['Oversold', 'Other'])
    expect(route[0]?.label).toBeTruthy()
  })

  it('leaves out steps the server has invalidated', () => {
    const idea = { ...base, idea_revision: 4, steps: [
      step('focus', 'Oversold', 1, { valid: false, invalidated_at_revision: 3, reason: 'focus changed' }),
      step('amount', '$20', 2, { valid: false, invalidated_at_revision: 3 }),
      step('focus', 'Heavy selling', 3),
    ] } as unknown as Idea
    expect(journeySteps(idea).map((s) => [s.field, s.answer])).toEqual([['focus', 'Heavy selling']])
  })

  it('shows one node for a field answered twice: the latest valid answer', () => {
    const idea = { ...base, steps: [step('focus', 'Oversold', 1), step('amount', '$20', 2), step('focus', 'Heavy selling', 3)] } as unknown as Idea
    const route = journeySteps(idea)
    expect(route.filter((s) => s.field === 'focus')).toHaveLength(1)
    expect(route.find((s) => s.field === 'focus')?.answer).toBe('Heavy selling')
  })

  it('keeps a replaced answer in its place, with the question it was first asked with', () => {
    // As the server reports a changed amount: the old step is marked replaced, the new one comes last and carries no question.
    const idea = { ...base, idea_revision: 4, steps: [
      step('focus', 'Oversold', 1),
      step('amount', '$20', 2, { valid: false, invalidated_at_revision: 4, reason: 'replaced', question: ask('amount', 'How much simulated capital?', ['$20', '$50', '$100']) }),
      step('mode', 'Simulation', 3),
      step('amount', '$50', 4, { question: null }),
    ], question: ask('exit', 'When should it end?', ['After 5 minutes']) } as unknown as Idea
    const route = journeySteps(idea)
    expect(route.map((s) => [s.field, s.answer])).toEqual([['focus', 'Oversold'], ['amount', '$50'], ['mode', 'Simulation']])
    expect(route[1]?.question?.options).toEqual(['$20', '$50', '$100'])
    expect(route[1]?.id).toBe('s-amount-4')
  })

  it('never shows the question that is still open as an answered node', () => {
    const idea = { ...base, steps: [step('focus', 'Oversold', 1), step('amount', '$20', 2)], question: ask('amount', 'How much?', ['$20', '$50']) } as unknown as Idea
    expect(journeySteps(idea).map((s) => s.field)).toEqual(['focus'])
  })

  it('uses the question remembered in this browser when a step carries none', () => {
    const idea = { ...base, steps: [step('focus', 'Oversold', 1, { question: null })] } as unknown as Idea
    const seen = { focus: ask('focus', 'Which signal?', ['Oversold', 'Opening shock']) }
    expect(journeySteps(idea, seen)[0]?.question?.question).toBe('Which signal?')
    expect(journeySteps(idea)[0]?.question).toBeNull()
  })

  it('is an empty route for a new idea', () => {
    expect(journeySteps({ ...base, idea_revision: 0, steps: [] } as unknown as Idea)).toEqual([])
  })
})

describe('journeySteps without steps from the server', () => {
  it('follows the order the questions were asked in', () => {
    const idea = { ...base, answers: { amount: '$20', focus: 'Oversold' } } as unknown as Idea
    const seen = { focus: ask('focus', 'Which signal?', ['Oversold']), amount: ask('amount', 'How much?', ['$20']) }
    expect(journeySteps(idea, seen).map((s) => s.field)).toEqual(['focus', 'amount'])
    expect(journeySteps(idea, seen)[1]?.question?.question).toBe('How much?')
  })

  it('leaves out what was read from the words and what is still asked', () => {
    const idea = {
      ...base, understood: { mode: 'Simulation' }, answers: { mode: 'Simulation', amount: '$50', side: 'Buy' },
      question: ask('side', 'Buy or sell?', ['Buy', 'Sell']),
    } as unknown as Idea
    expect(journeySteps(idea).map((s) => s.field)).toEqual(['amount'])
  })
})

describe('supersedes', () => {
  it('refuses an older revision over a newer one and accepts everything else', () => {
    expect(supersedes({ idea_revision: 2 }, { idea_revision: 3 })).toBe(false)
    expect(supersedes({ idea_revision: 3 }, { idea_revision: 3 })).toBe(true)
    expect(supersedes({ idea_revision: 4 }, { idea_revision: 3 })).toBe(true)
    expect(supersedes({ idea_revision: 1 }, undefined)).toBe(true)
    expect(supersedes({}, { idea_revision: 3 })).toBe(true)
  })
})

describe('routeLayout', () => {
  it('starts one stride in and moves the frontier on by one short stride for each answer', () => {
    const none = routeLayout(1180, 0, 110)
    const one = routeLayout(1180, 1, 110)
    const four = routeLayout(1180, 4, 110)
    expect(none.frontier).toBe(110)
    expect(one.frontier - none.frontier).toBe(110)
    // An answered step is a node where its question stood.
    expect(one.nodes).toEqual([none.frontier])
    expect(four.nodes).toEqual([110, 220, 330, 440])
    expect(four.frontier).toBe(550)
  })

  it('closes the earlier nodes up when the route would run out of room, and keeps room for the choices', () => {
    const width = 1180
    const long = routeLayout(width, 12, 110)
    expect(long.gap).toBeLessThan(110)
    expect(long.gap).toBeGreaterThanOrEqual(56)
    expect(long.frontier + FAN + CHOICE).toBeLessThanOrEqual(width + 12)
    expect(long.nodes[1]! - long.nodes[0]!).toBe(long.gap)
  })

  it('still gives a usable layout before the width is known', () => {
    const layout = routeLayout(0, 3)
    expect(layout.gap).toBeGreaterThanOrEqual(40)
    expect(layout.nodes).toHaveLength(3)
  })
})

describe('fanRows and stageSize', () => {
  it('spreads the choices evenly around the route', () => {
    expect(fanRows(1, 152)).toEqual([152])
    expect(fanRows(2, 152, 44)).toEqual([130, 174])
    const four = fanRows(4, 152, 44)
    expect(four[0]! + four[3]!).toBe(2 * 152)
    expect(four[1]! - four[0]!).toBe(44)
  })

  it('keeps the route at about 62% of the stage for a short question', () => {
    const size = stageSize(3, 40, 48)
    expect(size.height).toBeLessThanOrEqual(300)
    expect(size.route / size.height).toBeGreaterThan(0.58)
    expect(size.route / size.height).toBeLessThan(0.66)
  })

  it('holds the route and the question still between a short question with two choices and one with four', () => {
    expect(stageSize(2, 36, 56).route).toBe(stageSize(4, 36, 56).route)
    expect(stageSize(2, 36, 56).lift).toBe(stageSize(4, 36, 56).lift)
    // The question clears the person's head and the top choice.
    expect(stageSize(4, 36, 56).lift).toBeGreaterThanOrEqual(56 + 14)
    expect(stageSize(4, 36, 56).lift).toBeGreaterThanOrEqual(1.5 * 44 + 30)
  })

  it('grows for a long question and a long list rather than letting them overlap', () => {
    const tall = stageSize(5, 120, 56)
    expect(tall.route).toBeGreaterThan(stageSize(3, 40, 56).route)
    expect(tall.height - tall.route).toBeGreaterThanOrEqual(2 * 44 + 34)
  })
})

describe('lookFor', () => {
  const looks = ['reader', 'owner', 'hunter', 'skeptic'] as const
  it('takes the person from the last word of the method', () => {
    expect(lookFor('The Pattern Hunter', looks, 'reader')).toBe('hunter')
    expect(lookFor('The Patient Owner', looks, 'reader')).toBe('owner')
  })
  it('falls back to the reader', () => {
    expect(lookFor('Something new', looks, 'reader')).toBe('reader')
    expect(lookFor(null, looks, 'reader')).toBe('reader')
  })
})
