// Short investing reminders in each listed investor's own words. Every quote was
// checked against the cited source on 2026-12-29 UTC; wording is the source's own.

export type QuoteTopic =
  | 'patience' | 'risk' | 'value' | 'discipline' | 'humility' | 'independence'
  | 'learning' | 'diversification' | 'data' | 'horizon' | 'simplicity'

export type InvestorKey = 'buffett' | 'munger' | 'dalio' | 'soros' | 'lynch' | 'simons' | 'wood'

export interface Quote {
  id: string
  investor: InvestorKey
  text: string
  source: string
  year: number
  url?: string
  topics: QuoteTopic[]
}

export const INVESTOR_NAMES: Record<InvestorKey, string> = {
  buffett: 'Warren Buffett',
  munger: 'Charlie Munger',
  dalio: 'Ray Dalio',
  soros: 'George Soros',
  lynch: 'Peter Lynch',
  simons: 'Jim Simons',
  wood: 'Cathie Wood',
}

type Entry = Omit<Quote, 'id' | 'investor'>

const letter = (year: number, file = `${year}.html`) => ({
  source: `Berkshire Hathaway shareholder letter, ${year}`,
  year,
  url: `https://www.berkshirehathaway.com/letters/${file}`,
})

const USC_LAW = {
  source: 'USC Law School commencement address, 13 May 2007',
  year: 2007,
  url: 'https://jamesclear.com/great-speeches/2007-usc-law-school-commencement-address-by-charlie-munger',
}
const WORLDLY_WISDOM = {
  source: '\u201cA Lesson on Elementary, Worldly Wisdom\u201d, USC Business School talk, 14 April 1994',
  year: 1994,
  url: 'https://fs.blog/great-talks/a-lesson-on-worldly-wisdom/',
}
const PRINCIPLES_2011 = {
  source: 'Principles (2011 edition), Part 2: My Most Fundamental Life Principles',
  year: 2011,
}
const PRINCIPLES_2011_INTRO = { ...PRINCIPLES_2011, source: 'Principles (2011 edition), Introduction' }
const PRINCIPLES_2011_MGMT = { ...PRINCIPLES_2011, source: 'Principles (2011 edition), Part 3: My Management Principles' }
const CEU_REFLEXIVITY = {
  source: 'Central European University lecture \u201cGeneral Theory of Reflexivity\u201d, 26 October 2009',
  year: 2009,
  url: 'https://www.opensocietyfoundations.org/uploads/9ae17912-2262-4646-8ffc-d01afc934c36/george-soros-general-theory-of-reflexivity-transcript.pdf',
}
const CEU_OPEN_SOCIETY = {
  source: 'Central European University lecture \u201cOpen Society\u201d, 28 October 2009',
  year: 2009,
  url: 'https://www.opensocietyfoundations.org/uploads/ff00a4b4-e422-4935-b50d-4e6f72879f71/george-soros-open-society-transcript.pdf',
}
const JEM_2014 = {
  source: '\u201cFallibility, Reflexivity, and the Human Uncertainty Principle\u201d, Journal of Economic Methodology, 2014',
  year: 2014,
  url: 'https://www.georgesoros.com/2014/01/13/fallibility-reflexivity-and-the-human-uncertainty-principle-2/',
}
const FRONTLINE = {
  source: 'PBS Frontline interview for \u201cBetting on the Market\u201d, 1996',
  year: 1996,
  url: 'https://www.pbs.org/wgbh/pages/frontline/shows/betting/pros/lynch.html',
}
const oneUp = (where: string) => ({ source: `One Up on Wall Street (1989), ${where}`, year: 1989 })
const TED_2015 = {
  source: 'TED2015 interview with Chris Anderson, March 2015',
  year: 2015,
  url: 'https://www.ted.com/talks/jim_simons_the_mathematician_who_cracked_wall_street/transcript',
}
const GUIDING_PRINCIPLES = {
  source: '\u201cMy Guiding Principles\u201d, Simons Foundation essay, 2020',
  year: 2020,
  url: 'https://www.simonsfoundation.org/news/my-guiding-principles/',
}
const II_2025 = {
  source: 'interactive investor \u201cInsider Interview\u201d, 15 December 2025',
  year: 2025,
  url: 'https://www.ii.co.uk/analysis-commentary/ark-invests-cathie-wood-performance-nvidia-and-china-ii537555',
}
const KIPLINGER_2024 = {
  source: 'Kiplinger\u2019s Personal Finance interview, 31 January 2024',
  year: 2024,
  url: 'https://www.kiplinger.com/investing/ark-invest-cathie-wood-is-searching-for-the-next-big-thing',
}

const BY_INVESTOR: Record<InvestorKey, Entry[]> = {
  buffett: [
    { text: 'Our goal is more modest: we simply attempt to be fearful when others are greedy and to be greedy only when others are fearful.', ...letter(1986), topics: ['independence', 'discipline'] },
    { text: 'Mr. Market is there to serve you, not to guide you. It is his pocketbook, not his wisdom, that you will find useful.', ...letter(1987), topics: ['independence', 'value'] },
    { text: '\u2026when we own portions of outstanding businesses with outstanding managements, our favorite holding period is forever.', ...letter(1988), topics: ['patience', 'horizon'] },
    { text: 'It\u2019s far better to buy a wonderful company at a fair price than a fair company at a wonderful price.', ...letter(1989), topics: ['value'] },
    { text: 'Time is the friend of the wonderful business, the enemy of the mediocre.', ...letter(1989), topics: ['patience', 'horizon'] },
    { text: 'We want to do business in such an environment, not because we like pessimism but because we like the prices it produces. It\u2019s optimism that is the enemy of the rational buyer.', ...letter(1990), topics: ['value', 'independence'] },
    { text: '\u2026the stock market serves as a relocation center at which money is moved from the active to the patient.', ...letter(1991), topics: ['patience'] },
    { text: 'We will continue to ignore political and economic forecasts, which are an expensive distraction for many investors and businessmen.', ...letter(1994), topics: ['humility', 'discipline'] },
    { text: 'If you aren\u2019t willing to own a stock for ten years, don\u2019t even think about owning it for ten minutes.', ...letter(1996), topics: ['horizon', 'patience'] },
    { text: 'You only have to be able to evaluate companies within your circle of competence. The size of that circle is not very important; knowing its boundaries, however, is vital.', ...letter(1996), topics: ['simplicity', 'humility'] },
    { text: 'For investors as a whole, returns decrease as motion increases.', ...letter(2005, '2005ltr.pdf'), topics: ['patience', 'discipline'] },
    { text: 'Beware the investment activity that produces applause; the great moves are usually greeted by yawns.', ...letter(2008, '2008ltr.pdf'), topics: ['independence'] },
    { text: 'Games are won by players who focus on the playing field \u2013 not by those whose eyes are glued to the scoreboard.', ...letter(2013, '2013ltr.pdf'), topics: ['discipline', 'horizon'] },
    { text: '\u2026it is insane to risk what you have and need in order to obtain what you don\u2019t need.', ...letter(2017, '2017ltr.pdf'), topics: ['risk'] },
  ],
  munger: [
    { text: 'I constantly see people rise in life who are not the smartest, sometimes not even the most diligent, but they are learning machines.', ...USC_LAW, topics: ['learning'] },
    { text: '\u2026wisdom acquisition is a moral duty. It\u2019s not something you do just to advance in life.', ...USC_LAW, topics: ['learning'] },
    { text: 'I\u2019m not entitled to have an opinion on this subject unless I can state the arguments against my position better than the people do who are supporting it.', ...USC_LAW, topics: ['independence', 'humility'] },
    { text: 'Generally speaking, envy, resentment, revenge, and self-pity are disastrous modes of thought.', ...USC_LAW, topics: ['discipline'] },
    { text: '\u2026the safest way to try and get what you want is to try and deserve what you want.', ...USC_LAW, topics: ['discipline', 'simplicity'] },
    { text: 'It\u2019s not given to human beings to have such talent that they can just know everything about everything all the time.', ...WORLDLY_WISDOM, topics: ['humility'] },
    { text: '\u2026the wise ones bet heavily when the world offers them that opportunity. They bet big when they have the odds. And the rest of the time, they don\u2019t.', ...WORLDLY_WISDOM, topics: ['patience', 'discipline'] },
    { text: 'You have to figure out where you\u2019ve got an edge. And you\u2019ve got to play within your own circle of competence.', ...WORLDLY_WISDOM, topics: ['simplicity', 'humility'] },
    { text: 'If you play games where other people have the aptitudes and you don\u2019t, you\u2019re going to lose.', ...WORLDLY_WISDOM, topics: ['humility', 'simplicity'] },
    { text: '\u2026if you just have one or two that you\u2019re using, the nature of human psychology is such that you\u2019ll torture reality so that it fits your models, or at least you\u2019ll think it does.', ...WORLDLY_WISDOM, topics: ['independence', 'learning'] },
  ],
  dalio: [
    { text: 'The consensus is often wrong, so I have to be an independent thinker. To make any money, you have to be right when they\u2019re wrong.', ...PRINCIPLES_2011, topics: ['independence'] },
    { text: 'In the markets, you can do a huge amount of work and still be wrong.', ...PRINCIPLES_2011, topics: ['humility', 'risk'] },
    { text: 'Bad opinions can be very costly. Most people come up with opinions and there\u2019s no cost to them. Not so in the market.', ...PRINCIPLES_2011, topics: ['risk', 'humility'] },
    { text: 'I stress-tested my opinions by having the smartest people I could find challenge them so I could find out where I was wrong.', ...PRINCIPLES_2011, topics: ['humility', 'learning'] },
    { text: 'I never cared much about others\u2019 conclusions\u2014only for the reasoning that led to these conclusions.', ...PRINCIPLES_2011, topics: ['independence'] },
    { text: 'Sometimes when I know that I don\u2019t know which way the coin is going to flip, I try to position myself so that it won\u2019t have an impact on me either way.', ...PRINCIPLES_2011, topics: ['risk', 'diversification', 'humility'] },
    { text: 'I try to limit my bets to the limited number of things I am confident in.', ...PRINCIPLES_2011, topics: ['discipline', 'simplicity'] },
    { text: 'I learned that everyone makes mistakes and has weaknesses and that one of the most important things that differentiates people is their approach to handling them.', ...PRINCIPLES_2011, topics: ['learning', 'humility'] },
    { text: 'I learned that there is an incredible beauty to mistakes, because embedded in each mistake is a puzzle, and a gem that I could get if I solved it\u2026', ...PRINCIPLES_2011, topics: ['learning'] },
    { text: 'Pain + Reflection = Progress', ...PRINCIPLES_2011, topics: ['learning'] },
    { text: 'People who overweigh the first-order consequences of their decisions and ignore the effects that the second- and subsequent-order consequences will have on their goals rarely reach their goals.', ...PRINCIPLES_2011, topics: ['horizon', 'discipline'] },
    { text: '\u2026I also believe that nothing is certain. I believe that the best we can hope for is highly probable.', ...PRINCIPLES_2011_INTRO, topics: ['humility'] },
    { text: 'It is a reality that there are always multiple possibilities and nothing is certain. All decisions are therefore risk/reward bets.', ...PRINCIPLES_2011_MGMT, topics: ['risk'] },
  ],
  soros: [
    { text: 'My approach works not by making valid predictions but by allowing me to correct false ones.', source: 'The Alchemy of Finance (1987), Part Three: The Real-Time Experiment, Evaluation', year: 1987, topics: ['humility', 'learning'] },
    { text: 'I contend that financial markets are always wrong in the sense that they operate with a prevailing bias\u2026', source: 'The Alchemy of Finance (2003 edition), New Introduction', year: 2003, topics: ['independence'] },
    { text: 'The use of leverage adds an additional dimension of risk to an investment portfolio.', source: 'The Alchemy of Finance (2003 edition), New Introduction', year: 2003, topics: ['risk'] },
    { text: 'It is generally recognized that the complexity of the world in which we live exceeds our capacity to comprehend it.', ...CEU_REFLEXIVITY, topics: ['humility'] },
    { text: '\u2026the participants\u2019 view of the world is always partial and distorted. That is the principle of fallibility.', ...CEU_REFLEXIVITY, topics: ['humility', 'independence'] },
    { text: '\u2026in our effort to simplify an extremely complex reality, we often misconstrue it.', ...CEU_OPEN_SOCIETY, topics: ['humility'] },
    { text: 'Every bubble has two components: an underlying trend that prevails in reality and a misconception relating to that trend\u2026', ...JEM_2014, topics: ['risk', 'independence'] },
    { text: 'Humans face quantifiable risks as well as Knightian uncertainty.', ...JEM_2014, topics: ['risk', 'humility'] },
  ],
  lynch: [
    { text: 'In this business if you\u2019re good, you\u2019re right six times out of ten.', ...FRONTLINE, topics: ['humility', 'risk'] },
    { text: 'I mean stomach is the key organ here. It\u2019s not the brain.', ...FRONTLINE, topics: ['discipline', 'patience'] },
    { text: 'The person that turns over the most rocks wins the game.', ...FRONTLINE, topics: ['data', 'learning'] },
    { text: 'Time is on your side in the stock market. It\u2019s on your side.', ...FRONTLINE, topics: ['patience', 'horizon'] },
    { text: 'I don\u2019t remember anybody predicting the market right more than once, and they predict a lot.', ...FRONTLINE, topics: ['humility'] },
    { text: 'I mean I deal in facts, not forecasting the future.', ...FRONTLINE, topics: ['data', 'humility'] },
    { text: 'You should worry what are stocks going to be 10 years from now, 20 years from now, 30 years from now.', ...FRONTLINE, topics: ['horizon'] },
    { text: 'I\u2019ve always said if you spend 13 minutes a year on economics, you\u2019ve wasted 10 minutes.', ...FRONTLINE, topics: ['simplicity', 'humility'] },
    { text: 'Investing without research is like playing stud poker and never looking at the cards.', ...oneUp('Part II'), topics: ['data', 'discipline'] },
    { text: 'The trick is not to learn to trust your gut feelings, but rather to discipline yourself to ignore them.', ...oneUp('ch. 4'), topics: ['discipline'] },
    { text: 'Stand by your stocks as long as the fundamental story of the company hasn\u2019t changed.', ...oneUp('ch. 4'), topics: ['patience', 'discipline'] },
    { text: 'Some people automatically sell the \u201cwinners\u201d\u2014stocks that go up\u2014and hold on to their \u201closers\u201d\u2014stocks that go down\u2014which is about as sensible as pulling out the flowers and watering the weeds.', ...oneUp('ch. 16'), topics: ['discipline', 'patience'] },
    { text: 'Trying to predict the direction of the market over one year, or even two years, is impossible.', ...oneUp('ch. 20'), topics: ['humility'] },
  ],
  simons: [
    { text: 'Do something new; don\u2019t run with the pack. \u2026 If I am one of N people all working on the same problem, there is very little chance I will win.', ...GUIDING_PRINCIPLES, topics: ['independence'] },
    { text: 'Don\u2019t give up easily. Some things take much longer than one initially expects. If the goal is worth achieving, just stick with it.', ...GUIDING_PRINCIPLES, topics: ['patience', 'discipline'] },
    { text: 'I made quite a lot of money with pure luck. I mean, I think it was pure luck. It certainly wasn\u2019t mathematical modeling.', ...TED_2015, topics: ['humility'] },
    { text: 'You design an algorithm, you test it out on a computer. Does it work? Doesn\u2019t it work?', ...TED_2015, topics: ['data'] },
    { text: 'Any one anomaly might be a random thing; however, if you have enough data you can tell that it\u2019s not.', ...TED_2015, topics: ['data'] },
    { text: 'But these things fade after a while; anomalies can get washed out. So you have to keep on top of the business.', ...TED_2015, topics: ['learning', 'humility'] },
    { text: 'Trend-following would have been great in the \u201960s, and it was sort of OK in the \u201970s. By the \u201980s, it wasn\u2019t.', ...TED_2015, topics: ['learning', 'data'] },
  ],
  wood: [
    { text: 'The other thing I\u2019ll say about volatility, in particular: volatility is not a measure of risk; it is a measure of uncertainty.', ...II_2025, topics: ['risk'] },
    { text: '\u2026as I always say to our team, we have a five-year investment time horizon.', ...II_2025, topics: ['horizon', 'patience'] },
    { text: '\u2026we don\u2019t chase momentum. We sell into sharp appreciations and we buy into sharp depreciations of various stocks.', ...II_2025, topics: ['discipline', 'independence'] },
    { text: 'We\u2019re very focused on valuation, but not today\u2019s \u2014 the valuation in five years.', ...KIPLINGER_2024, topics: ['value', 'horizon'] },
    { text: 'We have a three-step process. We start with research to size the market. Then we do an analysis of each stock.', ...KIPLINGER_2024, topics: ['data', 'discipline'] },
    { text: 'What I suggest to my family members is that they dollar-cost average.', ...KIPLINGER_2024, topics: ['discipline', 'patience'] },
  ],
}

const KEYS = Object.keys(INVESTOR_NAMES) as InvestorKey[]

export const QUOTES: readonly Quote[] = KEYS.flatMap((investor) =>
  BY_INVESTOR[investor].map((entry, i) => ({ id: `${investor}-${String(i + 1).padStart(2, '0')}`, investor, ...entry })),
)

const isListed = (value: string | null | undefined): value is InvestorKey =>
  typeof value === 'string' && (KEYS as readonly string[]).includes(value)

/** The listed investor's quotes; for an unknown or missing investor, all quotes. */
export function quotesFor(investor: string | null | undefined): readonly Quote[] {
  return isListed(investor) ? QUOTES.filter((q) => q.investor === investor) : QUOTES
}

/**
 * One quote for the investor. Quotes on `topic` are preferred when there are any;
 * ids in `seen` are avoided until every candidate has been seen.
 */
export function pickQuote(
  investor: string | null | undefined,
  opts: { topic?: QuoteTopic; seen?: readonly string[]; random?: () => number } = {},
): Quote | null {
  const { topic, seen = [], random = Math.random } = opts
  const pool = quotesFor(investor)
  const onTopic = topic ? pool.filter((q) => q.topics.includes(topic)) : []
  const candidates = onTopic.length ? onTopic : pool
  if (!candidates.length) return null
  const fresh = candidates.filter((q) => !seen.includes(q.id))
  const from = fresh.length ? fresh : candidates
  const index = Math.min(from.length - 1, Math.max(0, Math.floor(random() * from.length)))
  return from[index] ?? null
}
