/**
 * The community: posts, following, remixing and a creator's simulated fees.
 *
 * Everything here is test money. A post is a snapshot of one rule; following or
 * remixing it makes a private draft for the reader and never moves money.
 *
 * Every figure and every relationship comes from the server. This file asks for
 * them, chooses which one to show, and words it. It never works a figure out.
 */
import { useState } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import type * as C from '@contract'
import { ApiError, get, post as send } from '@/api/client'
import { keys } from '@/api/queries'
import type { Backtest, Plan, Strategy } from '@/api/types'
import { dollars, duration, newId, pct, plural, usd, utcDay } from '@/lib/format'
import type { SignatureSpec } from '@/lib/signature'

// ── Shapes ──────────────────────────────────────────────────────────────────

/** A post on the wall. An example post also carries its fictional creator and audience. */
export type Post = C.Post & Partial<Pick<C.DemoPost, 'creator_profile' | 'creator_earnings' | 'activity_as_of'>>

export type Profile = C.CreatorProfile

/** The replay summary a post carries. An example post has none until the server has replayed it. */
export type Summary = C.ReplaySummary

export type Subscription = C.Subscription

export type Stopped = C.StoppedSubscription

export interface DiscoverPage { posts: Post[]; following: Subscription[] }

/** A post's rule replayed for this visit. It belongs to no strategy, so it has no request id or version. */
export type PostReplay = C.CommunityReplay

export interface PostDetail { post: Post; backtest: PostReplay }

export type EarningsView = C.EarningsResponse

export type EarningsEntry = C.EarningsEntry

/** A remix comes back as the new draft itself. */
export type Draft = C.SavedStrategy

// ── Requests ────────────────────────────────────────────────────────────────

export const communityKeys = {
  discover: ['discover'] as const,
  post: (id: string) => ['post', id] as const,
  earnings: ['earnings'] as const,
}

const retry = (count: number, error: unknown) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

const action = (id: string, name: string) => `/api/community/${encodeURIComponent(id)}/${name}`

/** What went wrong, in the server's own safe words when it gave any. */
export const reason = (error: unknown) => (error instanceof Error ? error.message : 'Try again in a moment.')

export const isMissing = (error: unknown) => error instanceof ApiError && error.status === 404

/**
 * One request id per attempt. A retry or a second click that asks for the same thing reuses
 * the id, so the server answers with its first result instead of doing the work twice. Asking
 * for something different is a new attempt, because the server refuses an id whose details changed.
 */
export function attemptIds(make: () => string = newId) {
  let held: { key: string; id: string } | null = null
  return {
    idFor(details: unknown): string {
      const key = JSON.stringify(details)
      if (held?.key !== key) held = { key, id: make() }
      return held.id
    },
    /** The attempt succeeded: the next press is a new request. */
    done() { held = null },
  }
}

/** The attempt ids of one control, kept for as long as it is on the page. */
export const useAttempt = () => useState(() => attemptIds())[0]

export const useDiscover = () =>
  useQuery({ queryKey: communityKeys.discover, queryFn: () => get<DiscoverPage>('/api/discover'), retry, staleTime: 10_000 })

// A replay window ends at the last UTC midnight, so one answer stays good for a while.
const REPLAY_FRESH = 5 * 60_000
const fetchPost = (id: string) => get<PostDetail>(`/api/community/${encodeURIComponent(id)}`)

export const usePost = (id: string, enabled = true) =>
  useQuery({ queryKey: communityKeys.post(id), queryFn: () => fetchPost(id), retry, staleTime: REPLAY_FRESH, enabled: enabled && id !== '' })

/**
 * A post's full replay for its card on the wall. It is asked for once, when the reader reaches
 * for the card, and then kept: a wall of cards must never ask for every replay, or again for
 * all of them when the window comes back into view.
 */
export const useCardReplay = (id: string, wanted: boolean) =>
  useQuery({
    queryKey: communityKeys.post(id), queryFn: () => fetchPost(id), enabled: wanted && id !== '',
    retry: false, staleTime: Infinity, gcTime: 30 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })

/**
 * Whether posts that are missing from the wall can still be opened. The wall lists only the
 * newest public posts, so absence alone does not say a post was unpublished: its own address does.
 */
export function useStillPublic(ids: readonly string[]) {
  return useQueries({
    queries: ids.map((id) => ({ queryKey: communityKeys.post(id), queryFn: () => fetchPost(id), retry, staleTime: REPLAY_FRESH })),
    combine: (results) => {
      const state = new Map<string, 'public' | 'gone'>()
      results.forEach((r, i) => {
        if (r.data) state.set(ids[i]!, 'public')
        else if (isMissing(r.error)) state.set(ids[i]!, 'gone')
      })
      return state
    },
  })
}

/** Fees keep adding up by the second, so the figures are read again every half minute. */
export const useEarnings = (enabled = true) =>
  useQuery({ queryKey: communityKeys.earnings, queryFn: () => get<EarningsView>('/api/creator/earnings'), retry, staleTime: 5_000, refetchInterval: 30_000, enabled })

export function usePublish() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: C.PublishInput) => send<Post>('/api/community/publish', input),
    onSuccess: (created) => {
      client.setQueryData<DiscoverPage>(communityKeys.discover, (page) =>
        page && !page.posts.some((p) => p.id === created.id) ? { ...page, posts: [created, ...page.posts] } : page)
      void client.invalidateQueries({ queryKey: communityKeys.discover })
    },
  })
}

/** Takes a post off Discover. The answer is the post as it now stands, with `published` false. */
export function useUnpublish(postId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: C.RequestId) => send<Post>(action(postId, 'unpublish'), input),
    onSuccess: () => {
      client.setQueryData<DiscoverPage>(communityKeys.discover, (page) => (page ? { ...page, posts: page.posts.filter((p) => p.id !== postId) } : page))
      void client.invalidateQueries({ queryKey: communityKeys.discover })
      void client.invalidateQueries({ queryKey: communityKeys.earnings })
    },
  })
}

const withFollow = (page: DiscoverPage | undefined, postId: string, sub: Subscription | null): DiscoverPage | undefined =>
  page ? { ...page, following: [...(sub ? [sub] : []), ...page.following.filter((f) => f.post_id !== postId)] } : page

/** Following makes a private draft in the reader's account, so their home list changes too. */
export function useJoin(postId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: C.JoinInput) => send<Subscription>(action(postId, 'join'), input),
    onSuccess: (sub) => client.setQueryData<DiscoverPage>(communityKeys.discover, (page) => withFollow(page, postId, sub)),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: communityKeys.discover })
      void client.invalidateQueries({ queryKey: keys.home })
    },
  })
}

/** Ends the simulated fee for one follow. The reader's private copy is not touched. */
export function useLeave(postId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: C.RequestId) => send<Stopped>(action(postId, 'leave'), input),
    onSuccess: () => client.setQueryData<DiscoverPage>(communityKeys.discover, (page) => withFollow(page, postId, null)),
    onSettled: () => void client.invalidateQueries({ queryKey: communityKeys.discover }),
  })
}

/** The old follow was stopped but the new one was refused, so the reader follows nothing right now. */
export class HalfChanged extends Error {
  constructor(readonly stopped: Stopped, readonly why: unknown) {
    super('The earlier follow was stopped, but the new one was not made.')
    this.name = 'HalfChanged'
  }
}

export interface ChangeInput { leave_id: string; join_id: string; amount: C.Money; confirmed_version: number }

/**
 * A follow's amount cannot be edited in place: the server asks for a leave, then a new follow.
 * Both go out here as one step. Each half keeps its own request id, so trying again after a
 * failure repeats neither half.
 */
export function useChangeAmount(postId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: ChangeInput) => {
      const stopped = await send<Stopped>(action(postId, 'leave'), { request_id: input.leave_id })
      try {
        const sub = await send<Subscription>(action(postId, 'join'), { request_id: input.join_id, amount: input.amount, confirmed_version: input.confirmed_version })
        return { stopped, sub }
      } catch (error) {
        throw new HalfChanged(stopped, error)
      }
    },
    onSuccess: ({ sub }) => client.setQueryData<DiscoverPage>(communityKeys.discover, (page) => withFollow(page, postId, sub)),
    onError: (error) => {
      if (error instanceof HalfChanged) client.setQueryData<DiscoverPage>(communityKeys.discover, (page) => withFollow(page, postId, null))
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
    mutationFn: (input: C.RemixInput) => send<Draft>(action(postId, 'remix'), input),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.home })
      void client.invalidateQueries({ queryKey: communityKeys.discover })
    },
  })
}

// ── Reading a replay ────────────────────────────────────────────────────────

/**
 * The figures a replay carries, whether frozen into a post when it was published or run
 * again for this visit. The server reports two kinds of percentage and they must never be
 * compared with each other: `allocation_return_pct` is measured on the money the rule uses,
 * while `total_return_pct`, `benchmark_return_pct` and the drawdown are measured on the whole
 * test account. Posts published before the server recorded dollars carry only the account kind.
 */
export interface Figures {
  source: string
  start: C.UTC
  end: C.UTC
  total_return_pct: number
  max_drawdown_pct: number
  trade_count?: number
  closed_trade_count?: number | null
  profit_loss?: C.Money | null
  profit_loss_exact?: C.Money | null
  initial_capital?: C.Money | null
  allocation_return_pct?: number | null
  benchmark_return_pct?: number | null
  benchmark_price_return_pct?: number | null
  fees?: C.Money | null
  slippage?: C.Money | null
  trading_costs?: C.Money
}

export type Outcome = 'gained' | 'lost' | 'level' | 'idle'

/** Which way a replay ended. The server's ratios use unrounded dollars, so their sign is exact where cents can round to zero. */
export function outcomeOf(f: Figures): Outcome {
  if (f.trade_count === 0) return 'idle'
  const exact = f.profit_loss_exact != null ? Number(f.profit_loss_exact) : f.allocation_return_pct ?? f.total_return_pct
  return exact > 0 ? 'gained' : exact < 0 ? 'lost' : 'level'
}

/** A buy that never met its exit inside the window: the result is marked at the last close, not at a sale. */
export const stillOpen = (f: Figures) => (f.trade_count ?? 0) > 0 && f.closed_trade_count === 0

/** The days a replay covers. Its window ends at a UTC midnight, so the last day is the one before. */
export const windowText = (f: Pick<Figures, 'start' | 'end'>) => `${utcDay(f.start)} to ${utcDay(f.end - 1)}`

/** A percentage with enough decimals to show a small one: "−0.44%", "−0.047%", "0.0044%". */
export function finePct(value: number, signed = true): string {
  const size = Math.abs(value)
  const digits = !Number.isFinite(size) || size === 0 || size >= 0.1 ? 2 : Math.min(4, 1 - Math.floor(Math.log10(size)))
  return pct(value, digits, signed)
}

/** Dollars with enough decimals that a few seconds of fees are not shown as nothing. */
export function fineUsd(value: string | number): string {
  const n = Number(value)
  // Anything that rounds to a cent or more reads as ordinary money.
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) >= 0.005) return usd(n)
  return usd(n, Math.min(8, 1 - Math.floor(Math.log10(Math.abs(n)))))
}

/** The account the server measures account-wide percentages on, named in words. */
export const accountWords = (f: Figures) =>
  f.initial_capital != null ? `the ${usd(f.initial_capital, 0)} test account` : 'the replay\u2019s starting test account'

/** The money a rule uses, named in words. A watch-only rule uses none. */
export const budgetWords = (plan: Pick<Plan, 'amount'>) => `the ${dollars(plan.amount)} this rule uses`

/** The dollar result without its sign, exact when cents would hide it. Null for a post that carries no dollars. */
function resultMoney(f: Figures): string | null {
  if (f.profit_loss == null) return null
  const hidden = Number(f.profit_loss) === 0 && f.profit_loss_exact != null && Number(f.profit_loss_exact) !== 0
  return fineUsd(Math.abs(Number(hidden ? f.profit_loss_exact : f.profit_loss)))
}

export interface ResultWords { lead: string; rest: string; negative: boolean }

/**
 * A replay's result as a newcomer reads it: dollars on the money the rule uses, with the
 * percentage of that same money beside it. An older post that carries no dollars gets the one
 * percentage it has, against the account it was measured on.
 */
export function resultWords(f: Figures, plan: Pick<Plan, 'amount'>): ResultWords {
  const outcome = outcomeOf(f)
  if (outcome === 'idle') return { lead: 'Never traded', rest: ' in these days', negative: false }
  const money = resultMoney(f)
  const budget = budgetWords(plan)
  const negative = outcome === 'lost'
  if (money === null) {
    const lead = outcome === 'gained' ? 'Ended higher' : negative ? 'Ended lower' : 'Ended level'
    return f.allocation_return_pct != null
      ? { lead, rest: `: ${finePct(f.allocation_return_pct)} of ${budget}`, negative }
      : { lead, rest: `: ${finePct(f.total_return_pct)} of ${accountWords(f)}`, negative }
  }
  const lead = outcome === 'gained' ? `Gained ${money}` : negative ? `Lost ${money}` : 'Broke even'
  const share = f.allocation_return_pct != null ? ` (${finePct(f.allocation_return_pct)} of that ${dollars(plan.amount)})` : ''
  return { lead, rest: ` on ${budget}${share}`, negative }
}

/** "2 trades": the server counts each buy and each sell as one. */
export const tradesText = (f: Figures) => plural(f.trade_count ?? 0, 'trade')

/** The deepest fall the server measured, said against the thing it was measured on. */
export const dipText = (f: Figures) => `the test account fell ${finePct(f.max_drawdown_pct, false)} from its high point`

// ── Browsing ────────────────────────────────────────────────────────────────

export type Scope = 'all' | 'people' | 'demo' | 'following' | 'mine'
export type Order = 'cast' | 'new' | 'result' | 'calm'

export interface Browse {
  text: string
  scope: Scope
  /** One of the server's themes, or `any`. */
  theme: string
  outcome: 'any' | Outcome
  order: Order
}

export const browseDefaults: Browse = { text: '', scope: 'all', theme: 'any', outcome: 'any', order: 'new' }

export function matchesText(post: Post, text: string): boolean {
  const needle = text.trim().toLowerCase()
  if (!needle) return true
  return [post.title, post.creator, post.plan.symbol, post.theme ?? ''].some((field) => field.toLowerCase().includes(needle))
}

/** The themes the server has put on the posts at hand, in its own words. */
export const themesOf = (posts: readonly Post[]) => [...new Set(posts.map((p) => p.theme).filter((t): t is string => !!t))].sort()

/**
 * Filters and orders the wall. "Newest" is the server's own order. Two other orders compare
 * one server figure across posts and never drop a post: a loss sorts below a gain but stays on
 * the page, and a post without that figure goes to the end.
 */
export function browse(posts: readonly Post[], q: Browse, following: ReadonlySet<string>): Post[] {
  const kept = posts.filter((p) => {
    if (!matchesText(p, q.text)) return false
    if (q.scope === 'people' && p.demo) return false
    if (q.scope === 'demo' && !p.demo) return false
    if (q.scope === 'following' && !following.has(p.id)) return false
    if (q.scope === 'mine' && !p.is_owner) return false
    if (q.theme !== 'any' && p.theme !== q.theme) return false
    if (q.outcome !== 'any' && (!p.replay || outcomeOf(p.replay) !== q.outcome)) return false
    return true
  })
  if (q.order === 'new') return kept
  // The seeded strategies first, then everyone else's, each in the server's own order. Nothing is dropped.
  if (q.order === 'cast') return [...kept.filter((p) => p.demo), ...kept.filter((p) => !p.demo)]
  // The result order reads the percentage on the money each rule uses, so every post is measured the same way.
  const key = (p: Post): number | null =>
    !p.replay ? null : q.order === 'calm' ? p.replay.max_drawdown_pct : p.replay.allocation_return_pct == null ? null : -p.replay.allocation_return_pct
  return kept
    .map((p, index) => ({ p, index, key: key(p) }))
    .sort((a, b) => {
      if (a.key === null || b.key === null) return a.key === b.key ? a.index - b.index : a.key === null ? 1 : -1
      return a.key - b.key || a.index - b.index
    })
    .map((x) => x.p)
}

export interface Tally extends Record<Outcome, number> {
  /** Posts whose replay the server could not supply this time. */
  unreplayed: number
}

export function tally(posts: readonly Post[]): Tally {
  const counts: Tally = { gained: 0, lost: 0, level: 0, idle: 0, unreplayed: 0 }
  for (const p of posts) {
    if (p.replay) counts[outcomeOf(p.replay)] += 1
    else counts.unreplayed += 1
  }
  return counts
}

// ── Signatures ──────────────────────────────────────────────────────────────

/**
 * The opening gesture for an entry. The shared generator draws four openings and knows seven
 * conditions by name; every other condition takes the opening of the nearest one.
 */
const NEAREST: Partial<Record<C.Condition['op'], string>> = {
  below: 'below_sma', bounce: 'drop', above: 'above_sma', breakout: 'above_sma', rsi_recovery: 'rsi_above', friday: 'volume',
}

/** The condition a rule leads with: a combined rule is known by its first part. */
const leading = (entry: C.Condition): C.Condition['op'] =>
  entry.op === 'all' || entry.op === 'any' || entry.op === 'not' ? entry.children?.[0]?.op ?? 'now' : entry.op

export const openingOf = (entry: C.Condition): string => { const op = leading(entry); return NEAREST[op] ?? op }

export type EntryKind = 'now' | 'fall' | 'strength' | 'signal'

/** How a rule begins, as a reader would say it. */
export function entryKind(entry: C.Condition): EntryKind {
  const opening = openingOf(entry)
  if (opening === 'now') return 'now'
  if (opening === 'drop' || opening === 'below_sma' || opening === 'rsi_below') return 'fall'
  if (opening === 'above_sma' || opening === 'rsi_above') return 'strength'
  return 'signal'
}

/** What a full replay adds to a signature: the observed prices, and where in the period the rule acted. */
export interface Seen { prices: number[]; acted: number[] }

/** At most this many observed prices are kept for a drawing; they are picked, never averaged. */
const KEPT = 240

export function seenIn(replay: Pick<PostReplay, 'curve' | 'trades' | 'start' | 'end'>): Seen {
  const step = Math.max(1, Math.ceil(replay.curve.length / KEPT))
  const span = replay.end - replay.start
  return {
    prices: replay.curve.filter((_, i) => i % step === 0).map((c) => c.price),
    acted: span > 0 ? replay.trades.map((t) => Math.min(1, Math.max(0, (t.time - replay.start) / span))) : [],
  }
}

/**
 * What a post's signature is drawn from. The wall's summary carries no prices and no trade
 * times, so until the full replay has been read (`seen`) the body shows only which way the
 * asset went over the period and one loop per entry, spread evenly; a rule that acts at once
 * has its first loop at the start. The opening, the tail and the ending come from the rule and
 * the summary and never change.
 */
export function signatureSpec(post: Pick<Post, 'id' | 'plan' | 'replay'>, seen?: Seen | null): SignatureSpec {
  const f = post.replay ?? null
  const base = { id: post.id, side: post.plan.side, entry: openingOf(post.plan.entry), holdMinutes: post.plan.exit_minutes }
  if (!f) return seen ? { ...base, prices: seen.prices, acted: seen.acted } : base
  const traded = outcomeOf(f) !== 'idle'
  const outcome = traded ? (f.allocation_return_pct ?? f.total_return_pct) / 100 : null
  if (seen) return { ...base, prices: seen.prices, acted: seen.acted, outcome }
  const entries = Math.min(5, f.entry_count ?? Math.ceil((f.trade_count ?? 0) / 2))
  const atOnce = base.entry === 'now'
  const acted = Array.from({ length: entries }, (_, i) => (atOnce ? i / entries : (i + 0.5) / entries))
  const way = f.benchmark_return_pct == null ? 0 : Math.sign(f.benchmark_return_pct)
  const prices = way === 0 ? [] : Array.from({ length: 12 }, (_, i) => (way > 0 ? i : 11 - i))
  return { ...base, prices, acted, outcome }
}

/** A private draft's signature: its own rule, and nothing else until it has a replay of its own. */
export const draftSpec = (strategy: Pick<Strategy, 'strategy_id' | 'plan'>): SignatureSpec =>
  ({ id: strategy.strategy_id, side: strategy.plan.side, entry: openingOf(strategy.plan.entry), holdMinutes: strategy.plan.exit_minutes })

// ── Dealing the wall ────────────────────────────────────────────────────────

export type Deal = 'none' | 'theme' | 'entry' | 'hold' | 'result'

export interface Pile { key: string; name: string; posts: Post[] }

const ENTRY_NAMES: Record<EntryKind, string> = { now: 'Acts at once', fall: 'Waits for a fall', strength: 'Waits for strength', signal: 'Waits for a signal' }
const RESULT_NAMES: Record<Outcome | 'unreplayed', string> = {
  gained: 'Gained in the replay', lost: 'Lost in the replay', level: 'Broke even in the replay', idle: 'Never traded in the replay', unreplayed: 'No replay yet',
}
const ENTRY_ORDER: readonly EntryKind[] = ['now', 'fall', 'strength', 'signal']
const RESULT_ORDER: readonly (Outcome | 'unreplayed')[] = ['gained', 'lost', 'level', 'idle', 'unreplayed']

/**
 * Deals the posts into named piles by one thing they have in common. Every post lands in exactly
 * one pile and keeps its place among the others in it, so dealing never drops or reorders a post.
 */
export function deal(posts: readonly Post[], by: Deal): Pile[] {
  if (by === 'none') return posts.length ? [{ key: 'all', name: '', posts: [...posts] }] : []
  const piles = new Map<string, Pile>()
  const put = (key: string, name: string, post: Post) => {
    const pile = piles.get(key) ?? { key, name, posts: [] }
    pile.posts.push(post)
    piles.set(key, pile)
  }
  for (const p of posts) {
    if (by === 'theme') put(p.theme ?? '', p.theme ?? 'No theme', p)
    else if (by === 'entry') { const kind = entryKind(p.plan.entry); put(kind, ENTRY_NAMES[kind], p) }
    else if (by === 'hold') put(String(p.plan.exit_minutes).padStart(8, '0'), `Holds for ${duration(p.plan.exit_minutes)}`, p)
    else { const kind = p.replay ? outcomeOf(p.replay) : 'unreplayed'; put(kind, RESULT_NAMES[kind], p) }
  }
  const order = by === 'entry' ? ENTRY_ORDER : by === 'result' ? RESULT_ORDER : null
  const rank = (pile: Pile) => (order ? order.indexOf(pile.key as never) : 0)
  return [...piles.values()].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key))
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
      case 'below': return `${lead}${s} under ${dollars(v)}`
      case 'above': return `${lead}${s} over ${dollars(v)}`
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

export function activeFor(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return s < 60 ? plural(s, 'second') : duration(Math.floor(s / 60))
}

type Counts = Pick<Post, 'follower_count' | 'following_amount' | 'remix_count'> & Partial<Pick<Post, 'demo' | 'registered_activity'>>

/**
 * What registered people have done with a post: follows, the test money behind them, remixes.
 * On an example post the top-level counts are a fictional audience, so only `registered_activity`
 * answers this, and the two are never added together.
 */
export function registered(post: Counts): Partial<C.RegisteredActivity> | null {
  if (post.registered_activity) return post.registered_activity
  return post.demo ? null : { follower_count: post.follower_count, following_amount: post.following_amount, remix_count: post.remix_count }
}

/** "1 follower with $150.00 of test money": registered people only. Null when the post carries no such count. */
export function followersText(post: Counts): string | null {
  const real = registered(post)
  if (real?.follower_count === undefined) return null
  if (real.follower_count === 0) return 'No followers yet'
  return `${plural(real.follower_count, 'follower')} with ${usd(real.following_amount ?? null)} of test money`
}

/** "2 remixes" by registered people, or null for none. */
export function remixesText(post: Counts): string | null {
  const count = registered(post)?.remix_count
  return count ? plural(count, 'remix', 'remixes') : null
}

/**
 * The made-up audience of an example post, in the server's figures. It is always shown under
 * the server's own label and apart from both the replay and what registered people did.
 */
export function exampleAudience(post: Post): { label: string; text: string; asOf: C.UTC | null } | null {
  if (!post.demo || !post.simulated_activity || post.follower_count === undefined) return null
  const parts = [
    `${plural(post.follower_count, 'follower')} with ${usd(post.following_amount ?? null)}`,
    plural(post.remix_count ?? 0, 'remix', 'remixes'),
    post.creator_earnings != null ? `${usd(post.creator_earnings)} in fees` : null,
  ].filter((part): part is string => part !== null)
  return { label: post.activity_label, text: parts.join(', '), asOf: post.activity_as_of ?? null }
}

/**
 * The plan a follower or remixer receives, shown before they commit: a simulation measured
 * from the UTC open, with no deadline. The server makes the real copy; it has no preview of
 * one, so this mirrors its rule for display only.
 */
export function copyPlan(plan: Plan, amount: number): Plan {
  return { ...plan, amount: String(amount), mode: 'Simulation', basis: 'utc_open', reference: null, reference_time: null, expires_at: null }
}

/**
 * A refusal, in the server's own words, with what was left unchanged and what to do next.
 * A 404 on a post means it is no longer public; a 409 carries the server's reason as its message.
 */
export function refusal(error: unknown, unchanged: string): string {
  if (!(error instanceof ApiError)) return `Something went wrong. ${unchanged} Try again.`
  if (error.status === 404) return `This post is no longer public. ${unchanged}`
  if (error.status === 409) return `${unchanged} The server says: \u201C${error.message}\u201D. The post is shown again as it stands now.`
  return `${unchanged} ${error.message}`
}
