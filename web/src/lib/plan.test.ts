import { describe, expect, it } from 'vitest'
import type { Plan } from '@/api/types'
import { conditionText, describeDiff, dropOf, exitText, planText } from './plan'

const plan: Plan = {
  symbol: 'ETH', side: 'buy', amount: '100', mode: 'Testnet', entry: { op: 'drop', value: 3, period: 14, children: [] },
  basis: 'utc_open', reference: null, reference_time: null, expires_at: 1798588800, exit_minutes: 5, stop_pct: null, take_pct: null,
  installments: 1, interval_days: 7,
}

describe('plan wording', () => {
  it('never rounds an amount to the dollar', () => {
    // Halving $25 gives $12.50; the sentence and the written difference say so.
    expect(planText({ ...plan, amount: '12.5' })).toBe('Buy $12.50 of ETH if it drops 3% from today\u2019s UTC open.')
    expect(describeDiff('amount', '25', '12.5', 'utc_open')).toEqual({ label: 'Size', before: '$25', after: '$12.50' })
    expect(planText({ ...plan, amount: '1000' })).toBe('Buy $1,000 of ETH if it drops 3% from today\u2019s UTC open.')
  })

  it('reads a conditional order as one sentence', () => {
    expect(planText(plan)).toBe('Buy $100 of ETH if it drops 3% from today\u2019s UTC open.')
    expect(exitText(plan)).toBe('Sell after 5 minutes')
  })

  it('never implies a purchase in watch mode', () => {
    expect(planText({ ...plan, mode: 'Watch' })).toBe('Watch ETH and tell me if it drops 3% from today\u2019s UTC open.')
  })

  it('joins grouped conditions with the right word', () => {
    const both = { op: 'all' as const, children: [{ op: 'drop' as const, value: 3 }, { op: 'rsi_below' as const, value: 30, period: 14 }] }
    expect(conditionText(both, 'instruction')).toBe('if it drops 3% from the price when you wrote the idea and if RSI(14) is below 30')
    expect(conditionText({ ...both, op: 'any' }, 'utc_open')).toContain(' or ')
  })

  it('exposes the drop value only for a plain drop rule', () => {
    expect(dropOf(plan)).toBe(3)
    expect(dropOf({ ...plan, entry: { op: 'now' } })).toBeNull()
  })

  it('describes a version difference in plain words', () => {
    const d = describeDiff('entry', { op: 'drop', value: 3 }, { op: 'drop', value: 5 }, 'utc_open')
    expect(d).toEqual({ label: 'Trigger', before: 'if it drops 3% from today\u2019s UTC open', after: 'if it drops 5% from today\u2019s UTC open' })
    expect(describeDiff('stop_pct', null, 3, 'utc_open').before).toBe('none')
  })
})
