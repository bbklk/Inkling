import { useEffect } from 'react'
import { Link, useNavigationType } from 'react-router-dom'
import { activeFor, centsOrLess, feePerDay, feeText, fineUsd, reason, useDiscover, useEarnings } from '@/api/community'
import { plural, usd, utcClockSeconds, utcDay, utcStamp } from '@/lib/format'
import { useSession } from '@/state/session'
import '@/styles/community.css'

export function Earnings() {
  const earnings = useEarnings()
  const discover = useDiscover()
  const me = useSession((s) => s.user)
  // A link opens this page at its top. Going back is left to the browser, which remembers the place.
  const arrivedBy = useNavigationType()
  useEffect(() => { if (arrivedBy !== 'POP') window.scrollTo(0, 0) }, [arrivedBy])

  const data = earnings.data
  const entries = data?.entries ?? []
  const posts = (discover.data?.posts ?? []).filter((p) => !p.demo && p.creator === me?.username)
  const titleOf = (id: string) => discover.data?.posts.find((p) => p.id === id)?.title
  const perDay = entries.reduce((sum, e) => sum + feePerDay(e.amount, e.rate_pct), 0)
  const counted = entries.some((e) => Number(e.accrued) > 0)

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

      {earnings.isPending && <p className="busy" role="status" style={{ marginTop: 32 }}>Adding up your simulated fees</p>}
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
              <p className="result num">
                <b>{usd(data.aum)}</b> of test money follows your posts, from {plural(data.followers, 'follower')}.
                At the rates you set, that counts about <b>{fineUsd(perDay)}</b> a day for you.
                Since 00:00 UTC today it has counted {centsOrLess(data.today, counted)}, and <b>{centsOrLess(data.accrued, counted)}</b> in total.
                <small>
                  Simulated, not income. The fee is a yearly rate counted by the second on test money, 1% a year unless you set another.
                  As of {utcClockSeconds(data.as_of)} on {utcDay(data.as_of)}. No wallet is touched.
                </small>
              </p>
            ) : (
              <p className="empty">
                Nobody follows your posts yet, so nothing has been counted. When someone follows with test money, a simulated fee
                of 1% a year (or the rate you set) starts counting by the second. It is never paid out.
              </p>
            )}
            <div className="actions" style={{ marginTop: 14 }}>
              <button className="btn line" onClick={() => earnings.refetch()} disabled={earnings.isFetching}>Update now</button>
              {earnings.isFetching && <span className="busy" role="status">Updating</span>}
            </div>
          </section>

          {entries.length > 0 && (
            <section className="section" aria-labelledby="follows-heading">
              <h2 id="follows-heading">Each follow</h2>
              <ul className="rows">
                {entries.map((e) => {
                  const title = titleOf(e.post_id)
                  return (
                    <li key={`${e.post_id}-${e.follower}`}>
                      <div className="com-earn num">
                        <span className="com-title">{e.follower}</span>
                        <span className="com-by">
                          follows{' '}
                          <Link to={`/post/${e.post_id}`}>{title ? `\u201C${title}\u201D` : 'one of your posts'}</Link>
                          {' '}with {usd(e.amount)} of test money, at {feeText(e.rate_pct)} a year
                        </span>
                        <span className="com-by">
                          Active for {activeFor(e.active_seconds)}, since {utcStamp(data.as_of - e.active_seconds)}
                        </span>
                        <span className="com-sum">
                          <b>{fineUsd(e.accrued)}</b>
                          counted so far, simulated
                          <br />about {fineUsd(feePerDay(e.amount, e.rate_pct))} a day
                        </span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
        </>
      )}

      <section className="section" aria-labelledby="posts-heading">
        <h2 id="posts-heading">Your posts</h2>
        {discover.isPending && <p className="busy" role="status">Loading your posts</p>}
        {discover.isError && <p className="notice error" role="alert" style={{ maxWidth: 640 }}>Your posts could not be loaded. {reason(discover.error)}</p>}
        {discover.data && posts.length === 0 && (
          <p className="empty">
            You have not published anything yet. Open one of your strategies, replay its last 30 days, then publish it from its page.{' '}
            <Link className="com-link" to="/home">Go to your strategies</Link>
          </p>
        )}
        {posts.length > 0 && (
          <ul className="rows">
            {posts.map((p) => {
              const follows = entries.filter((e) => e.post_id === p.id)
              const money = follows.reduce((sum, e) => sum + Number(e.amount), 0)
              return (
                <li key={p.id}>
                  <Link className="row com-mine" to={`/post/${p.id}`}>
                    <span className="title">{p.title}</span>
                    <span className="meta num">
                      Posted {utcStamp(p.created_at)} {'\u00b7'} version {p.version} {'\u00b7'} simulated fee {feeText(p.fee_pct)} a year
                    </span>
                    <span className="side small num">
                      {data
                        ? follows.length > 0 ? `${plural(follows.length, 'follower')}, ${usd(money)} of test money` : 'No followers yet'
                        : ''}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </main>
  )
}
