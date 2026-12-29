import { describe, expect, it } from 'vitest'
import { INVESTOR_NAMES, QUOTES, pickQuote, quotesFor } from './quotes'
import type { InvestorKey, QuoteTopic } from './quotes'

const KEYS = Object.keys(INVESTOR_NAMES) as InvestorKey[]
const TOPICS: QuoteTopic[] = [
  'patience', 'risk', 'value', 'discipline', 'humility', 'independence', 'learning', 'diversification', 'data', 'horizon', 'simplicity',
]

describe('quote data', () => {
  it('covers the seven listed investors with at least six quotes each', () => {
    expect(KEYS).toEqual(['buffett', 'munger', 'dalio', 'soros', 'lynch', 'simons', 'wood'])
    for (const key of KEYS) expect(quotesFor(key).length, key).toBeGreaterThanOrEqual(6)
    expect(QUOTES.every((q) => KEYS.includes(q.investor))).toBe(true)
  })

  it('gives every quote a unique, stable id', () => {
    const ids = QUOTES.map((q) => q.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const q of QUOTES) expect(q.id).toMatch(new RegExp(`^${q.investor}-\\d{2}$`))
    expect(quotesFor('buffett')[0]?.id).toBe('buffett-01')
  })

  it('gives every quote a source, a plausible year and a topic', () => {
    for (const q of QUOTES) {
      expect(q.source.trim().length, q.id).toBeGreaterThan(5)
      expect(Number.isInteger(q.year), q.id).toBe(true)
      expect(q.year, q.id).toBeGreaterThanOrEqual(1950)
      expect(q.year, q.id).toBeLessThanOrEqual(2026)
      expect(q.topics.length, q.id).toBeGreaterThanOrEqual(1)
      expect(q.topics.length, q.id).toBeLessThanOrEqual(3)
      expect(new Set(q.topics).size, q.id).toBe(q.topics.length)
      expect(q.topics.every((t) => TOPICS.includes(t)), q.id).toBe(true)
      if (q.url !== undefined) expect(q.url, q.id).toMatch(/^https:\/\/\S+$/)
    }
  })

  it('keeps every quote short and tidy', () => {
    const texts = QUOTES.map((q) => q.text)
    expect(new Set(texts).size).toBe(texts.length)
    for (const q of QUOTES) {
      expect(q.text.length, q.id).toBeGreaterThan(10)
      expect(q.text.length, q.id).toBeLessThanOrEqual(240)
      expect(q.text, q.id).toBe(q.text.trim())
      expect(q.text, q.id).not.toMatch(/\s{2,}|\n/)
    }
  })
})

describe('picking a quote', () => {
  it('draws only from the chosen investor', () => {
    for (const key of KEYS) {
      for (const r of [0, 0.37, 0.999]) expect(pickQuote(key, { random: () => r })?.investor).toBe(key)
    }
  })

  it('uses the injected random source', () => {
    const own = quotesFor('munger')
    expect(pickQuote('munger', { random: () => 0 })).toBe(own[0])
    expect(pickQuote('munger', { random: () => 0.999 })).toBe(own[own.length - 1])
    expect(pickQuote('munger', { random: () => 1 })).toBe(own[own.length - 1])
    expect(pickQuote('munger', { random: () => 0.5 })).toBe(own[Math.floor(own.length / 2)])
  })

  it('prefers the requested topic when the investor has quotes on it', () => {
    const risky = quotesFor('buffett').filter((q) => q.topics.includes('risk'))
    expect(risky.length).toBeGreaterThan(0)
    for (const r of [0, 0.5, 0.999]) {
      expect(pickQuote('buffett', { topic: 'risk', random: () => r })?.topics).toContain('risk')
    }
  })

  it('falls back to all of the investor\u2019s quotes when none match the topic', () => {
    expect(quotesFor('wood').some((q) => q.topics.includes('diversification'))).toBe(false)
    const picked = pickQuote('wood', { topic: 'diversification', random: () => 0 })
    expect(picked).toBe(quotesFor('wood')[0])
  })

  it('avoids quotes already seen until all have been shown', () => {
    const own = quotesFor('simons')
    const seen: string[] = []
    for (let i = 0; i < own.length; i++) {
      const next = pickQuote('simons', { seen, random: () => 0 })!
      expect(seen).not.toContain(next.id)
      seen.push(next.id)
    }
    expect(new Set(seen)).toEqual(new Set(own.map((q) => q.id)))
    expect(pickQuote('simons', { seen, random: () => 0 })).toBe(own[0])
  })

  it('applies seen within the requested topic', () => {
    const onTopic = quotesFor('lynch').filter((q) => q.topics.includes('horizon'))
    expect(onTopic.length).toBeGreaterThan(1)
    const picked = pickQuote('lynch', { topic: 'horizon', seen: onTopic.slice(0, 1).map((q) => q.id), random: () => 0 })
    expect(picked).toBe(onTopic[1])
    const again = pickQuote('lynch', { topic: 'horizon', seen: onTopic.map((q) => q.id), random: () => 0 })
    expect(again).toBe(onTopic[0])
  })

  it('draws from everyone for an unknown or missing investor', () => {
    expect(quotesFor('John Bogle')).toBe(QUOTES)
    expect(quotesFor(null)).toBe(QUOTES)
    expect(quotesFor(undefined)).toBe(QUOTES)
    expect(quotesFor('')).toBe(QUOTES)
    expect(pickQuote('John Bogle', { random: () => 0 })).toBe(QUOTES[0])
    expect(pickQuote(undefined, { random: () => 0.999 })).toBe(QUOTES[QUOTES.length - 1])
    const investors = new Set(QUOTES.map((_, i) => pickQuote(null, { random: () => i / QUOTES.length })?.investor))
    expect(investors.size).toBe(KEYS.length)
  })
})
