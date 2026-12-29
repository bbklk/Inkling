import { describe, expect, it } from 'vitest'
import { startingFlags } from './flags'

describe('startingFlags', () => {
  it('leaves both previews off and unoffered when nothing asks for them', () => {
    expect(startingFlags('', null, undefined)).toEqual({ journeyPaths: false, figures: false, offered: false })
  })

  it('turns both on when the address asks for the preview', () => {
    expect(startingFlags('?preview=on', null, undefined)).toEqual({ journeyPaths: true, figures: true, offered: true })
  })

  it('lets the address switch one of the two', () => {
    const flags = startingFlags('?preview=on&figures=off', null, undefined)
    expect(flags.journeyPaths).toBe(true)
    expect(flags.figures).toBe(false)
    expect(flags.offered).toBe(true)
  })

  it('keeps what this browser chose last time', () => {
    const stored = JSON.stringify({ journeyPaths: true, figures: false })
    const flags = startingFlags('', stored, undefined)
    expect(flags.journeyPaths).toBe(true)
    expect(flags.figures).toBe(false)
    expect(flags.offered).toBe(true)
  })

  it('lets the address win over what was stored, and off means off', () => {
    const stored = JSON.stringify({ journeyPaths: true, figures: true })
    const flags = startingFlags('?preview=off', stored, 'on')
    expect(flags.journeyPaths).toBe(false)
    expect(flags.figures).toBe(false)
  })

  it('ignores a stored value it cannot read', () => {
    expect(startingFlags('', '{not json', undefined)).toEqual({ journeyPaths: false, figures: false, offered: false })
  })
})
