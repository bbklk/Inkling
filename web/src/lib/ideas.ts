import type { Activity, Idea, Plan, Proposal, Strategy } from '@/api/types'
import { duration, usd } from './format'

/** Longest idea the API accepts. */
export const MAX_IDEA = 1500
/** Longest answer the API accepts. */
export const MAX_ANSWER = 200

/** Views a reader could hold. Shown as a starting point only when there are no real headlines to offer. */
export const EXAMPLE_VIEWS = [
  'I think Anthropic is overvalued.',
  'Biotech is going to be massive.',
  'I\u2019m nervous about the market this month.',
  'If ETH drops 3% today, buy $100 of it.',
  'I want to buy when there\u2019s blood in the streets.',
  'Buy ETH when it stops falling like a knife.',
]

export interface Headline { title: string; source: string; url: string; published_at: number; topic?: string }

/** Feed titles often repeat the publisher after a dash; the source is already shown next to it. */
export function headlineTitle(h: Pick<Headline, 'title' | 'source'>): string {
  const tail = ` - ${h.source}`
  return h.title.endsWith(tail) ? h.title.slice(0, -tail.length) : h.title
}

/** Only headlines that can be opened safely and dated are shown. */
export function usableHeadlines(news: unknown): Headline[] {
  if (!Array.isArray(news)) return []
  return (news as Partial<Headline>[]).filter(
    (h): h is Headline => typeof h?.title === 'string' && h.title.length > 0 && typeof h.url === 'string' && h.url.startsWith('https://') && typeof h.published_at === 'number',
  ).map((h) => ({ ...h, source: h.source || 'Unknown source' }))
}

const intents: Record<string, string> = {
  'Market Opinion': 'a view on the market',
  'Company Opinion': 'a view on a company',
  'Sector Thesis': 'a view on a sector',
  'Macro Thesis': 'a view on the economy',
  Emotional: 'a feeling about the market',
  'Direct Order': 'an instruction to trade right away',
  'Conditional Order': 'an instruction with a condition',
  'Quantitative Strategy': 'a rule built on indicators',
  Metaphor: 'a figure of speech',
  'Portfolio Management': 'a question about your holdings',
}

export const intentWords = (intent: string) => intents[intent] ?? intent.toLowerCase()

/** `understood.source` names what read the words: the language model ("Agno") or the fixed keyword rules. */
export function sourceWords(source: unknown): string {
  if (source === 'Agno') return 'Read by the language model, then checked against fixed rules.'
  if (source === 'Rules') return 'Read with fixed keyword rules. No language model was used.'
  return typeof source === 'string' && source ? `Read by: ${source}.` : 'How it was read was not reported.'
}

const fields: Record<string, string> = {
  symbol: 'Asset', side: 'Direction', amount: 'Amount', drop: 'Drop', when: 'When', focus: 'Approach', basis: 'Measured from',
  mode: 'Runs on', exit: 'Exit', risk: 'Risk', frequency: 'How often', horizon: 'Time frame', entry: 'Entry', timing: 'Timing',
}

export const fieldLabel = (field: string) => fields[field] ?? field.charAt(0).toUpperCase() + field.slice(1)

/** Fields whose answer is one of a fixed set on the server: any other text is rejected later, when strategies are written. */
export const closedField = (field: string) => field === 'mode'

export interface Slot {
  key: string
  label: string
  /** null means still open. */
  value: string | null
  /** Where a known value came from: the reader's own words, or an answer they gave. */
  from: 'words' | 'answer' | null
}

const money = (raw: string) => {
  const digits = raw.replace(/[^0-9.]/g, '')
  return digits && Number.isFinite(Number(digits)) ? usd(digits, Number(digits) % 1 ? 2 : 0) : raw
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null)

/**
 * What is known and what is still open, in the order a rule is read:
 * asset, direction, amount, trigger, timing, then every clarifying answer.
 * A slot the API is asking about right now is listed as open.
 */
export function understoodSlots(idea: Idea): Slot[] {
  const u = idea.understood ?? {}
  const a = idea.answers ?? {}
  const slots: Slot[] = []
  const core = (key: 'symbol' | 'side' | 'amount', show: (v: string) => string) => {
    const answered = text(a[key])
    const said = text(u[key])
    const value = answered ?? said
    slots.push({ key, label: fieldLabel(key), value: value ? show(value) : null, from: answered ? 'answer' : said ? 'words' : null })
  }
  core('symbol', (v) => v.toUpperCase())
  core('side', capital)
  core('amount', money)
  if (typeof u.drop_pct === 'number') slots.push({ key: 'drop', label: fieldLabel('drop'), value: `${u.drop_pct}%`, from: 'words' })
  if (u.today === true) slots.push({ key: 'when', label: fieldLabel('when'), value: 'Today only', from: 'words' })
  for (const [key, value] of Object.entries(a)) {
    if (key === 'symbol' || key === 'side' || key === 'amount' || !text(value)) continue
    slots.push({ key, label: fieldLabel(key), value: String(value), from: 'answer' })
  }
  const asking = idea.question?.field
  if (asking && !slots.some((s) => s.key === asking)) slots.push({ key: asking, label: fieldLabel(asking), value: null, from: null })
  return slots
}

/**
 * The strategies written for one idea. Strategies carry their `idea_id`; ones written before
 * the API added it are matched on the original words and on time (a strategy belongs to the
 * latest idea with those words that was written before it).
 */
export function strategiesFor(idea: Idea, ideas: Idea[], strategies: Strategy[]): Strategy[] {
  const born = idea.created_at ?? 0
  const next = ideas.reduce(
    (t, o) => (o.idea_id !== idea.idea_id && o.text === idea.text && (o.created_at ?? 0) > born ? Math.min(t, o.created_at ?? Infinity) : t),
    Infinity,
  )
  return strategies.filter((s) => {
    const linked = (s as { idea_id?: string | null }).idea_id
    if (linked) return linked === idea.idea_id
    const at = s.created_at ?? born
    return s.original_idea === idea.text && at >= born && at < next
  })
}

/** Ideas with no strategy yet, newest first. */
export function unfinishedIdeas(ideas: Idea[], strategies: Strategy[]): Idea[] {
  return ideas
    .filter((i) => strategiesFor(i, ideas, strategies).length === 0)
    .sort((x, y) => (y.created_at ?? 0) - (x.created_at ?? 0))
}

/** The chosen approach first, as the API orders a fresh set; then newest, then by name, so a reload keeps the order. */
export function orderProposals(list: Strategy[], focus: string | undefined): Strategy[] {
  const pick = (s: Strategy) => (focus && s.thesis.toLowerCase() === focus.toLowerCase() ? 0 : 1)
  return [...list].sort((x, y) => pick(x) - pick(y) || (y.created_at ?? 0) - (x.created_at ?? 0) || x.thesis.localeCompare(y.thesis))
}

export interface Fit { kind: 'direct' | 'proxy' | 'watch'; standIn: boolean; label: string; text: string }

/** Says, in words, how close a proposal is to what the reader actually named. */
export function fitOf(plan: Plan, idea: Idea): Fit {
  const named = (text(idea.answers?.symbol) ?? text(idea.understood?.symbol))?.toUpperCase() ?? null
  const standIn = named !== plan.symbol.toUpperCase()
  const gap = `You did not name ${plan.symbol}. It stands in for your view and can move for reasons that have nothing to do with it.`
  if (plan.mode === 'Watch') {
    return { kind: 'watch', standIn, label: 'Watch only', text: `Nothing is bought or sold, not even with test money. You are told when the condition is met.${standIn ? ` ${gap}` : ''}` }
  }
  if (standIn) return { kind: 'proxy', standIn, label: 'Proxy', text: gap }
  return { kind: 'direct', standIn, label: 'Direct', text: `${plan.symbol} is the asset you named.` }
}

/**
 * The exit the reader chose, when the plan does something else. The server keeps a
 * five-minute exit only for ETH and BTC; other assets are held for 30 days whatever was answered.
 */
export function exitGap(answer: unknown, plan: Plan): string | null {
  if (plan.mode === 'Watch' || typeof answer !== 'string') return null
  const minutes = /(\d+)\s*minute/i.exec(answer)
  if (!minutes || Number(minutes[1]) === plan.exit_minutes) return null
  return `You answered \u201c${answer}\u201d, but this one exits after ${duration(plan.exit_minutes)}.`
}

/**
 * The direction a proposal assumes when the reader never gave one. The server stops
 * asking for it once it has had to ask for something else, and fills in its own default.
 */
export function sideGap(idea: Idea, plan: Plan): string | null {
  if (plan.mode === 'Watch') return null
  const said = text(idea.answers?.side) ?? text(idea.understood?.side)
  return said ? null : `You did not say whether to buy or sell. This one assumes you would ${plan.side}.`
}

/** One line per distinct asset: several proposals often share one. */
export function distinctAssets(assets: Proposal[]): Proposal[] {
  const seen = new Set<string>()
  return assets.filter((a) => (seen.has(a.plan.symbol) ? false : (seen.add(a.plan.symbol), true)))
}

const happened: Record<string, string> = {
  ACTIVE: 'Started watching the price',
  MONITORING: 'Checked the price',
  TRIGGERED: 'The condition was met',
  ORDER_SUBMITTED: 'An order was sent',
  RECONCILING: 'An order is being checked with the exchange',
  PARTIALLY_FILLED: 'Part of an order filled',
  FILLED: 'An order filled',
  PAUSED: 'Paused',
  CLOSING: 'Closing the position',
  CLOSED: 'The position was closed',
  CANCELLED: 'Cancelled before it traded',
  EXPIRED: 'Expired without trading',
  REJECTED: 'An order was refused',
  FOLLOWED: 'You followed a shared strategy',
  REGISTERED: 'Your account was opened',
}

/** An event in plain words. Unknown types are shown as the API named them, in lower case. */
export function eventText(event: Activity): string {
  if (event.type === 'READY') return event.version && event.version > 1 ? `Version ${event.version} was saved as a draft` : 'A draft strategy was written'
  return happened[event.type] ?? capital(event.type.replace(/_/g, ' ').toLowerCase())
}

/**
 * `since_last_visit` is only filled in the first home response of a visit: every later
 * request returns just the events since the one before it. The first batch seen for a
 * page load is kept here so the welcome-back summary survives refetches while the tab
 * is open. The home query calls this on every response, so the batch is caught
 * whichever page the reader lands on. A reload starts a new visit.
 */
let away: { session: string; events: Activity[] } | null = null

export function awayEvents(session: string, sinceLastVisit: Activity[]): Activity[] {
  if (away?.session !== session) away = { session, events: sinceLastVisit.filter((e) => e.type !== 'REGISTERED') }
  return away.events
}

const QUESTIONS = 'ideas-questions:'

type Asked = NonNullable<Idea['question']>

/** Questions already seen for an idea in this tab, so an earlier answer can be changed with its original choices. */
export function recallQuestions(ideaId: string): Record<string, Asked> {
  try {
    const raw = sessionStorage.getItem(QUESTIONS + ideaId)
    return raw ? (JSON.parse(raw) as Record<string, Asked>) : {}
  } catch {
    return {}
  }
}

export function rememberQuestion(ideaId: string, question: Asked) {
  try {
    sessionStorage.setItem(QUESTIONS + ideaId, JSON.stringify({ ...recallQuestions(ideaId), [question.field]: question }))
  } catch {
    // Storage can be unavailable in private modes; changing an answer then falls back to typing it.
  }
}

const ASKED = 'ideas-asked:'
const ASK_WINDOW = 20_000

/** True when this tab asked for strategies moments ago: a reload should wait for them, not ask again. */
export function askedRecently(ideaId: string, now = Date.now()): boolean {
  try {
    const at = Number(sessionStorage.getItem(ASKED + ideaId))
    return Number.isFinite(at) && at > 0 && now - at < ASK_WINDOW
  } catch {
    return false
  }
}

export function markAsked(ideaId: string, on: boolean) {
  try {
    if (on) sessionStorage.setItem(ASKED + ideaId, String(Date.now()))
    else sessionStorage.removeItem(ASKED + ideaId)
  } catch {
    // Without storage the page simply relies on the list from the server.
  }
}
