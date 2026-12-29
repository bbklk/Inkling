import type { InvestorOverview } from '@contract'

/**
 * The investor profile: the six questions, what is stored for each answer, and the reader's own
 * line. Everything here is pure, so any screen can read a stored profile the same way.
 *
 * The server owns who the investors are and what each method is called (GET /api/investors), and
 * the risk label, first idea and explanation (GET /api/me/persona). This file only holds what the
 * browser shows around them: the wording of the questions, a short description of each method,
 * and the emblem line. `investor` is stored as the investor's full name or "Custom", and
 * `philosophy` as a sentence the server may quote back; the other four are short keys that
 * only the browser reads.
 */

export const FIELDS = ['experience', 'assets', 'goal', 'philosophy', 'reaction', 'investor'] as const
export type Field = (typeof FIELDS)[number]
/** The stored value of each answer the reader has given. */
export type Answers = Partial<Record<Field, string>>
export type Step = Field | 'profile'

export interface Choice {
  /** What is stored. */
  key: string
  /** The answer as offered. */
  label: string
  /** The same answer inside the reader's profile sentence. */
  phrase: string
  /** One plain line of explanation, shown under the label. */
  line?: string
  /** Replace the words around the phrase when the default sentence would read badly. */
  lead?: string
  tail?: string
}

export interface Question {
  field: Field
  /** `{username}` is replaced by the page. */
  ask: string
  note?: string
  choices: readonly Choice[]
  lead: string
  tail: string
  /** Stands in for the answer in the profile sentence until there is one. */
  blank: string
}

/** The catalogue's stable id for each listed investor, for code that needs one (a portrait, a quote list). */
export type InvestorKey = 'buffett' | 'munger' | 'dalio' | 'soros' | 'lynch' | 'simons' | 'wood'

/** The server's catalogue of investors and their methods, as far as this file reads it. */
export type Catalogue = readonly Pick<InvestorOverview, 'id' | 'lens' | 'investor' | 'description'>[]

/** What the server calls an approach of the reader's own. It goes with their own words in `philosophy`. */
export const OWN_APPROACH = 'Custom'
/** The most the server keeps of the reader's own words. */
export const WORDS_LIMIT = 500

export type PhilosophyKey = 'value' | 'momentum' | 'future' | 'patterns' | 'diversify' | 'contrarian'
interface Philosophy extends Choice { id: PhilosophyKey }

/** Stored as the sentence itself (`key`), because the server shows it to the reader as their preference. */
export const PHILOSOPHIES: readonly Philosophy[] = [
  { id: 'value', key: 'Buy good things at a discount.', label: 'Buy good things at a discount.', phrase: 'buy good things at a discount' },
  { id: 'momentum', key: 'Follow the momentum.', label: 'Follow the momentum.', phrase: 'follow the momentum' },
  { id: 'future', key: 'Invest in the future.', label: 'Invest in the future.', phrase: 'invest in the future' },
  { id: 'patterns', key: 'Find patterns in data.', label: 'Find patterns in data.', phrase: 'find patterns in data' },
  { id: 'diversify', key: 'Spread the risk.', label: 'Spread the risk.', phrase: 'spread the risk' },
  { id: 'contrarian', key: 'Go against the crowd.', label: 'Go against the crowd.', phrase: 'go against the crowd' },
]

interface Listed extends Choice { id: InvestorKey }

/**
 * The seven investors as last seen in the catalogue: id and full name only, in the order the
 * question offers them, each with one plain line of this page's own. It stands in until the
 * catalogue has loaded, and when it cannot be loaded. The name of each method is not kept here.
 */
export const INVESTORS: readonly Listed[] = [
  { id: 'buffett', key: 'Warren Buffett', label: 'Warren Buffett', phrase: 'Warren Buffett', line: 'Buys good businesses for less than they are worth, then holds them for years.' },
  { id: 'munger', key: 'Charlie Munger', label: 'Charlie Munger', phrase: 'Charlie Munger', line: 'Asks what could go wrong first, and avoids it.' },
  { id: 'dalio', key: 'Ray Dalio', label: 'Ray Dalio', phrase: 'Ray Dalio', line: 'Studies economic cycles and balances risk across many kinds of asset.' },
  { id: 'soros', key: 'George Soros', label: 'George Soros', phrase: 'George Soros', line: 'Looks for the moment a belief the whole market shares stops being true.' },
  { id: 'lynch', key: 'Peter Lynch', label: 'Peter Lynch', phrase: 'Peter Lynch', line: 'Finds growing companies by noticing what people actually buy and use.' },
  { id: 'simons', key: 'Jim Simons', label: 'Jim Simons', phrase: 'Jim Simons', line: 'Lets statistics find patterns in prices that people miss.' },
  { id: 'wood', key: 'Cathie Wood', label: 'Cathie Wood', phrase: 'Cathie Wood', line: 'Backs technologies she expects to change how people live.' },
]

export const QUESTIONS: readonly Question[] = [
  {
    field: 'experience',
    ask: 'How familiar are you with investing, {username}?',
    lead: 'I ', tail: '.', blank: 'my experience',
    choices: [
      { key: 'new', label: 'Just getting started.', phrase: 'am just getting started' },
      { key: 'some', label: 'I\u2019ve made a few investments.', phrase: 'have made a few investments' },
      { key: 'regular', label: 'I invest regularly.', phrase: 'invest regularly' },
      { key: 'expert', label: 'I know my way around the markets.', phrase: 'know my way around the markets' },
    ],
  },
  {
    field: 'assets',
    ask: 'Roughly how much do you have available to invest?',
    note: 'This only personalises the suggestions you see. It has nothing to do with the test money in your account.',
    lead: 'I have ', tail: ' to invest.', blank: 'how much I can invest',
    choices: [
      { key: 'under_1k', label: 'Under $1,000', phrase: 'under $1,000' },
      { key: '1k_10k', label: '$1,000\u201310,000', phrase: '$1,000\u201310,000' },
      { key: '10k_100k', label: '$10,000\u2013100,000', phrase: '$10,000\u2013100,000' },
      { key: '100k_1m', label: '$100,000\u20131,000,000', phrase: '$100,000\u20131,000,000' },
      { key: 'over_1m', label: '$1,000,000+', phrase: '$1,000,000 or more' },
      { key: 'private', label: 'Prefer not to say', phrase: 'keep to myself', lead: 'How much I can invest, I ', tail: '.' },
    ],
  },
  {
    field: 'goal',
    ask: 'What brings you here?',
    lead: 'I\u2019m here to ', tail: '.', blank: 'why I\u2019m here',
    choices: [
      { key: 'grow', label: 'Grow my wealth.', phrase: 'grow my wealth' },
      { key: 'protect', label: 'Protect what I have.', phrase: 'protect what I have' },
      { key: 'test', label: 'Test my ideas.', phrase: 'test my ideas' },
      { key: 'explore', label: 'Find exciting opportunities.', phrase: 'find exciting opportunities' },
      { key: 'fun', label: 'Just have fun.', phrase: 'just have fun' },
    ],
  },
  {
    field: 'philosophy',
    ask: 'What sounds most like you?',
    lead: 'I like to ', tail: '.', blank: 'my style',
    choices: PHILOSOPHIES,
  },
  {
    field: 'reaction',
    ask: 'You\u2019re down 15%. What\u2019s your next move?',
    lead: 'Down 15%, I would ', tail: '.', blank: 'my move when I\u2019m down',
    choices: [
      { key: 'sell', label: 'Sell everything.', phrase: 'sell everything' },
      { key: 'wait', label: 'Wait it out.', phrase: 'wait it out' },
      { key: 'buy', label: 'Buy more.', phrase: 'buy more' },
      { key: 'review', label: 'Figure out what went wrong.', phrase: 'figure out what went wrong' },
    ],
  },
  {
    field: 'investor',
    ask: 'Who would you want on your investment team?',
    note: 'Their way of thinking becomes the lens Inkling uses when it reviews your ideas. Skip this for a neutral review.',
    lead: 'I\u2019d want ', tail: ' on my team.', blank: 'who I\u2019d want on my team',
    choices: INVESTORS,
  },
]

export const questionFor = (field: Field): Question => QUESTIONS.find((q) => q.field === field)!

const fold = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.'\u2019]/g, '')

// ── The catalogue ───────────────────────────────────────────────────────────

let adopted: Catalogue | null = null

/**
 * Hands this file the catalogue once it has loaded, so `investorKey` answers from the server's
 * ids from then on. Anything that is not a non-empty list leaves the last one in place.
 */
export function adoptCatalogue(list: Catalogue | null | undefined): void {
  if (Array.isArray(list) && list.length > 0) adopted = list
}

/** Only for tests: forget the adopted catalogue. */
export function forgetCatalogue(): void {
  adopted = null
}

// What is known before the server's catalogue has loaded: the seven names, and an approach of the reader's
// own. The profile arrives first, and an answer the reader has given must count as given from that moment.
const STAND_IN: Catalogue = [
  ...INVESTORS.map((i) => ({ id: i.id, investor: i.key as InvestorOverview['investor'], lens: '', description: '' })),
  { id: 'custom', investor: OWN_APPROACH, lens: '', description: '' },
]

/** The catalogue entry a stored investor value names: by full name or by id, whatever the case. */
function entryOf(value: string | null | undefined, catalogue: Catalogue | null | undefined) {
  if (typeof value !== 'string') return undefined
  const folded = fold(value)
  if (!folded) return undefined
  const match = (list: Catalogue) => list.find((i) => fold(i.investor) === folded || i.id === folded)
  return match(catalogue?.length ? catalogue : STAND_IN)
}

const KEYS = new Set<string>(INVESTORS.map((i) => i.id))

/**
 * The stable id for a stored investor value: the full name, or the id itself. It reads the
 * server's catalogue once that has loaded and the seven names above until then. An approach
 * of the reader's own, an unknown name, or no investor at all gives null.
 */
export function investorKey(value: string | null | undefined): InvestorKey | null {
  const id = entryOf(value, adopted)?.id
  return id && KEYS.has(id) ? (id as InvestorKey) : null
}

/**
 * The catalogue's entry for the reader's choice, an approach of their own included. Null when
 * nothing is chosen, and when the catalogue is not there to say what the method is called.
 */
export function lensOf(value: string | null | undefined, catalogue: Catalogue | null | undefined): Catalogue[number] | null {
  if (!catalogue || !value) return null
  return catalogue.find((i) => i.investor === value) ?? null
}

/**
 * The listed investors as the sixth question offers them: the catalogue's, in this page's
 * order with any newer ones after, or the seven above while the catalogue is not there.
 */
export function investorChoices(catalogue: Catalogue | null | undefined): readonly (Choice & { id: string })[] {
  if (!catalogue?.length) return INVESTORS
  const place = (id: string) => { const at = INVESTORS.findIndex((i) => i.id === id); return at < 0 ? INVESTORS.length : at }
  return catalogue
    .filter((i) => i.investor !== OWN_APPROACH)
    .map((i) => ({ id: i.id, key: i.investor, label: i.investor, phrase: i.investor, line: INVESTORS.find((own) => own.id === i.id)?.line ?? i.description }))
    .sort((a, b) => place(a.id) - place(b.id))
}

const styled = (value: string | null | undefined) => {
  if (typeof value !== 'string') return undefined
  const folded = fold(value)
  return PHILOSOPHIES.find((p) => fold(p.key) === folded || p.id === folded)
}

/** The short key of a stored philosophy when it is one of the six offered; the reader's own words give null. */
export function philosophyKey(value: string | null | undefined): PhilosophyKey | null {
  return styled(value)?.id ?? null
}

/** Tidies words the reader wrote themselves into what can be stored: one line, within the server's limit. */
export const ownWords = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, WORDS_LIMIT).trim()

/** The reader's own words about how they invest, when the stored philosophy is not one of the six offered. */
export function wordsOf(answers: Answers): string {
  return answers.philosophy && !styled(answers.philosophy) ? answers.philosophy : ''
}

/**
 * Reads the stored profile defensively and returns each answer in the form this version stores it.
 * An investor resolves from the full name or the id, against the catalogue when it is given, and one
 * of the six philosophies from its sentence or its older short key. Any other philosophy is the
 * reader's own words. Anything else unknown is treated as not answered yet.
 */
export function readAnswers(raw: unknown, catalogue?: Catalogue | null): Answers {
  const out: Answers = {}
  if (!raw || typeof raw !== 'object') return out
  const source = raw as Record<string, unknown>
  for (const q of QUESTIONS) {
    const value = source[q.field]
    if (typeof value !== 'string') continue
    if (q.field === 'investor') {
      const known = entryOf(value, catalogue)
      if (known) out.investor = known.investor
    } else if (q.field === 'philosophy') {
      const words = styled(value)?.key ?? ownWords(value)
      if (words) out.philosophy = words
    } else if (q.choices.some((c) => c.key === value)) {
      out[q.field] = value
    }
  }
  return out
}

export const answeredCount = (answers: Answers) => FIELDS.filter((f) => answers[f]).length
export const firstUnanswered = (answers: Answers): Field | null => FIELDS.find((f) => !answers[f]) ?? null
export const isStep = (value: string | null | undefined): value is Step => value === 'profile' || FIELDS.includes(value as Field)

/** Where to go once `field` is dealt with: the next question still open after it, or the profile. */
export function nextStep(field: Field, answers: Answers): Step {
  return FIELDS.slice(FIELDS.indexOf(field) + 1).find((f) => !answers[f]) ?? 'profile'
}

export interface Said { field: Field; before: string; text: string; after: string; answered: boolean }

/** How much of the reader's own words fits in the profile paragraph. */
const QUOTE_LENGTH = 96

const shorten = (text: string) => (text.length > QUOTE_LENGTH ? text.slice(0, QUOTE_LENGTH - 1).trimEnd() + '\u2026' : text)

/** The profile as the reader would say it, one short sentence per question. */
export function sentence(answers: Answers): Said[] {
  return QUESTIONS.map((q) => {
    const value = answers[q.field]
    if (!value) return { field: q.field, before: '', text: q.blank, after: '', answered: false }
    if (q.field === 'investor' && value === OWN_APPROACH) {
      return { field: q.field, before: 'I\u2019d go by ', text: 'my own approach', after: '.', answered: true }
    }
    const choice = q.choices.find((c) => c.key === value)
    if (q.field === 'philosophy' && !choice) {
      return { field: q.field, before: 'In my own words: ', text: `\u201c${shorten(value)}\u201d`, after: '', answered: true }
    }
    return {
      field: q.field,
      before: choice?.lead ?? q.lead,
      text: choice?.phrase ?? value,
      after: choice?.tail ?? q.tail,
      answered: true,
    }
  })
}

// ── The method, in this page's words ────────────────────────────────────────

interface Copy {
  /** Two sentences about the method. `{lens}` is replaced by the name the catalogue gives it. */
  description: readonly [string, string]
  keywords: readonly [string, string, string]
}

/**
 * A short description of each method, by the catalogue's id. These describe a way of investing,
 * not the reader: what the reader is called, and why, is the server's to say.
 */
const COPY: Record<string, Copy> = {
  buffett: {
    description: ['{lens} looks for good things selling for less than they are worth, and leaves room for being wrong.', 'Holding a few of them for years counts for more than trading often.'],
    keywords: ['Long holding', 'Value', 'Margin of safety'],
  },
  munger: {
    description: ['{lens} starts with what could go wrong and works backwards from there.', 'Avoiding one big mistake counts for more than catching one big win.'],
    keywords: ['Risk first', 'Avoiding mistakes', 'Thinking in reverse'],
  },
  dalio: {
    description: ['{lens} thinks in economic cycles and builds a mix that can cope with more than one kind of weather.', 'No single bet is allowed to decide the outcome.'],
    keywords: ['Balance', 'Several assets', 'Economic cycles'],
  },
  soros: {
    description: ['{lens} watches what the crowd expects and looks for the moment it stops being true.', 'Turning points count for more than trends everyone already agrees on.'],
    keywords: ['Reversals', 'Market expectations', 'Big-picture moves'],
  },
  lynch: {
    description: ['{lens} notices what people actually use and looks for the growth behind it.', 'An idea has to make sense in plain terms before any money goes into it.'],
    keywords: ['Growth', 'Everyday observation', 'Plain terms'],
  },
  simons: {
    description: ['{lens} trusts numbers more than stories and looks for patterns that repeat.', 'A clear rule that can be tested counts for more than a hunch.'],
    keywords: ['Signals from data', 'Repeatable rules', 'Testing'],
  },
  wood: {
    description: ['{lens} looks for technologies that could change how people live, and is willing to wait for them.', 'What might matter in ten years counts for more than what worked last year.'],
    keywords: ['Emerging technology', 'Innovation', 'Long horizon'],
  },
  custom: {
    description: ['{lens} follows an idea of their own rather than one school of thought.', 'Rules written and tried out by hand suit this approach best.'],
    keywords: ['Your own rules', 'Personal strategies', 'Open mind'],
  },
}

export interface Portrayal {
  /** The catalogue's id for the chosen method, or null when no investor is chosen or the catalogue is not there. */
  id: string | null
  /** The headline in two parts: "alex, you\u2019re a" and "Pattern Hunter." */
  lead: string
  name: string
  /** Two sentences about the method, in this page's words; the catalogue's own description for a method this page has no words for. */
  description: string
  keywords: readonly string[]
}

const article = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a')

/**
 * How the profile page words the reader's choice. The name of the method is the catalogue's
 * `lens` for the chosen investor; with no investor there is no method to name, and the
 * headline is about the reader's line instead.
 */
export function portray(username: string, answers: Answers, catalogue: Catalogue | null | undefined): Portrayal {
  const entry = lensOf(answers.investor, catalogue)
  if (entry) {
    const noun = entry.lens.replace(/^The\s+/i, '')
    const copy = COPY[entry.id]
    return {
      id: entry.id,
      lead: `${username}, you\u2019re ${article(noun)}`,
      name: `${noun}.`,
      description: copy ? copy.description.join(' ').replace('{lens}', entry.lens) : entry.description,
      keywords: copy?.keywords ?? [],
    }
  }
  const plain = { id: null, description: '', keywords: [] }
  if (answers.investor === OWN_APPROACH) return { ...plain, lead: `${username}, you go by`, name: 'your own approach.' }
  if (answers.investor) return { ...plain, lead: `${username}, on your team:`, name: `${answers.investor}.` }
  return { ...plain, lead: `${username},`, name: 'this is your line.' }
}

const NEAREST: Record<PhilosophyKey, InvestorKey> = {
  value: 'buffett',
  momentum: 'lynch',
  future: 'wood',
  patterns: 'simons',
  diversify: 'dalio',
  contrarian: 'soros',
}

/**
 * For a reader who has not chosen an investor: the listed investor whose method sits nearest
 * their answer to the fourth question, as a full name. It is a suggestion to show in pencil,
 * never the reader's choice, and there is none for words of their own.
 */
export function suggestedInvestor(answers: Answers): string | null {
  if (answers.investor) return null
  const style = philosophyKey(answers.philosophy)
  return style ? INVESTORS.find((i) => i.id === NEAREST[style])!.key : null
}

// ── The $1,000 scene ────────────────────────────────────────────────────────

/** Daily values of an invented $1,000 position that ends 15% down. An example, never real prices. */
export const DROP_SCENE = {
  start: 1000,
  end: 850,
  values: [1000, 994, 998, 987, 979, 985, 968, 961, 966, 948, 931, 938, 922, 905, 911, 893, 880, 886, 869, 861, 866, 850],
} as const

// ── The personal line ───────────────────────────────────────────────────────

/** FNV-1a, 32 bit. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Small seeded generator (mulberry32): the same seed always gives the same numbers. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * The turn each answer gives its stretch of the line: heights above (positive) or below the
 * straight way across, left to right. `sharp` joins them with straight strokes.
 */
interface Gesture { turns: readonly number[]; sharp?: boolean }

const GESTURES: Record<Field, Record<string, Gesture>> = {
  experience: {
    new: { turns: [0.5] },
    some: { turns: [0.6, -0.4] },
    regular: { turns: [0.6, -0.5, 0.5] },
    expert: { turns: [0.6, -0.6, 0.6, -0.5] },
  },
  assets: {
    under_1k: { turns: [0.25, -0.2] },
    '1k_10k': { turns: [0.4, -0.3] },
    '10k_100k': { turns: [0.55, -0.45] },
    '100k_1m': { turns: [0.7, -0.6] },
    over_1m: { turns: [0.9, -0.75] },
    private: { turns: [0.08, -0.08] },
  },
  goal: {
    grow: { turns: [0.2, 0.5, 0.85] },
    protect: { turns: [0.15, -0.15, 0.1] },
    test: { turns: [0.7, -0.7, 0.7, -0.7], sharp: true },
    explore: { turns: [-0.5, 0.9, -0.2] },
    fun: { turns: [0.9, -0.3, 0.8] },
  },
  philosophy: {
    value: { turns: [-0.8, -0.5, 0.3] },
    momentum: { turns: [0.3, 0.6, 0.9] },
    future: { turns: [0, 0.2, 0.95] },
    patterns: { turns: [0.7, -0.7, 0.7, -0.7, 0.7] },
    diversify: { turns: [0.25, -0.25, 0.25, -0.25] },
    contrarian: { turns: [0.9, -0.9], sharp: true },
  },
  reaction: {
    sell: { turns: [-0.2, -0.9, -0.8], sharp: true },
    wait: { turns: [-0.4, -0.3] },
    buy: { turns: [-0.8, 0.2, 0.9], sharp: true },
    review: { turns: [-0.5, -0.5, 0.2] },
  },
  investor: {
    buffett: { turns: [0.5, 0.7] },
    munger: { turns: [-0.4, 0.2, -0.2] },
    dalio: { turns: [0.4, -0.4, 0.4, -0.4] },
    soros: { turns: [-0.9, 0.9], sharp: true },
    lynch: { turns: [0.3, -0.2, 0.7, 0.4] },
    simons: { turns: [0.8, -0.8, 0.8, -0.8, 0.8, -0.8] },
    wood: { turns: [-0.1, 0.3, 1] },
  },
}

/** An answer with no gesture of its own (the reader's own words, a newer investor) gets one from its text. */
function gestureOf(field: Field, value: string): Gesture {
  const key = field === 'philosophy' ? philosophyKey(value) : field === 'investor' ? investorKey(value) : value
  const known = key ? GESTURES[field][key] : undefined
  if (known) return known
  const next = seeded(hash(`${field}|${value}`))
  return { turns: [0, 1, 2].map(() => (next() * 2 - 1) * 0.8) }
}

type Point = readonly [number, number]

export interface Stretch {
  field: Field
  answered: boolean
  /** Points in a unit square, left to right: x runs 0 to 1, y runs 0 (top) to 1 (bottom). The first and last are where the stretch joins its neighbours. */
  points: readonly Point[]
  /** Joined with straight strokes instead of a smooth curve. */
  sharp: boolean
}

/** One stretch per question, in order. */
export type Emblem = readonly Stretch[]

/** How far a full turn rises or falls, and how much the reader's name moves each turn, as shares of the height. */
const SWING = 0.3
const DRIFT = 0.05

/**
 * A line that belongs to one reader, a sixth of it for each question. The name alone sets
 * where the stretches meet; each answer shapes only its own stretch, so a later answer never
 * redraws an earlier stroke, and a question without an answer leaves a plain way across.
 * The same name and answers always give the same line. It is an emblem and carries no price data.
 */
export function emblemOf(username: string, answers: Answers): Emblem {
  const name = username.trim().toLowerCase()
  const own = seeded(hash(name))
  const joins = Array.from({ length: FIELDS.length + 1 }, () => 0.5 + (own() * 2 - 1) * 0.2)
  return FIELDS.map((field, i) => {
    const from: Point = [i / FIELDS.length, joins[i]!]
    const to: Point = [(i + 1) / FIELDS.length, joins[i + 1]!]
    const value = answers[field]
    if (!value) return { field, answered: false, sharp: false, points: [from, to] }
    const gesture = gestureOf(field, value)
    const hand = seeded(hash(`${name}|${field}|${value}`))
    const inner = gesture.turns.map((turn, k): Point => {
      const t = (k + 1) / (gesture.turns.length + 1)
      const y = from[1] + (to[1] - from[1]) * t - turn * SWING + (hand() * 2 - 1) * DRIFT
      return [from[0] + (to[0] - from[0]) * t, clamp(y, 0.02, 0.98)]
    })
    return { field, answered: true, sharp: !!gesture.sharp, points: [from, ...inner, to] }
  })
}

/**
 * The stretches that are `answered` (or, with false, the ones that are not) as one SVG path
 * inside a box of `width` by `height`, kept `pad` away from its edges. Neighbouring stretches
 * run on without a break; every stretch starts and ends level, so each joins the next smoothly
 * whatever the next one turns out to be.
 */
export function emblemPath(emblem: Emblem, width: number, height: number, pad = 10, answered = true): string {
  const f = (v: number) => v.toFixed(1)
  const px = (p: Point): Point => [pad + p[0] * (width - 2 * pad), pad + p[1] * (height - 2 * pad)]
  let d = ''
  let running = false
  for (const stretch of emblem) {
    if (stretch.answered !== answered) { running = false; continue }
    const points = stretch.points.map(px)
    if (!running) d += `M${f(points[0]![0])} ${f(points[0]![1])}`
    running = true
    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i]!
      const p2 = points[i + 1]!
      if (stretch.sharp) { d += `L${f(p2[0])} ${f(p2[1])}`; continue }
      // A cardinal spline. Beyond either end the neighbour is mirrored, which makes the stretch leave and arrive level.
      const p0 = points[i - 1] ?? [2 * p1[0] - p2[0], p2[1]]
      const p3 = points[i + 2] ?? [2 * p2[0] - p1[0], p1[1]]
      const c1y = clamp(p1[1] + (p2[1] - p0[1]) / 6, pad, height - pad)
      const c2y = clamp(p2[1] - (p3[1] - p1[1]) / 6, pad, height - pad)
      d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(c1y)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(c2y)} ${f(p2[0])} ${f(p2[1])}`
    }
  }
  return d
}

/** How many points the line has for each stretch when it is drawn alive. The joins are shared. */
export const STRETCH_POINTS = 30

/**
 * The same line as `emblemPath` draws, as points in the unit square: `per` to a stretch plus
 * the first point, left to right. A stretch always owns the same points, so when one answer
 * changes only that stretch's points move. The corners of a sharp stretch fall on points.
 */
export function linePoints(emblem: Emblem, per = STRETCH_POINTS): Point[] {
  const out: Point[] = []
  for (const stretch of emblem) {
    const p = stretch.points
    const segs = p.length - 1
    if (!out.length) out.push(p[0]!)
    const knot = (k: number) => Math.round((per * k) / segs)
    let i = 0
    for (let j = 1; j <= per; j++) {
      while (i < segs - 1 && j > knot(i + 1)) i++
      const t = (j - knot(i)) / (knot(i + 1) - knot(i))
      const p1 = p[i]!
      const p2 = p[i + 1]!
      const x = p1[0] + (p2[0] - p1[0]) * t
      if (stretch.sharp || segs === 1) {
        out.push([x, p1[1] + (p2[1] - p1[1]) * t])
        continue
      }
      const p0 = p[i - 1] ?? [0, p2[1]]
      const p3 = p[i + 2] ?? [0, p1[1]]
      const c1 = clamp(p1[1] + (p2[1] - p0[1]) / 6, 0, 1)
      const c2 = clamp(p2[1] - (p3[1] - p1[1]) / 6, 0, 1)
      const m = 1 - t
      out.push([x, m * m * m * p1[1] + 3 * m * m * t * c1 + 3 * m * t * t * c2 + t * t * t * p2[1]])
    }
  }
  return out
}

// ── The card ────────────────────────────────────────────────────────────────

/** What each stretch of the line is called where there is room for one or two words. */
export const BEND_NAMES: Record<Field, string> = {
  experience: 'Experience',
  assets: 'Means',
  goal: 'Reason',
  philosophy: 'Style',
  reaction: 'In a fall',
  investor: 'Team',
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const two = (n: number) => String(n).padStart(2, '0')

/** A day as the card prints it, always in UTC: "29 December 2026, UTC". */
export const dateLine = (date: Date): string => `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, UTC`

/** The same day as a key: "2026-12-29". */
export const dayKey = (date: Date): string => `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`

/** Letters and digits that cannot be mistaken for one another in print. */
const PLAIN = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** Four characters made from the reader's name and their six answers: the same profile always gives the same four. */
export function profileCode(username: string, answers: Answers): string {
  let h = hash(`${username.trim().toLowerCase()}|${FIELDS.map((f) => answers[f] ?? '').join('|')}`)
  let out = ''
  for (let i = 0; i < 4; i++) {
    out += PLAIN[h & 31]
    h >>>= 5
  }
  return out
}

/**
 * A card's serial: the UTC day it was drawn and the profile's four characters, "261229-7F3A".
 * It identifies this profile on this day and is not a count of anything.
 */
export function serialOf(username: string, answers: Answers, date: Date): string {
  return `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}-${profileCode(username, answers)}`
}

/** The marks a method adds to the reader's line on its card. */
export type BandStroke = 'plain' | 'underlined' | 'ruled' | 'measured' | 'mirrored' | 'trail' | 'sampled' | 'fan' | 'retraced'
/** The lemon shape that stands behind the portrait. */
export type Accent = 'none' | 'disc' | 'block' | 'grid' | 'half' | 'ring' | 'bars' | 'quarter' | 'frame'

export interface CardStyle {
  stroke: BandStroke
  accent: Accent
  /** The side of the card the portrait stands on. */
  side: 'left' | 'right'
}

const STYLES: Record<string, CardStyle> = {
  buffett: { stroke: 'underlined', accent: 'disc', side: 'left' },
  munger: { stroke: 'ruled', accent: 'block', side: 'right' },
  dalio: { stroke: 'measured', accent: 'grid', side: 'left' },
  soros: { stroke: 'mirrored', accent: 'half', side: 'right' },
  lynch: { stroke: 'trail', accent: 'ring', side: 'left' },
  simons: { stroke: 'sampled', accent: 'bars', side: 'right' },
  wood: { stroke: 'fan', accent: 'quarter', side: 'left' },
  custom: { stroke: 'retraced', accent: 'frame', side: 'right' },
}
const STROKES: readonly BandStroke[] = ['underlined', 'ruled', 'measured', 'mirrored', 'trail', 'sampled', 'fan', 'retraced']
const ACCENTS: readonly Accent[] = ['disc', 'block', 'grid', 'half', 'ring', 'bars', 'quarter', 'frame']

/**
 * How a method's card differs from the others: the stroke its line is drawn with and the
 * shape behind its portrait, by the catalogue's id. No id (no investor chosen) gives the line
 * alone; an id this page has not met gets a pairing of its own from its letters.
 */
export function cardStyle(id: string | null | undefined): CardStyle {
  if (!id) return { stroke: 'plain', accent: 'none', side: 'left' }
  const known = STYLES[id]
  if (known) return known
  const h = hash(id)
  return { stroke: STROKES[h % STROKES.length]!, accent: ACCENTS[(h >>> 8) % ACCENTS.length]!, side: (h >>> 16) % 2 ? 'left' : 'right' }
}
