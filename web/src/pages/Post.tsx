import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import {
  HalfChanged, accountWords, budgetWords, communityKeys, copyPlan, dipText, exampleAudience, feeText, finePct, fineUsd, followersText, isMissing, outcomeOf, reason, refusal,
  remixesText, resultWords, seenIn, signatureSpec, stillOpen, tradesText, useAttempt, useChangeAmount, useDiscover, useJoin, useLeave, usePost, useRemix, useUnpublish, windowText,
  type Figures, type Post, type PostReplay, type Stopped, type Subscription,
} from '@/api/community'
import { useHome } from '@/api/queries'
import type { Plan } from '@/api/types'
import { Face } from '@/components/community/Face'
import { DEMO_LABEL, replyCount } from '@/components/community/Square'
import { Curve, type CurveDot } from '@/components/Curve'
import { Glyph, Mark } from '@/components/Mark'
import { ShareLink } from '@/components/Publish'
import { Signature } from '@/components/Signature'
import { ago, talksAbout } from '@/demo/community'
import { useMine } from '@/demo/mine'
import { NumberToken } from '@/components/Token'
import { dollars, plural, usd, utcClock, utcDay, utcStamp } from '@/lib/format'
import { amountLimits, exitText, planText } from '@/lib/plan'
import { statusView } from '@/lib/status'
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

/** A refused follow or remix means the page may be out of date: the post and the wall are read again. */
function useRefresh(postId: string) {
  const client = useQueryClient()
  return (error: unknown) => {
    if (!(error instanceof ApiError) || (error.status !== 409 && error.status !== 404)) return
    void client.invalidateQueries({ queryKey: communityKeys.post(postId) })
    void client.invalidateQueries({ queryKey: communityKeys.discover })
  }
}

function FollowPanel({ post, onDone, onCancel }: { post: Post; onDone: (sub: Subscription) => void; onCancel: () => void }) {
  const join = useJoin(post.id)
  const attempt = useAttempt()
  const refresh = useRefresh(post.id)
  const limits = amountLimits('Simulation')
  const [amount, setAmount] = useState(() => stepped(Number(post.plan.amount), limits.min, limits.max, limits.step))

  const submit = () => {
    if (join.isPending) return
    const details = { amount: String(amount), confirmed_version: post.version }
    // The promise settles even when the page has already redrawn around the new follow.
    join.mutateAsync({ request_id: attempt.idFor(details), ...details }).then((sub) => { attempt.done(); onDone(sub) }, refresh)
  }

  return (
    <section className="panel" aria-labelledby="follow-heading">
      <h2 id="follow-heading">Follow with test money</h2>
      <div className="com-form">
        <p className="com-say">
          Follow this rule with{' '}
          <NumberToken
            value={amount} min={limits.min} max={limits.max} step={limits.step} perPx={limits.perPx}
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
          <dd>A private simulation of your own. {copyNotes(post.plan)}</dd>
          <dt>Simulated fee</dt>
          <dd className="num">
            {feeText(post.fee_pct)} a year on your {usd(amount, 0)} of test money, counted by the second for {post.creator}
            {post.demo ? ', a fictional creator, so no registered person is credited' : ''}. Illustrative: nothing is charged and no wallet moves.
          </dd>
        </dl>
        <ul className="com-list">
          <li>Nothing runs yet. You replay your copy and confirm it yourself before any simulated trade.</li>
          <li>
            This makes your own follow record.{' '}
            {post.demo ? `${post.creator} is fictional, so no person sees it.` : `${post.creator} sees your username and the amount, not your copy.`}
          </li>
          <li>You can stop following at any time. To change the amount later, the follow is stopped and made again.</li>
        </ul>
        {join.isError && <p className="notice error" role="alert" style={{ maxWidth: 640 }}>{refusal(join.error, 'You are not following this post.')}</p>}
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
  const attempt = useAttempt()
  const refresh = useRefresh(post.id)
  const limits = amountLimits('Simulation')
  const [amount, setAmount] = useState(() => stepped(Number(post.plan.amount), limits.min, limits.max, limits.step))
  // The button stays off from the first press until the new page opens, and a retry after a failure reuses the request.
  const busy = remix.isPending || remix.isSuccess

  const submit = () => {
    if (busy) return
    const details = { amount: String(amount) }
    remix.mutateAsync({ request_id: attempt.idFor(details), ...details }).then(
      (draft) => navigate(`/strategy/${draft.strategy_id}`, { state: { remixOf: { id: post.id, title: post.title, creator: post.creator } } }),
      refresh,
    )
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
          <dd>{'\u201C'}{post.title}{'\u201D'} by {post.creator}, version {post.version}. Your draft says it is based on {post.demo ? `the fictional demo creator ${post.creator}` : post.creator}.</dd>
          <dt>What it is not</dt>
          <dd>A remix does not follow the post and counts no simulated fee. It is a private draft: nothing runs until you replay it and confirm it.</dd>
        </dl>
        {remix.isError && <p className="notice error" role="alert" style={{ maxWidth: 640 }}>{refusal(remix.error, 'Nothing was copied.')}</p>}
        <div className="actions">
          <button className="btn" onClick={submit} disabled={busy}>Remix with {usd(amount, 0)} of test money</button>
          <button className="btn plain" onClick={onCancel} disabled={busy}>Not now</button>
          {busy && <span className="busy" role="status">Copying it into your drafts</span>}
        </div>
      </div>
    </section>
  )
}

/**
 * Stopping a follow, with what it does said before the button. Used on a post and in the
 * reader's Following list, which is the only place left once a post has been unpublished.
 */
export function StopFollowing({ sub, creator, onDone, onCancel }: { sub: Subscription; creator?: string; onDone: (stopped: Stopped) => void; onCancel: () => void }) {
  const leave = useLeave(sub.post_id)
  const attempt = useAttempt()
  const whose = creator ?? 'the creator'
  const fictional = sub.fee_recipient === 'simulated_creator' || sub.source_demo === true

  const submit = () => {
    if (leave.isPending) return
    leave.mutateAsync({ request_id: attempt.idFor({ stop: sub.post_id, since: sub.started_at }) }).then((stopped) => { attempt.done(); onDone(stopped) }, () => undefined)
  }

  return (
    <div className="com-confirm" role="group" aria-label="Stop following">
      <p className="com-confirm-ask">Stop following{sub.title ? <> {'\u201C'}{sub.title}{'\u201D'}</> : ' this post'}?</p>
      <ul className="com-list">
        <li>
          The simulated fee on your {usd(sub.amount)} of test money stops counting from that moment.{' '}
          {fictional ? 'It was counted for a fictional creator, so no registered person was ever credited.' : `What was counted before stays in ${whose}\u2019s simulated records.`}
        </li>
        <li>Your private copy stays in your strategies exactly as it is. Stopping does not pause, cancel or change it.</li>
        <li>Nothing is refunded, because nothing was ever charged. Following again later makes a new follow and a new copy.</li>
      </ul>
      {leave.isError && (
        <p className="notice error" role="alert">
          {isMissing(leave.error) ? 'The server has no follow of yours on this post, so there is nothing to stop. Reload the page to see what you follow.' : `You are still following. ${reason(leave.error)}`}
        </p>
      )}
      <div className="actions">
        <button className="btn danger" onClick={submit} disabled={leave.isPending}>Stop following</button>
        <button className="btn plain" onClick={onCancel} disabled={leave.isPending}>Keep following</button>
        {leave.isPending && <span className="busy" role="status">Stopping your follow</span>}
      </div>
    </div>
  )
}

function ChangeAmount({ sub, post, onDone, onHalf, onCancel }: {
  sub: Subscription; post: Post; onDone: (sub: Subscription) => void; onHalf: (error: HalfChanged) => void; onCancel: () => void
}) {
  const change = useChangeAmount(post.id)
  const attempt = useAttempt()
  const refresh = useRefresh(post.id)
  const limits = amountLimits('Simulation')
  const [amount, setAmount] = useState(() => stepped(Number(sub.amount), limits.min, limits.max, limits.step))
  const same = amount === Number(sub.amount)

  const submit = () => {
    if (change.isPending || same) return
    const details = { amount: String(amount), confirmed_version: post.version }
    // One attempt holds both halves, so a retry repeats neither the stop nor the new follow.
    const ids = attempt.idFor({ from: sub.started_at, ...details })
    change.mutateAsync({ leave_id: `${ids}-stop`, join_id: `${ids}-follow`, ...details }).then(
      ({ sub: made }) => { attempt.done(); onDone(made) },
      (error: unknown) => {
        if (!(error instanceof HalfChanged)) return refresh(error)
        refresh(error.why)
        onHalf(error)
      },
    )
  }

  return (
    <div className="com-confirm" role="group" aria-label="Change the amount">
      <p className="com-say">
        Follow with{' '}
        <NumberToken
          value={amount} min={limits.min} max={limits.max} step={limits.step} perPx={limits.perPx}
          format={(v) => usd(v, 0)} label="New amount of test money, in dollars"
          onLive={setAmount} onCommit={setAmount} disabled={change.isPending}
        />
        {' '}of test money instead of {usd(sub.amount)}.
      </p>
      <ul className="com-list">
        <li>A follow{'\u2019'}s amount cannot be edited. This stops your follow of {usd(sub.amount)} and starts a new one of {usd(amount, 0)}, in one step.</li>
        <li>The simulated fee stops counting on {usd(sub.amount)} and starts on {usd(amount, 0)}, at {feeText(post.fee_pct)} a year for {post.creator}. Illustrative: nothing is charged.</li>
        <li>You get a new private draft at {usd(amount, 0)}. The copy you have now stays in your strategies, unchanged and on its own.</li>
        <li>Nothing runs until you replay a copy and confirm it yourself. No wallet moves.</li>
      </ul>
      {change.isError && !(change.error instanceof HalfChanged) && (
        <p className="notice error" role="alert">Nothing was changed: you still follow with {usd(sub.amount)}. {reason(change.error)}</p>
      )}
      <div className="actions">
        <button className="btn ink" onClick={submit} disabled={change.isPending || same}>
          {same ? 'Slide to a different amount' : `Change to ${usd(amount, 0)} of test money`}
        </button>
        <button className="btn plain" onClick={onCancel} disabled={change.isPending}>Keep {usd(sub.amount)}</button>
        {change.isPending && <span className="busy" role="status">Stopping the old follow and making the new one</span>}
      </div>
    </div>
  )
}

/** How the reader's own copy stands, from their strategy list. */
function CopyState({ strategyId }: { strategyId: string }) {
  const home = useHome()
  const copy = home.data?.strategies.find((s) => s.strategy_id === strategyId)
  const status = copy ? statusView(copy.status, copy.plan.mode) : null
  if (!status || (!status.running && !status.final)) return <>A private draft. Nothing runs until you replay it and confirm it.</>
  return <Mark kind={status.kind}>{status.label}</Mark>
}

type Manage = 'change' | 'stop' | null

function FollowingReceipt({ sub, post, stamped, onChanged, onHalf, onStopped }: {
  sub: Subscription; post: Post | null; stamped: boolean
  onChanged: (sub: Subscription) => void; onHalf: (error: HalfChanged) => void; onStopped: (stopped: Stopped) => void
}) {
  const [manage, setManage] = useState<Manage>(null)
  const whose = post?.creator ?? 'the creator'
  const fictional = sub.fee_recipient === 'simulated_creator' || sub.source_demo === true || post?.demo === true
  return (
    <section className="receipt sim com-receipt" aria-labelledby="following-heading">
      <h2 id="following-heading">
        {/* The mark lands once, when the server has just confirmed the follow: a commitment of test money was recorded. */}
        <span key={sub.started_at} className={stamped ? 'com-stamp m-stamp' : 'com-stamp'}><Glyph kind="simulated" size={20} /></span>
        You follow this with test money
      </h2>
      <dl className="num">
        <dt>Your amount</dt><dd>{usd(sub.amount)} of test money</dd>
        <dt>Since</dt><dd>{utcStamp(sub.started_at)}</dd>
        <dt>Simulated fee</dt>
        <dd>{feeText(sub.fee_pct)} a year, counted for {whose}{fictional ? ', a fictional creator. No registered person is credited' : ''}. Illustrative: nothing is charged.</dd>
        <dt>Your copy</dt><dd><CopyState strategyId={sub.strategy_id} /></dd>
      </dl>
      <p className="small" style={{ marginTop: 10 }}>
        This record is yours alone and no wallet moved.{' '}
        {fictional
          ? `${whose} is fictional, so no person sees it. It counts among this demo\u2019s registered followers, apart from its example audience.`
          : `${post ? post.creator : 'The creator'} sees your username and the amount, not your copy or its trades.`}
      </p>
      {manage === null && (
        <div className="actions" style={{ marginTop: 14 }}>
          <Link className="btn ink" to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
          {post && <button className="btn line" onClick={() => setManage('change')}>Change the amount</button>}
          <button className="btn line" onClick={() => setManage('stop')}>Stop following</button>
        </div>
      )}
      {manage === 'change' && post && (
        <ChangeAmount sub={sub} post={post} onDone={(made) => { setManage(null); onChanged(made) }} onHalf={onHalf} onCancel={() => setManage(null)} />
      )}
      {manage === 'stop' && <StopFollowing sub={sub} creator={post?.creator} onDone={onStopped} onCancel={() => setManage(null)} />}
    </section>
  )
}

function StoppedReceipt({ stopped, half }: { stopped: Stopped; half: HalfChanged | null }) {
  return (
    <section className="receipt com-receipt" aria-labelledby="stopped-heading" aria-live="polite">
      <h2 id="stopped-heading"><span className="com-stamp"><Glyph kind="stopped" size={20} /></span>You stopped following</h2>
      <dl className="num">
        <dt>Stopped</dt><dd>{utcStamp(stopped.stopped_at)}</dd>
        <dt>Was following with</dt><dd>{usd(stopped.amount)} of test money, since {utcStamp(stopped.started_at)}</dd>
        <dt>Simulated fee</dt><dd>No longer counting. Nothing was ever charged.</dd>
        <dt>Your copy</dt><dd>Still in your strategies, unchanged. <CopyState strategyId={stopped.strategy_id} /></dd>
      </dl>
      {half && (
        <p className="notice error" role="alert" style={{ marginTop: 12 }}>
          The new follow was not made, so you follow nothing here now. {refusal(half.why, 'Your earlier follow stays stopped.')}
        </p>
      )}
      <div className="actions" style={{ marginTop: 14 }}>
        <Link className="btn line" to={`/strategy/${stopped.strategy_id}`}>Open your copy</Link>
      </div>
    </section>
  )
}

function Unpublish({ post, onDone, onCancel }: { post: Post; onDone: (gone: Post) => void; onCancel: () => void }) {
  const unpublish = useUnpublish(post.id)
  const attempt = useAttempt()
  const followers = post.follower_count ?? 0

  const submit = () => {
    if (unpublish.isPending) return
    unpublish.mutateAsync({ request_id: attempt.idFor({ unpublish: post.id }) }).then((gone) => { attempt.done(); onDone(gone) }, () => undefined)
  }

  return (
    <div className="com-confirm" role="group" aria-label="Unpublish">
      <p className="com-confirm-ask">Unpublish {'\u201C'}{post.title}{'\u201D'}?</p>
      <dl className="sheet com-sheet">
        <dt>What it does</dt>
        <dd>Takes the post off Discover and closes its link for everyone, including you. Nobody new can follow or remix it.</dd>
        <dt>Followers</dt>
        <dd className="num">
          {followers > 0
            ? `It does not end their follows. ${followersText(post)}: the simulated fee keeps counting until each of them stops following.`
            : 'Nobody follows it now, so no simulated fee is counting.'}
        </dd>
        <dt>Copies and remixes</dt>
        <dd>Untouched. The private copies and remixes people made are theirs and stay with them. Your own strategy is not changed either.</dd>
        <dt>Fees counted so far</dt>
        <dd>Kept. Your simulated fees page still lists every follow of this post and what it counted.</dd>
        <dt>Undo</dt>
        <dd>There is none. Publishing the strategy again makes a new post that starts with no followers.</dd>
      </dl>
      {unpublish.isError && (
        <p className="notice error" role="alert">
          {isMissing(unpublish.error) ? 'The server no longer finds this post under your name. Reload the page to see where it stands.' : `The post is still published. ${reason(unpublish.error)}`}
        </p>
      )}
      <div className="actions">
        <button className="btn danger" onClick={submit} disabled={unpublish.isPending}>Unpublish</button>
        <button className="btn plain" onClick={onCancel} disabled={unpublish.isPending}>Keep it published</button>
        {unpublish.isPending && <span className="busy" role="status">Taking it off Discover</span>}
      </div>
    </div>
  )
}

/** The page its owner sees right after unpublishing: the server's last word on the post. */
function Unpublished({ post }: { post: Post }) {
  const followers = post.follower_count ?? 0
  const remixes = remixesText(post)
  return (
    <main className="page com-page">
      <header className="com-top">
        <Link className="com-link" to="/discover">Back to Discover</Link>
        <h1>{post.title}</h1>
      </header>
      <section className="receipt com-receipt" aria-labelledby="gone-heading" aria-live="polite">
        <h2 id="gone-heading"><span className="com-stamp"><Glyph kind="stopped" size={20} /></span>Unpublished</h2>
        <dl className="num">
          <dt>Discover</dt><dd>No longer listed. Its link no longer opens for anyone, including you.</dd>
          <dt>Followers</dt>
          <dd>
            {followers > 0
              ? `${followersText(post)}. Their simulated fee keeps counting until each of them stops following.`
              : 'None, so no simulated fee is counting.'}
          </dd>
          <dt>Copies and remixes</dt><dd>{remixes ? `${remixes} made before now. ` : ''}Every copy people made stays theirs.</dd>
          <dt>Fees counted so far</dt><dd>Kept on your simulated fees page. Illustrative: nothing was charged.</dd>
          <dt>Your strategy</dt><dd>Unchanged. Publishing it again makes a new post that starts with no followers.</dd>
        </dl>
        <div className="actions" style={{ marginTop: 14 }}>
          <Link className="btn ink" to="/earnings">See your simulated fees</Link>
          {post.strategy_id && <Link className="btn line" to={`/strategy/${post.strategy_id}`}>Open the strategy</Link>}
        </div>
      </section>
      <p className="plan">{ruleText(post.plan)}</p>
    </main>
  )
}

function ResultLine({ post, replay }: { post: Post; replay: Figures & Pick<PostReplay, 'interval'> }) {
  const words = resultWords(replay, post.plan)
  const traded = outcomeOf(replay) !== 'idle'
  const symbol = post.plan.symbol
  return (
    <p className="result num m-rise" style={{ animationDelay: '340ms' }} aria-live="polite">
      Replayed for this visit, it{' '}
      {traded
        ? <><b className={words.negative ? 'neg' : undefined}>{words.lead.toLowerCase()}</b>{words.rest}, in {tradesText(replay)}.</>
        : <><b>never traded</b> in these days.</>}
      {stillOpen(replay) && ' It was still holding at the end, so the result uses the last price, not a sale.'}
      {replay.benchmark_price_return_pct != null && (
        <> {symbol} itself moved <span className={replay.benchmark_price_return_pct < 0 ? 'neg' : undefined}>{finePct(replay.benchmark_price_return_pct)}</span> over the same days.</>
      )}
      <small>
        <Mark kind="replay">Replay, not a trade.</Mark>{' '}
        Real {symbol} prices from {replay.source}{replay.interval ? `, ${replay.interval} bars` : ''}, {windowText(replay)}.
        {traded && replay.fees != null && replay.slippage != null
          ? ` Fees of ${fineUsd(replay.fees)} and slippage of ${fineUsd(replay.slippage)} are already inside the result.`
          : ''} Test money only. It says nothing about what happens next.
      </small>
    </p>
  )
}

/** One replay, figure by figure, each percentage beside the thing it was measured on. */
function FigureRows({ post, f, drawdownTime }: { post: Post; f: Figures; drawdownTime?: number }) {
  const symbol = post.plan.symbol
  const traded = outcomeOf(f) !== 'idle'
  return (
    <>
      {f.allocation_return_pct != null && (
        <>
          <dt>On the money the rule uses</dt>
          <dd className="num">
            {finePct(f.allocation_return_pct)} of {budgetWords(post.plan)}.
            {f.benchmark_price_return_pct != null && ` ${symbol}\u2019s own price over the same days: ${finePct(f.benchmark_price_return_pct)}.`}
          </dd>
        </>
      )}
      <dt>On the whole test account</dt>
      <dd className="num">
        {finePct(f.total_return_pct)} of {accountWords(f)}.
        {f.benchmark_return_pct != null && ` Buying ${dollars(post.plan.amount)} of ${symbol} at the first open and holding it, before costs: ${finePct(f.benchmark_return_pct)} of the same account.`}
        {traded && f.max_drawdown_pct > 0 && ` Deepest dip: ${dipText(f)}${drawdownTime ? `, on ${utcStamp(drawdownTime)}` : ''}.`}
      </dd>
      {traded && f.fees != null && f.slippage != null && (
        <>
          <dt>Costs</dt>
          <dd className="num">
            Fees {fineUsd(f.fees)} and slippage {fineUsd(f.slippage)}
            {f.trading_costs !== undefined && `, ${usd(f.trading_costs)} together`}. They are already inside the result, so nothing more comes off.
          </dd>
        </>
      )}
    </>
  )
}

function summaryLine(post: Post, f: Figures): string {
  const words = resultWords(f, post.plan)
  return `${words.lead}${words.rest}${outcomeOf(f) === 'idle' ? '' : `, in ${tradesText(f)}`}. ${f.source} prices, ${windowText(f)}.`
}

function NotHere({ id, sub, stopped, onStopped }: { id: string; sub: Subscription | null; stopped: Stopped | null; onStopped: (stopped: Stopped) => void }) {
  const [asking, setAsking] = useState(false)
  if (sub) {
    return (
      <main className="page com-page">
        <header className="com-top">
          <Link className="com-link" to="/discover">Back to Discover</Link>
          <h1>{sub.title ?? 'A post you follow'}</h1>
        </header>
        <p className="notice pencil" style={{ maxWidth: 760 }}>
          <b style={{ fontWeight: 600 }}>This post is no longer public.</b> Its creator unpublished it, so its rule and replay cannot be shown here and
          nobody new can follow it. Your follow was not ended by that: the simulated fee on your {usd(sub.amount)} of test money keeps counting
          until you stop following. Your private copy is yours and is not affected.
        </p>
        <section className="receipt sim com-receipt" aria-labelledby="following-heading">
          <h2 id="following-heading"><span className="com-stamp"><Glyph kind="simulated" size={20} /></span>You still follow this with test money</h2>
          <dl className="num">
            <dt>Your amount</dt><dd>{usd(sub.amount)} of test money</dd>
            <dt>Since</dt><dd>{utcStamp(sub.started_at)}</dd>
            <dt>Simulated fee</dt><dd>{feeText(sub.fee_pct)} a year, still counting. Illustrative: nothing is charged.</dd>
            <dt>Your copy</dt><dd><CopyState strategyId={sub.strategy_id} /></dd>
          </dl>
          {asking
            ? <StopFollowing sub={sub} onDone={onStopped} onCancel={() => setAsking(false)} />
            : (
              <div className="actions" style={{ marginTop: 14 }}>
                <Link className="btn ink" to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
                <button className="btn line" onClick={() => setAsking(true)}>Stop following</button>
              </div>
            )}
        </section>
      </main>
    )
  }
  return (
    <main className="page narrow com-page">
      <h1 className="serif" style={{ fontSize: 'var(--t-46)', lineHeight: 1.05 }}>This post is not here.</h1>
      <p className="quiet">
        Its creator may have unpublished it, or the link is incomplete. If it was your own post, the follows it had are still on your simulated fees page.
      </p>
      {stopped && stopped.post_id === id && <StoppedReceipt stopped={stopped} half={null} />}
      <div className="actions">
        <Link className="btn" to="/discover">Back to Discover</Link>
        <Link className="btn plain" to="/earnings">Your posts and simulated fees</Link>
      </div>
    </main>
  )
}

function PostView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams()
  // The post as the server returned it when its owner unpublished it during this visit. Its address no longer answers after that.
  const [gone, setGone] = useState<Post | null>(null)
  const client = useQueryClient()
  // Once the page has stopped asking for it, the remembered copy goes too, so a later visit asks the server.
  useEffect(() => { if (gone) client.removeQueries({ queryKey: communityKeys.post(id) }) }, [gone, client, id])
  const detail = usePost(id, !gone)
  const discover = useDiscover()
  const home = useHome()
  const { mine } = useMine()
  // A link from the wall can ask for the follow or remix terms to be open on arrival. The request is
  // used once and then leaves the address, so a reload or a later change never reopens them.
  const asked = params.get('do')
  const [open, setOpen] = useState<'follow' | 'remix' | 'unpublish' | null>(asked === 'follow' || asked === 'remix' ? asked : null)
  useEffect(() => { if (asked !== null) setParams({}, { replace: true }) }, [asked, setParams])
  const [stamped, setStamped] = useState(false)
  const [stopped, setStopped] = useState<Stopped | null>(null)
  const [half, setHalf] = useState<HalfChanged | null>(null)
  // A link opens this page at its top. Going back is left to the browser, which remembers the place.
  const arrivedBy = useNavigationType()
  useEffect(() => { if (arrivedBy !== 'POP') window.scrollTo(0, 0) }, [arrivedBy])

  // The wall already knows the post, so it can be shown even when its replay cannot be run.
  // Counts move when people follow or leave, and the wall is read again after each action: the fresher counts win.
  const wall = discover.data?.posts.find((p) => p.id === id)
  const base = detail.data?.post ?? wall
  const post = useMemo(() => (
    base && wall && discover.dataUpdatedAt >= detail.dataUpdatedAt
      ? { ...base, follower_count: wall.follower_count, following_amount: wall.following_amount, remix_count: wall.remix_count, registered_activity: wall.registered_activity }
      : base
  ), [base, wall, discover.dataUpdatedAt, detail.dataUpdatedAt])
  const replay = detail.data?.backtest ?? null
  const current = useMemo(() => (replay ? { ...replay, trade_count: replay.trade_count ?? replay.trades.length } : null), [replay])
  const sub = discover.data?.following.find((f) => f.post_id === id) ?? null

  const points = useMemo(() => (replay?.curve ?? []).map((c) => ({ time: c.time, price: c.price })), [replay])
  const dots = useMemo<CurveDot[]>(() => (replay?.trades ?? []).map((t) => ({
    time: t.time, price: Number(t.price), kind: 'replay',
    title: `Would have ${t.side === 'buy' ? 'bought' : 'sold'} at ${usd(t.price)}, ${utcStamp(t.time)}`,
  })), [replay])

  // The post's signature. Once the replay for this visit is here it is made from the observed prices and
  // from where the rule acted, and it is written once, from the first stroke.
  const seen = useMemo(() => (replay ? seenIn(replay) : null), [replay])
  const spec = useMemo(() => (post ? signatureSpec(post, seen) : {}), [post, seen])

  const onStopped = (record: Stopped) => { setStopped(record); setHalf(null); setStamped(false); setOpen(null) }

  if (gone) return <Unpublished post={gone} />

  if (!post) {
    if (detail.isError && isMissing(detail.error)) {
      if (discover.isPending) return <main className="page"><p className="busy" role="status">Looking for this post</p></main>
      return <NotHere id={id} sub={sub} stopped={stopped} onStopped={onStopped} />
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

  const own = post.is_owner === true
  const persona = own && typeof home.data?.profile.investor === 'string' ? home.data.profile.investor : null
  const last = points[points.length - 1]
  const followers = followersText(post)
  const remixes = remixesText(post)
  const posted = post.replay ?? null
  const profile = post.creator_profile
  const example = exampleAudience(post)
  // A demo is followed and remixed like any other post. Nobody can follow or remix their own.
  const canAct = !own

  return (
    <main className="page com-page com-opened">
      <Link className="com-link" to="/discover">Back to Discover</Link>

      {/* The card, opened: its signature, then the sentence, who made it, how the replay ended, and what the reader can do. */}
      <section className="com-hero" aria-labelledby="post-title">
        <div className="com-hero-text">
          <h1 id="post-title">
            {post.title}
            {post.demo && <span className="com-demo">Demo</span>}
          </h1>
          <p className="plan m-rise" style={{ animationDelay: '120ms' }}>{ruleText(post.plan)}</p>
          <div className="com-maker m-rise" style={{ animationDelay: '230ms' }}>
            <Face profile={profile} name={post.creator} size={44} />
            <p className="num">
              <span>
                by <b>{post.creator}</b>
                {own && ' (you)'}
                {profile && <>{' \u00b7 '}{profile.personality}</>}
                {persona && <>, who invests like {persona}</>}
              </span>
              {profile?.bio && <span className="com-bio">{'\u201C'}{profile.bio}{'\u201D'}</span>}
              <span className="com-byline">
                posted {utcStamp(post.created_at)}
                {' \u00b7 '}version {post.version}
                {post.theme && <>{' \u00b7 '}{post.theme}</>}
              </span>
            </p>
          </div>
          {current && <ResultLine post={post} replay={current} />}
          {!replay && detail.isPending && <p className="busy" role="status">Replaying this rule on the last 30 days</p>}
          {canAct && (open === null || open === 'unpublish' || (open === 'follow' && sub)) && (
            <div className="actions m-rise" style={{ animationDelay: '450ms' }}>
              {!sub && <button className="btn ink" onClick={() => setOpen('follow')}>{stopped ? 'Follow again with test money' : 'Follow with test money'}</button>}
              <button className={sub ? 'btn' : 'btn line'} onClick={() => setOpen('remix')}>Remix</button>
            </div>
          )}
        </div>
        <div className="com-hero-side">
          <div className="com-hero-sign">
            <Signature
              spec={spec} matter="ink" write={seen !== null || detail.isError ? 1 : undefined} ms={1500}
              label={`Signature of ${post.title}: a drawing made from the rule and its replay, not a chart`}
            />
            <p className="tiny quiet">The signature of this strategy: one stroke made from its rule and its replay. A drawing, not a chart.</p>
          </div>
          {post.thesis && (
            <figure>
              <blockquote className="com-view" style={{ margin: 0 }}>{post.thesis}</blockquote>
              <figcaption className="tiny quiet" style={{ marginTop: 6 }}>The view behind it, in {own ? 'your' : `${post.creator}\u2019s`} words.</figcaption>
            </figure>
          )}
          {talksAbout(post.id).map((talk) => (
            <p key={talk.id} className="sq-said">
              <span className="sq-label">{DEMO_LABEL}</span>
              <Link to={`/discover?talk=${talk.id}`}>{'\u201C'}{talk.title}{'\u201D'}</Link>
              <span className="tiny quiet num">
                {talk.author} said this in the square {ago(talk.minutesAgo)} {'\u00b7'} {plural(replyCount(talk.id, mine), 'reply', 'replies')}. Read them, or add one.
              </span>
            </p>
          ))}
          {post.demo && (
            <p className="notice pencil com-demo-note">
              <b style={{ fontWeight: 600 }}>Demo.</b> {post.creator} is a fictional creator, not a person. You can follow or remix this post with test money
              like any other; a follow of a demo credits no registered person. Its replay uses real past prices.
            </p>
          )}
        </div>
      </section>

      {own && (
        <section className="receipt com-receipt com-own" aria-labelledby="own-heading">
          <h2 id="own-heading">This is your post</h2>
          <p className="num">
            {followers ?? 'Its follower count is not available'}{remixes ? ` \u00b7 ${remixes}` : ''}.
            {' '}Other people can follow or remix it with test money. You cannot follow or remix your own post.
          </p>
          <ShareLink path={`/post/${post.id}`} open={false} />
          {open === 'unpublish'
            ? <Unpublish post={post} onDone={setGone} onCancel={() => setOpen(null)} />
            : (
              <div className="actions">
                <Link className="btn line" to="/earnings">See your simulated fees</Link>
                {post.strategy_id && <Link className="btn line" to={`/strategy/${post.strategy_id}`}>Open the strategy</Link>}
                <button className="btn plain" onClick={() => setOpen('unpublish')}>Unpublish</button>
              </div>
            )}
        </section>
      )}

      {canAct && (
        <>
          {sub && (
            <FollowingReceipt
              sub={sub} post={post} stamped={stamped}
              onChanged={() => { setStamped(true); setStopped(null); setHalf(null) }}
              onHalf={(error) => { setStopped(error.stopped); setHalf(error); setStamped(false); setOpen(null) }}
              onStopped={onStopped}
            />
          )}
          {!sub && stopped && <StoppedReceipt stopped={stopped} half={half} />}
          {open === 'follow' && !sub && (
            <FollowPanel
              post={post}
              onDone={() => { setStamped(true); setStopped(null); setHalf(null); setOpen(null) }} onCancel={() => setOpen(null)}
            />
          )}
          {open === 'remix' && <RemixPanel post={post} onCancel={() => setOpen(null)} />}
        </>
      )}

      {replay && points.length > 1 && (
        <figure className="com-chart">
          <figcaption className="small quiet">
            <Mark kind="replay">What the signature was drawn from</Mark>{' '}
            {post.plan.symbol}{'\u2019'}s real price over the replayed days, with each replayed trade marked. This is the chart to read values from.
          </figcaption>
          <Curve
            points={points} dots={dots} axis="day" bleed inset={8} drawIn
            endLabel={last ? `${usd(last.price)} at the end` : undefined}
            label={`${post.plan.symbol} price, ${windowText(replay)}, with ${plural(dots.length, 'replayed trade')}`}
          />
        </figure>
      )}
      {!replay && detail.isError && (
        <div>
          <p className="notice error" role="alert" style={{ maxWidth: 640 }}>The replay could not be run, so there is no curve to show. {reason(detail.error)}</p>
          <button className="btn line" style={{ marginTop: 12 }} onClick={() => detail.refetch()}>Try again</button>
        </div>
      )}

      <section className="panel" aria-labelledby="sources-heading">
        <h2 id="sources-heading">Where the numbers come from</h2>
        <dl className="sheet com-sheet" style={{ maxWidth: 820 }}>
          <dt><Mark kind="replay">Replay for this visit</Mark></dt>
          <dd className="num">{current ? summaryLine(post, current) : post.replay_error ?? 'Not available right now.'}</dd>
          {current && <FigureRows post={post} f={current} drawdownTime={replay?.drawdown_time} />}
          {posted && !post.demo && (
            <>
              <dt><Mark kind="replay">Replay when it was posted</Mark></dt>
              <dd className="num">
                {summaryLine(post, posted)}
                {posted.allocation_return_pct != null && ` On the whole test account: ${finePct(posted.total_return_pct)} of ${accountWords(posted)}.`}
                {posted.profit_loss == null && ' This post was made before the server recorded dollar figures.'}
              </dd>
            </>
          )}
          <dt><Mark kind="simulated">Simulated since posting</Mark></dt>
          <dd>Not recorded. The server keeps no results for a post after it is posted.</dd>
          <dt><Mark kind="testnet">Testnet records</Mark></dt>
          <dd>None. A post places no orders. Followers run their own private copies.</dd>
        </dl>
        <p className="small quiet" style={{ marginTop: 12, maxWidth: 820 }}>
          Two kinds of percentage appear here and they are never compared with each other: one is measured on the money the rule uses,
          the other on the whole test account the replay runs in. A trade is one buy or one sell.
        </p>
        {replay && replay.assumptions.length > 0 && (
          <details className="small" style={{ marginTop: 6, maxWidth: 820 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600, minHeight: 44, display: 'flex', alignItems: 'center' }}>How the replay was run</summary>
            <ul className="com-list" style={{ maxWidth: 820, marginTop: 4 }}>
              {replay.assumptions.map((a) => <li key={a}>{a}</li>)}
            </ul>
          </details>
        )}
      </section>

      {replay && (
        <section className="panel" aria-labelledby="trades-heading">
          <h2 id="trades-heading">Trades in the replay</h2>
          {replay.trades.length === 0
            ? <p className="empty">No trades. Nothing would have been bought or sold in these days.</p>
            : (
              <ol className="com-trades" style={{ maxWidth: 820 }}>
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

      <section className="panel" aria-labelledby="fee-heading">
        <h2 id="fee-heading">Fee and followers</h2>
        <dl className="sheet com-sheet" style={{ maxWidth: 820 }}>
          <dt>Simulated management fee</dt>
          <dd className="num">
            {feeText(post.fee_pct)} a year of the test money following, counted by the second for {own ? 'you' : post.creator}
            {post.demo ? ', a fictional creator: a follow of a demo credits no registered person' : ''}.
            Illustrative: nothing is charged and no wallet is touched.
          </dd>
          <dt>Profit share</dt>
          <dd>None. No profit sharing is collected.</dd>
          {example && (
            <>
              <dt>Audience example</dt>
              <dd className="num">
                <b style={{ fontWeight: 600 }}>{example.label}</b> {example.text}{example.asOf ? `, as of ${utcStamp(example.asOf)}` : ''}.
                {' '}None of this is a registered user, a replay result or a trade, and it is never added to the counts below.
              </dd>
            </>
          )}
          {followers && (
            <>
              <dt>{post.demo ? 'Registered followers' : 'Followers'}</dt>
              <dd className="num">{followers}{post.demo && followers !== 'No followers yet' ? '. Registered users, each with simulated capital' : ''}</dd>
            </>
          )}
          {(post.demo ? post.registered_activity : post.remix_count !== undefined) && (
            <>
              <dt>{post.demo ? 'Registered remixes' : 'Remixes'}</dt>
              <dd className="num">{remixes ?? 'None yet'}</dd>
            </>
          )}
          {sub && !own && (
            <>
              <dt>Your follow</dt>
              <dd className="num">{usd(sub.amount)} of test money since {utcStamp(sub.started_at)}</dd>
            </>
          )}
        </dl>
      </section>
    </main>
  )
}

/** Each post gets a fresh page, so nothing a reader did on one post lingers on the next. */
export function PostPage() {
  const { id = '' } = useParams()
  return <PostView key={id} id={id} />
}
