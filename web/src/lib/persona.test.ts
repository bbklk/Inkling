import { afterEach, describe, expect, it } from 'vitest'
import {
  BEND_NAMES, DROP_SCENE, FIELDS, INVESTORS, OWN_APPROACH, PHILOSOPHIES, QUESTIONS, STRETCH_POINTS, WORDS_LIMIT, adoptCatalogue, answeredCount,
  cardStyle, dateLine, dayKey, emblemOf, emblemPath, firstUnanswered, forgetCatalogue, investorChoices, investorKey, isStep, lensOf, linePoints,
  nextStep, ownWords, philosophyKey, portray, profileCode, readAnswers, sentence, serialOf, suggestedInvestor, wordsOf, type Answers, type Catalogue,
} from './persona'

const full: Answers = {
  experience: 'regular', assets: '10k_100k', goal: 'test', philosophy: 'Find patterns in data.', reaction: 'wait', investor: 'Jim Simons',
}
const mine = 'I buy what I understand and hold it for years.'

/** The catalogue as GET /api/investors returned it on 2026-12-29, in the server's order. */
const catalogue: Catalogue = [
  { id: 'buffett', lens: 'The Patient Owner', investor: 'Warren Buffett', description: 'Check how much cash the business can distribute after maintaining its competitive advantage.' },
  { id: 'custom', lens: 'The Independent', investor: 'Custom', description: 'Evaluate this proposal against your stated investment philosophy.' },
  { id: 'dalio', lens: 'The Architect', investor: 'Ray Dalio', description: 'Look for shared exposure to surprises in growth, inflation and financing conditions.' },
  { id: 'lynch', lens: 'The Explorer', investor: 'Peter Lynch', description: 'Follow the product from a customer observation to the company that earns the profit.' },
  { id: 'munger', lens: 'The Skeptic', investor: 'Charlie Munger', description: 'Work backwards from a permanent loss and identify the assumptions that would cause it.' },
  { id: 'simons', lens: 'The Pattern Hunter', investor: 'Jim Simons', description: 'Specify a falsifiable signal, its reference price and a separate period for verification.' },
  { id: 'soros', lens: 'The Contrarian', investor: 'George Soros', description: 'Trace how investor expectations could change financing conditions and the underlying business.' },
  { id: 'wood', lens: 'The Futurist', investor: 'Cathie Wood', description: 'Test whether declining unit costs could accelerate adoption and create sustainable profits.' },
]

afterEach(forgetCatalogue)

describe('reading a stored profile', () => {
  it('keeps known values and drops everything else', () => {
    expect(readAnswers({ ...full, cooldown_until: 12, goal: 'world domination', reaction: null, assets: '' })).toEqual({
      experience: 'regular', philosophy: 'Find patterns in data.', investor: 'Jim Simons',
    })
    expect(readAnswers(null)).toEqual({})
    expect(readAnswers('nope')).toEqual({})
  })

  it('reads an investor by full name or id, with the catalogue or before it has loaded', () => {
    for (const list of [undefined, catalogue]) {
      for (const investor of INVESTORS) {
        for (const stored of [investor.key, investor.id, ` ${investor.key.toUpperCase()} `]) {
          expect(readAnswers({ investor: stored }, list).investor).toBe(investor.key)
        }
      }
      expect(readAnswers({ investor: 'Sam Rivera' }, list).investor).toBeUndefined()
      expect(readAnswers({ investor: '   ' }, list).investor).toBeUndefined()
    }
    // An approach of the reader's own is the catalogue's to name; without the catalogue it is still kept as stored.
    expect(readAnswers({ investor: OWN_APPROACH }, catalogue).investor).toBe(OWN_APPROACH)
    expect(OWN_APPROACH).toBe('Custom')
    // The profile arrives before the catalogue. Until then an approach of their own is still an answer,
    // or a reader changing an earlier answer in that moment would be sent on to the sixth question.
    for (const stored of [OWN_APPROACH, 'custom', ' CUSTOM ']) expect(readAnswers({ investor: stored }).investor).toBe(OWN_APPROACH)
    expect(nextStep('philosophy', readAnswers({ ...full, investor: OWN_APPROACH, philosophy: 'I buy what I understand.' }))).toBe('profile')
    expect(investorKey(OWN_APPROACH)).toBeNull()
  })

  it('accepts an investor the catalogue has added since this page was written', () => {
    const wider: Catalogue = [...catalogue, { id: 'graham' as never, lens: 'The Analyst', investor: 'Benjamin Graham' as never, description: 'Compare the price with a conservative estimate of value.' }]
    expect(readAnswers({ investor: 'Benjamin Graham' }, wider).investor).toBe('Benjamin Graham')
    expect(readAnswers({ investor: 'Benjamin Graham' }).investor).toBeUndefined()
    expect(lensOf('Benjamin Graham', wider)?.lens).toBe('The Analyst')
    const offered = investorChoices(wider)
    expect(offered.map((c) => c.key)).toEqual([...INVESTORS.map((i) => i.key), 'Benjamin Graham'])
    // Where this page has no line of its own for an investor, the catalogue's description stands in.
    expect(offered[offered.length - 1]!.line).toBe('Compare the price with a conservative estimate of value.')
    expect(portray('alex', { investor: 'Benjamin Graham' }, wider)).toMatchObject({ lead: 'alex, you\u2019re an', name: 'Analyst.', description: 'Compare the price with a conservative estimate of value.' })
  })

  it('stores a philosophy as its sentence and still reads the older short key', () => {
    expect(PHILOSOPHIES.map((p) => [p.id, p.key])).toEqual([
      ['value', 'Buy good things at a discount.'],
      ['momentum', 'Follow the momentum.'],
      ['future', 'Invest in the future.'],
      ['patterns', 'Find patterns in data.'],
      ['diversify', 'Spread the risk.'],
      ['contrarian', 'Go against the crowd.'],
    ])
    for (const p of PHILOSOPHIES) {
      expect(p.key).toBe(p.label)
      for (const stored of [p.key, p.id, p.key.toLowerCase(), p.key.replace(/\.$/, '')]) {
        expect(philosophyKey(stored)).toBe(p.id)
        expect(readAnswers({ philosophy: stored }).philosophy).toBe(p.key)
      }
    }
    expect(philosophyKey(mine)).toBeNull()
    expect(philosophyKey(null)).toBeNull()
  })

  it('keeps the reader\u2019s own words as their philosophy, on one line and within the limit', () => {
    expect(readAnswers({ philosophy: `  I buy what I understand\n and hold it for years.  ` }).philosophy).toBe(mine)
    expect(readAnswers({ philosophy: '   ' }).philosophy).toBeUndefined()
    expect(ownWords('x'.repeat(WORDS_LIMIT + 40))).toHaveLength(WORDS_LIMIT)
    expect(WORDS_LIMIT).toBe(500)
    expect(wordsOf({ philosophy: mine })).toBe(mine)
    expect(wordsOf({ philosophy: 'Spread the risk.' })).toBe('')
    expect(wordsOf({})).toBe('')
  })

  it('stores short unique keys for the answers only the browser reads', () => {
    for (const q of QUESTIONS) {
      const keys = q.choices.map((c) => c.key)
      expect(new Set(keys).size).toBe(keys.length)
      if (q.field !== 'investor' && q.field !== 'philosophy') for (const key of keys) expect(key).toMatch(/^[a-z0-9_]{2,12}$/)
    }
    expect(QUESTIONS.map((q) => q.field)).toEqual([...FIELDS])
  })
})

describe('the stable key of an investor', () => {
  const keys = ['buffett', 'munger', 'dalio', 'soros', 'lynch', 'simons', 'wood']

  it('comes from the seven known names until the catalogue has loaded', () => {
    expect(INVESTORS.map((i) => i.id)).toEqual(keys)
    for (const investor of INVESTORS) {
      for (const stored of [investor.key, investor.id, ` ${investor.key.toUpperCase()} `]) expect(investorKey(stored)).toBe(investor.id)
    }
    for (const stored of [OWN_APPROACH, 'Sam Rivera', '', null, undefined]) expect(investorKey(stored)).toBeNull()
  })

  it('comes from the catalogue\u2019s ids once it has', () => {
    // The server could spell a name differently one day; the id it gives is what counts.
    adoptCatalogue(catalogue.map((i) => (i.id === 'simons' ? { ...i, investor: 'James Simons' as never } : i)))
    expect(investorKey('James Simons')).toBe('simons')
    expect(investorKey('simons')).toBe('simons')
    expect(investorKey('Jim Simons')).toBeNull()
    expect(investorKey('Warren Buffett')).toBe('buffett')
    expect(investorKey(OWN_APPROACH)).toBeNull()
    // An id this app has no portrait or sayings for is not handed out as a key.
    adoptCatalogue([...catalogue, { id: 'graham' as never, lens: 'The Analyst', investor: 'Benjamin Graham' as never, description: '' }])
    expect(investorKey('Benjamin Graham')).toBeNull()
    expect(investorKey('Jim Simons')).toBe('simons')
  })

  it('keeps the last catalogue when handed nothing', () => {
    adoptCatalogue(catalogue.filter((i) => i.id !== 'wood'))
    adoptCatalogue(undefined)
    adoptCatalogue([])
    expect(investorKey('Cathie Wood')).toBeNull()
    forgetCatalogue()
    expect(investorKey('Cathie Wood')).toBe('wood')
  })

  it('matches the catalogue the server sent', () => {
    for (const investor of INVESTORS) expect(catalogue.find((i) => i.id === investor.id)?.investor).toBe(investor.key)
    expect(investorChoices(catalogue).map((c) => c.key)).toEqual(INVESTORS.map((i) => i.key))
    expect(investorChoices(undefined)).toBe(INVESTORS)
    for (const choice of investorChoices(catalogue)) expect(choice.line).toBe(INVESTORS.find((i) => i.key === choice.key)!.line)
  })
})

describe('moving through the questions', () => {
  it('counts answers and finds the first one still open', () => {
    expect(answeredCount({})).toBe(0)
    expect(firstUnanswered({})).toBe('experience')
    expect(answeredCount({ experience: 'new', goal: 'fun' })).toBe(2)
    expect(firstUnanswered({ experience: 'new', goal: 'fun' })).toBe('assets')
    expect(firstUnanswered(full)).toBeNull()
  })

  it('goes on to the next open question, or to the profile when none is left after this one', () => {
    expect(nextStep('experience', { experience: 'new' })).toBe('assets')
    expect(nextStep('assets', { ...full, reaction: undefined })).toBe('reaction')
    expect(nextStep('investor', {})).toBe('profile')
    expect(nextStep('goal', full)).toBe('profile')
  })

  it('knows a step from any other text', () => {
    for (const step of [...FIELDS, 'profile']) expect(isStep(step)).toBe(true)
    for (const step of ['', 'persona', null, undefined]) expect(isStep(step)).toBe(false)
  })
})

describe('the profile as a paragraph', () => {
  it('says each answer in the reader\u2019s voice and leaves the open ones blank', () => {
    const said = sentence({ experience: 'regular', assets: 'private', investor: 'Ray Dalio' })
    expect(said.map((s) => s.before + s.text + s.after)).toEqual([
      'I invest regularly.',
      'How much I can invest, I keep to myself.',
      'why I\u2019m here',
      'my style',
      'my move when I\u2019m down',
      'I\u2019d want Ray Dalio on my team.',
    ])
    expect(said.map((s) => s.answered)).toEqual([true, true, false, false, false, true])
  })

  it('says an approach of one\u2019s own in the reader\u2019s words, shortened when long', () => {
    const said = sentence({ philosophy: mine, investor: OWN_APPROACH })
    expect(said[3]).toMatchObject({ before: 'In my own words: ', text: `\u201c${mine}\u201d`, after: '', answered: true })
    expect(said[5]).toMatchObject({ before: 'I\u2019d go by ', text: 'my own approach', after: '.', answered: true })
    const long = sentence({ philosophy: 'word '.repeat(90).trim() })[3]!
    expect(long.text.length).toBeLessThanOrEqual(98)
    expect(long.text.endsWith('\u2026\u201d')).toBe(true)
    expect(sentence({ philosophy: 'Go against the crowd.' })[3]).toMatchObject({ before: 'I like to ', text: 'go against the crowd', after: '.' })
  })
})

describe('how the profile words the reader\u2019s choice', () => {
  it('takes the name of the method from the catalogue, for every investor in it', () => {
    for (const entry of catalogue) {
      const shown = portray('alex', { investor: entry.investor }, catalogue)
      const noun = entry.lens.replace(/^The /, '')
      expect(shown.id).toBe(entry.id)
      expect(`${shown.lead} ${shown.name}`).toBe(`alex, you\u2019re ${/^[AEIOU]/.test(noun) ? 'an' : 'a'} ${noun}.`)
      expect(lensOf(entry.investor, catalogue)).toBe(entry)
    }
    expect(portray('alex', full, catalogue)).toMatchObject({ lead: 'alex, you\u2019re a', name: 'Pattern Hunter.' })
    expect(portray('sam', { investor: OWN_APPROACH }, catalogue)).toMatchObject({ id: 'custom', lead: 'sam, you\u2019re an', name: 'Independent.' })
  })

  it('follows a renamed method without a change here', () => {
    const renamed = catalogue.map((i) => (i.id === 'simons' ? { ...i, lens: 'The Signal Reader' } : i))
    const shown = portray('alex', full, renamed)
    expect(shown.name).toBe('Signal Reader.')
    expect(shown.description.startsWith('The Signal Reader trusts numbers more than stories')).toBe(true)
  })

  it('describes the method in two sentences and three keywords, never the reader', () => {
    for (const entry of catalogue) {
      const shown = portray('alex', { investor: entry.investor }, catalogue)
      expect(shown.description.startsWith(`${entry.lens} `)).toBe(true)
      expect(shown.description.match(/[.!?](\s|$)/g)).toHaveLength(2)
      expect(shown.description).not.toMatch(/\byou\b|\byour\b|\{lens\}/i)
      expect(shown.keywords).toHaveLength(3)
      expect(`${shown.description} ${shown.keywords.join(' ')}`).not.toMatch(/guarantee|will (earn|make|return|beat)|profit|safe bet|risk-free|\d+%/i)
    }
  })

  it('names no method when no investor is chosen, whatever the other answers are', () => {
    for (const answers of [{}, { philosophy: 'Find patterns in data.' }, { philosophy: mine, reaction: 'buy' }]) {
      expect(portray('alex', answers, catalogue)).toEqual({ id: null, lead: 'alex,', name: 'this is your line.', description: '', keywords: [] })
    }
  })

  it('says who is chosen, and no more, when the catalogue could not be loaded', () => {
    expect(lensOf('Jim Simons', undefined)).toBeNull()
    expect(portray('alex', full, undefined)).toEqual({ id: null, lead: 'alex, on your team:', name: 'Jim Simons.', description: '', keywords: [] })
    expect(portray('alex', { investor: OWN_APPROACH }, undefined)).toMatchObject({ id: null, lead: 'alex, you go by', name: 'your own approach.' })
  })

  it('suggests the nearest investor only to a reader who has not chosen one', () => {
    const nearest: Record<string, string> = {
      'Buy good things at a discount.': 'Warren Buffett', 'Follow the momentum.': 'Peter Lynch', 'Invest in the future.': 'Cathie Wood',
      'Find patterns in data.': 'Jim Simons', 'Spread the risk.': 'Ray Dalio', 'Go against the crowd.': 'George Soros',
    }
    for (const [philosophy, investor] of Object.entries(nearest)) expect(suggestedInvestor({ philosophy })).toBe(investor)
    expect(suggestedInvestor({ philosophy: mine })).toBeNull()
    expect(suggestedInvestor({})).toBeNull()
    expect(suggestedInvestor({ philosophy: 'Spread the risk.', investor: 'George Soros' })).toBeNull()
    expect(suggestedInvestor({ philosophy: 'Spread the risk.', investor: OWN_APPROACH })).toBeNull()
  })
})

describe('the $1,000 scene', () => {
  it('starts at $1,000, ends 15% down, and never rises above where it began', () => {
    expect(DROP_SCENE.values[0]).toBe(1000)
    expect(DROP_SCENE.values[DROP_SCENE.values.length - 1]).toBe(850)
    expect((DROP_SCENE.start - DROP_SCENE.end) / DROP_SCENE.start).toBeCloseTo(0.15, 10)
    expect(Math.max(...DROP_SCENE.values)).toBe(1000)
    expect(Math.min(...DROP_SCENE.values)).toBe(850)
  })
})

describe('the reader\u2019s line', () => {
  const shape = (answers: Answers, name = 'alex') => JSON.stringify(emblemOf(name, answers))

  it('has one stretch per question, joined end to end across the whole width', () => {
    const emblem = emblemOf('alex', full)
    expect(emblem.map((s) => s.field)).toEqual([...FIELDS])
    expect(emblem[0]!.points[0]![0]).toBe(0)
    expect(emblem[5]!.points[emblem[5]!.points.length - 1]![0]).toBe(1)
    for (let i = 0; i < emblem.length - 1; i++) {
      const end = emblem[i]!.points[emblem[i]!.points.length - 1]!
      expect(emblem[i + 1]!.points[0]).toEqual(end)
    }
    for (const stretch of emblem) {
      const xs = stretch.points.map((p) => p[0])
      expect([...xs].sort((a, b) => a - b)).toEqual(xs)
      for (const [x, y] of stretch.points) {
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThanOrEqual(1)
        expect(y).toBeGreaterThanOrEqual(0.02)
        expect(y).toBeLessThanOrEqual(0.98)
      }
    }
  })

  it('is the same for the same name and answers, and differs between names', () => {
    expect(shape(full)).toBe(shape({ ...full }))
    expect(shape(full, ' Alex ')).toBe(shape(full, 'alex'))
    expect(shape(full, 'sam')).not.toBe(shape(full, 'alex'))
  })

  it('leaves a plain way across for a question without an answer', () => {
    const emblem = emblemOf('alex', { experience: 'expert', reaction: 'buy' })
    expect(emblem.map((s) => s.answered)).toEqual([true, false, false, false, true, false])
    for (const stretch of emblem) expect(stretch.points.length > 2).toBe(stretch.answered)
    expect(emblemOf('alex', {}).every((s) => !s.answered && s.points.length === 2)).toBe(true)
  })

  it('grows by one stroke per answer without redrawing the strokes already there', () => {
    let answers: Answers = {}
    let before = emblemOf('alex', answers)
    for (const field of FIELDS) {
      answers = { ...answers, [field]: full[field] }
      const after = emblemOf('alex', answers)
      for (const [i, other] of FIELDS.entries()) {
        if (other === field) expect(after[i]).not.toEqual(before[i])
        else expect(after[i]).toEqual(before[i])
      }
      before = after
    }
  })

  it('draws a different stroke for every answer to a question', () => {
    for (const q of QUESTIONS) {
      const strokes = q.choices.map((c) => JSON.stringify(emblemOf('alex', { [q.field]: c.key })))
      expect(new Set(strokes).size).toBe(strokes.length)
    }
    expect(shape({ investor: OWN_APPROACH })).not.toBe(shape({ investor: 'Jim Simons' }))
    expect(shape({ philosophy: mine })).not.toBe(shape({ philosophy: 'Spread the risk.' }))
    expect(emblemOf('alex', { philosophy: mine })[3]!.points).toHaveLength(5)
  })

  it('becomes a path of the answered strokes, and another of the open ones, inside the box', () => {
    const emblem = emblemOf('alex', { experience: 'expert', goal: 'test', reaction: 'buy', investor: 'Jim Simons' })
    const inked = emblemPath(emblem, 600, 120, 10)
    const open = emblemPath(emblem, 600, 120, 10, false)
    // Strokes 1, 3 and 5–6: three separate runs. Stretches 2 and 4: two.
    expect(inked.match(/M/g)).toHaveLength(3)
    expect(open.match(/M/g)).toHaveLength(2)
    expect(inked).toContain('C')
    expect(inked).toContain('L')
    expect(open).not.toContain('L')
    for (const d of [inked, open]) {
      expect(d).not.toMatch(/NaN|Infinity/)
      const numbers = d.match(/-?\d+(\.\d+)?/g)!.map(Number)
      for (let i = 0; i < numbers.length; i += 2) {
        expect(numbers[i]).toBeGreaterThanOrEqual(10 - 15)
        expect(numbers[i]).toBeLessThanOrEqual(590 + 15)
        expect(numbers[i + 1]).toBeGreaterThanOrEqual(10)
        expect(numbers[i + 1]).toBeLessThanOrEqual(110)
      }
    }
    expect(emblemPath(emblemOf('alex', full), 600, 120).match(/M/g)).toHaveLength(1)
    expect(emblemPath(emblemOf('alex', {}), 600, 120)).toBe('')
    expect(emblemPath(emblemOf('alex', full), 600, 120, 10, false)).toBe('')
  })
})

describe('the line as points', () => {
  const N = FIELDS.length * STRETCH_POINTS + 1

  it('has the same number of points whatever the answers, running left to right through every join', () => {
    for (const answers of [{}, { goal: 'test' }, full]) {
      const emblem = emblemOf('alex', answers)
      const points = linePoints(emblem)
      expect(points).toHaveLength(N)
      for (let i = 1; i < points.length; i++) expect(points[i]![0]).toBeGreaterThan(points[i - 1]![0])
      emblem.forEach((stretch, k) => {
        expect(points[k * STRETCH_POINTS]![0]).toBeCloseTo(stretch.points[0]![0], 10)
        expect(points[k * STRETCH_POINTS]![1]).toBeCloseTo(stretch.points[0]![1], 10)
      })
      expect(points[N - 1]).toEqual(emblem[5]!.points[emblem[5]!.points.length - 1])
      for (const [x, y] of points) {
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThanOrEqual(1)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(y).toBeLessThanOrEqual(1)
      }
    }
  })

  it('moves only the points of the stretch whose answer changed', () => {
    const before = linePoints(emblemOf('alex', full))
    FIELDS.forEach((field, k) => {
      const other = QUESTIONS[k]!.choices.find((c) => c.key !== full[field])!.key
      const after = linePoints(emblemOf('alex', { ...full, [field]: other }))
      const moved = after.map((p, i) => p[0] !== before[i]![0] || p[1] !== before[i]![1])
      expect(moved.some(Boolean)).toBe(true)
      moved.forEach((did, i) => {
        if (did) {
          expect(i).toBeGreaterThan(k * STRETCH_POINTS)
          expect(i).toBeLessThan((k + 1) * STRETCH_POINTS)
        }
      })
    })
  })

  it('keeps an unanswered stretch straight and puts the corners of a sharp one on points', () => {
    const open = linePoints(emblemOf('alex', {}))
    for (let k = 0; k < FIELDS.length; k++) {
      const a = open[k * STRETCH_POINTS]!
      const b = open[(k + 1) * STRETCH_POINTS]!
      for (let j = 1; j < STRETCH_POINTS; j++) {
        const p = open[k * STRETCH_POINTS + j]!
        expect(p[1]).toBeCloseTo(a[1] + ((b[1] - a[1]) * (p[0] - a[0])) / (b[0] - a[0]), 10)
      }
    }
    // "Sell everything." is three sharp turns: each corner is one of the points.
    const emblem = emblemOf('alex', { reaction: 'sell' })
    const points = linePoints(emblem)
    for (const corner of emblem[4]!.points) expect(points.some((p) => Math.abs(p[0] - corner[0]) < 1e-9 && Math.abs(p[1] - corner[1]) < 1e-9)).toBe(true)
  })
})

describe('the card', () => {
  const day = new Date(Date.UTC(2026, 11, 29, 23, 59, 30))

  it('prints its day in UTC', () => {
    expect(dateLine(day)).toBe('29 December 2026, UTC')
    expect(dayKey(day)).toBe('2026-12-29')
    expect(dateLine(new Date(Date.UTC(2027, 0, 1, 0, 0, 1)))).toBe('1 January 2027, UTC')
    expect(dayKey(new Date('2027-03-04T00:00:00Z'))).toBe('2027-03-04')
  })

  it('makes its serial from the day and the profile, and from nothing else', () => {
    const serial = serialOf('alex', full, day)
    expect(serial).toMatch(/^261229-[0-9A-HJKMNP-TV-Z]{4}$/)
    expect(serialOf(' Alex ', { ...full }, new Date(Date.UTC(2026, 11, 29, 0, 0, 0)))).toBe(serial)
    expect(serial.slice(7)).toBe(profileCode('alex', full))
    // Another day changes only the day; another answer or another reader changes only the four characters.
    expect(serialOf('alex', full, new Date(Date.UTC(2027, 0, 2)))).toBe(`270102-${profileCode('alex', full)}`)
    expect(profileCode('alex', { ...full, reaction: 'buy' })).not.toBe(profileCode('alex', full))
    expect(profileCode('sam', full)).not.toBe(profileCode('alex', full))
    expect(profileCode('alex', {})).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}$/)
  })

  it('gives every method in the catalogue a stroke and an accent of its own', () => {
    const styles = catalogue.map((entry) => cardStyle(entry.id))
    expect(new Set(styles.map((s) => s.stroke)).size).toBe(catalogue.length)
    expect(new Set(styles.map((s) => s.accent)).size).toBe(catalogue.length)
    for (const style of styles) {
      expect(style.stroke).not.toBe('plain')
      expect(style.accent).not.toBe('none')
    }
    expect(cardStyle('simons')).toEqual({ stroke: 'sampled', accent: 'bars', side: 'right' })
  })

  it('leaves the line alone when no investor is chosen, and still dresses a method it has not met', () => {
    expect(cardStyle(null)).toEqual({ stroke: 'plain', accent: 'none', side: 'left' })
    expect(cardStyle(undefined).stroke).toBe('plain')
    const unmet = cardStyle('graham')
    expect(unmet).toEqual(cardStyle('graham'))
    expect(unmet.stroke).not.toBe('plain')
    expect(unmet.accent).not.toBe('none')
  })

  it('has a short name for every bend', () => {
    expect(Object.keys(BEND_NAMES)).toEqual([...FIELDS])
    for (const name of Object.values(BEND_NAMES)) expect(name.length).toBeLessThanOrEqual(10)
  })
})
