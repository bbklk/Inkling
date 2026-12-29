import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigationType } from 'react-router-dom'
import {
  browse, browseDefaults, feeText, figuresOf, reason, resultWords, tally, useDiscover, usePostReplays, windowText,
  type Browse, type Depth, type Figures, type Horizon, type Order, type Outcome, type Post, type Scope, type Subscription,
} from '@/api/community'
import { useHome } from '@/api/queries'
import type { Condition } from '@/api/types'
import { Glyph, Mark } from '@/components/Mark'
import { ChoiceToken } from '@/components/Token'
import { pct, plural, usd, utcStamp } from '@/lib/format'
import { exitText, planText } from '@/lib/plan'
import { statusView } from '@/lib/status'
import '@/styles/community.css'

const SCOPES: readonly { value: Scope; label: string }[] = [
  { value: 'all', label: 'every post' },
  { value: 'people', label: 'posts by people' },
  { value: 'demo', label: 'demo examples' },
  { value: 'following', label: 'posts I follow' },
]
const HORIZONS: readonly { value: Horizon; label: string }[] = [
  { value: 'any', label: 'any length of time' },
  { value: 'day', label: 'a day or less' },
  { value: 'week', label: 'up to a week' },
  { value: 'longer', label: 'longer than a week' },
]
const OUTCOMES: readonly { value: 'any' | Outcome; label: string }[] = [
  { value: 'any', label: 'ended anywhere' },
  { value: 'gained', label: 'gained' },
  { value: 'lost', label: 'lost' },
  { value: 'level', label: 'broke even' },
  { value: 'idle', label: 'never traded' },
]
const DEPTHS: readonly { value: Depth; label: string }[] = [
  { value: 'any', label: 'dipped by any amount' },
  { value: 'shallow', label: 'dipped less than 2%' },
  { value: 'middle', label: 'dipped 2% to 10%' },
  { value: 'deep', label: 'dipped more than 10%' },
]
const ORDERS: readonly { value: Order; label: string }[] = [
  { value: 'new', label: 'the newest' },
  { value: 'best', label: 'the best 30-day replay' },
  { value: 'calm', label: 'the smallest dip' },
]

/** How a rule starts, as the end of "that starts …". */
const STARTS: Record<Condition['op'], string> = {
  now: 'right away',
  drop: 'on a drop',
  below: 'below a price',
  above: 'above a price',
  rsi_below: 'on a low RSI',
  rsi_above: 'when RSI is high',
  rsi_recovery: 'as RSI recovers',
  bounce: 'on a bounce',
  above_sma: 'above its average',
  volume: 'on unusual volume',
  breakout: 'at a new high',
  friday: 'on a Friday',
  all: 'on several signals at once',
  any: 'on any of several signals',
  not: 'unless a signal shows',
}

const pick = <T extends string>(options: readonly { value: T }[], raw: string | null, fallback: T): T =>
  options.some((o) => o.value === raw) ? (raw as T) : fallback

/** The search and every filter live in the address bar, so a view survives a reload and can be shared. */
function readBrowse(params: URLSearchParams): Browse {
  return {
    text: params.get('q') ?? '',
    scope: pick(SCOPES, params.get('show'), 'all'),
    asset: params.get('asset') ?? 'any',
    kind: params.get('starts') ?? 'any',
    horizon: pick(HORIZONS, params.get('held'), 'any'),
    outcome: pick(OUTCOMES, params.get('ended'), 'any'),
    depth: pick(DEPTHS, params.get('dipped'), 'any'),
    order: pick(ORDERS, params.get('first'), 'new'),
  }
}

function writeBrowse(q: Browse): URLSearchParams {
  const params = new URLSearchParams()
  const put = (key: string, value: string, fallback: string) => { if (value !== fallback) params.set(key, value) }
  put('q', q.text, '')
  put('show', q.scope, browseDefaults.scope)
  put('asset', q.asset, browseDefaults.asset)
  put('starts', q.kind, browseDefaults.kind)
  put('held', q.horizon, browseDefaults.horizon)
  put('ended', q.outcome, browseDefaults.outcome)
  put('dipped', q.depth, browseDefaults.depth)
  put('first', q.order, browseDefaults.order)
  return params
}

function Figure({ figures }: { figures: Figures | null | undefined }) {
  if (figures === undefined) return <p className="com-fig"><span className="busy" role="status">Replaying the last 30 days</span></p>
  if (figures === null) return <p className="com-fig quiet">Its replay could not be run just now. Open the post to try again.</p>
  const words = resultWords(figures)
  return (
    <p className="com-fig num">
      <Mark kind="replay">Replay, {windowText(figures)}</Mark>
      <span className="com-result">
        <b className={words.negative ? 'neg' : undefined}>{words.lead}</b>{words.rest}
        {figures.trades > 0 && <> in {plural(figures.trades, 'trade')}. Deepest dip {pct(-figures.deepestPct, 1)}.</>}
        {figures.trades === 0 && '.'}
      </span>
      <span className="tiny quiet">
        {figures.source} prices{figures.taken === 'published' ? ', as replayed when it was posted' : ''}. Not a trade.
      </span>
    </p>
  )
}

function PostRow({ post, figures, followed }: { post: Post; figures: Figures | null | undefined; followed: boolean }) {
  return (
    <li>
      <Link className="com-post" to={`/post/${post.id}`}>
        <span className="com-title">
          <span>{post.title}</span>
          {post.demo && <span className="com-demo">Demo</span>}
        </span>
        <span className="com-rule">{planText(post.plan)} {exitText(post.plan)}.</span>
        <span className="com-by">
          by {post.creator}
          {post.demo ? ', a read-only example' : `, posted ${utcStamp(post.created_at)}`}
          {' \u00b7 '}simulated fee {feeText(post.fee_pct)} a year
          {followed && ' \u00b7 you follow this'}
        </span>
        <Figure figures={figures} />
      </Link>
    </li>
  )
}

function Following({ following, posts }: { following: Subscription[]; posts: Post[] }) {
  const home = useHome()
  if (!following.length) {
    return <p className="empty">You are not following anyone yet. Open a post and choose Follow with test money.</p>
  }
  return (
    <ul className="rows">
      {following.map((sub) => {
        const post = posts.find((p) => p.id === sub.post_id)
        const copy = home.data?.strategies.find((s) => s.strategy_id === sub.strategy_id)
        const status = copy ? statusView(copy.status, copy.plan.mode) : null
        return (
          <li key={sub.post_id}>
            <div className="com-follow">
              {post
                ? <Link className="com-title" to={`/post/${post.id}`}>{post.title}</Link>
                : <span className="com-title">A post that is no longer listed</span>}
              <span className="com-by num">
                {post && <>by {post.creator} {'\u00b7'} </>}
                you follow with {usd(sub.amount)} of test money since {utcStamp(sub.started_at)}
                {' \u00b7 '}simulated fee {feeText(sub.fee_pct)} a year
              </span>
              <span className="com-by">
                {status && !status.running && !status.final
                  ? 'Your copy is a draft. Nothing runs until you replay it and confirm it.'
                  : status ? `Your copy: ${status.label.toLowerCase()}.` : 'Your copy is private to you.'}
              </span>
              <Link className="btn line com-open" to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

export function Discover() {
  const discover = useDiscover()
  const location = useLocation()
  // A link opens this page at its top. Going back is left to the browser, which remembers the place.
  const arrivedBy = useNavigationType()
  useEffect(() => { if (arrivedBy !== 'POP') window.scrollTo(0, 0) }, [arrivedBy])
  const [q, setQ] = useState<Browse>(() => readBrowse(new URLSearchParams(location.search)))
  // Each change builds on the latest view, never on the one a slower render still holds.
  const change = (patch: Partial<Browse>) => setQ((current) => ({ ...current, ...patch }))

  // The address bar follows the view without going through the router: a filter is not a
  // navigation, and the search box must never wait on one while the reader types.
  useEffect(() => {
    const search = writeBrowse(q).toString()
    history.replaceState(history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`)
  }, [q])

  // A real arrival on this page (the Discover link, Back) brings its own address.
  const arrival = useRef(location.key)
  useEffect(() => {
    if (arrival.current === location.key) return
    arrival.current = location.key
    setQ(readBrowse(new URLSearchParams(location.search)))
  }, [location])

  const posts = useMemo(() => discover.data?.posts ?? [], [discover.data])
  const following = useMemo(() => discover.data?.following ?? [], [discover.data])
  const followed = useMemo(() => new Set(following.map((f) => f.post_id)), [following])

  // A post made by a person carries its replay summary. Demo examples do not, so theirs is fetched.
  const bare = useMemo(() => posts.filter((p) => !p.replay).map((p) => p.id), [posts])
  const replays = usePostReplays(bare)
  const figures = useMemo(() => {
    const map = new Map<string, Figures | null>()
    for (const p of posts) {
      if (p.replay) { map.set(p.id, figuresOf(p)); continue }
      const replay = replays.get(p.id)
      if (replay === 'failed') map.set(p.id, null)
      else if (replay) map.set(p.id, figuresOf(p, replay))
    }
    return map
  }, [posts, replays])
  const lookup = (p: Post) => figures.get(p.id)

  const assets = useMemo(() => [...new Set(posts.map((p) => p.plan.symbol))].sort(), [posts])
  const kinds = useMemo(() => [...new Set(posts.map((p) => p.plan.entry.op))], [posts])
  // A filter value that no post can answer (an old link, say) falls back to "any".
  const effective: Browse = {
    ...q,
    asset: assets.includes(q.asset) ? q.asset : 'any',
    kind: (kinds as string[]).includes(q.kind) ? q.kind : 'any',
  }
  const shown = browse(posts, effective, lookup, followed)
  // The tally describes the posts on the page right now, so it always agrees with the list under it.
  const known = shown.posts.map(lookup).filter((f): f is Figures => !!f)
  const counts = tally(known)
  const pending = posts.length - figures.size
  const filtered = writeBrowse(effective).toString() !== ''

  // What the reader follows leads the page once there is something in it; until then the invitation sits under the posts.
  const followingSection = (
    <section className="section" aria-labelledby="following-heading">
      <h2 id="following-heading">Following</h2>
      {discover.data
        ? <Following following={following} posts={posts} />
        : discover.isPending && <p className="busy" role="status">Loading what you follow</p>}
    </section>
  )

  return (
    <main className="page">
      <header className="com-head">
        <div>
          <h1>See what others are trying.</h1>
          <p className="com-lead">Each post is one rule, replayed on real past prices. Follow or remix any of them with test money.</p>
        </div>
        <Link className="com-link" to="/earnings">Your posts and simulated fees</Link>
      </header>

      {following.length > 0 && followingSection}

      <section className="section" aria-labelledby="posts-heading">
        <h2 id="posts-heading">Posts</h2>
        <form className="com-search" role="search" onSubmit={(e) => e.preventDefault()}>
          <label className="sr" htmlFor="post-search">Search posts by title, creator or asset</label>
          <input
            id="post-search" type="search" enterKeyHint="search" autoComplete="off" spellCheck={false}
            placeholder="Search a title, a creator or an asset"
            value={q.text} onChange={(e) => change({ text: e.target.value })}
          />
        </form>

        <p className="com-ask">
          Show{' '}
          <ChoiceToken value={effective.scope} options={SCOPES} label="Which posts to show" onChange={(scope) => change({ scope })} />
          {' '}about{' '}
          <ChoiceToken
            value={effective.asset} label="Asset"
            options={[{ value: 'any', label: 'any asset' }, ...assets.map((a) => ({ value: a, label: a }))]}
            onChange={(asset) => change({ asset })}
          />
          {' '}that starts{' '}
          <ChoiceToken
            value={effective.kind} label="How the rule starts"
            options={[{ value: 'any', label: 'in any way' }, ...kinds.map((k) => ({ value: k as string, label: STARTS[k] }))]}
            onChange={(kind) => change({ kind })}
          />
          {' '}and holds for{' '}
          <ChoiceToken value={effective.horizon} options={HORIZONS} label="How long the rule holds" onChange={(horizon) => change({ horizon })} />.
          {' '}Keep replays that{' '}
          <ChoiceToken value={effective.outcome} options={OUTCOMES} label="How the 30-day replay ended" onChange={(outcome) => change({ outcome })} />
          {' '}and{' '}
          <ChoiceToken value={effective.depth} options={DEPTHS} label="Deepest dip in the 30-day replay" onChange={(depth) => change({ depth })} />.
          {' '}Put{' '}
          <ChoiceToken value={effective.order} options={ORDERS} label="Order" onChange={(order) => change({ order })} />
          {' '}first.
        </p>

        {discover.isPending && <p className="busy" role="status" style={{ marginTop: 24 }}>Loading posts</p>}
        {discover.isError && (
          <div style={{ marginTop: 24 }}>
            <p className="notice error" role="alert">Posts could not be loaded. {reason(discover.error)}</p>
            <button className="btn line" style={{ marginTop: 12 }} onClick={() => discover.refetch()}>Try again</button>
          </div>
        )}

        {discover.data && (
          <>
            <p className="com-count num" aria-live="polite">
              {filtered ? `Showing ${shown.posts.length} of ${plural(posts.length, 'post')}.` : `${plural(posts.length, 'post')}.`}
              {' '}
              {known.length > 1 && (
                <>
                  In their 30-day replays: {counts.gained} gained, {counts.lost} lost
                  {counts.level > 0 && `, ${counts.level} broke even`} and {counts.idle} never traded.
                  {' '}Losses stay on the page in every order.
                </>
              )}
              {pending > 0 && ` Still replaying ${plural(pending, 'example')}.`}
              {shown.waiting > 0 && ` ${plural(shown.waiting, 'post')} will be placed once replayed.`}
            </p>
            {filtered && <button className="com-clear" onClick={() => setQ(browseDefaults)}>Clear search and filters</button>}
            <p className="com-kinds">
              <Glyph kind="replay" />
              <span>
                <b>Every figure here is a 30-day replay, not a trade.</b> It runs the rule over real past prices and measures the result
                against the money the rule puts in. Posts have no results since posting and no testnet records, so none are shown.
              </span>
            </p>

            {shown.posts.length > 0 ? (
              <ul className="rows" style={{ marginTop: 20 }} aria-label="Posts">
                {shown.posts.map((p) => <PostRow key={p.id} post={p} figures={lookup(p)} followed={followed.has(p.id)} />)}
              </ul>
            ) : (
              <p className="empty" style={{ marginTop: 20 }}>
                {shown.waiting > 0
                  ? 'Nothing fits yet. Some replays are still on their way.'
                  : posts.length === 0
                    ? 'Nobody has posted yet. Replay one of your own strategies, then publish it from its page.'
                    : 'No post fits that. Change a highlighted word above, or clear the search.'}
              </p>
            )}
          </>
        )}
      </section>

      {following.length === 0 && followingSection}
    </main>
  )
}
