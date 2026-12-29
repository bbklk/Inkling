import { useEffect, useMemo } from 'react'
import { Link, useNavigationType } from 'react-router-dom'
import { activeFor, feeText, fineUsd, followersText, reason, remixesText, useDiscover, useEarnings, useStillPublic, type EarningsEntry, type EarningsView } from '@/api/community'
import { Mark } from '@/components/Mark'
import { exampleFee, useMine } from '@/demo/mine'
import { plural, usd, utcClockSeconds, utcDay, utcStamp } from '@/lib/format'
import '@/styles/community.css'

/** What the server says about profit sharing: a preview with its rate when it has one, otherwise its reason for having none. */
function ProfitShare({ data }: { data: Pick<EarningsView, 'profit_share_preview' | 'profit_share_rate_pct' | 'unavailable_reason'> }) {
  if (data.profit_share_preview != null) {
    return (
      <p className="small num com-share-line">
        <b>Profit share preview: {fineUsd(data.profit_share_preview)}</b>
        {data.profit_share_rate_pct != null && ` at ${feeText(data.profit_share_rate_pct)}`}. A preview only. No profit sharing is collected.
      </p>
    )
  }
  return (
    <p className="small com-share-line">
      <b>Profit share: none.</b> No profit sharing is collected.
      {data.unavailable_reason && <> The server gives no preview either: {'\u201C'}{data.unavailable_reason}{'\u201D'}</>}
    </p>
  )
}

function FollowRow({ entry, link }: { entry: EarningsEntry; link: 'open' | 'gone' | 'unknown' }) {
  const following = entry.status === 'FOLLOWING'
  const title = `\u201C${entry.title}\u201D`
  return (
    <li>
      <div className="com-earn num">
        <span className="com-title">{entry.follower}</span>
        <span className="com-by">
          {following ? 'follows' : 'followed'}{' '}
          {link === 'open' ? <Link to={`/post/${entry.post_id}`}>{title}</Link> : title}
          {link === 'gone' && ', which you unpublished,'}
          {' '}with {usd(entry.amount)} of test money, at {feeText(entry.rate_pct)} a year
        </span>
        <span className="com-by">
          {following
            ? <><Mark kind="simulated">Following</Mark> since {utcStamp(entry.started_at)}, active for {activeFor(entry.active_seconds)}</>
            : (
              <>
                <Mark kind="stopped">Stopped</Mark>
                {entry.stopped_at != null && ` ${utcStamp(entry.stopped_at)}`}, after {activeFor(entry.active_seconds)}. Started {utcStamp(entry.started_at)}
              </>
            )}
        </span>
        <span className="com-sum">
          <b>{fineUsd(entry.accrued)}</b>
          counted {following ? 'so far' : 'in all'}, simulated
          <br />{following ? `${fineUsd(entry.daily_fee)} a day while it lasts` : 'no longer counting'}
        </span>
      </div>
    </li>
  )
}

export function Earnings() {
  const earnings = useEarnings()
  const discover = useDiscover()
  // The reader's sample posts from the Community Square. They are kept in this browser and listed apart from the server's figures.
  const { mine } = useMine()
  // A link opens this page at its top. Going back is left to the browser, which remembers the place.
  const arrivedBy = useNavigationType()
  useEffect(() => { if (arrivedBy !== 'POP') window.scrollTo(0, 0) }, [arrivedBy])

  const data = earnings.data
  const entries = useMemo(() => data?.entries ?? [], [data])
  const posts = useMemo(() => (discover.data?.posts ?? []).filter((p) => p.is_owner), [discover.data])
  // The wall lists only public posts, and only the newest. A follow of a post that is missing from it is checked at the post's own address.
  const listed = useMemo(() => new Set(posts.map((p) => p.id)), [posts])
  const missing = useMemo(() => (discover.data ? [...new Set(entries.map((e) => e.post_id).filter((id) => !listed.has(id)))] : []), [discover.data, entries, listed])
  const elsewhere = useStillPublic(missing)
  const linkOf = (id: string) => (listed.has(id) || elsewhere.get(id) === 'public' ? 'open' : elsewhere.get(id) === 'gone' ? 'gone' : 'unknown')
  const unpublished = missing.some((id) => elsewhere.get(id) === 'gone')

  return (
    <main className="page">
      <header className="com-head">
        <div>
          <h1>Simulated fees</h1>
          <p className="com-lead">
            What your posts would earn from followers. All of it is simulated: followers use test money and nothing is ever paid out.
          </p>
        </div>
        <Link className="com-link" to="/discover">Back to Discover</Link>
      </header>

      {earnings.isPending && <p className="busy" role="status" style={{ marginTop: 32 }}>Reading your simulated fees</p>}
      {earnings.isError && (
        <div style={{ marginTop: 32 }}>
          <p className="notice error" role="alert" style={{ maxWidth: 640 }}>Your simulated fees could not be loaded. {reason(earnings.error)}</p>
          <button className="btn line" style={{ marginTop: 12 }} onClick={() => earnings.refetch()}>Try again</button>
        </div>
      )}

      {data && (
        <>
          <section className="section" aria-labelledby="sum-heading">
            <h2 id="sum-heading">So far</h2>
            {entries.length > 0 ? (
              <p className="result num" aria-live="polite">
                {data.followers > 0
                  ? (
                    <>
                      <b>{usd(data.aum)}</b> of test money follows your posts, from {plural(data.followers, 'follower')}.
                      At the rates you set, that counts <b>{fineUsd(data.daily_fee)}</b> a day for you.
                    </>
                  )
                  : <>Nobody follows your posts right now, so nothing more is being counted.</>}
                {' '}Since 00:00 UTC today the count is {fineUsd(data.today)}, and <b>{fineUsd(data.accrued)}</b> in total.
                <small>
                  Simulated, not income. The fee is a yearly rate counted by the second on test money. No wallet is touched.
                  The server{'\u2019'}s figures as of {utcClockSeconds(data.as_of)} on {utcDay(data.as_of)}.
                </small>
              </p>
            ) : (
              <p className="empty">
                Nobody has followed your posts yet, so nothing has been counted. When someone follows with test money, a simulated fee
                at the yearly rate you set on the post starts counting by the second. It is never paid out.
              </p>
            )}
            <ProfitShare data={data} />
            <div className="actions" style={{ marginTop: 14 }}>
              <button className="btn line" onClick={() => earnings.refetch()} disabled={earnings.isFetching}>Update now</button>
              {earnings.isFetching && <span className="busy" role="status">Updating</span>}
            </div>
          </section>

          {entries.length > 0 && (
            <section className="section" aria-labelledby="follows-heading">
              <h2 id="follows-heading">Each follow</h2>
              <ul className="rows">
                {entries.map((e) => <FollowRow key={`${e.post_id}-${e.follower}-${e.started_at}`} entry={e} link={linkOf(e.post_id)} />)}
              </ul>
            </section>
          )}
        </>
      )}

      <section className="section" aria-labelledby="posts-heading">
        <h2 id="posts-heading">Your posts on Discover</h2>
        {discover.isPending && <p className="busy" role="status">Loading your posts</p>}
        {discover.isError && <p className="notice error" role="alert" style={{ maxWidth: 640 }}>Your posts could not be loaded. {reason(discover.error)}</p>}
        {discover.data && posts.length === 0 && (
          <p className="empty">
            {unpublished ? 'None of your posts is on Discover now. ' : 'You have no post on Discover. '}
            Open one of your strategies, replay its last 30 days, then publish it from its page.{' '}
            <Link className="com-link" to="/home">Go to your strategies</Link>
          </p>
        )}
        {posts.length > 0 && (
          <ul className="rows">
            {posts.map((p) => {
              const remixes = remixesText(p)
              return (
                <li key={p.id}>
                  <Link className="row com-mine" to={`/post/${p.id}`}>
                    <span className="title">{p.title}</span>
                    <span className="meta num">
                      Posted {utcStamp(p.created_at)} {'\u00b7'} version {p.version} {'\u00b7'} simulated fee {feeText(p.fee_pct)} a year
                    </span>
                    <span className="side small num">
                      {followersText(p)}{remixes && <><br />{remixes}</>}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
        {unpublished && (
          <p className="small quiet" style={{ marginTop: 12, maxWidth: 640 }}>
            A post you unpublished is no longer listed here, because the server lists only public posts. Any follows it still has are above, and they keep counting until each follower stops.
          </p>
        )}
      </section>

      {mine.talks.length > 0 && (
        <section className="section" aria-labelledby="samples-heading">
          <h2 id="samples-heading">Your sample posts in the Community Square</h2>
          <p className="sq-label">Demo community {'\u00b7'} Visible in this demo, to you</p>
          <ul className="rows">
            {mine.talks.map((talk) => {
              const followed = mine.followed.includes(talk.id)
              const fee = exampleFee(talk.feePct, 1)
              return (
                <li key={talk.id}>
                  <Link className="row com-mine" to={`/discover?talk=${talk.id}`}>
                    <span className="title">{talk.title}</span>
                    <span className="meta num">Example fee {talk.feePct}% a year {'\u00b7'} kept in this browser</span>
                    <span className="side small num">
                      {followed
                        ? <>1 example follower with {usd(fee.capital, 0)} of example capital<br />{usd(fee.perYear)} a year, about {usd(fee.perDay, 4)} a day <i className="sq-illus">Illustrative data</i></>
                        : 'No example follower'}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
          <p className="small quiet" style={{ marginTop: 12, maxWidth: 640 }}>
            These are examples worked in this browser. They are never added to the simulated fees above, which the server counts from real follows with test money.
          </p>
        </section>
      )}
    </main>
  )
}
