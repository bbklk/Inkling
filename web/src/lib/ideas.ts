import type { ComparisonRow, IdeaComparison } from '@contract'
import type { Activity, Condition, Idea, Plan, Proposal, Strategy } from '@/api/types'
import { duration, pct, plural, usd } from './format'
import { conditionText } from './plan'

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

/** Fields whose answer is one of the choices offered and nothing else: there is nothing to type. */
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

/** The parts of a rule the server reads out of the words, by the name it gives them in `understood`. */
const READ: Record<string, string> = { symbol: 'symbol', amount: 'amount', drop_pct: 'drop', side: 'side', today: 'when', mode: 'mode' }
const CORE = ['symbol', 'side', 'amount']
const shown: Record<string, (v: string) => string> = { symbol: (v) => v.toUpperCase(), side: capital, amount: money, mode: capital }

/**
 * What is known and what is still open. Parts read from the words come first, in the order the
 * server lists them in `understood`; then every clarifying answer; then the part being asked about.
 * Asset, direction and amount are always listed, so a view that names none of them shows three open parts.
 */
export function understoodSlots(idea: Idea): Slot[] {
  const u = idea.understood ?? {}
  const a = idea.answers ?? {}
  const slots: Slot[] = []
  const has = (key: string) => slots.some((s) => s.key === key)
  const stated = (key: string, said: string | null) => {
    const answered = text(a[key])
    const value = answered ?? said
    // What the server read from the words it also files under the answers: that is still the reader's own wording.
    const own = said !== null && (answered === null || answered.toLowerCase() === said.toLowerCase())
    slots.push({ key, label: fieldLabel(key), value: value ? (shown[key] ?? ((v: string) => v))(value) : null, from: own ? 'words' : answered ? 'answer' : null })
  }
  for (const name of Object.keys(u)) {
    const key = READ[name]
    if (!key || has(key)) continue
    if (key === 'drop') {
      if (typeof u.drop_pct === 'number') slots.push({ key, label: fieldLabel(key), value: `${u.drop_pct}%`, from: 'words' })
    } else if (key === 'when') {
      if (u.today === true) slots.push({ key, label: fieldLabel(key), value: 'Today only', from: 'words' })
    } else if (CORE.includes(key) || text(u[name]) || text(a[key])) {
      stated(key, text(u[name]))
    }
  }
  for (const key of CORE) if (!has(key)) stated(key, null)
  for (const [key, value] of Object.entries(a)) {
    if (has(key) || !text(value)) continue
    slots.push({ key, label: fieldLabel(key), value: String(value), from: 'answer' })
  }
  const asking = idea.question?.field
  if (asking && !has(asking)) slots.push({ key: asking, label: fieldLabel(asking), value: null, from: null })
  return slots
}

// ── Where the reader said it ─────────────────────────────────────────────────

/** A stretch of the reader's own sentence that the server read as one part of a rule. */
export interface Part { key: string; start: number; end: number }

/**
 * The sentence in the form the server compares against (compatibility forms folded, lower case),
 * with the position in the original text of every folded character.
 */
function fold(source: string): { folded: string; at: number[] } {
  let folded = ''
  const at: number[] = []
  let i = 0
  for (const ch of source) {
    const f = ch.normalize('NFKC').toLowerCase()
    for (let k = 0; k < f.length; k++) at.push(i)
    folded += f
    i += ch.length
  }
  return { folded, at }
}

type Span = [number, number]
const first = (re: RegExp, t: string): Span | null => {
  const m = re.exec(t)
  return m ? [m.index, m.index + m[0].length] : null
}

/** Other names the server accepts for an asset. */
const NAMES: Record<string, RegExp> = { ETH: /ethereum|以太坊|以太/, BTC: /bitcoin|比特币/ }

function symbolSpan(t: string, symbol: string): Span | null {
  const code = symbol.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!code) return null
  return first(new RegExp(`(?<![a-z0-9])${code}(?![a-z0-9])`), t) ?? (NAMES[symbol.toUpperCase()] ? first(NAMES[symbol.toUpperCase()]!, t) : null)
}

/** Only a number written as money can be the amount: "$100", "100 usd", "100 美元". A bare number never is. */
function amountSpan(t: string, amount: string): Span | null {
  const want = Number(amount)
  if (!Number.isFinite(want)) return null
  const number = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`
  for (const m of t.matchAll(new RegExp(String.raw`(?:\$|usd)\s*(${number})|(${number})\s*(?:美元|usd|刀)`, 'g'))) {
    if (Number((m[1] ?? m[2] ?? '').replace(/,/g, '')) === want) return [m.index, m.index + m[0].length]
  }
  return null
}

/** The percentage with that value; when it is written twice, the one next to a word for falling. */
function dropSpan(t: string, drop: number): Span | null {
  let other: Span | null = null
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
    if (Number(m[1]) !== drop) continue
    const span: Span = [m.index, m.index + m[0].length]
    const near = `${t.slice(Math.max(0, m.index - 16), m.index)} ${t.slice(span[1], span[1] + 12)}`
    if (/drop|fall|dip|pullback|跌|回落|回调/.test(near)) return span
    other ??= span
  }
  return other
}

const SIDES: Record<string, RegExp> = {
  buy: /\bbuy\b|买入|买|做多/,
  sell: /\bsell\b|\bshort\b(?![- ]term)|卖出|卖|做空/,
  watch: /\b(?:watch|observe|monitor|alert|notify)\b|观察|观望|监控|提醒|只看|仅看/,
}
const MODES: Record<string, RegExp> = { simulation: /simulat\w*|模拟/, testnet: /testnet|测试网/, watch: SIDES.watch! }

/**
 * Finds, in the reader's own sentence, the words behind each part the server returned in
 * `understood`, in the server's order. A part whose words cannot be found is simply left out:
 * nothing is ever marked that the server did not return, and nothing is guessed.
 */
export function findParts(source: string, understood: Idea['understood'] | null | undefined): Part[] {
  const u = understood ?? {}
  const { folded, at } = fold(source)
  const parts: Part[] = []
  for (const name of Object.keys(u)) {
    const key = READ[name]
    const value = u[name]
    if (!key || value === null || value === undefined || value === false) continue
    let span: Span | null = null
    if (key === 'symbol' && typeof value === 'string') span = symbolSpan(folded, value)
    else if (key === 'amount' && (typeof value === 'string' || typeof value === 'number')) span = amountSpan(folded, String(value))
    else if (key === 'drop' && typeof value === 'number') span = dropSpan(folded, value)
    else if (key === 'side' && typeof value === 'string' && SIDES[value]) span = first(SIDES[value]!, folded)
    else if (key === 'when' && value === true) span = first(/today|今天|今日/, folded)
    else if (key === 'mode' && typeof value === 'string' && MODES[value.toLowerCase()]) span = first(MODES[value.toLowerCase()]!, folded)
    if (!span || span[1] <= span[0]) continue
    const start = at[span[0]]!
    const last = at[span[1] - 1]!
    const end = last + ((source.codePointAt(last) ?? 0) > 0xffff ? 2 : 1)
    // Two parts never share a word: the one the server lists first keeps it.
    if (parts.some((p) => start < p.end && p.start < end)) continue
    parts.push({ key, start, end })
  }
  return parts
}

export interface Segment { text: string; part?: Part; order?: number }

/** The sentence cut into plain and marked stretches, left to right. `order` is the part's place in the server's list. */
export function segments(source: string, parts: Part[]): Segment[] {
  const out: Segment[] = []
  let at = 0
  for (const part of [...parts].sort((x, y) => x.start - y.start)) {
    if (part.start > at) out.push({ text: source.slice(at, part.start) })
    out.push({ text: source.slice(part.start, part.end), part, order: parts.indexOf(part) })
    at = part.end
  }
  if (at < source.length) out.push({ text: source.slice(at) })
  return out
}

/** How large the reader's words are set: a short thought is a headline, a long one is a paragraph. */
export function voiceSize(source: string): 'l' | 'm' | 's' {
  let weight = 0
  // Chinese, Japanese and Korean characters are about twice as wide as Latin letters.
  for (const ch of source) weight += /[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 2 : 1
  return weight <= 64 ? 'l' : weight <= 170 ? 'm' : 's'
}

// ── Strategies of an idea ────────────────────────────────────────────────────

/**
 * The strategies written for one idea. A strategy carries the id of its idea and that link is
 * the only thing used for it. Rows saved before the API added the link have none; only those are
 * still matched on the words and on time (a row belongs to the latest idea with the same words
 * written before it), so an old idea keeps its drafts and is not asked for new ones.
 */
export function strategiesFor(idea: Idea, ideas: Idea[], strategies: Strategy[]): Strategy[] {
  const born = idea.created_at ?? 0
  const next = ideas.reduce(
    (t, o) => (o.idea_id !== idea.idea_id && o.text === idea.text && (o.created_at ?? 0) > born ? Math.min(t, o.created_at ?? Infinity) : t),
    Infinity,
  )
  return strategies.filter((s) => {
    if (s.idea_id) return s.idea_id === idea.idea_id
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

/** The answers given so far as one text, whatever order they were given in. */
export const answersKey = (answers: Record<string, string> | undefined) =>
  JSON.stringify(Object.entries(answers ?? {}).sort(([a], [b]) => a.localeCompare(b)))

/** A short, stable fingerprint of a text. Not a secret; two texts sharing one only costs a repeated request. */
function fingerprint(source: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0')
}

/**
 * The request id for an idea's proposals. The server answers an id it has already seen, with the
 * same answers and investor, by returning the strategies it wrote the first time. The id is made
 * from exactly those inputs, so a reload, a second tab or a double click all ask with the same id
 * and can never write a second set, and changing an answer or the investor gives a new one.
 */
export function proposalRequestId(idea: Pick<Idea, 'idea_id' | 'answers'>, profile: Record<string, unknown> | null | undefined): string {
  const investor = typeof profile?.investor === 'string' ? profile.investor : ''
  const own = investor === 'Custom' && typeof profile?.philosophy === 'string' ? profile.philosophy : ''
  return `proposals-${idea.idea_id}-${fingerprint(JSON.stringify([answersKey(idea.answers), investor, own]))}`
}

const PROPOSED = 'ideas-proposed:'

/**
 * The request id this browser last asked an idea's proposals with. An idea that already has
 * strategies from somewhere else (another device, a direct API call) has none, and is shown as
 * it is until the reader changes something.
 */
export function recallProposal(ideaId: string): string | null {
  try {
    return localStorage.getItem(PROPOSED + ideaId)
  } catch {
    return null
  }
}

export function rememberProposal(ideaId: string, requestId: string) {
  try {
    localStorage.setItem(PROPOSED + ideaId, requestId)
  } catch {
    // Without storage an idea that already has strategies is simply shown as the server lists it.
  }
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

// ── Replay figures of a candidate or a proposal ──────────────────────────────

/** One candidate or strategy replayed on the comparison window. Every figure on it may be absent. */
export type ReplayRow = ComparisonRow
export type IdeaReplay = IdeaComparison

/** A drop is written without its reference price here: which price it is measured from is asked separately. */
function entryWords(c: Condition): string {
  if (c.op === 'drop') return `if it drops ${c.value ?? 0}%`
  const kids = (c.children ?? []).map(entryWords)
  if (c.op === 'all') return kids.join(' and ') || 'right away'
  if (c.op === 'any') return kids.join(' or ') || 'right away'
  if (c.op === 'not') return `unless ${kids.join(' or ')}`
  return conditionText(c, 'utc_open')
}

/** A candidate as a sentence, from the fields of its comparison row. */
export function draftText(row: Pick<ComparisonRow, 'symbol' | 'mode' | 'amount' | 'side' | 'entry'>): string {
  if (row.mode === 'Watch') return `Watch ${row.symbol} and tell me ${entryWords(row.entry)}.`
  return `${row.side === 'sell' ? 'Sell' : 'Buy'} ${money(row.amount)} of ${row.symbol} ${entryWords(row.entry)}.`
}

/** The row for a strategy as it stands now. A row for another version says nothing about this one. */
export const rowFor = (rows: ReplayRow[] | undefined, strategy: Pick<Strategy, 'strategy_id' | 'version'>): ReplayRow | null =>
  rows?.find((r) => r.strategy_id === strategy.strategy_id && r.version === strategy.version) ?? null

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const signed = (value: string | number | null | undefined, digits = 2): string => {
  const n = Number(value)
  return Number.isFinite(n) && Number(n.toFixed(digits)) > 0 ? `+${usd(n, digits)}` : usd(value, digits)
}

export interface Figures {
  /** A condition exists to be met; "buy right away" has none. */
  conditional: boolean
  /** Days on which the condition was met. */
  met: number | null
  /** Fills in words: buys and sells apart when the server counts them apart. */
  fills: string
  /** Money made or lost, signed, to the cent. null when nothing filled. */
  result: string | null
  resultValue: number | null
  /** The same result against the money the plan sets aside, with that money named. */
  ofBudget: string | null
  /** The same result against the whole test account. */
  ofAccount: string | null
  /** How long it was held, against how long it was asked to be held. */
  held: string | null
  /** The server's own note on the holding time. */
  holding: string | null
  /** What the asset itself did over the same days. */
  asset: string | null
}

/**
 * The figures of one replayed row, in words. The server's newer, more exact fields are used when
 * it sends them and the older ones otherwise. Nothing here is worked out in the browser: a
 * percentage is only ever shown next to the amount it is a share of.
 */
export function figures(row: ReplayRow): Figures {
  const watch = row.mode === 'Watch'
  const fills = count(row.fill_count) ?? count(row.trade_count)
  const entries = count(row.entry_count)
  const exits = count(row.exit_count)
  const trips = count(row.round_trip_count)
  const [enter, leave] = row.side === 'sell' ? ['sell', 'buy-back'] : ['buy', 'sell']
  let fillWords = '\u2014'
  if (watch) fillWords = 'None, it only watches'
  else if (entries !== null && exits !== null) {
    fillWords = entries + exits === 0
      ? 'None'
      : `${plural(entries, enter)}, ${exits === 0 ? (row.position_status === 'open' ? 'still held at the end' : `no ${leave}`) : plural(exits, leave)}`
    if (trips !== null && trips > 1) fillWords += ` (${plural(trips, 'round trip')})`
  } else if (fills !== null) fillWords = fills === 0 ? 'None' : plural(fills, 'fill')

  const raw = row.account_impact_usd ?? row.profit_loss_exact ?? row.profit_loss ?? null
  const traded = !watch && (fills ?? ((entries ?? 0) + (exits ?? 0))) > 0
  const value = traded && raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null
  const share = count(row.allocation_return_pct)
  const whole = count(row.portfolio_return_pct) ?? count(row.account_impact_pp)
  const move = count(row.benchmark_price_return_pct)

  const asked = count(row.requested_hold_minutes)
  const actual = count(row.actual_hold_minutes)
  const elapsed = count(row.elapsed_hold_minutes)
  let held: string | null = null
  if (traded && actual !== null) {
    held = `${duration(actual)}${row.holding_rounded_up ? ', rounded up to the next price bar' : ''}`
    if (asked !== null && asked !== actual) held += `. It was asked to hold for ${duration(asked)}`
  } else if (traded && row.position_status === 'open' && elapsed !== null) {
    held = `Still held after ${duration(elapsed)}${asked !== null ? `, of the ${duration(asked)} asked for` : ''}`
  }

  return {
    conditional: row.entry.op !== 'now',
    met: count(row.trigger_days),
    fills: fillWords,
    result: value !== null ? signed(value) : null,
    resultValue: value,
    ofBudget: value !== null && share !== null ? `${pct(share)} of the ${money(row.allocation_usd ?? row.amount)} it sets aside` : null,
    ofAccount: value !== null && whole !== null && Number(whole.toFixed(3)) !== 0 ? `${pct(whole, 3)} of the whole test account` : null,
    held,
    holding: text(row.holding_note),
    asset: move !== null ? `${row.symbol} itself moved ${pct(move)}` : null,
  }
}

/** Money with its sign, for a figure that is counting towards its value. */
export const signedUsd = signed

/**
 * A long question usually opens with what the server found and ends with what it asks. Both are
 * shown in full; this only says where the asking starts, so it can be set as the headline.
 */
export function questionParts(question: string): { lead: string | null; ask: string } {
  const whole = question.trim()
  if (whole.length <= 110) return { lead: null, ask: whole }
  const cut = Math.max(whole.lastIndexOf('. ', whole.length - 2), whole.lastIndexOf('。', whole.length - 2))
  if (cut < 0) return { lead: null, ask: whole }
  return { lead: whole.slice(0, cut + 1).trim(), ask: whole.slice(cut + 1).trim() }
}

// ── Where it can run ─────────────────────────────────────────────────────────

const RUNS: Record<string, string> = {
  Testnet: 'Real orders on the Hyperliquid test exchange, with test money.',
  Simulation: 'Filled here with test money. No exchange is involved.',
  Watch: 'Nothing is bought or sold. You are told when the condition is met.',
}

export interface ModeNote {
  /** What each offered place means, by the name the server gave it. */
  meanings: Record<string, string>
  /** What cannot be changed afterwards. */
  later: string
  /** The testnet would take a differently written idea. */
  rewrite: boolean
}

/**
 * What each place to run means, for exactly the choices the server sent, and what cannot be changed
 * afterwards. `eligible` is the server's reading of the original words: whether they could ever run
 * on the testnet.
 */
export function modeNote(options: string[], eligible: boolean | undefined): ModeNote {
  const meanings = Object.fromEntries(options.filter((o) => RUNS[o]).map((o) => [o, RUNS[o]!]))
  if (options.includes('Testnet')) {
    return { meanings, later: 'The choice cannot be switched to the testnet later, and the server checks the testnet is ready again when you confirm.', rewrite: false }
  }
  if (eligible === false) {
    return {
      meanings,
      later: 'This idea can run as a simulation or be watched. The testnet needs an idea written as an explicit ETH order, such as \u201cBuy $20 of ETH now\u201d, and the choice cannot be switched to it later.',
      rewrite: true,
    }
  }
  return { meanings, later: 'The server does not offer the testnet with these answers, and the choice cannot be switched to it later.', rewrite: false }
}

// ── What happened ────────────────────────────────────────────────────────────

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
 * The events worth a welcome back: those the server still holds unacknowledged, up to the last one
 * that was already waiting when the reader arrived. Later ones happened in front of them. Opening
 * the account is never news.
 */
export const newsSince = (events: Activity[], after: number, upTo: number): Activity[] =>
  events.filter((e) => e.type !== 'REGISTERED' && e.cursor > after && e.cursor <= upTo)

/** The event the server would mark as seen: the one it names, or the newest it listed. */
export const lastWaiting = (home: { since_last_visit: Activity[]; since_last_visit_cursor?: number }): number =>
  typeof home.since_last_visit_cursor === 'number' ? home.since_last_visit_cursor : home.since_last_visit.reduce((m, e) => Math.max(m, e.cursor), 0)

// ── Small memories kept by the browser ───────────────────────────────────────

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

/** The idea the reader has just sent from the home page. Its page plays the arrival once; a reload finds nothing here. */
let sent: string | null = null

export const arrival = {
  mark: (ideaId: string) => { sent = ideaId },
  from: (ideaId: string) => sent === ideaId,
  done: (ideaId: string) => { if (sent === ideaId) sent = null },
}
