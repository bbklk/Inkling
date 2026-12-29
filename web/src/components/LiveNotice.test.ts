import { describe, expect, it } from 'vitest'
import type { Activity } from '@/api/types'
import { tell } from './LiveNotice'

const event = (fields: Partial<Activity>): Activity => ({ cursor: 1, time: 0, type: 'FILLED', ...fields })

describe('the live notice', () => {
  it('says what a fill bought or sold, at what price and where', () => {
    const buy = event({ side: 'buy', quantity: '0.0129', price: '1543.22', symbol: 'ETH' })
    expect(tell(buy, 'simulated', false)).toBe('bought 0.0129 ETH at $1,543.22 with test money')
    expect(tell(buy, 'testnet', false)).toBe('bought 0.0129 ETH at $1,543.22 on the testnet')
  })

  it('says neither test money nor testnet when it does not know where the order ran', () => {
    expect(tell(event({ side: 'sell', quantity: '1', price: '10', symbol: 'ETH' }), 'unknown', false)).toBe('sold 1 ETH at $10.00')
    expect(tell(event({}), 'unknown', false)).toBe('filled')
  })

  it('tells a fill that ended the position as one piece of news', () => {
    const sell = event({ side: 'sell', quantity: '0.0129', price: '1550', symbol: 'ETH' })
    expect(tell(sell, 'simulated', true)).toBe('sold 0.0129 ETH at $1,550.00 with test money, closing its position')
  })

  it('marks a partial fill as partial', () => {
    expect(tell(event({ type: 'PARTIALLY_FILLED', side: 'buy', quantity: '0.005', price: '1500', symbol: 'ETH' }), 'testnet', false)).toBe('partly bought 0.005 ETH at $1,500.00 on the testnet')
  })

  it('does not call a watch alert a closed position', () => {
    expect(tell(event({ type: 'CLOSED', action: 'alert' }), 'unknown', false)).toBe('met its condition. It only watches, so nothing was traded')
    expect(tell(event({ type: 'CLOSED' }), 'simulated', false)).toBe('closed its position')
  })

  it('does not assume a refused or expired rule was going to buy', () => {
    expect(tell(event({ type: 'REJECTED' }), 'testnet', false)).toBe('was refused, and nothing was traded')
    expect(tell(event({ type: 'EXPIRED' }), 'simulated', false)).toBe('expired without trading')
  })
})
