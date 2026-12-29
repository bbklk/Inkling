import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useNavigationType, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import {
  FOLLOW_BUDGET, communityKeys, copyPlan, feePerDay, feeText, figuresOf, fineUsd, joinProblem, outcomeOf, reason, resultWords, useDiscover,
  useEarnings, useJoin, usePost, useRemix, windowText,
  type Figures, type Post, type PostReplay, type Subscription,
} from '@/api/community'
import { useHome } from '@/api/queries'
import type { Plan } from '@/api/types'
import { Curve, type CurveDot } from '@/components/Curve'
import { Mark } from '@/components/Mark'
import { ShareLink } from '@/components/Publish'
import { NumberToken } from '@/components/Token'
import { pct, plural, usd, utcClock, utcDay, utcStamp } from '@/lib/format'
import { amountLimits, exitText, planText } from '@/lib/plan'
import { statusView } from '@/lib/status'
import { useSession } from '@/state/session'
import '@/styles/community.css'

type Trade = PostReplay['trades'][number]

const ruleText = (plan: Plan) => `${planText(plan)} ${exitText(plan)}.`

/** The server's short reason for a replayed trade, said plainly. */
function why(trade: Trade): string {
  if (trade.reason.startsWith('Next open after')) {
    // Daily bars meet their condition the evening before, so the date matters there.
    const met = utcDay(trade.signal_time) === utcDay(trade.time) ? utcClock(trade.signal_time) : utcStamp(trade.signal_time)
    return `Filled at the next bar after the condition was met at ${met}.`
  }
  if (trade.reason === 'Holding limit') return 'Closed because the holding time was up.'
  if (trade.reason === 'Stop loss') return 'Closed at the stop loss.'
  if (trade.reason === 'Take profit') return 'Closed at the take-profit level.'
  return `${trade.reason}.`
}

/** What changes when a post becomes the reader's own copy. */
function copyNotes(plan: Plan): string {
  const notes = ['runs as a simulation with test money']
  if (plan.basis !== 'utc_open') notes.push('measures from the UTC open')
  if (plan.expires_at) notes.push('has no deadline')
  const last = notes.pop()!
  return `It ${notes.length ? `${notes.join(', ')} and ` : ''}${last}.`
}

const stepped = (value: number, min: number, max: number, step: number) => Math.min(max, Math.max(min, Math.round(value / step) * step))

function FollowPanel({ post, room, onDone, onCancel }: { post: Post; room: number; onDone: (sub: Subscription) => void; onCancel: () => void }) {
  const client = useQueryClient()
  const join = useJoin(post.id)
  const limits = amountLimits('Simulation')
  const max = Math.min(limits.max, Math.floor(room / limits.step) * limits.step)
  const [amount, setAmount] = useState(() => stepped(Number(post.plan.amount), limits.min, Math.max(limits.min, max), limits.step))

  if (max < limits.min) {
    return (
      <section className="panel" aria-labelledby="follow-heading">
        <h2 id="follow-heading">Follow with test money</h2>
        <p className="notice" style={{ maxWidth: 640 }}>
          You already follow other posts with {usd(FOLLOW_BUDGET - room, 0)} of test money, and {usd(FOLLOW_BUDGET, 0)} is the most allowed.
          A follow cannot be changed or ended yet, so this post cannot be added.
        </p>
        <div className="actions" style={{ marginTop: 14 }}><button className="btn line" onClick={onCancel}>Close</button></div>
      </section>
    )
  }

  const submit = () => {
    if (join.isPending) return
    join.mutate({ amount: String(amount), confirmed_version: post.version }, {
      onSuccess: onDone,
      // A 409 means the post moved on: show its latest state instead of trying again.
      onError: (error) => { if (error instanceof ApiError && error.status === 409) void client.invalidateQueries({ queryKey: communityKeys.post(post.id) }) },
    })
  }

  return (
    <section className="panel" aria-labelledby="follow-heading">
      <h2 id="follow-heading">Follow with test money</h2>
      <div className="com-form">
        <p className="com-say">
          Follow this rule with{' '}
          <NumberToken
            value={amount} min={limits.min} max={max} step={limits.step} perPx={limits.perPx}
            format={(v) => usd(v, 0)} label="Test money to follow with, in dollars"
            onLive={setAmount} onCommit={setAmount} disabled={join.isPending}
          />
          {' '}of test money.
        </p>
        <dl className="sheet com-sheet">
          <dt>The rule you agree to</dt>
          <dd>{ruleText(copyPlan(post.plan, amount))}</dd>
          <dt>Version</dt>
          <dd className="num">Version {post.version}, posted {utcStamp(post.created_at)} by {post.creator}</dd>
          <dt>Your copy</dt>
          <dd>{copyNotes(post.plan)}</dd>
          <dt>Simulated fee</dt>
          <dd className="num">
            {feeText(post.fee_pct)} a year on {usd(amount, 0)}, about {fineUsd(feePerDay(amount, post.fee_pct))} a day, counted for {post.creator}.
            Illustrative: it is never charged.
          </dd>
        </dl>
        <ul className="com-list">
          <li>This makes your own separate follow record and a private draft of the rule.</li>
          <li>Nothing runs yet. You replay your copy and confirm it yourself before any simulated trade.</li>
          <li>No money moves between wallets. {post.creator} sees your username and the amount, not your copy.</li>
        </ul>
        {join.isError && <p className="notice error" role="alert" style={{ maxWidth: 640 }}>{joinProblem(join.error)}</p>}
        <div className="actions">
          <button className="btn ink" onClick={submit} disabled={join.isPending}>Follow with {usd(amount, 0)} of test money</button>
          <button className="btn plain" onClick={onCancel} disabled={join.isPending}>Not now</button>
          {join.isPending && <span className="busy" role="status">Making your follow record</span>}
        </div>
      </div>
    </section>
  )
}

function RemixPanel({ post, onCancel }: { post: Post; onCancel: () => void }) {
  const navigate = useNavigate()
  const remix = useRemix(post.id)
  const limits = amountLimits('Simulation')
  const [amount, setAmount] = useState(() => stepped(Number(post.plan.amount), limits.min, limits.max, limits.step))
  // Each remix makes a new draft, so the button stays off from the first press until the new page opens.
  const busy = remix.isPending || remix.isSuccess

  const submit = () => {
    if (busy) return
    remix.mutate({ amount: String(amount) }, {
      onSuccess: (draft) => navigate(`/strategy/${draft.strategy_id}`, { state: { remixOf: { id: post.id, title: post.title, creator: post.creator } } }),
    })
  }

  return (
    <section className="panel" aria-labelledby="remix-heading">
      <h2 id="remix-heading">Remix</h2>
      <div className="com-form">
        <p className="com-say">
          Copy this rule into your drafts with{' '}
          <NumberToken
            value={amount} min={limits.min} max={limits.max} step={limits.step} perPx={limits.perPx}
            format={(v) => usd(v, 0)} label="Test money for your remix, in dollars"
            onLive={setAmount} onCommit={setAmount} disabled={busy}
          />
          {' '}of test money, then change anything.
        </p>
        <dl className="sheet com-sheet">
          <dt>Your draft starts as</dt>
          <dd>{ruleText(copyPlan(post.plan, amount))}</dd>
          <dt>Where it came from</dt>
          <dd>{'\u201C'}{post.title}{'\u201D'} by {post.creator}, version {post.version}. Your draft says it is based on {post.creator}.</dd>
          <dt>What it is not</dt>
          <dd>A remix does not follow the post and counts no simulated fee. It is yours to edit, replay and confirm.</dd>
        </dl>
        {remix.isError && (
          <p className="notice error" role="alert" style={{ maxWidth: 640 }}>
            {remix.error instanceof ApiError && remix.error.status === 404 ? 'This post is no longer available, so it cannot be remixed.' : `Nothing was copied. ${reason(remix.error)}`}
          </p>
        )}
        <div className="actions">
          <button className="btn" onClick={submit} disabled={busy}>Remix with {usd(amount, 0)} of test money</button>
          <button className="btn plain" onClick={onCancel} disabled={busy}>Not now</button>
          {busy && <span className="busy" role="status">Copying it into your drafts</span>}
        </div>
      </div>
    </section>
  )
}

function FollowingReceipt({ sub, post }: { sub: Subscription; post: Post }) {
  const home = useHome()
  const copy = home.data?.strategies.find((s) => s.strategy_id === sub.strategy_id)
  const status = copy ? statusView(copy.status, copy.plan.mode) : null
  const draft = !status || (!status.running && !status.final)
  return (
    <section className="receipt sim" aria-labelledby="following-heading" style={{ maxWidth: 640 }}>
      <h2 id="following-heading" style={{ fontSize: 'var(--t-17)', fontWeight: 600 }}>You follow this with test money</h2>
      <dl className="num">
        <dt>Your amount</dt><dd>{usd(sub.amount)} of test money</dd>
        <dt>Since</dt><dd>{utcStamp(sub.started_at)}</dd>
        <dt>Simulated fee</dt><dd>{feeText(sub.fee_pct)} a year, counted for {post.creator}. Never charged.</dd>
        <dt>Your copy</dt>
        <dd>{draft ? 'A draft. Nothing runs until you replay it and confirm it.' : <Mark kind={status.kind}>{status.label}</Mark>}</dd>
      </dl>
      <p className="small" style={{ marginTop: 10 }}>
        This record is yours alone and no money moved between wallets. {post.creator} sees your username and the amount, not your copy or its trades.
      </p>
      <div className="actions" style={{ marginTop: 14 }}>
        <Link className="btn ink" to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
      </div>
    </section>
  )
}

function ResultLine({ post, figures, replay }: { post: Post; figures: Figures; replay: PostReplay }) {
  const words = resultWords(figures)
  const traded = outcomeOf(figures) !== 'idle'
  const stake = usd(figures.stake, 0)
  return (
    <p className="result num" aria-live="polite">
      Replayed over the last {replay.days ?? 30} days, this rule{' '}
      {traded
        ? <><b className={words.negative ? 'neg' : undefined}>{words.lead.toLowerCase()}</b>{words.rest} in {plural(figures.trades, 'trade')}.</>
        : <><b>never traded</b>: its condition did not come up.</>}
      {figures.holdPct !== null && <> Holding {stake} of {post.plan.symbol} for the same days instead: <span className={figures.holdPct < 0 ? 'neg' : undefined}>{pct(figures.holdPct)}</span>.</>}
      {traded && figures.deepestPct > 0 && (
        <> Its deepest dip was <span className="neg">{pct(-figures.deepestPct, 1)}</span>{replay.drawdown_time ? `, on ${utcStamp(replay.drawdown_time)}` : ''}.</>
      )}
      <small>
        <Mark kind="replay">Replay, not a trade.</Mark>{' '}
        Real {post.plan.symbol} prices from {replay.source}{replay.interval ? `, ${replay.interval} bars` : ''}, {windowText(figures)}.
        {replay.trading_costs !== undefined && traded ? ` Fees and slippage of ${usd(replay.trading_costs)} are included.` : ''} Test money only.
      </small>
    </p>
  )
}

export function PostPage() {
  const { id = '' } = useParams()
  const detail = usePost(id)
  const discover = useDiscover()
  const home = useHome()
  const me = useSession((s) => s.user)
  const [open, setOpen] = useState<'follow' | 'remix' | null>(null)
  const [joined, setJoined] = useState<Subscription | null>(null)
  // A link opens this page at its top. Going back is left to the browser, which remembers the place.
  const arrivedBy = useNavigationType()
  useEffect(() => { if (arrivedBy !== 'POP') window.scrollTo(0, 0) }, [arrivedBy, id])

  // The wall already knows the post, so it can be shown even when its replay cannot be run.
  const post = detail.data?.post ?? discover.data?.posts.find((p) => p.id === id)
  const replay = detail.data?.backtest ?? null
  const own = !!post && !post.demo && post.creator === me?.username
  const earnings = useEarnings(own)

  const figures = useMemo(() => (post && replay ? figuresOf(post, replay) : null), [post, replay])
  const posted = useMemo(() => (post?.replay ? figuresOf(post) : null), [post])
  const points = useMemo(() => (replay?.curve ?? []).map((c) => ({ time: c.time, price: c.price })), [replay])
  const dots = useMemo<CurveDot[]>(() => (replay?.trades ?? []).map((t) => ({
    time: t.time, price: Number(t.price), kind: 'replay',
    title: `Would have ${t.side === 'buy' ? 'bought' : 'sold'} at ${usd(t.price)}, ${utcStamp(t.time)}`,
  })), [replay])

  if (!post) {
    if (detail.isError && detail.error instanceof ApiError && detail.error.status === 404) {
      return (
        <main className="page narrow">
          <h1 className="serif" style={{ fontSize: 'var(--t-46)', lineHeight: 1.05 }}>This post is not here.</h1>
          <p className="quiet" style={{ marginTop: 10 }}>It may have been removed, or the link is incomplete.</p>
          <Link className="btn" style={{ marginTop: 20 }} to="/discover">Back to Discover</Link>
        </main>
      )
    }
    if (detail.isError) {
      return (
        <main className="page narrow">
          <p className="notice error" role="alert">This post could not be loaded. {reason(detail.error)}</p>
          <div className="actions" style={{ marginTop: 14 }}>
            <button className="btn line" onClick={() => detail.refetch()}>Try again</button>
            <Link className="btn plain" to="/discover">Back to Discover</Link>
          </div>
        </main>
      )
    }
    return <main className="page"><p className="busy" role="status">Replaying this rule on the last 30 days</p></main>
  }

  const sub = joined ?? discover.data?.following.find((f) => f.post_id === post.id) ?? null
  const committed = (discover.data?.following ?? []).reduce((sum, f) => sum + Number(f.amount), 0)
  const persona = own && typeof home.data?.profile.investor === 'string' ? home.data.profile.investor : null
  const mine = (earnings.data?.entries ?? []).filter((e) => e.post_id === post.id)
  const last = points[points.length - 1]

  return (
    <main className="page com-page">
      <header className="com-top">
        <Link className="com-link" to="/discover">Back to Discover</Link>
        <h1>
          {post.title}
          {post.demo && <span className="com-demo">Demo</span>}
        </h1>
        <p className="com-byline num">
          by <b>{post.creator}</b>
          {persona && <>, who invests like {persona}</>}
          {post.demo ? ' \u00b7 a read-only example' : ` \u00b7 posted ${utcStamp(post.created_at)}`}
          {' \u00b7 '}version {post.version}
        </p>
      </header>

      {post.demo && (
        <p className="notice pencil" style={{ maxWidth: 760 }}>
          <b style={{ fontWeight: 600 }}>Demo.</b> A read-only example that shows how a post works. {post.creator} is an example name, not a person.
          It has no followers and cannot be followed or remixed. Its replay below uses real past prices.
        </p>
      )}

      {post.thesis && (
        <figure>
          <blockquote className="com-view" style={{ margin: 0 }}>{post.thesis}</blockquote>
          <figcaption className="tiny quiet" style={{ marginTop: 8 }}>The view behind it, in {own ? 'your' : `${post.creator}\u2019s`} words.</figcaption>
        </figure>
      )}

      <p className="plan">{ruleText(post.plan)}</p>

      {replay && points.length > 1 && (
        <div className="com-chart">
          <Curve
            points={points} dots={dots} axis="day" bleed inset={8} drawIn
            endLabel={last ? `${usd(last.price)} at the end` : undefined}
            label={`${post.plan.symbol} price, ${figures ? windowText(figures) : 'the last 30 days'}, with ${plural(dots.length, 'replayed trade')}`}
          />
        </div>
      )}
      {!replay && detail.isPending && <p className="busy" role="status">Replaying this rule on the last 30 days</p>}
      {!replay && detail.isError && (
        <div>
          <p className="notice error" role="alert" style={{ maxWidth: 640 }}>The replay could not be run, so there is no curve to show. {reason(detail.error)}</p>
          <button className="btn line" style={{ marginTop: 12 }} onClick={() => detail.refetch()}>Try again</button>
        </div>
      )}

      {replay && figures && <ResultLine post={post} figures={figures} replay={replay} />}

      {own && (
        <div className="com-form">
          <p className="notice" style={{ maxWidth: 640 }}>
            This is your post. Other people can follow or remix it with test money. You cannot follow or remix your own post.
          </p>
          <ShareLink path={`/post/${post.id}`} open={false} />
        </div>
      )}

      {!own && !post.demo && (
        <>
          {sub && <FollowingReceipt sub={sub} post={post} />}
          {open === null && (
            <div className="actions">
              {!sub && <button className="btn ink" onClick={() => setOpen('follow')}>Follow with test money</button>}
              <button className={sub ? 'btn' : 'btn line'} onClick={() => setOpen('remix')}>Remix</button>
            </div>
          )}
          {open === 'follow' && !sub && (
            <FollowPanel
              post={post} room={FOLLOW_BUDGET - committed}
              onDone={(made) => { setJoined(made); setOpen(null) }} onCancel={() => setOpen(null)}
            />
          )}
          {open === 'remix' && <RemixPanel post={post} onCancel={() => setOpen(null)} />}
        </>
      )}

      <section className="panel" aria-labelledby="sources-heading">
        <h2 id="sources-heading">Where the numbers come from</h2>
        <dl className="sheet com-sheet" style={{ maxWidth: 760 }}>
          <dt><Mark kind="replay">Replay, last 30 days</Mark></dt>
          <dd className="num">
            {figures
              ? <>{resultWords(figures).lead}{resultWords(figures).rest}. {figures.source} prices, {windowText(figures)}, run again for this visit.</>
              : 'Not available right now.'}
          </dd>
          {posted && (
            <>
              <dt><Mark kind="replay">Replay when it was posted</Mark></dt>
              <dd className="num">{resultWords(posted).lead}{resultWords(posted).rest}. {posted.source} prices, {windowText(posted)}.</dd>
            </>
          )}
          <dt><Mark kind="simulated">Simulated since posting</Mark></dt>
          <dd>Not recorded. The server keeps no results for a post after it is posted.</dd>
          <dt><Mark kind="testnet">Testnet records</Mark></dt>
          <dd>None. A post places no orders. Followers run their own private copies.</dd>
        </dl>
        {replay && replay.assumptions.length > 0 && (
          <details className="small" style={{ marginTop: 14, maxWidth: 760 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600, minHeight: 44, display: 'flex', alignItems: 'center' }}>How the replay was run</summary>
            <ul className="com-list" style={{ maxWidth: 760, marginTop: 4 }}>
              {replay.assumptions.map((a) => <li key={a}>{a}</li>)}
            </ul>
          </details>
        )}
      </section>

      {replay && (
        <section className="panel" aria-labelledby="trades-heading">
          <h2 id="trades-heading">Trades in the replay</h2>
          {replay.trades.length === 0
            ? <p className="empty">No trades. The condition did not come up in these 30 days, so nothing would have been bought or sold.</p>
            : (
              <ol className="com-trades" style={{ maxWidth: 760 }}>
                {replay.trades.map((t, i) => (
                  <li key={`${t.time}-${i}`}>
                    <time dateTime={new Date(t.time * 1000).toISOString()}>{utcStamp(t.time)}</time>
                    <span className="num">
                      <b style={{ fontWeight: 600 }}>{t.side === 'buy' ? 'Would have bought' : 'Would have sold'}</b>{' '}
                      {t.quantity} {post.plan.symbol} at {usd(t.price)}, fee {fineUsd(t.fee)}.{' '}
                      <span className="quiet">{why(t)}</span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
        </section>
      )}

      {!post.demo && (
        <section className="panel" aria-labelledby="fee-heading">
          <h2 id="fee-heading">Fee and followers</h2>
          <dl className="sheet com-sheet" style={{ maxWidth: 760 }}>
            <dt>Simulated management fee</dt>
            <dd className="num">
              {feeText(post.fee_pct)} a year of the test money following, counted by the second for {own ? 'you' : post.creator}.
              Illustrative: nothing is charged and no wallet is touched.
            </dd>
            {own && earnings.data && (
              <>
                <dt>Followers</dt>
                <dd className="num">{mine.length === 0 ? 'None yet' : new Set(mine.map((e) => e.follower)).size}</dd>
                <dt>Simulated money following</dt>
                <dd className="num">{usd(mine.reduce((sum, e) => sum + Number(e.amount), 0))} of test money</dd>
              </>
            )}
            {own && earnings.isError && (
              <>
                <dt>Followers</dt>
                <dd>Could not be loaded. Open your simulated fees to try again.</dd>
              </>
            )}
            {sub && !own && (
              <>
                <dt>Your follow</dt>
                <dd className="num">{usd(sub.amount)} of test money since {utcStamp(sub.started_at)}</dd>
              </>
            )}
          </dl>
          {own && <Link className="com-link" to="/earnings" style={{ marginTop: 8 }}>See your simulated fees</Link>}
        </section>
      )}
    </main>
  )
}
