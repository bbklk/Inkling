/**
 * The investor profile: the six questions, what is stored for each answer, and what the
 * answers add up to (a persona, a risk label, a first idea, an emblem line).
 * Everything here is pure, so any screen can read a stored profile the same way.
 *
 * Two fields are read by the server and must be stored in its own terms: `investor` is a
 * listed investor's full name or "Custom", and `philosophy` is a sentence the server may
 * quote back to the reader. The other four are short keys that only the browser reads.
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

export type PersonaId = 'owner' | 'skeptic' | 'architect' | 'contrarian' | 'explorer' | 'hunter' | 'futurist' | 'independent'

/** A short, stable name for each listed investor, for code that needs one (a portrait, a quote list). */
export type InvestorKey = 'buffett' | 'munger' | 'dalio' | 'soros' | 'lynch' | 'simons' | 'wood'

interface Investor extends Choice { id: InvestorKey; persona: PersonaId; aliases: readonly string[] }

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

/**
 * What is stored for a listed investor (`key`) is their full name, exactly as the server spells it:
 * the API looks the stored value up by that name to choose its research lens and council seat.
 * `id` is the short key the rest of the app uses; it is never sent to the server.
 */
export const INVESTORS: readonly Investor[] = [
  { id: 'buffett', key: 'Warren Buffett', label: 'Warren Buffett', phrase: 'Warren Buffett', persona: 'owner', aliases: ['buffett', 'warren', 'buffet', 'warren buffet'], line: 'Buys good businesses for less than they are worth, then holds them for years.' },
  { id: 'munger', key: 'Charlie Munger', label: 'Charlie Munger', phrase: 'Charlie Munger', persona: 'skeptic', aliases: ['munger', 'charlie', 'charles munger'], line: 'Asks what could go wrong first, and avoids it.' },
  { id: 'dalio', key: 'Ray Dalio', label: 'Ray Dalio', phrase: 'Ray Dalio', persona: 'architect', aliases: ['dalio', 'ray'], line: 'Studies economic cycles and balances risk across many kinds of asset.' },
  { id: 'soros', key: 'George Soros', label: 'George Soros', phrase: 'George Soros', persona: 'contrarian', aliases: ['soros', 'george'], line: 'Looks for the moment a belief the whole market shares stops being true.' },
  { id: 'lynch', key: 'Peter Lynch', label: 'Peter Lynch', phrase: 'Peter Lynch', persona: 'explorer', aliases: ['lynch', 'peter'], line: 'Finds growing companies by noticing what people actually buy and use.' },
  { id: 'simons', key: 'Jim Simons', label: 'Jim Simons', phrase: 'Jim Simons', persona: 'hunter', aliases: ['simons', 'jim', 'james simons', 'simmons', 'jim simmons'], line: 'Lets statistics find patterns in prices that people miss.' },
  { id: 'wood', key: 'Cathie Wood', label: 'Cathie Wood', phrase: 'Cathie Wood', persona: 'futurist', aliases: ['wood', 'cathie', 'cathy wood', 'cathy', 'catherine wood'], line: 'Backs technologies she expects to change how people live.' },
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

/** A listed investor by full name, short key or a common spelling, whatever the case. */
const listed = (value: string | null | undefined) => {
  if (typeof value !== 'string') return undefined
  const folded = fold(value)
  return INVESTORS.find((i) => i.key.toLowerCase() === folded || i.id === folded || i.aliases.includes(folded))
}

/**
 * The short key for a stored investor value, whichever way it was written: the full name,
 * the short key itself, or a common spelling. An approach of the reader's own, an unknown
 * name, or no investor at all gives null.
 */
export function investorKey(value: string | null | undefined): InvestorKey | null {
  return listed(value)?.id ?? null
}

/** The name to show for a stored investor value; an approach of the reader's own has no name. */
export const investorName = (value: string | null | undefined): string => listed(value)?.label ?? ''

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
 * A listed investor resolves from the full name, the older short key or a common spelling, and one of
 * the six philosophies from its sentence or its older short key. Any other philosophy is the reader's
 * own words. Anything else unknown is treated as not answered yet.
 */
export function readAnswers(raw: unknown): Answers {
  const out: Answers = {}
  if (!raw || typeof raw !== 'object') return out
  const source = raw as Record<string, unknown>
  for (const q of QUESTIONS) {
    const value = source[q.field]
    if (typeof value !== 'string') continue
    if (q.field === 'investor') {
      const known = listed(value)
      if (known) out.investor = known.key
      else if (value === OWN_APPROACH) out.investor = OWN_APPROACH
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

// ── Persona ─────────────────────────────────────────────────────────────────

interface PersonaContent {
  name: string
  article: 'a' | 'an'
  /** The core idea, in plain words. */
  core: string
  favours: string
  keywords: readonly [string, string, string]
  description: readonly [string, string]
  /** A first idea the reader could type as it stands. */
  idea: string
  /** The idea's terms in plain words. */
  ideaNote: string
}

export const PERSONAS: Record<PersonaId, PersonaContent> = {
  owner: {
    name: 'Patient Owner', article: 'a',
    core: 'Business quality and a margin of safety',
    favours: 'Long holding and value',
    keywords: ['Long holding', 'Value', 'Margin of safety'],
    description: [
      'You look for good things selling for less than they are worth, and you leave room for being wrong.',
      'You would rather hold a few of them for a long time than trade often.',
    ],
    idea: 'Buy $100 of BTC if it drops 5% today.',
    ideaNote: 'A 5% fall in a day is the discount. How long to hold is yours to set afterwards.',
  },
  skeptic: {
    name: 'Skeptic', article: 'a',
    core: 'Thinking in reverse: start from what could go wrong',
    favours: 'Risk analysis and avoiding mistakes',
    keywords: ['Risk first', 'Avoiding mistakes', 'Thinking in reverse'],
    description: [
      'You start with what could go wrong and work backwards from there.',
      'Avoiding a big mistake matters more to you than catching a big win.',
    ],
    idea: 'If ETH drops 4% today, buy $20 of it.',
    ideaNote: 'The amount is small on purpose: if the idea is wrong, it costs little.',
  },
  architect: {
    name: 'Architect', article: 'an',
    core: 'Economic cycles and balanced risk',
    favours: 'Spreading money across several kinds of asset',
    keywords: ['Balance', 'Several assets', 'Economic cycles'],
    description: [
      'You think in economic cycles and build a mix that can cope with more than one kind of weather.',
      'No single bet is allowed to decide how you do.',
    ],
    idea: 'Buy $50 of BTC when it closes above its 200-day moving average.',
    ideaNote: 'The 200-day moving average is the average price of the last 200 days, a slow read on the cycle.',
  },
  contrarian: {
    name: 'Contrarian', article: 'a',
    core: 'Reflexivity: beliefs move prices, and prices move beliefs',
    favours: 'Reversals and big-picture moves',
    keywords: ['Reversals', 'Big-picture moves', 'Market expectations'],
    description: [
      'You watch what the crowd expects and look for the moment it stops being true.',
      'Turning points interest you more than trends everyone already agrees on.',
    ],
    idea: 'Buy $50 of ETH after a panic, once it bounces 3% off the low.',
    ideaNote: 'It waits for a sell-off to turn before buying, instead of guessing the bottom.',
  },
  explorer: {
    name: 'Explorer', article: 'an',
    core: 'Everyday observation and growth',
    favours: 'Sectors and growing companies',
    keywords: ['Growth', 'Sectors', 'Everyday observation'],
    description: [
      'You notice what people around you actually use, and you look for the growth behind it.',
      'You like to understand a thing in plain terms before you put money into it.',
    ],
    idea: 'Buy $100 of ETH when it closes above its 20-day moving average on high volume.',
    ideaNote: 'A close above the 20-day average on heavy trading is a simple sign that interest is growing.',
  },
  hunter: {
    name: 'Pattern Hunter', article: 'a',
    core: 'Patterns that repeat in the numbers',
    favours: 'Signals from data, and prices returning to their average',
    keywords: ['Signals from data', 'Mean reversion', 'Repeatable rules'],
    description: [
      'You trust numbers more than stories, and you look for patterns that repeat.',
      'A clear rule you can test appeals to you more than a hunch.',
    ],
    idea: 'Buy ETH when RSI crosses back above 30.',
    ideaNote: 'RSI scores recent selling from 0 to 100. Crossing back above 30 means heavy selling has eased.',
  },
  futurist: {
    name: 'Futurist', article: 'a',
    core: 'Disruptive innovation: technology that changes how things are done',
    favours: 'Emerging technology themes',
    keywords: ['Emerging technology', 'Innovation', 'Long horizon'],
    description: [
      'You look for the technologies that could change how people live, and you are willing to wait for them.',
      'What might matter in ten years interests you more than what worked last year.',
    ],
    idea: 'AI will keep growing. Buy $50 of QQQ after a 2% pullback.',
    ideaNote: 'QQQ is a fund of large technology companies. A pullback is a fall from a recent price.',
  },
  independent: {
    name: 'Independent', article: 'an',
    core: 'Your own idea',
    favours: 'Personal strategies',
    keywords: ['Your own rules', 'Personal strategies', 'Open mind'],
    description: [
      'You follow your own idea of what works rather than one school of thought.',
      'Rules you write and try out yourself suit you best.',
    ],
    idea: 'If ETH drops 3% today, buy $100 of it.',
    ideaNote: 'A plain rule to start from. Every part of it can be changed to make it yours.',
  },
}

const BY_PHILOSOPHY: Record<PhilosophyKey, PersonaId> = {
  value: 'owner',
  momentum: 'explorer',
  future: 'futurist',
  patterns: 'hunter',
  diversify: 'architect',
  contrarian: 'contrarian',
}

const GOAL_KEYWORD: Record<string, string> = {
  grow: 'Steady growth',
  protect: 'Protecting what you have',
  test: 'Testing ideas',
  explore: 'New opportunities',
  fun: 'Learning by playing',
}

/**
 * Which answer decided the persona: a listed investor, an approach of the reader's own,
 * one of the six philosophies, the reader's own words without an investor, or nothing yet.
 */
export type Basis = 'investor' | 'custom' | 'philosophy' | 'words' | 'none'

/** The chosen investor decides; an approach of one's own gives the Independent; otherwise the philosophy answer decides. */
export function personaOf(answers: Answers): { id: PersonaId; basis: Basis } {
  const known = listed(answers.investor)
  if (known) return { id: known.persona, basis: 'investor' }
  if (answers.investor === OWN_APPROACH) return { id: 'independent', basis: 'custom' }
  const style = philosophyKey(answers.philosophy)
  if (style) return { id: BY_PHILOSOPHY[style], basis: 'philosophy' }
  return { id: 'independent', basis: answers.philosophy ? 'words' : 'none' }
}

export interface Risk { key: 'cautious' | 'cuts' | 'steady' | 'bold' | 'bold_new' | 'measured' | 'unset'; label: string; note: string }

/** A plain label for how the reader takes a fall, from the $1,000 scene and their experience. */
export function riskOf(answers: Answers): Risk {
  const seasoned = answers.experience === 'regular' || answers.experience === 'expert'
  const learning = answers.experience === 'new' || answers.experience === 'some'
  switch (answers.reaction) {
    case 'sell':
      return seasoned
        ? { key: 'cuts', label: 'Quick to cut losses', note: 'You sell when a position turns against you. Set the exit before you start, so it is a rule and not a reaction.' }
        : { key: 'cautious', label: 'Cautious', note: 'A 15% drop would make you sell. Small amounts, and an exit decided before you start, will keep that calm.' }
    case 'wait':
      return { key: 'steady', label: 'Steady', note: 'You can sit through a 15% drop. Decide in advance how far is too far.' }
    case 'buy':
      return learning
        ? { key: 'bold_new', label: 'Bold, still learning', note: 'You would add when prices fall. Start with small amounts while you learn how that feels.' }
        : { key: 'bold', label: 'Bold', note: 'You add when prices fall. Cap how much goes into one idea, in case it keeps falling.' }
    case 'review':
      return { key: 'measured', label: 'Measured', note: 'You want to know why before you act. A written rule gives you something to check against.' }
    default:
      return { key: 'unset', label: 'Not set yet', note: 'Answer the $1,000 question to set this.' }
  }
}

export interface Persona {
  id: PersonaId
  /** "Pattern Hunter" */
  name: string
  /** "The Pattern Hunter" */
  title: string
  /** "Alex, you're a Pattern Hunter." */
  headline: string
  basis: Basis
  /** One sentence on which answer led here. */
  reason: string
  /** The reader's own words on how they invest, when those are what the persona rests on. */
  words: string
  core: string
  favours: string
  keywords: readonly [string, string, string]
  risk: Risk
  /** Two sentences, in the second person. */
  description: string
  idea: string
  ideaNote: string
  answered: number
  complete: boolean
}

export function personaFor(username: string, answers: Answers): Persona {
  const { id, basis } = personaOf(answers)
  const content = PERSONAS[id]
  const words = basis === 'custom' || basis === 'words' ? wordsOf(answers) : ''

  const reason =
    basis === 'investor' ? `Because you would want ${investorName(answers.investor)} on your team.`
    : basis === 'custom' ? 'Because you go by your own approach.'
    : basis === 'philosophy' ? `Because you said: \u201c${styled(answers.philosophy)!.label}\u201d`
    : basis === 'words' ? 'Because you described your approach in your own words.'
    : 'You have not picked a style or an investor yet, so this is a starting point.'

  const goalWord = answers.goal ? GOAL_KEYWORD[answers.goal] : undefined
  const answered = answeredCount(answers)

  return {
    id,
    name: content.name,
    title: `The ${content.name}`,
    headline: `${username}, you\u2019re ${content.article} ${content.name}.`,
    basis,
    reason,
    words,
    core: content.core,
    favours: content.favours,
    keywords: [content.keywords[0], content.keywords[1], goalWord ?? content.keywords[2]],
    risk: riskOf(answers),
    description: `${content.description[0]} ${content.description[1]}`,
    idea: content.idea,
    ideaNote: content.ideaNote,
    answered,
    complete: answered === FIELDS.length,
  }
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

/** The gesture each persona's line makes, before the reader's own variation is added. */
const CHARACTER: Record<PersonaId, { knots: number; noise: number; even: boolean; base: (t: number, phase: number) => number }> = {
  owner: { knots: 6, noise: 0.22, even: false, base: (t, p) => Math.sin(Math.PI * (1.3 * t + p)) },
  skeptic: { knots: 8, noise: 0.3, even: false, base: (t, p) => 0.6 * Math.sin(2 * Math.PI * (1.5 * t + p)) },
  architect: { knots: 9, noise: 0.1, even: true, base: (t, p) => Math.sin(2 * Math.PI * (2 * t + p)) },
  contrarian: { knots: 9, noise: 0.28, even: false, base: (t, p) => 2.4 * Math.abs(t - (0.35 + 0.3 * p)) - 0.8 },
  explorer: { knots: 11, noise: 0.85, even: false, base: (t, p) => 0.6 * Math.sin(2 * Math.PI * (0.8 * t + p)) },
  hunter: { knots: 15, noise: 0.08, even: true, base: (t, p) => Math.sin(2 * Math.PI * (4.5 * t + p)) },
  futurist: { knots: 10, noise: 0.22, even: false, base: (t, p) => (0.2 + 0.8 * t) * Math.sin(2 * Math.PI * (2.5 * t + p)) },
  independent: { knots: 9, noise: 0.6, even: false, base: (t, p) => 0.7 * Math.sin(2 * Math.PI * (1.1 * t + p)) },
}

/** How the answer to the $1,000 scene shapes the line: height of the swings, and how rounded they are. */
const TEMPER: Record<string, { swing: number; tension: number; density: number }> = {
  sell: { swing: 0.45, tension: 0.9, density: 1 },
  wait: { swing: 0.75, tension: 1, density: 1 },
  review: { swing: 0.8, tension: 0.4, density: 1 },
  buy: { swing: 1, tension: 0, density: 1.4 },
}
const CALM = { swing: 0.7, tension: 0.75, density: 1 }

export interface Emblem {
  /** Points in a unit square: x runs 0 to 1 left to right, y runs 0 (top) to 1 (bottom). */
  knots: readonly (readonly [number, number])[]
  /** 0 joins the points with straight strokes; 1 rounds them into a smooth curve. */
  tension: number
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * A line that belongs to one reader. The persona sets its gesture, the reaction to a
 * fall sets how calm or jagged it is, and the username sets everything else, so the same
 * name and answers always give the same line. It is an emblem and carries no price data.
 */
export function emblemOf(username: string, answers: Answers): Emblem {
  const { id } = personaOf(answers)
  const character = CHARACTER[id]
  const temper = (answers.reaction && TEMPER[answers.reaction]) || CALM
  const own = seeded(hash(username.trim().toLowerCase()))
  const answerKey = FIELDS.map((f) => answers[f] ?? '').join('|')

  const detail = answers.experience === 'expert' ? 2 : answers.experience === 'regular' ? 1 : 0
  const count = Math.round((character.knots + detail) * temper.density)
  const noise = clamp(character.noise + (answers.goal === 'fun' ? 0.15 : 0), 0, 1)
  const swing = temper.swing * (answers.goal === 'protect' ? 0.85 : 1)
  const phase = (own() + (hash(answerKey) / 4294967296) * 0.35) % 1
  const drift = character.even ? 0.12 : 0.3

  const knots: [number, number][] = []
  for (let i = 0; i < count; i++) {
    const inner = i > 0 && i < count - 1
    const jitter = (own() * 2 - 1) * drift
    const t = (i + (inner ? jitter : 0)) / (count - 1)
    const wobble = own() * 2 - 1
    const v = clamp(character.base(t, phase) * (1 - noise) + wobble * noise, -1, 1) * swing
    knots.push([clamp(t, 0, 1), 0.5 - 0.5 * v])
  }
  return { knots, tension: temper.tension }
}

/** The emblem as an SVG path inside a box of `width` by `height`, kept `pad` away from its edges. */
export function emblemPath(emblem: Emblem, width: number, height: number, pad = 10): string {
  const px = (k: readonly [number, number]) => [pad + k[0] * (width - 2 * pad), pad + k[1] * (height - 2 * pad)] as const
  const points = emblem.knots.map(px)
  const n = points.length
  if (n < 2) return ''
  const f = (v: number) => v.toFixed(1)
  let d = `M${f(points[0]![0])} ${f(points[0]![1])}`
  const k = emblem.tension / 6
  for (let i = 0; i < n - 1; i++) {
    const p1 = points[i]!
    const p2 = points[i + 1]!
    if (k === 0) { d += `L${f(p2[0])} ${f(p2[1])}`; continue }
    const p0 = points[i - 1] ?? p1
    const p3 = points[i + 2] ?? p2
    // Cardinal spline: each bend leans along the line between its neighbours.
    const c1y = clamp(p1[1] + (p2[1] - p0[1]) * k, pad, height - pad)
    const c2y = clamp(p2[1] - (p3[1] - p1[1]) * k, pad, height - pad)
    d += `C${f(p1[0] + (p2[0] - p0[0]) * k)} ${f(c1y)} ${f(p2[0] - (p3[0] - p1[0]) * k)} ${f(c2y)} ${f(p2[0])} ${f(p2[1])}`
  }
  return d
}
