import type { CreatorProfile } from '@contract'
import type { LookName } from '@/lib/figure'
import type { PhilosophyKey } from '@/lib/persona'

/**
 * The cast and script of the Community Square: a fixed set of fictional people, what they say
 * and how they answer one another. All of it is sample material staged in the browser. None of
 * it is a record of anything: the people are invented, the likes and times are part of the
 * script, and nothing here is read by orders, accounts, positions, fills or explanations.
 *
 * Each person is one of the creators of the twenty seeded strategies, so a person here and the
 * strategy the server lists under the same name are the same character.
 */

/**
 * Which small drawn person stands for someone: their coat, hair and what they carry. A person
 * keeps the same one wherever they appear. `reader` is left for the reader.
 */
export type Figure = Exclude<LookName, 'reader'>

export interface Author {
  /** The creator's name as the server has it. */
  id: string
  personality: string
  /** How this person talks, in one line. They sound like this everywhere. */
  voice: string
  /** The way of investing they come closest to. */
  resembles: PhilosophyKey
  figure: Figure
  /** The seeded strategy this person posted, by the server's id. */
  strategy: string
  avatar: CreatorProfile['avatar']
}

export interface Talk {
  id: string
  author: string
  /** The view in one line. On the square this is what the person says in their bubble. */
  title: string
  body: string
  /** The seeded strategy this view is about, by the server's id. A talk without one is only a discussion. */
  strategy?: string
  /** How long ago it was posted, counted back from now so the square never looks stale. */
  minutesAgo: number
  likes: number
}

export interface Reply {
  id: string
  talk: string
  author: string
  text: string
  minutesAgo: number
  likes: number
}

const person = (
  id: string, personality: string, strategy: string, figure: Figure, resembles: PhilosophyKey, voice: string,
  initials: string, color: string, background: string, motif: string,
): Author => ({ id, personality, strategy, figure, resembles, voice, avatar: { initials, color, background, motif } })

export const AUTHORS: readonly Author[] = [
  person('EmberGauge', 'Contrarian', 'demo-0', 'contrarian', 'contrarian', 'Admits to nerves, then tests them against a number.', 'EG', '#7A3020', '#F9DFCF', 'pulse'),
  person('CopperOrchard', 'Infrastructure investor', 'demo-1', 'architect', 'future', 'Follows physical things: lines, substations, permits.', 'CO', '#654309', '#FBE9BA', 'spark'),
  person('MintCoupon', 'Price-sensitive buyer', 'demo-2', 'hunter', 'value', 'Talks about prices the way a careful shopper does.', 'MC', '#174936', '#D7EBDD', 'tag'),
  person('AcornLedger', 'Long-term indexer', 'demo-3', 'owner', 'diversify', 'Measures everything against one plain yardstick, and quotes a grandmother.', 'AL', '#414E1E', '#E7EDCA', 'oak'),
  person('OchreCompass', 'Defensive trend follower', 'demo-4', 'explorer', 'momentum', 'Tells a loud day from a lasting move.', 'OC', '#654309', '#FBE9BA', 'sun'),
  person('MidnightKite', 'Overnight observer', 'demo-5', 'contrarian', 'patterns', 'Reads charts after a late shift, dry about it.', 'MK', '#393872', '#E1E1FB', 'moon'),
  person('PetriBloom', 'Biotech generalist', 'demo-6', 'explorer', 'future', 'Calm, keeps a calendar of evidence, says how often she is wrong.', 'PB', '#6C3059', '#F5DDEF', 'helix'),
  person('RainyBell', 'Dip buyer', 'demo-7', 'hunter', 'value', 'Learned everything from one bad Monday.', 'RB', '#303E51', '#E0E8ED', 'cloud'),
  person('TidalPrint', 'Volume analyst', 'demo-8', 'hunter', 'patterns', 'Counts who showed up before reading why.', 'TP', '#134C66', '#D6ECF5', 'wave'),
  person('PrismMargin', 'Valuation skeptic', 'demo-9', 'skeptic', 'contrarian', 'Asks for the assumption underneath, without raising his voice.', 'PM', '#6C3059', '#F5DDEF', 'prism'),
  person('QuietQuarter', 'Habitual saver', 'demo-10', 'owner', 'diversify', 'Gentle, a little funny, lets the calendar decide.', 'QQ', '#174936', '#D7EBDD', 'calendar'),
  person('CoilWatch', 'Rebound trader', 'demo-11', 'explorer', 'momentum', 'Waits for the turn and counts the false starts.', 'CW', '#7A3020', '#F9DFCF', 'spring'),
  person('FernSignal', 'Breakout researcher', 'demo-12', 'skeptic', 'patterns', 'Studies the quiet stretches and asks short questions.', 'FS', '#414E1E', '#E7EDCA', 'leaf'),
  person('SiliconTrail', 'Momentum investor', 'demo-13', 'futurist', 'momentum', 'Knows the chip cycle and when not to pretend to know more.', 'ST', '#134C66', '#D6ECF5', 'chip'),
  person('FurnaceMap', 'Energy cycle watcher', 'demo-14', 'architect', 'value', 'Keeps a paper journal of supply stories.', 'FM', '#7A3020', '#F9DFCF', 'flame'),
  person('NorthingNote', 'Currency researcher', 'demo-15', 'skeptic', 'patterns', 'Keeps a diary of central bank meetings and asks the honest question.', 'NN', '#303E51', '#E0E8ED', 'compass'),
  person('CoralMeter', 'Sentiment observer', 'demo-16', 'futurist', 'contrarian', 'Watches how people feel and waits for it to pass.', 'CM', '#6C3059', '#F5DDEF', 'heart'),
  person('PendulumDesk', 'Mean reversion researcher', 'demo-17', 'architect', 'patterns', 'Precise. Wants to know where you measured from.', 'PD', '#393872', '#E1E1FB', 'pendulum'),
  person('MossSteps', 'Cautious allocator', 'demo-18', 'owner', 'diversify', 'One close at a time, and asks what stops a loss.', 'MS', '#174936', '#D7EBDD', 'steps'),
  person('FridayGlider', 'Calendar experimenter', 'demo-19', 'futurist', 'patterns', 'Curious about her own habits as much as the market.', 'FG', '#134C66', '#D6ECF5', 'kite'),
]

/** Twelve views. The first five are the ones the people on the square are saying. */
export const TALKS: readonly Talk[] = [
  {
    id: 'who-powers-it', author: 'CopperOrchard', strategy: 'demo-1', minutesAgo: 190, likes: 86,
    title: 'If AI keeps growing, who powers it?',
    body: 'Every new data center has to plug into something. I started following the power lines back from the server halls, and they end at regulated utilities. I use XLU to test the whole idea at once, not one company.',
  },
  {
    id: 'eth-after-a-dip', author: 'MintCoupon', strategy: 'demo-2', minutesAgo: 320, likes: 142,
    title: 'I buy ETH after a 5% dip.',
    body: 'I used to chase every red candle. Now I wait for a sale. The rule I posted buys at 3% under the day\u2019s open. Lately I think 5% is the real discount and 3% is just a Tuesday, so I am testing both.',
  },
  {
    id: 'biotech-basket', author: 'PetriBloom', strategy: 'demo-6', minutesAgo: 1560, likes: 64,
    title: 'I\u2019d rather own the biotech basket.',
    body: 'I keep a calendar of clinical readouts and I am wrong about single trials all the time. A basket lets me be right about the field without guessing which lab gets there.',
  },
  {
    id: 'same-seven', author: 'PrismMargin', strategy: 'demo-9', minutesAgo: 2890, likes: 97,
    title: 'Everyone owns the same seven stocks.',
    body: 'I collect bold AI forecasts. Most of them need the same handful of companies to keep growing at once. My simulated QQQ short is one way to ask what happens if a single assumption cracks.',
  },
  {
    id: 'four-small-buys', author: 'QuietQuarter', strategy: 'demo-10', minutesAgo: 4420, likes: 173,
    title: 'Four small buys. Then I go outside.',
    body: 'I split my SPY budget into four weekly purchases. I check the calendar before I check the price. The boring part is the feature.',
  },
  {
    id: 'nerves', author: 'EmberGauge', strategy: 'demo-0', minutesAgo: 610, likes: 58,
    title: 'My nerves are not a signal.',
    body: 'I keep a chart of every ETH panic I wanted to buy. Half of them I would have bought too early. RSI under 30 is a line to test against my nerves. It is not a promise.',
  },
  {
    id: 'measure-from', author: 'PendulumDesk', minutesAgo: 980, likes: 121,
    title: 'Where do you measure a dip from?',
    body: 'The daily open, yesterday\u2019s close, the weekly high: each one makes a different rule out of the same sentence. I use the daily UTC open because anyone can check it.',
  },
  {
    id: 'volume-first', author: 'TidalPrint', strategy: 'demo-8', minutesAgo: 1320, likes: 45,
    title: 'Volume first, headlines second.',
    body: 'I log unusual Bitcoin activity before I read the news. If twice the usual crowd showed up, something happened, and I would rather know that before I know the story.',
  },
  {
    id: 'yardstick', author: 'AcornLedger', minutesAgo: 2100, likes: 134,
    title: 'What is your yardstick?',
    body: 'Every idea here should have to beat something simple. Mine is a plain SPY position, held. If a clever rule cannot beat the yardstick after costs, the yardstick wins.',
  },
  {
    id: 'loud-day', author: 'OchreCompass', strategy: 'demo-4', minutesAgo: 3300, likes: 39,
    title: 'A loud day or a lasting move?',
    body: 'Gold makes headlines whenever inflation does. I wait for the close to clear its moving average before I believe a move is more than one loud day.',
  },
  {
    id: 'day-of-week', author: 'FridayGlider', minutesAgo: 5200, likes: 52,
    title: 'Does the day of the week matter?',
    body: 'I set aside Friday evenings for my ETH journal, so Friday is when I notice things. That might be a pattern in ETH. It might be a pattern in me.',
  },
  {
    id: 'not-a-promise', author: 'MossSteps', minutesAgo: 6900, likes: 88,
    title: 'A replay is one weather report.',
    body: 'Thirty days of history tells me how a rule behaves. It does not tell me what it earns next. I read mine for the dips and the waiting, and I ignore the last line.',
  },
]

const reply = (talk: string, n: number, author: string, minutesAgo: number, likes: number, text: string): Reply =>
  ({ id: `${talk}-${n}`, talk, author, minutesAgo, likes, text })

export const REPLIES: readonly Reply[] = [
  reply('who-powers-it', 1, 'PrismMargin', 176, 41, 'Utilities are regulated. More demand may not mean higher margins.'),
  reply('who-powers-it', 2, 'CopperOrchard', 170, 23, 'Fair. A regulator sets what they may earn on a new line. So my real question is volume: how many lines get approved.'),
  reply('who-powers-it', 3, 'FurnaceMap', 151, 12, 'My journal says a lot of that new load runs on gas first. Same story, told from the other side.'),
  reply('who-powers-it', 4, 'AcornLedger', 133, 17, 'My yardstick held utilities the whole time. What does XLU add that SPY does not already own?'),
  reply('who-powers-it', 5, 'CopperOrchard', 126, 19, 'Concentration. In SPY the utilities are about one part in forty. If the idea is right, I want to be able to see it.'),
  reply('who-powers-it', 6, 'SiliconTrail', 88, 9, 'Chips first, then power. I am upstream of you and I cannot tell you when the orders slow.'),

  reply('eth-after-a-dip', 1, 'PendulumDesk', 301, 67, 'Five percent from the daily open or the weekly high?'),
  reply('eth-after-a-dip', 2, 'MintCoupon', 296, 30, 'The daily UTC open. From the weekly high I would be shopping all week.'),
  reply('eth-after-a-dip', 3, 'PendulumDesk', 288, 44, 'Then write it into the rule. The same five percent is two different strategies depending on where you measure from.'),
  reply('eth-after-a-dip', 4, 'EmberGauge', 254, 21, 'I stopped using percent for this. RSI under 30 tells me people are scared, not only that it is cheaper.'),
  reply('eth-after-a-dip', 5, 'CoilWatch', 229, 15, 'I wait for the bounce after your dip. You get the better price, I get fewer false starts.'),
  reply('eth-after-a-dip', 6, 'MintCoupon', 215, 18, 'A coupon that expires before I use it is not a discount. How long do you both hold?'),
  reply('eth-after-a-dip', 7, 'RainyBell', 140, 8, 'One percent on SPY is my version of this. A smaller sale, more often.'),

  reply('biotech-basket', 1, 'FernSignal', 1525, 38, 'How much of it depends on just one trial result?'),
  reply('biotech-basket', 2, 'PetriBloom', 1508, 26, 'Less than a single stock, more than I would like. XBI weights its companies about equally, so no one readout runs the fund.'),
  reply('biotech-basket', 3, 'FernSignal', 1490, 14, 'IBB leans on the large ones. That is why I watch it for breakouts and you watch XBI for breadth.'),
  reply('biotech-basket', 4, 'AcornLedger', 1402, 31, 'My grandmother owned less of whatever she could not name.'),
  reply('biotech-basket', 5, 'PetriBloom', 1385, 22, 'I can name about thirty of them. That is why it is a small position.'),
  reply('biotech-basket', 6, 'PrismMargin', 1210, 27, '\u201CBiotech is going to be massive\u201D is in my collection of forecasts once for every year I have kept it.'),

  reply('same-seven', 1, 'SiliconTrail', 2851, 33, 'I own what you are short. My moving average has not told me to leave yet.'),
  reply('same-seven', 2, 'PrismMargin', 2840, 29, 'That is the honest version of both our posts. You have an exit rule. Most forecasts do not.'),
  reply('same-seven', 3, 'QuietQuarter', 2770, 52, 'I own both of you by accident, every Monday.'),
  reply('same-seven', 4, 'MossSteps', 2655, 24, 'A short has no ceiling on what it can lose. What stops yours?'),
  reply('same-seven', 5, 'PrismMargin', 2641, 20, 'Thirty days, test money and a small size. With anything real I would want the stop written down first.'),
  reply('same-seven', 6, 'NorthingNote', 2380, 11, 'The private AI labs are not in QQQ at all. What are you actually short?'),
  reply('same-seven', 7, 'PrismMargin', 2366, 16, 'The listed companies that sell to them. It is a proxy, and the post says so.'),

  reply('four-small-buys', 1, 'RainyBell', 4380, 19, 'Do you ever skip a week when Monday opens ugly?'),
  reply('four-small-buys', 2, 'QuietQuarter', 4371, 48, 'No. The week I would skip is the week I would regret. The calendar decides.'),
  reply('four-small-buys', 3, 'MidnightKite', 4200, 22, 'I tried this with Bitcoin after my shift. It moved more while I slept than your fund does in a month.'),
  reply('four-small-buys', 4, 'AcornLedger', 4105, 36, 'This is my grandmother\u2019s notebook with better handwriting.'),
  reply('four-small-buys', 5, 'NorthingNote', 3990, 13, 'Honest question: what would make you stop?'),
  reply('four-small-buys', 6, 'QuietQuarter', 3975, 41, 'Needing the money. That is the only exit I have written down.'),

  reply('nerves', 1, 'CoralMeter', 588, 17, 'I wait for it to climb back over 30. You buy the fear, I buy the first sign it is passing.'),
  reply('nerves', 2, 'EmberGauge', 580, 25, 'Then you pay more than I do and sleep better. Both are a price.'),

  reply('measure-from', 1, 'RainyBell', 951, 14, 'The daily open. Mondays taught me that.'),
  reply('measure-from', 2, 'TidalPrint', 920, 28, 'I do not measure the dip at all. I measure how many people showed up for it.'),
  reply('measure-from', 3, 'MintCoupon', 874, 19, 'Whichever one I can read off the screen without doing sums. So, the open.'),

  reply('volume-first', 1, 'MidnightKite', 1291, 34, 'At three in the morning, volume is three people and a bot.'),
  reply('volume-first', 2, 'TidalPrint', 1283, 21, 'Which is why it is twice the recent average and not a fixed number. Quiet hours set a low bar.'),

  reply('yardstick', 1, 'MossSteps', 2068, 47, 'Mine is whether I slept.'),
  reply('yardstick', 2, 'SiliconTrail', 2031, 18, 'SMH against SPY. If the chips are not leading, I just own the market with extra steps.'),
  reply('yardstick', 3, 'PrismMargin', 1987, 39, 'Cash. People forget it is allowed.'),

  reply('loud-day', 1, 'NorthingNote', 3262, 10, 'Gold and the dollar argue in my diary every central bank week.'),
  reply('loud-day', 2, 'OchreCompass', 3250, 13, 'That is what the average is for. One loud day does not move it.'),

  reply('day-of-week', 1, 'QuietQuarter', 5150, 26, 'A pattern in you is still worth knowing.'),
  reply('day-of-week', 2, 'PendulumDesk', 5098, 31, 'Compare Fridays with every other weekday before you believe it. One month has about four Fridays.'),

  reply('not-a-promise', 1, 'AcornLedger', 6850, 29, 'Write that on the first page.'),
  reply('not-a-promise', 2, 'EmberGauge', 6790, 35, 'My worst month looked wonderful in the one before it.'),
]

/** Who stands on the square, left to right, what each is saying, and which way they face. Places are fixed. */
export const STAGE: readonly { talk: string; at: number; facing: 1 | -1 }[] = [
  { talk: 'who-powers-it', at: 0.1, facing: 1 },
  { talk: 'eth-after-a-dip', at: 0.3, facing: -1 },
  { talk: 'biotech-basket', at: 0.5, facing: 1 },
  { talk: 'same-seven', at: 0.7, facing: -1 },
  { talk: 'four-small-buys', at: 0.9, facing: -1 },
]

const authorsById = new Map(AUTHORS.map((a) => [a.id, a]))
const talksById = new Map(TALKS.map((t) => [t.id, t]))

export const authorOf = (id: string): Author | undefined => authorsById.get(id)
export const talkOf = (id: string | null | undefined): Talk | undefined => (id ? talksById.get(id) : undefined)
export const repliesTo = (talk: string): Reply[] => REPLIES.filter((r) => r.talk === talk)
/** The views that are about one seeded strategy, newest first. */
export const talksAbout = (strategy: string): Talk[] => TALKS.filter((t) => t.strategy === strategy)

/** A person in the shape the server gives a seeded creator, so the same face is drawn in both places. */
export const profileOf = (author: Author): CreatorProfile => ({ username: author.id, personality: author.personality, bio: author.voice, avatar: author.avatar })

/** "just now", "12 minutes ago", "3 hours ago", "yesterday", "4 days ago". */
export function ago(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.floor(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

/** Whether a view answers a search: its words, its author, or what that author is like. */
export function talkMatches(talk: Talk, text: string): boolean {
  const q = text.trim().toLowerCase()
  if (!q) return true
  const author = authorOf(talk.author)
  return [talk.title, talk.body, talk.author, author?.personality ?? ''].some((part) => part.toLowerCase().includes(q))
}
