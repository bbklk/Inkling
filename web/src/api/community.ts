/**
 * The community: posts, following, remixing and a creator's simulated fees.
 *
 * Everything here is test money. A post is a snapshot of one rule; following or
 * remixing it makes a private draft for the reader and never moves money.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import type * as C from '@contract'
import { ApiError, get, post as send } from '@/api/client'
import { keys } from '@/api/queries'
import type { Backtest, Plan, Strategy } from '@/api/types'
import { duration, newId, pct, plural, usd, utcDay } from '@/lib/format'

// ── Shapes the live API returns ─────────────────────────────────────────────

/** The replay summary frozen into a post at the moment it was published. Demo posts carry none. */
export interface ReplaySnapshot {
  total_return_pct: number
  max_drawdown_pct: number
  source: string
  start: C.UTC
  end: C.UTC
  trade_count: number
}

export interface Post extends C.Post { replay?: ReplaySnapshot }

export interface Subscription extends C.Subscription { status?: string }

export interface DiscoverPage { posts: Post[]; following: Subscription[] }

/** A post's rule replayed on today's window. It belongs to no strategy, so it has no request id or version. */
export type PostReplay = Omit<Backtest, 'request_id' | 'strategy_id' | 'version' | 'execution_readiness'>

export interface PostDetail { post: Post; backtest: PostReplay }

export interface EarningsEntry {
  post_id: string
  follower: string
  active_seconds: number
  amount: C.Money
  rate_pct: string
  /** Unrounded, so a few seconds of fees are not shown as nothing. */
  accrued: string
}

export interface EarningsView {
  mode: 'Simulation'
  as_of: C.UTC
  accrued: C.Money
  /** Accrued since 00:00 UTC today. */
  today: C.Money
  aum: C.Money
  followers: number
  entries: EarningsEntry[]
}

/** A remix comes back as the new draft itself, without the request echo other strategy calls carry. */
export type Draft = Omit<Strategy, 'request_id' | 'execution_readiness'> & { request_id?: string }

export interface PublishInput { strategy_id: string; version: number; title: string; thesis: string; fee_pct: string }

// ── Requests ────────────────────────────────────────────────────────────────

export const communityKeys = {
  discover: ['discover'] as const,
  post: (id: string) => ['post', id] as const,
  earnings: ['earnings'] as const,
}

const retry = (count: number, error: unknown) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

/** What went wrong, in the server's own safe words when it gave any. */
export const reason = (error: unknown) => (error instanceof Error ? error.message : 'Try again in a moment.')

export const useDiscover = () =>
  useQuery({ queryKey: communityKeys.discover, queryFn: () => get<DiscoverPage>('/api/discover'), retry, staleTime: 10_000 })

// A replay window ends at the last UTC midnight, so one answer stays good for a while.
const REPLAY_FRESH = 5 * 60_000
const fetchPost = (id: string) => get<PostDetail>(`/api/community/${encodeURIComponent(id)}`)

export const usePost = (id: string) =>
  useQuery({ queryKey: communityKeys.post(id), queryFn: () => fetchPost(id), retry, staleTime: REPLAY_FRESH, enabled: id !== '' })

/** Current replays for several posts at once. Opening one of them later reuses the same answer. */
export function usePostReplays(ids: readonly string[]) {
  return useQueries({
    queries: ids.map((id) => ({ queryKey: communityKeys.post(id), queryFn: () => fetchPost(id), retry, staleTime: REPLAY_FRESH })),
    combine: (results) => {
      const byId = new Map<string, PostReplay | 'failed'>()
      results.forEach((r, i) => {
        if (r.data) byId.set(ids[i]!, r.data.backtest)
        else if (r.isError) byId.set(ids[i]!, 'failed')
      })
      return byId
    },
  })
}

/** Fees keep adding up by the second, so the figures are read again every half minute. */
export const useEarnings = (enabled = true) =>
  useQuery({ queryKey: communityKeys.earnings, queryFn: () => get<EarningsView>('/api/creator/earnings'), retry, staleTime: 5_000, refetchInterval: 30_000, enabled })

export function usePublish() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: PublishInput) => send<Post>('/api/community/publish', { request_id: newId(), ...input }),
    onSuccess: (created) => {
      client.setQueryData<DiscoverPage>(communityKeys.discover, (page) => (page ? { ...page, posts: [created, ...page.posts] } : page))
      void client.invalidateQueries({ queryKey: communityKeys.discover })
    },
  })
}

/** Following makes a private draft in the reader's account, so their home list changes too. */
export function useJoin(postId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { amount: string; confirmed_version: number }) =>
      send<Subscription>(`/api/community/${encodeURIComponent(postId)}/join`, { request_id: newId(), ...input }),
    onSuccess: (sub) => {
      client.setQueryData<DiscoverPage>(communityKeys.discover, (page) =>
        page && !page.following.some((f) => f.post_id === sub.post_id) ? { ...page, following: [sub, ...page.following] } : page)
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: communityKeys.discover })
      void client.invalidateQueries({ queryKey: keys.home })
    },
  })
}

export function useRemix(postId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { amount: string }) =>
      send<Draft>(`/api/community/${encodeURIComponent(postId)}/remix`, { request_id: newId(), ...input }),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.home }),
  })
}

// ── Reading a replay as plain figures ───────────────────────────────────────

/**
 * Every replay runs one rule inside a $10,000 test account, and the API reports
 * returns against that account. A post's own summary leaves the account size out;
 * the full replay states it as `initial_capital`.
 */
export const REPLAY_ACCOUNT = 10_000

export interface Figures {
  /** `published` is the summary frozen when the post was made; `current` was replayed for this visit. */
  taken: 'published' | 'current'
  source: string
  start: number
  end: number
  trades: number
  /** Dollars the rule put in. */
  stake: number
  /** Dollars gained or lost by the end of the window. */
  pnl: number
  /** The same result against the money put in, in points. */
  returnPct: number
  /** Deepest fall from a high, against the money put in, as a positive number of points. */
  deepestPct: number
  /** Holding the same amount for the whole window instead, in points. Only a full replay knows it. */
  holdPct: number | null
}

const points = (dollars: number, stake: number) => (stake > 0 ? (dollars / stake) * 100 : 0)

/** Exact deepest fall in dollars, read off the equity curve. */
function deepestFall(curve: PostReplay['curve'], start: number): number {
  let peak = start
  let worst = 0
  for (const p of curve) {
    const equity = Number(p.equity)
    if (equity > peak) peak = equity
    if (peak - equity > worst) worst = peak - equity
  }
  return worst
}

export function figuresOf(post: Post, current?: PostReplay | null): Figures | null {
  const stake = Number(post.plan.amount)
  if (current) {
    const account = Number(current.initial_capital ?? REPLAY_ACCOUNT)
    const pnl = Number(current.profit_loss)
    const fall = current.curve.length ? deepestFall(current.curve, account) : (current.max_drawdown_pct / 100) * account
    return {
      taken: 'current',
      source: current.source,
      start: current.start,
      end: current.end,
      trades: current.trade_count ?? current.trades.length,
      stake,
      pnl,
      returnPct: points(pnl, stake),
      deepestPct: points(fall, stake),
      holdPct: current.benchmark_return_pct === undefined ? null : points((current.benchmark_return_pct / 100) * account, stake),
    }
  }
  const snap = post.replay
  if (!snap) return null
  const pnl = (snap.total_return_pct / 100) * REPLAY_ACCOUNT
  return {
    taken: 'published',
    source: snap.source,
    start: snap.start,
    end: snap.end,
    trades: snap.trade_count,
    stake,
    pnl: Math.round(pnl * 100) / 100,
    returnPct: points(pnl, stake),
    deepestPct: points((snap.max_drawdown_pct / 100) * REPLAY_ACCOUNT, stake),
    holdPct: null,
  }
}

export type Outcome = 'gained' | 'lost' | 'level' | 'idle'

export const outcomeOf = (f: Figures): Outcome =>
  f.trades === 0 ? 'idle' : f.pnl > 0 ? 'gained' : f.pnl < 0 ? 'lost' : 'level'

// ── Browsing ────────────────────────────────────────────────────────────────

export type Scope = 'all' | 'people' | 'demo' | 'following'
export type Order = 'new' | 'best' | 'calm'
export type Horizon = 'any' | 'day' | 'week' | 'longer'
export type Depth = 'any' | 'shallow' | 'middle' | 'deep'

export interface Browse {
  text: string
  scope: Scope
  asset: string
  kind: string
  horizon: Horizon
  outcome: 'any' | Outcome
  depth: Depth
  order: Order
}

export const browseDefaults: Browse = { text: '', scope: 'all', asset: 'any', kind: 'any', horizon: 'any', outcome: 'any', depth: 'any', order: 'new' }

export const horizonOf = (plan: Plan): Exclude<Horizon, 'any'> =>
  plan.exit_minutes <= 1440 ? 'day' : plan.exit_minutes <= 10080 ? 'week' : 'longer'

export const depthOf = (f: Figures): Exclude<Depth, 'any'> => (f.deepestPct < 2 ? 'shallow' : f.deepestPct <= 10 ? 'middle' : 'deep')

export function matchesText(post: Post, text: string): boolean {
  const needle = text.trim().toLowerCase()
  if (!needle) return true
  return [post.title, post.creator, post.plan.symbol].some((field) => field.toLowerCase().includes(needle))
}

/** `undefined` means the replay has not arrived yet; `null` means it could not be run. */
export type FiguresLookup = (post: Post) => Figures | null | undefined

export interface Browsed {
  posts: Post[]
  /** Posts that fit everything else but whose replay is still on its way, so a figure filter cannot place them yet. */
  waiting: number
}

/**
 * Filters and orders the wall. Ordering never drops a post: a loss sorts below a
 * gain but stays on the page, and a post without figures goes to the end.
 */
export function browse(posts: readonly Post[], q: Browse, figures: FiguresLookup, following: ReadonlySet<string>): Browsed {
  let waiting = 0
  const needsFigures = q.outcome !== 'any' || q.depth !== 'any'
  const kept = posts.filter((p) => {
    if (!matchesText(p, q.text)) return false
    if (q.scope === 'people' && p.demo) return false
    if (q.scope === 'demo' && !p.demo) return false
    if (q.scope === 'following' && !following.has(p.id)) return false
    if (q.asset !== 'any' && p.plan.symbol !== q.asset) return false
    if (q.kind !== 'any' && p.plan.entry.op !== q.kind) return false
    if (q.horizon !== 'any' && horizonOf(p.plan) !== q.horizon) return false
    if (!needsFigures) return true
    const f = figures(p)
    if (f === undefined) { waiting += 1; return false }
    if (f === null) return false
    if (q.outcome !== 'any' && outcomeOf(f) !== q.outcome) return false
    if (q.depth !== 'any' && depthOf(f) !== q.depth) return false
    return true
  })
  const rank = (p: Post): number | null => {
    const f = figures(p)
    if (!f) return null
    return q.order === 'best' ? -f.returnPct : f.deepestPct
  }
  const ordered = kept
    .map((p, index) => ({ p, index, key: q.order === 'new' ? -p.created_at : rank(p) }))
    .sort((a, b) => {
      if (a.key === null || b.key === null) return a.key === b.key ? a.index - b.index : a.key === null ? 1 : -1
      return a.key - b.key || a.index - b.index
    })
    .map((x) => x.p)
  return { posts: ordered, waiting }
}

export function tally(list: readonly Figures[]): Record<Outcome, number> {
  const counts: Record<Outcome, number> = { gained: 0, lost: 0, level: 0, idle: 0 }
  for (const f of list) counts[outcomeOf(f)] += 1
  return counts
}

// ── Words ───────────────────────────────────────────────────────────────────

/** A short name for a rule, offered as the starting title of a post. */
export function suggestTitle(plan: Plan): string {
  const s = plan.symbol
  const v = plan.entry.value ?? 0
  const n = plan.entry.period ?? 14
  const lead = plan.mode === 'Watch' ? 'Watching ' : plan.side === 'sell' ? 'Selling ' : ''
  const name = (() => {
    switch (plan.entry.op) {
      case 'now': return plan.mode === 'Watch' ? `Watching ${s}` : plan.side === 'sell' ? `Selling ${s} now` : `Buying ${s} now`
      case 'drop': return `${lead}${s} on a ${v}% dip`
      case 'below': return `${lead}${s} under ${usd(v, 0)}`
      case 'above': return `${lead}${s} over ${usd(v, 0)}`
      case 'rsi_below': return `${lead}${s} when RSI is under ${v}`
      case 'rsi_recovery': return `${lead}${s} as RSI climbs back over ${v}`
      case 'bounce': return `${lead}${s} on a ${v}% bounce`
      case 'above_sma': return `${lead}${s} above its ${n}-bar average`
      case 'volume': return `${lead}${s} on ${v}× volume`
      case 'breakout': return `${lead}${s} at a ${n}-bar high`
      case 'friday': return `${lead}${s} on Fridays`
      default: return `${lead}${s} on a combined signal`
    }
  })()
  return name.slice(0, 70)
}

/**
 * Whether this version has the 30-day replay a post must carry.
 *
 * A replay that was just run names its version and length. The one restored with
 * a strategy names neither: the server looks it up as the 30-day replay of the
 * current version, so its presence is the answer.
 */
export function isReplayed(strategy: Pick<Strategy, 'version'>, backtest: Backtest | null): boolean {
  if (!backtest) return false
  const run: { version?: number; days?: number } = backtest
  return (run.version === undefined || run.version === strategy.version) && (run.days === undefined || run.days === 30)
}

/** "1" → "1%", "2.50" → "2.5%". */
export const feeText = (fee: string) => `${Number(fee)}%`

/** What a fee adds up to over one day at a given amount, in dollars. For display only. */
export const feePerDay = (amount: string | number, ratePct: string | number) => (Number(amount) * Number(ratePct)) / 100 / 365

/** Dollars with enough decimals that a few seconds of fees are not shown as nothing. */
export function fineUsd(value: string | number): string {
  const n = Number(value)
  // Anything that rounds to a cent or more reads as ordinary money.
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) >= 0.005) return usd(n)
  return usd(n, Math.min(8, 1 - Math.floor(Math.log10(Math.abs(n)))))
}

/** A total the server has already rounded to cents: a few seconds of fees come back as zero. */
export const centsOrLess = (rounded: string, somethingCounted: boolean) =>
  Number(rounded) === 0 && somethingCounted ? 'less than a cent' : usd(rounded)

export function activeFor(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return s < 60 ? plural(s, 'second') : duration(Math.floor(s / 60))
}

/** The plan a follower or remixer actually receives: a simulation from the UTC open, with no deadline. */
export function copyPlan(plan: Plan, amount: number): Plan {
  return { ...plan, amount: String(amount), mode: 'Simulation', basis: 'utc_open', reference: null, reference_time: null, expires_at: null }
}

/** The most test money one reader may have following posts at a time. */
export const FOLLOW_BUDGET = 10_000

export function joinProblem(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong and nothing was changed. Try again.'
  if (error.status === 404) return 'This post is no longer available, so it cannot be followed.'
  if (error.status === 409 && error.detail === 'Following budget exceeded') {
    return `That would put more than ${usd(FOLLOW_BUDGET, 0)} of your test money behind other people\u2019s posts, which is the limit. Choose a smaller amount.`
  }
  if (error.status === 409) return 'This post changed while you were reading it. The latest version is shown now. Check the rule, then follow again.'
  return error.message
}

/** A replay's result in words, with its sign: "Lost $0.44" + " on $100 (−0.44%)". */
export function resultWords(f: Figures): { lead: string; rest: string; negative: boolean } {
  const on = ` on ${usd(f.stake, 0)} (${pct(f.returnPct)})`
  switch (outcomeOf(f)) {
    case 'idle': return { lead: 'Never traded', rest: ': its condition did not come up', negative: false }
    case 'gained': return { lead: `Gained ${usd(f.pnl)}`, rest: on, negative: false }
    case 'lost': return { lead: `Lost ${usd(-f.pnl)}`, rest: on, negative: true }
    case 'level': return { lead: 'Broke even', rest: on, negative: false }
  }
}

/** The days a replay covers. Its window ends at a UTC midnight, so the last day is the one before. */
export const windowText = (f: Pick<Figures, 'start' | 'end'>) => `${utcDay(f.start)} to ${utcDay(f.end - 1)}`
