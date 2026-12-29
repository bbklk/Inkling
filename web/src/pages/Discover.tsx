import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigationType } from 'react-router-dom'
import {
  browse, browseDefaults, dipText, feeText, followersText, outcomeOf, reason, remixesText, resultWords, stillOpen, tally, themesOf, tradesText, useDiscover, windowText,
  type Browse, type Order, type Outcome, type Post, type Scope, type Stopped, type Subscription,
} from '@/api/community'
import { useHome } from '@/api/queries'
import { Glyph, Mark } from '@/components/Mark'
import { ChoiceToken } from '@/components/Token'
import { StopFollowing } from '@/pages/Post'
import { plural, usd, utcStamp } from '@/lib/format'
import { exitText, planText } from '@/lib/plan'
import { statusView } from '@/lib/status'
import '@/styles/community.css'

const SCOPES: readonly { value: Scope; label: string }[] = [
  { value: 'all', label: 'every post' },
  { value: 'people', label: 'posts by people' },
  { value: 'demo', label: 'demo examples' },
  { value: 'following', label: 'posts I follow' },
  { value: 'mine', label: 'my own posts' },
]
const OUTCOMES: readonly { value: 'any' | Outcome; label: string }[] = [
  { value: 'any', label: 'ended anywhere' },
  { value: 'gained', label: 'gained' },
  { value: 'lost', label: 'lost' },
  { value: 'level', label: 'broke even' },
  { value: 'idle', label: 'never traded' },
]
// An order names the past figure it sorts by. None of them is a forecast, and none drops a post.
const ORDERS: readonly { value: Order; label: string }[] = [
  { value: 'new', label: 'the newest' },
  { value: 'result', label: 'the highest replay result' },
  { value: 'calm', label: 'the smallest replay dip' },
]

/** "a, b and c". */
const inWords = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

const pick = <T extends string>(options: readonly { value: T }[], raw: string | null, fallback: T): T =>
  options.some((o) => o.value === raw) ? (raw as T) : fallback

/** The search and every filter live in the address bar, so a view survives a reload and can be shared. */
function readBrowse(params: URLSearchParams): Browse {
  return {
    text: params.get('q') ?? '',
    scope: pick(SCOPES, params.get('show'), 'all'),
    theme: params.get('about') ?? 'any',
    outcome: pick(OUTCOMES, params.get('ended'), 'any'),
    order: pick(ORDERS, params.get('first'), 'new'),
  }
}

function writeBrowse(q: Browse): URLSearchParams {
  const params = new URLSearchParams()
  const put = (key: string, value: string, fallback: string) => { if (value !== fallback) params.set(key, value) }
  put('q', q.text, '')
  put('show', q.scope, browseDefaults.scope)
  put('about', q.theme, browseDefaults.theme)
  put('ended', q.outcome, browseDefaults.outcome)
  put('first', q.order, browseDefaults.order)
  return params
}

/** A post's replay in words and figures, from the summary the server sends with the post. */
function Replay({ post }: { post: Post }) {
  const f = post.replay
  if (!f) {
    return (
      <p className="com-fig">
        <Mark kind="replay">No replay to show yet</Mark>
        <span className="tiny quiet">
          {post.replay_error ? `The server says: \u201C${post.replay_error}\u201D` : 'The server sent no replay with this post.'} Nothing is known about how this rule did.
        </span>
      </p>
    )
  }
  const words = resultWords(f, post.plan)
  const traded = outcomeOf(f) !== 'idle'
  return (
    <p className="com-fig num">
      <Mark kind="replay">Replay, {windowText(f)}</Mark>
      <span className="com-result">
        <b className={words.negative ? 'neg' : undefined}>{words.lead}</b>{words.rest}{traded ? `, in ${tradesText(f)}` : ''}.
      </span>
      <span className="tiny quiet">
        {stillOpen(f) && 'Still holding at the end, so the last price sets the result. '}
        {traded && f.max_drawdown_pct > 0 && `Deepest dip: ${dipText(f)}. `}
        {f.source} prices. Not a trade.
        {f.profit_loss == null && traded && ' Posted before dollar figures were recorded.'}
      </span>
    </p>
  )
}

/** What the reader can do with a post, as links: the commitment itself is made on the post, where its terms are. */
function Doing({ post, sub }: { post: Post; sub: Subscription | undefined }) {
  const to = `/post/${post.id}`
  if (post.demo) {
    return <p className="com-do"><span className="quiet">A read-only example. It cannot be followed or remixed.</span> <Link to={to}>Open the example</Link></p>
  }
  if (post.is_owner) {
    return <p className="com-do"><b>Yours.</b> <Link to={to}>Open your post</Link> <Link to="/earnings">See your simulated fees</Link></p>
  }
  if (sub) {
    return (
      <p className="com-do num">
        <Mark kind="simulated">You follow this with {usd(sub.amount)} of test money</Mark>
        <Link to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
        <Link to={to}>Change or stop on the post</Link>
        <Link to={`${to}?do=remix`}>Remix</Link>
      </p>
    )
  }
  return (
    <p className="com-do">
      <Link to={`${to}?do=follow`}>Follow with test money</Link>
      <Link to={`${to}?do=remix`}>Remix</Link>
      <Link to={to}>Open the post</Link>
    </p>
  )
}

function PostRow({ post, sub }: { post: Post; sub: Subscription | undefined }) {
  const followers = post.demo ? null : followersText(post)
  const remixes = post.demo ? null : remixesText(post)
  return (
    <li className="com-post">
      <Link className="com-idea" to={`/post/${post.id}`}>
        <span className="com-rule">{planText(post.plan)} {exitText(post.plan)}.</span>
        <span className="com-name">
          <b>{post.title}</b>
          {post.demo && <span className="com-demo">Demo</span>}
          {' '}by {post.creator}
        </span>
      </Link>
      <p className="com-by num">
        {post.demo ? 'An example name, not a person' : `Posted ${utcStamp(post.created_at)}`}
        {post.theme && <>{' \u00b7 '}{post.theme}</>}
        {' \u00b7 '}simulated fee {feeText(post.fee_pct)} a year
        {followers && <>{' \u00b7 '}{followers}</>}
        {remixes && <>{' \u00b7 '}{remixes}</>}
      </p>
      <Replay post={post} />
      <Doing post={post} sub={sub} />
    </li>
  )
}

function FollowingRow({ sub, post, settled, onStopped }: { sub: Subscription; post: Post | undefined; settled: boolean; onStopped: (stopped: Stopped) => void }) {
  const home = useHome()
  const [asking, setAsking] = useState(false)
  const copy = home.data?.strategies.find((s) => s.strategy_id === sub.strategy_id)
  const status = copy ? statusView(copy.status, copy.plan.mode) : null
  return (
    <li>
      <div className="com-follow">
        <Link className="com-title" to={`/post/${sub.post_id}`}>{sub.title ?? post?.title ?? 'A post you follow'}</Link>
        <span className="com-by num">
          <Glyph kind="simulated" />
          {' '}You follow with {usd(sub.amount)} of test money since {utcStamp(sub.started_at)}
          {' \u00b7 '}simulated fee {feeText(sub.fee_pct)} a year{post ? `, counted for ${post.creator}` : ''}, never charged
        </span>
        <span className="com-by">
          {status && !status.running && !status.final
            ? 'Your copy is a private draft. Nothing runs until you replay it and confirm it.'
            : status ? `Your copy: ${status.label.toLowerCase()}.` : 'Your copy is private to you.'}
          {!post && settled && ' This post is not on the wall now. Open it to see whether it is still public; your follow counts until you stop it.'}
        </span>
        {!asking && (
          <div className="actions com-open">
            <Link className="btn line" to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
            <button className="btn plain" onClick={() => setAsking(true)}>Stop following</button>
          </div>
        )}
        {asking && <StopFollowing sub={sub} creator={post?.creator} onDone={onStopped} onCancel={() => setAsking(false)} />}
      </div>
    </li>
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
  // The follow the reader just stopped here. The server lists only current follows, so this is the one place it is still told.
  const [stopped, setStopped] = useState<Stopped | null>(null)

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
  const subs = useMemo(() => new Map(following.map((f) => [f.post_id, f])), [following])
  const followed = useMemo(() => new Set(subs.keys()), [subs])

  const themes = useMemo(() => themesOf(posts), [posts])
  // A theme no post carries (an old link, say) falls back to "any".
  const effective: Browse = { ...q, theme: themes.includes(q.theme) ? q.theme : 'any' }
  const shown = browse(posts, effective, followed)
  // The tally describes the posts on the page right now, so it always agrees with the list under it.
  const counts = tally(shown)
  const replayed = shown.length - counts.unreplayed
  const ended = [`${counts.gained} gained`, `${counts.lost} lost`, counts.level > 0 && `${counts.level} broke even`, counts.idle > 0 && `${counts.idle} never traded`]
    .filter((part): part is string => !!part)
  const filtered = writeBrowse(effective).toString() !== ''

  // What the reader follows leads the page once there is something in it; until then the invitation sits under the posts.
  const followingSection = (
    <section className="section" aria-labelledby="following-heading">
      <h2 id="following-heading">Following</h2>
      {stopped && (
        <p className="notice com-stopped num" role="status">
          <Mark kind="stopped">Stopped following</Mark>
          <span>
            {stopped.title ? `\u201C${stopped.title}\u201D` : 'That post'} at {utcStamp(stopped.stopped_at)}. Its simulated fee on your {usd(stopped.amount)} no longer counts.
            Your copy is still in your strategies, unchanged. <Link to={`/strategy/${stopped.strategy_id}`}>Open your copy</Link>
          </span>
        </p>
      )}
      {discover.data
        ? following.length > 0
          ? (
            <ul className="rows">
              {following.map((sub) => (
                <FollowingRow key={`${sub.post_id}-${sub.started_at}`} sub={sub} post={posts.find((p) => p.id === sub.post_id)} settled={!discover.isFetching} onStopped={setStopped} />
              ))}
            </ul>
          )
          : <p className="empty">{stopped ? 'You follow nothing else right now.' : 'You are not following anyone yet. Open a post and choose Follow with test money.'}</p>
        : discover.isPending && <p className="busy" role="status">Loading what you follow</p>}
    </section>
  )
  const followingFirst = following.length > 0 || stopped !== null

  return (
    <main className="page">
      <header className="com-head">
        <div>
          <h1>See what others are trying.</h1>
          <p className="com-lead">Each post is one rule, replayed on real past prices. Follow or remix one with test money.</p>
        </div>
        <Link className="com-link" to="/earnings">Your posts and simulated fees</Link>
      </header>

      {followingFirst && followingSection}

      <section className="section com-posts" aria-labelledby="posts-heading">
        <h2 id="posts-heading">Posts</h2>
        <div className="com-find">
          <form className="com-search" role="search" onSubmit={(e) => e.preventDefault()}>
            <label className="sr" htmlFor="post-search">Search posts by title, creator, asset or theme</label>
            <input
              id="post-search" type="search" enterKeyHint="search" autoComplete="off" spellCheck={false}
              placeholder="Search a title, a creator, an asset or a theme"
              value={q.text} onChange={(e) => change({ text: e.target.value })}
            />
          </form>
          <p className="com-ask">
            Show{' '}
            <ChoiceToken value={effective.scope} options={SCOPES} label="Which posts to show" onChange={(scope) => change({ scope })} />
            {' '}about{' '}
            <ChoiceToken
              value={effective.theme} label="Theme"
              options={[{ value: 'any', label: 'any theme' }, ...themes.map((t) => ({ value: t, label: t.toLowerCase() }))]}
              onChange={(theme) => change({ theme })}
            />
            {' '}whose replay{' '}
            <ChoiceToken value={effective.outcome} options={OUTCOMES} label="How the 30-day replay ended" onChange={(outcome) => change({ outcome })} />.
            {' '}Put{' '}
            <ChoiceToken value={effective.order} options={ORDERS} label="Order" onChange={(order) => change({ order })} />
            {' '}first.
          </p>
        </div>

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
              {filtered ? `Showing ${shown.length} of ${plural(posts.length, 'post')}.` : `${plural(posts.length, 'post')}.`}
              {' '}
              {replayed > 1 && <>In their 30-day replays: {inWords(ended)}. Losses stay on the page in every order.</>}
              {counts.unreplayed > 0 && ` ${plural(counts.unreplayed, 'post')} came without a replay this time.`}
            </p>
            <div className="com-tools">
              {filtered && <button className="com-clear" onClick={() => setQ(browseDefaults)}>Clear search and filters</button>}
              {counts.unreplayed > 0 && (
                <button className="com-clear" onClick={() => discover.refetch()} disabled={discover.isFetching}>
                  {discover.isFetching ? 'Asking for the replays again' : 'Ask for the missing replays again'}
                </button>
              )}
            </div>
            <p className="com-kinds">
              <Glyph kind="replay" />
              <span>
                <b>Every figure here is a 30-day replay, not a trade.</b> It runs the rule over real past prices and says nothing about what happens next.
                A result is measured on the money the rule uses; a dip is measured on the whole test account the replay runs in. A trade is one buy or one sell.
              </span>
            </p>

            {shown.length > 0 ? (
              <ul className="rows com-wall" aria-label="Posts">
                {shown.map((p) => <PostRow key={p.id} post={p} sub={subs.get(p.id)} />)}
              </ul>
            ) : (
              <p className="empty" style={{ marginTop: 20 }}>
                {posts.length === 0
                  ? 'Nobody has posted yet. Replay one of your own strategies, then publish it from its page.'
                  : 'No post fits that. Change a highlighted word above, or clear the search.'}
              </p>
            )}
          </>
        )}
      </section>

      {!followingFirst && followingSection}
    </main>
  )
}
