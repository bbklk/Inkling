import { describe, expect, it } from 'vitest'
import {
  DROP_SCENE, FIELDS, INVESTORS, OWN_APPROACH, PERSONAS, PHILOSOPHIES, QUESTIONS, WORDS_LIMIT, answeredCount, emblemOf, emblemPath,
  firstUnanswered, investorKey, investorName, isStep, nextStep, ownWords, personaFor, personaOf, philosophyKey, readAnswers, riskOf,
  sentence, wordsOf, type Answers, type PersonaId,
} from './persona'

const full: Answers = {
  experience: 'regular', assets: '10k_100k', goal: 'test', philosophy: 'Find patterns in data.', reaction: 'wait', investor: 'Jim Simons',
}
const mine = 'I buy what I understand and hold it for years.'

describe('reading a stored profile', () => {
  it('keeps known values and drops everything else', () => {
    expect(readAnswers({ ...full, cooldown_until: 12, goal: 'world domination', reaction: null, assets: '' })).toEqual({
      experience: 'regular', philosophy: 'Find patterns in data.', investor: 'Jim Simons',
    })
    expect(readAnswers(null)).toEqual({})
    expect(readAnswers('nope')).toEqual({})
  })

  it('resolves a listed investor from every way it has been stored, to the name the server accepts', () => {
    const keys = ['buffett', 'munger', 'dalio', 'soros', 'lynch', 'simons', 'wood']
    expect(INVESTORS.map((i) => i.id)).toEqual(keys)
    // These must stay equal to the names the API validates against, or the save is refused.
    expect(INVESTORS.map((i) => i.key)).toEqual([
      'Warren Buffett', 'Charlie Munger', 'Ray Dalio', 'George Soros', 'Peter Lynch', 'Jim Simons', 'Cathie Wood',
    ])
    expect(OWN_APPROACH).toBe('Custom')
    for (const investor of INVESTORS) {
      expect(investor.key).toBe(investor.label)
      for (const stored of [investor.key, investor.id, ` ${investor.label.toUpperCase()} `, ...investor.aliases]) {
        expect(investorKey(stored)).toBe(investor.id)
        expect(investorName(stored)).toBe(investor.label)
        expect(readAnswers({ investor: stored }).investor).toBe(investor.key)
        expect(personaOf({ investor: stored })).toEqual({ id: investor.persona, basis: 'investor' })
      }
    }
  })

  it('has no key or name for an approach of one\u2019s own, an unknown name or no investor', () => {
    for (const stored of [OWN_APPROACH, 'Sam Rivera', '', null, undefined]) {
      expect(investorKey(stored)).toBeNull()
      expect(investorName(stored)).toBe('')
    }
    expect(readAnswers({ investor: OWN_APPROACH }).investor).toBe(OWN_APPROACH)
    // A name typed under an earlier version is not something the server accepts any more.
    expect(readAnswers({ investor: 'Sam Rivera' }).investor).toBeUndefined()
    expect(readAnswers({ investor: '   ' }).investor).toBeUndefined()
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

describe('moving through the questions', () => {
  it('resumes at the first question without an answer', () => {
    expect(firstUnanswered({})).toBe('experience')
    expect(firstUnanswered({ experience: 'new', assets: 'private', goal: 'fun' })).toBe('philosophy')
    expect(firstUnanswered({ experience: 'new', goal: 'fun' })).toBe('assets')
    expect(firstUnanswered(full)).toBeNull()
    expect(answeredCount({ experience: 'new', goal: 'fun' })).toBe(2)
  })

  it('goes on to the next open question, or to the profile when none is left', () => {
    expect(nextStep('experience', { experience: 'new' })).toBe('assets')
    expect(nextStep('assets', { ...full, reaction: undefined })).toBe('reaction')
    expect(nextStep('investor', {})).toBe('profile')
    expect(nextStep('assets', full)).toBe('profile')
  })

  it('accepts only real steps from the address bar', () => {
    expect(isStep('goal')).toBe(true)
    expect(isStep('profile')).toBe(true)
    expect(isStep('persona')).toBe(false)
    expect(isStep(null)).toBe(false)
  })

  it('says the profile back as sentences, with a blank for what is missing', () => {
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

describe('persona', () => {
  it('follows the chosen investor', () => {
    const expected: Record<string, PersonaId> = {
      'Warren Buffett': 'owner', 'Charlie Munger': 'skeptic', 'Ray Dalio': 'architect', 'George Soros': 'contrarian',
      'Peter Lynch': 'explorer', 'Jim Simons': 'hunter', 'Cathie Wood': 'futurist',
    }
    expect(INVESTORS.map((i) => i.key)).toEqual(Object.keys(expected))
    for (const [investor, id] of Object.entries(expected)) {
      // The investor wins even when the philosophy answer points somewhere else.
      expect(personaOf({ investor, philosophy: 'Follow the momentum.' })).toEqual({ id, basis: 'investor' })
    }
  })

  it('falls back to the philosophy answer when no investor is chosen', () => {
    const expected: Record<string, PersonaId> = {
      'Buy good things at a discount.': 'owner', 'Follow the momentum.': 'explorer', 'Invest in the future.': 'futurist',
      'Find patterns in data.': 'hunter', 'Spread the risk.': 'architect', 'Go against the crowd.': 'contrarian',
    }
    for (const [philosophy, id] of Object.entries(expected)) expect(personaOf({ philosophy })).toEqual({ id, basis: 'philosophy' })
  })

  it('gives the Independent for an approach of one\u2019s own, and as a starting point when nothing decides', () => {
    expect(personaOf({ investor: OWN_APPROACH, philosophy: mine })).toEqual({ id: 'independent', basis: 'custom' })
    expect(personaOf({ investor: OWN_APPROACH, philosophy: 'Buy good things at a discount.' })).toEqual({ id: 'independent', basis: 'custom' })
    // The reader's own words with no investor chosen (the choice was cleared) still describe an Independent.
    expect(personaOf({ philosophy: mine })).toEqual({ id: 'independent', basis: 'words' })
    expect(personaOf({ experience: 'new' })).toEqual({ id: 'independent', basis: 'none' })
  })

  it('names all eight personas with the right article', () => {
    const titles = (Object.keys(PERSONAS) as PersonaId[]).map((id) => `${PERSONAS[id].article} ${PERSONAS[id].name}`)
    expect(titles).toEqual([
      'a Patient Owner', 'a Skeptic', 'an Architect', 'a Contrarian', 'an Explorer', 'a Pattern Hunter', 'a Futurist', 'an Independent',
    ])
  })

  it('builds the reveal for a finished profile', () => {
    const p = personaFor('alex_7', full)
    expect(p.headline).toBe('alex_7, you\u2019re a Pattern Hunter.')
    expect(p.title).toBe('The Pattern Hunter')
    expect(p.reason).toBe('Because you would want Jim Simons on your team.')
    expect(p.keywords).toEqual(['Signals from data', 'Mean reversion', 'Testing ideas'])
    expect(p.idea).toBe('Buy ETH when RSI crosses back above 30.')
    expect(p.risk.label).toBe('Steady')
    expect(p.complete).toBe(true)
    expect(p.answered).toBe(6)
  })

  it('explains itself for each way of getting there', () => {
    expect(personaFor('sam', { philosophy: 'Spread the risk.' }).reason).toBe('Because you said: \u201cSpread the risk.\u201d')
    expect(personaFor('sam', { philosophy: 'Spread the risk.' }).words).toBe('')
    const custom = personaFor('sam', { investor: OWN_APPROACH, philosophy: mine })
    expect(custom.headline).toBe('sam, you\u2019re an Independent.')
    expect(custom.reason).toBe('Because you go by your own approach.')
    expect(custom.words).toBe(mine)
    const cleared = personaFor('sam', { philosophy: mine })
    expect(cleared.reason).toBe('Because you described your approach in your own words.')
    expect(cleared.words).toBe(mine)
    // With a listed investor the persona rests on them, not on the words.
    expect(personaFor('sam', { investor: 'Ray Dalio', philosophy: mine }).words).toBe('')
    const empty = personaFor('sam', {})
    expect(empty.reason).toMatch(/starting point/)
    expect(empty.complete).toBe(false)
    expect(empty.keywords).toEqual(['Your own rules', 'Personal strategies', 'Open mind'])
  })

  it('writes two modest second-person sentences and a typeable idea for every persona', () => {
    const promise = /guarantee|profit|will (make|earn|beat)|risk[- ]free|returns? of|sure thing|get rich/i
    for (const investor of [...INVESTORS.map((i) => i.key), OWN_APPROACH]) {
      const p = personaFor('alex', { investor, philosophy: mine })
      expect(p.description.match(/[.!?](\s|$)/g)).toHaveLength(2)
      expect(p.description.startsWith('You ')).toBe(true)
      expect(p.description).not.toMatch(promise)
      expect(p.idea).toMatch(/^[A-Z].*\.$/)
      expect(p.idea.length).toBeLessThanOrEqual(90)
      expect(p.idea).not.toMatch(promise)
      expect(p.keywords).toHaveLength(3)
      expect(new Set(p.keywords).size).toBe(3)
    }
  })
})

describe('risk label', () => {
  it('comes from the reaction to a fall', () => {
    expect(riskOf({ reaction: 'sell' }).label).toBe('Cautious')
    expect(riskOf({ reaction: 'wait' }).label).toBe('Steady')
    expect(riskOf({ reaction: 'buy' }).label).toBe('Bold')
    expect(riskOf({ reaction: 'review' }).label).toBe('Measured')
    expect(riskOf({}).label).toBe('Not set yet')
  })

  it('is tempered by experience', () => {
    expect(riskOf({ reaction: 'buy', experience: 'new' }).label).toBe('Bold, still learning')
    expect(riskOf({ reaction: 'buy', experience: 'some' }).label).toBe('Bold, still learning')
    expect(riskOf({ reaction: 'buy', experience: 'expert' }).label).toBe('Bold')
    expect(riskOf({ reaction: 'sell', experience: 'regular' }).label).toBe('Quick to cut losses')
    expect(riskOf({ reaction: 'sell', experience: 'new' }).label).toBe('Cautious')
  })
})

describe('the $1,000 scene', () => {
  it('starts at 1,000, never rises above it, and ends at its low of 850', () => {
    const v = DROP_SCENE.values
    expect(v[0]).toBe(1000)
    expect(v[v.length - 1]).toBe(850)
    expect(Math.max(...v)).toBe(1000)
    expect(Math.min(...v)).toBe(850)
    expect((DROP_SCENE.end / DROP_SCENE.start - 1) * 100).toBeCloseTo(-15)
  })
})

describe('the personal line', () => {
  const ys = (username: string, answers: Answers) => emblemOf(username, answers).knots.map((k) => k[1])
  /** Mean vertical gap between two lines, sampled at the same places. */
  const gap = (a: readonly (readonly [number, number])[], b: readonly (readonly [number, number])[]) => {
    const at = (line: readonly (readonly [number, number])[], x: number) => {
      const i = Math.max(1, line.findIndex((k) => k[0] >= x))
      const [x0, y0] = line[i - 1]!
      const [x1, y1] = line[i]!
      return x1 === x0 ? y1 : y0 + ((x - x0) / (x1 - x0)) * (y1 - y0)
    }
    let sum = 0
    for (let s = 0; s <= 40; s++) sum += Math.abs(at(a, s / 40) - at(b, s / 40))
    return sum / 41
  }

  it('is the same every time for the same name and answers', () => {
    expect(emblemOf('alex_7', full)).toEqual(emblemOf('alex_7', full))
    expect(emblemOf('Alex_7 ', full)).toEqual(emblemOf('alex_7', full))
    expect(emblemPath(emblemOf('alex_7', full), 600, 180)).toBe(emblemPath(emblemOf('alex_7', full), 600, 180))
  })

  it('is visibly different for different readers with the same answers', () => {
    const names = ['alex', 'sam', 'alex_7', 'sam_k2', 'alex_ab12cd', 'sam_zz91qq']
    for (const answers of [full, { ...full, investor: 'Warren Buffett' }, { ...full, investor: 'Ray Dalio', reaction: 'buy' }, {}]) {
      for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) {
          expect(gap(emblemOf(names[i]!, answers).knots, emblemOf(names[j]!, answers).knots)).toBeGreaterThan(0.03)
        }
      }
    }
  })

  it('changes when an answer changes', () => {
    for (const field of FIELDS) {
      const other = QUESTIONS.find((q) => q.field === field)!.choices.find((c) => c.key !== full[field])!.key
      expect(ys('alex', { ...full, [field]: other })).not.toEqual(ys('alex', full))
    }
  })

  it('is smooth for the patient and jagged for the bold', () => {
    const patient = emblemOf('alex', { ...full, reaction: 'wait' })
    const bold = emblemOf('alex', { ...full, reaction: 'buy' })
    expect(patient.tension).toBe(1)
    expect(bold.tension).toBe(0)
    expect(bold.knots.length).toBeGreaterThan(patient.knots.length)
    expect(emblemPath(patient, 600, 180)).toMatch(/C/)
    expect(emblemPath(patient, 600, 180)).not.toMatch(/L/)
    expect(emblemPath(bold, 600, 180)).toMatch(/L/)
    expect(emblemPath(bold, 600, 180)).not.toMatch(/C/)
    const span = (line: number[]) => Math.max(...line) - Math.min(...line)
    expect(span(ys('alex', { ...full, reaction: 'sell' }))).toBeLessThan(span(ys('alex', { ...full, reaction: 'buy' })))
  })

  it('stays inside its box and runs left to right', () => {
    for (const username of ['alex', 'sam', 'alex_ab12cd']) {
      for (const investor of [...INVESTORS.map((i) => i.key), OWN_APPROACH, undefined]) {
        for (const reaction of ['sell', 'wait', 'buy', 'review', undefined]) {
          const emblem = emblemOf(username, { ...full, investor, reaction })
          expect(emblem.knots.length).toBeGreaterThanOrEqual(6)
          expect(emblem.knots[0]![0]).toBe(0)
          expect(emblem.knots[emblem.knots.length - 1]![0]).toBe(1)
          emblem.knots.forEach((k, i) => {
            expect(k[1]).toBeGreaterThanOrEqual(0)
            expect(k[1]).toBeLessThanOrEqual(1)
            if (i) expect(k[0]).toBeGreaterThan(emblem.knots[i - 1]![0])
          })
          const numbers = emblemPath(emblem, 320, 120, 10).match(/-?\d+(\.\d+)?/g)!.map(Number)
          for (let i = 1; i < numbers.length; i += 2) {
            expect(numbers[i]).toBeGreaterThanOrEqual(10)
            expect(numbers[i]).toBeLessThanOrEqual(110)
          }
        }
      }
    }
  })
})
