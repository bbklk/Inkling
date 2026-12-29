import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import {
  browse, browseDefaults, deal, draftSpec, feeText, followersText, reason, remixesText, seenIn, signatureSpec, tally, themesOf, useCardReplay, useDiscover,
  type Browse, type Deal, type Order, type Outcome, type Post, type Scope, type Stopped, type Subscription,
} from '@/api/community'
import { useHome } from '@/api/queries'
import type { Strategy } from '@/api/types'
import { StrategyCard } from '@/components/community/Card'
import { useFlip } from '@/components/community/flip'
import { Say } from '@/components/community/Say'
import { HoldingOne, SideBySide } from '@/components/community/SideBySide'
import { Square, TalkRows, replyCount } from '@/components/community/Square'
import { TalkPanel } from '@/components/community/Talk'
import { travelName } from '@/components/community/travel'
import { Glyph, Mark } from '@/components/Mark'
import { Signature } from '@/components/Signature'
import { ChoiceToken } from '@/components/Token'
import { TALKS, talkMatches, talksAbout } from '@/demo/community'
import { useMine } from '@/demo/mine'
import { StopFollowing } from '@/pages/Post'
import { plural, usd, utcStamp } from '@/lib/format'
import { statusView } from '@/lib/status'
import { withTransition } from '@/lib/transition'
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
  { value: 'cast', label: 'the samples' },
  { value: 'new', label: 'the newest' },
  { value: 'result', label: 'the highest replay result' },
  { value: 'calm', label: 'the smallest replay dip' },
]
// Dealing sorts the same cards into piles by something they share. It never hides a card.
const DEALS: readonly { value: Deal; label: string }[] = [
  { value: 'none', label: 'as one wall' },
  { value: 'theme', label: 'by theme' },
  { value: 'entry', label: 'by how they begin' },
  { value: 'hold', label: 'by how long they hold' },
  { value: 'result', label: 'by how the replay ended' },
]

/** "a, b and c". */
const inWords = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

const pick = <T extends string>(options: readonly { value: T }[], raw: string | null, fallback: T): T =>
  options.some((o) => o.value === raw) ? (raw as T) : fallback

interface View extends Browse {
  deal: Deal
  /** The view from the square that is open over the page, if any. */
  talk: string | null
}
// The square's own twenty strategies lead the wall unless the reader asks for another order.
const viewDefaults: View = { ...browseDefaults, order: 'cast', deal: 'none', talk: null }

/** The search, every filter and the deal live in the address bar, so a view survives a reload and can be shared. */
function readView(params: URLSearchParams): View {
  return {
    text: params.get('q') ?? '',
    scope: pick(SCOPES, params.get('show'), 'all'),
    theme: params.get('about') ?? 'any',
    outcome: pick(OUTCOMES, params.get('ended'), 'any'),
    order: pick(ORDERS, params.get('first'), viewDefaults.order),
    deal: pick(DEALS, params.get('by'), 'none'),
    talk: params.get('talk'),
  }
}

function writeView(q: View): URLSearchParams {
  const params = new URLSearchParams()
  const put = (key: string, value: string, fallback: string) => { if (value !== fallback) params.set(key, value) }
  put('q', q.text, '')
  put('show', q.scope, viewDefaults.scope)
  put('about', q.theme, viewDefaults.theme)
  put('ended', q.outcome, viewDefaults.outcome)
  put('first', q.order, viewDefaults.order)
  put('by', q.deal, viewDefaults.deal)
  if (q.talk) params.set('talk', q.talk)
  return params
}

/** A card the reader holds because the server says so: a follow, a draft made from a post, or a post of their own. */
type Kept =
  | { kind: 'follow'; key: string; sub: Subscription; post: Post | undefined; copy: Strategy | undefined }
  | { kind: 'draft'; key: string; strategy: Strategy; post: Post | undefined }
  | { kind: 'own'; key: string; post: Post }

/**
 * The signature on a kept card. A post's card wears the post's signature. A draft is drawn from
 * its own rule and nothing else, because a remix may have changed anything and has no replay of
 * its own yet; it is pencil until the reader has replayed and confirmed it.
 */
function KeptSignature({ post, draft, matter, write }: { post?: Post; draft?: Strategy; matter: 'pencil' | 'ink'; write: number | undefined }) {
  const detail = useCardReplay(post?.id ?? '', false)
  const spec = useMemo(() => {
    if (post) return signatureSpec(post, detail.data ? seenIn(detail.data.backtest) : null)
    return draft ? draftSpec(draft) : {}
  }, [post, draft, detail.data])
  return <Signature spec={spec} matter={matter} write={write} />
}

function KeptCard({ item, index, count, settled, asking, onAsk }: { item: Kept; index: number; count: number; settled: boolean; asking: boolean; onAsk: (sub: Subscription | null) => void }) {
  // Each reach writes the signature again, as on the wall.
  const [write, setWrite] = useState<number | undefined>(undefined)
  const again = () => setWrite((n) => (n ?? 0) + 1)
  // A hand is fanned: each card sits a little turned, more so toward the ends.
  const turn = count > 1 ? (index - (count - 1) / 2) * Math.min(2, 8 / count) : 0
  const style = { '--turn': `${turn.toFixed(2)}deg`, '--drop': `${(Math.abs(turn) * 1.6).toFixed(1)}px` } as CSSProperties

  if (item.kind === 'own') {
    const { post } = item
    return (
      <li className="com-kept" data-kind="own" style={style} onPointerEnter={again}>
        <div className="com-kept-sign"><KeptSignature post={post} matter="ink" write={write} /></div>
        <Link className="com-kept-title" to={`/post/${post.id}`}>{post.title}</Link>
        <span className="com-by num"><b>Your post.</b> {[followersText(post), remixesText(post)].filter(Boolean).join(' \u00b7 ')}</span>
        <span className="com-kept-do"><Link to="/earnings">See your simulated fees</Link></span>
      </li>
    )
  }

  if (item.kind === 'draft') {
    const { strategy, post } = item
    const status = statusView(strategy.status, strategy.plan.mode)
    const pencil = !strategy.confirmation
    return (
      <li className="com-kept" data-kind="draft" data-matter={pencil ? 'pencil' : 'ink'} style={style} onPointerEnter={again}>
        <div className="com-kept-sign"><KeptSignature draft={strategy} matter={pencil ? 'pencil' : 'ink'} write={write} /></div>
        <Link className="com-kept-title" to={`/strategy/${strategy.strategy_id}`}>
          <span className="sr">Your draft of </span>{strategy.thesis || post?.title || 'a post'}
        </Link>
        <span className="com-by">
          <b>Your draft</b>, made from {strategy.source_creator ? `${strategy.source_creator}\u2019s ${strategy.source_demo ? 'demo ' : ''}post` : 'a post'}.
          {' '}{pencil ? 'In pencil until you replay it and confirm it; nothing runs before that.' : `Confirmed: ${status.label.toLowerCase()}.`}
        </span>
        <span className="com-kept-do"><Link to={`/strategy/${strategy.strategy_id}`}>Open your draft</Link></span>
      </li>
    )
  }

  const { sub, post, copy } = item
  const status = copy ? statusView(copy.status, copy.plan.mode) : null
  return (
    <li className="com-kept" data-kind="follow" style={style} onPointerEnter={again}>
      <div className="com-kept-sign"><KeptSignature post={post} draft={copy} matter="ink" write={write} /></div>
      <Link className="com-kept-title" to={`/post/${sub.post_id}`}>{sub.title ?? post?.title ?? 'A post you follow'}</Link>
      <span className="com-by num">
        <Glyph kind="simulated" />
        {' '}You follow with {usd(sub.amount)} of test money{' \u00b7 '}simulated fee {feeText(sub.fee_pct)} a year, never charged
      </span>
      <span className="com-by">
        {status && !status.running && !status.final
          ? 'Your copy is a private draft until you replay it and confirm it.'
          : status ? `Your copy: ${status.label.toLowerCase()}.` : 'Your copy is private to you.'}
        {!post && settled && ' This post is not on the wall now. Open it to see whether it is still public; your follow counts until you stop it.'}
      </span>
      <span className="com-kept-do">
        <Link to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
        <button type="button" className="com-pick" aria-expanded={asking} onClick={() => onAsk(asking ? null : sub)}>Stop following</button>
      </span>
    </li>
  )
}

/** Past this many, older drafts stay in the reader's strategies and are only counted here. */
const DRAFTS_SHOWN = 6

export function Discover() {
  const discover = useDiscover()
  const home = useHome()
  const location = useLocation()
  const navigate = useNavigate()
  // A link opens this page at its top. Going back is left to the browser, which remembers the place.
  const arrivedBy = useNavigationType()
  useEffect(() => { if (arrivedBy !== 'POP') window.scrollTo(0, 0) }, [arrivedBy])
  const [q, setQ] = useState<View>(() => readView(new URLSearchParams(location.search)))
  // What the reader has added to the square in this browser, under their own account.
  const { mine, user } = useMine()
  // Each like or reply of this visit, per view: its author on the square answers it once.
  const [nods, setNods] = useState<Record<string, number>>({})
  const agree = (talk: string) => setNods((all) => ({ ...all, [talk]: (all[talk] ?? 0) + 1 }))
  // A card whose maker said something about it in the square carries that line, and opens it.
  const saidAbout = (post: string) => {
    const talk = talksAbout(post)[0]
    return talk ? { title: talk.title, replies: replyCount(talk.id, mine), onOpen: () => change({ talk: talk.id }) } : undefined
  }
  // Each change builds on the latest view, never on the one a slower render still holds.
  const change = (patch: Partial<View>) => setQ((current) => ({ ...current, ...patch }))
  // The follow the reader just stopped here. The server lists only current follows, so this is the one place it is still told.
  const [stopped, setStopped] = useState<Stopped | null>(null)
  const [asking, setAsking] = useState<Subscription | null>(null)
  // The cards picked up to be compared: two at most, and only for as long as the page is open.
  const [held, setHeld] = useState<string[]>([])

  // The address bar follows the view without going through the router: a filter is not a
  // navigation, and the search box must never wait on one while the reader types.
  useEffect(() => {
    const search = writeView(q).toString()
    history.replaceState(history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`)
  }, [q])

  // A real arrival on this page (the Discover link, Back) brings its own address.
  const arrival = useRef(location.key)
  useEffect(() => {
    if (arrival.current === location.key) return
    arrival.current = location.key
    setQ(readView(new URLSearchParams(location.search)))
  }, [location])

  const posts = useMemo(() => discover.data?.posts ?? [], [discover.data])
  const following = useMemo(() => discover.data?.following ?? [], [discover.data])
  const subs = useMemo(() => new Map(following.map((f) => [f.post_id, f])), [following])
  const followed = useMemo(() => new Set(subs.keys()), [subs])
  const byId = useMemo(() => new Map(posts.map((p) => [p.id, p])), [posts])

  const themes = useMemo(() => themesOf(posts), [posts])
  // A theme no post carries (an old link, say) falls back to "any".
  const effective: View = { ...q, theme: themes.includes(q.theme) ? q.theme : 'any' }
  const shown = browse(posts, effective, followed)
  const piles = deal(shown, effective.deal)
  // The tally describes the posts on the page right now, so it always agrees with the cards under it.
  const counts = tally(shown)
  const replayed = shown.length - counts.unreplayed
  const ended = [`${counts.gained} gained`, `${counts.lost} lost`, counts.level > 0 && `${counts.level} broke even`, counts.idle > 0 && `${counts.idle} never traded`]
    .filter((part): part is string => !!part)
  const filtered = writeView({ ...effective, talk: null }).toString() !== ''
  // The search also narrows the views from the square, which share the page with the cards.
  const talks = TALKS.filter((talk) => talkMatches(talk, effective.text))

  // Cards that change places travel there.
  const wall = useRef<HTMLUListElement>(null)
  useFlip(wall, piles.map((pile) => `${pile.key}:${pile.posts.map((p) => p.id).join(',')}`).join('|'))

  // What the reader holds, from the server's records only: follows, drafts made from posts, and their own posts.
  const kept = useMemo<Kept[]>(() => {
    const mine = home.data?.strategies ?? []
    const copies = new Set(following.map((f) => f.strategy_id))
    const drafts = mine
      .filter((s) => s.source_post_id && !copies.has(s.strategy_id))
      .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))
    return [
      ...following.map((sub): Kept => ({ kind: 'follow', key: `f-${sub.post_id}-${sub.started_at}`, sub, post: byId.get(sub.post_id), copy: mine.find((s) => s.strategy_id === sub.strategy_id) })),
      ...drafts.slice(0, DRAFTS_SHOWN).map((strategy): Kept => ({ kind: 'draft', key: `d-${strategy.strategy_id}`, strategy, post: byId.get(strategy.source_post_id ?? '') })),
      ...posts.filter((p) => p.is_owner).map((post): Kept => ({ kind: 'own', key: `o-${post.id}`, post })),
    ]
  }, [home.data, following, posts, byId])
  const moreDrafts = Math.max(0, (home.data?.strategies ?? []).filter((s) => s.source_post_id && !following.some((f) => f.strategy_id === s.strategy_id)).length - DRAFTS_SHOWN)
  const said = [
    following.length > 0 && `${following.length} followed`,
    kept.some((k) => k.kind === 'draft') && `${plural(kept.filter((k) => k.kind === 'draft').length, 'draft')} made from posts`,
    kept.some((k) => k.kind === 'own') && `${kept.filter((k) => k.kind === 'own').length} of your own`,
  ].filter((part): part is string => !!part)

  const hand = (
    <section className="section com-hand" aria-labelledby="hand-heading">
      <h2 id="hand-heading">Your hand</h2>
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
        ? kept.length > 0
          ? (
            <>
              <p className="com-by num">{inWords(said)}. Kept by the server, not by this browser.{moreDrafts > 0 && ` ${plural(moreDrafts, 'older draft')} more are in your strategies.`}</p>
              <ul className="com-fan">
                {kept.map((item, i) => (
                  <KeptCard
                    key={item.key} item={item} index={i} count={kept.length} settled={!discover.isFetching}
                    asking={item.kind === 'follow' && asking?.post_id === item.sub.post_id} onAsk={setAsking}
                  />
                ))}
              </ul>
              {asking && following.some((f) => f.post_id === asking.post_id) && (
                <StopFollowing
                  sub={asking} creator={asking.fee_recipient === 'simulated_creator' ? undefined : byId.get(asking.post_id)?.creator}
                  onDone={(record) => { setStopped(record); setAsking(null) }} onCancel={() => setAsking(null)}
                />
              )}
            </>
          )
          : <p className="empty">{stopped ? 'Your hand is empty now.' : 'Your hand is empty. Follow a strategy and its card is kept here; a remix arrives as a card in pencil.'}</p>
        : discover.isPending && <p className="busy" role="status">Loading what you hold</p>}
    </section>
  )
  const handFirst = kept.length > 0 || stopped !== null

  const holding = held.map((id) => byId.get(id)).filter((p): p is Post => !!p)
  const onWall = (id: string) => wall.current?.querySelector<HTMLElement>(`[data-flip="${CSS.escape(id)}"] .com-stage`) ?? null
  /** A card put down goes back to its place on the wall: that place takes the card's name for the length of the journey. */
  const landOn = (id: string) => {
    const place = onWall(id)
    if (!place) return
    place.style.setProperty('view-transition-name', travelName(id))
    window.setTimeout(() => place.style.removeProperty('view-transition-name'), 900)
  }
  /** Picks a card up or puts it down. Its signature travels between the wall and the reader's hand. */
  const hold = (post: Post, stage: HTMLElement | null) => {
    const picking = !held.includes(post.id)
    if (picking && held.length >= 2) return
    const place = stage ?? onWall(post.id)
    if (picking) place?.style.setProperty('view-transition-name', travelName(post.id))
    withTransition(() => {
      if (picking) place?.style.removeProperty('view-transition-name')
      else landOn(post.id)
      setHeld(picking ? [...held, post.id] : held.filter((id) => id !== post.id))
    })
  }
  const putBothDown = () => withTransition(() => { held.forEach(landOn); setHeld([]) })
  /** Opens a card: its signature travels from the wall to the head of the post's page. */
  const open = (post: Post, stage: HTMLElement | null) => {
    stage?.style.setProperty('view-transition-name', 'com-open')
    withTransition(() => navigate(`/post/${post.id}`), () => document.querySelector('.com-hero-sign') !== null)
  }

  return (
    <main className="page com-wallpage">
      <header className="com-head">
        <div>
          <h1>See what others are trying.</h1>
          <p className="com-lead">Hear someone out, answer them, then follow or remix their rule with test money.</p>
        </div>
        <Link className="com-link" to="/earnings">Your posts and simulated fees</Link>
      </header>

      <Square mine={mine} open={q.talk} nods={nods} onOpen={(talk) => change({ talk })} />

      {handFirst && hand}

      <section className="section com-posts" aria-labelledby="posts-heading">
        <h2 id="posts-heading" className="sr">Posts</h2>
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
            {' '}first, dealt{' '}
            <ChoiceToken value={effective.deal} options={DEALS} label="How to deal the wall" onChange={(by) => change({ deal: by })} />.
          </p>
        </div>

        <div className="com-feed">
          <aside className="com-rail" aria-labelledby="talks-heading">
            <h3 id="talks-heading">Said in the square</h3>
            <Say onPosted={(talk) => change({ talk })} />
            {talks.length > 0 || mine.talks.length > 0
              ? <TalkRows talks={talks} mine={mine} name={user} onOpen={(talk) => change({ talk })} />
              : <p className="empty">Nobody in the square said that.</p>}
          </aside>
          <div className="com-main">
            {discover.isPending && <p className="busy" role="status" style={{ marginTop: 24 }}>Loading posts</p>}
            {discover.isError && (
              <div style={{ marginTop: 24 }}>
                <p className="notice error" role="alert">Posts could not be loaded. {reason(discover.error)}</p>
                <button className="btn line" style={{ marginTop: 12 }} onClick={() => discover.refetch()}>Try again</button>
              </div>
            )}

            {discover.data && (
              <>
                <p className="com-count num">
                  <span aria-live="polite">
                    {filtered ? `Showing ${shown.length} of ${plural(posts.length, 'post')}.` : `${plural(posts.length, 'post')}.`}
                    {' '}
                    {replayed > 1 && <>In their 30-day replays: {inWords(ended)}. Losses stay on the page in every order.</>}
                    {counts.unreplayed > 0 && ` ${plural(counts.unreplayed, 'post')} came without a replay this time.`}
                  </span>
                  {filtered && <button className="com-clear" onClick={() => setQ({ ...viewDefaults, talk: q.talk })}>Clear search and filters</button>}
                  {counts.unreplayed > 0 && (
                    <button className="com-clear" onClick={() => discover.refetch()} disabled={discover.isFetching}>
                      {discover.isFetching ? 'Asking for the replays again' : 'Ask for the missing replays again'}
                    </button>
                  )}
                </p>
                <p className="com-kinds">
                  <Glyph kind="replay" />
                  <span>
                    <b>Every figure here is a 30-day replay, not a trade.</b> It runs the rule over real past prices and says nothing about what happens next.
                    A signature is a drawing made from the rule and its replay, not a chart.
                  </span>
                </p>

                {shown.length > 0 ? (
                  <ul ref={wall} className="com-wall" aria-label="Posts">
                    {piles.flatMap((pile) => [
                      pile.name ? (
                        <li key={`pile-${pile.key}`} className="com-pile" role="presentation">
                          <h3>{pile.name}</h3>
                          <span className="tiny quiet num">{plural(pile.posts.length, 'card')}</span>
                        </li>
                      ) : null,
                      ...pile.posts.map((p) => (
                        <li key={p.id} className="com-slot" data-flip={p.id}>
                          <StrategyCard
                            post={p} sub={subs.get(p.id)} held={held.includes(p.id)} canHold={held.length < 2} onHold={hold} onOpen={open}
                            said={saidAbout(p.id)}
                          />
                        </li>
                      )),
                    ])}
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
          </div>
        </div>
      </section>

      {!handFirst && hand}

      {q.talk && (
        <TalkPanel
          id={q.talk} posts={posts} following={following} nod={nods[q.talk] ?? 0} onAgree={agree}
          onClose={() => change({ talk: null })}
        />
      )}

      {holding.length === 1 && <HoldingOne post={holding[0]!} onPutDown={() => hold(holding[0]!, null)} />}
      {holding.length === 2 && (
        <SideBySide
          posts={[holding[0]!, holding[1]!]}
          onPutDown={(id) => { const post = byId.get(id); if (post) hold(post, null) }}
          onClose={putBothDown}
        />
      )}
    </main>
  )
}
