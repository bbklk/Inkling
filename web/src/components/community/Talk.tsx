import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { exampleAudience, feeText, outcomeOf, resultWords, signatureSpec, tradesText, windowText, type Post, type Subscription } from '@/api/community'
import { ruleOf } from '@/components/community/Card'
import { Face } from '@/components/community/Face'
import { FigureMark } from '@/components/Figure'
import { DEMO_LABEL, likeCount, replyCount } from '@/components/community/Square'
import { Mark } from '@/components/Mark'
import { Signature } from '@/components/Signature'
import { ago, authorOf, profileOf, repliesTo, talkOf } from '@/demo/community'
import { EXAMPLE_CAPITAL, REPLY_MAX, exampleFee, plain, useMine, type MyTalk } from '@/demo/mine'
import { plural, usd } from '@/lib/format'

/** A like is the reader's own mark on a sample post. It lives in this browser only. */
function Like({ id, base, onLiked }: { id: string; base: number; onLiked?: () => void }) {
  const { mine, like } = useMine()
  const liked = mine.likes.includes(id)
  return (
    <button type="button" className="sq-like num" aria-pressed={liked} onClick={() => { like(id); if (!liked) onLiked?.() }}>
      {liked ? 'Liked' : 'Like'} {'\u00b7'} {likeCount(id, base, mine)}
    </button>
  )
}

/** The seeded strategy a view is about, as the server has it: its signature, its rule, its replay, and the two real actions. */
function AboutStrategy({ post, sub }: { post: Post; sub?: Subscription }) {
  const spec = useMemo(() => signatureSpec(post), [post])
  const f = post.replay ?? null
  const words = f ? resultWords(f, post.plan) : null
  const example = exampleAudience(post)
  return (
    <section className="sq-about" aria-label="The rule behind it">
      <div className="sq-about-sign"><Signature spec={spec} matter="ink" label={`Signature of ${post.title}`} /></div>
      <div>
        <p className="com-card-name"><b>{post.title}</b>{post.demo && <span className="com-demo">Demo</span>}</p>
        <p className="com-card-rule">{ruleOf(post)}</p>
        {f && words && (
          <p className="sq-about-result num">
            <Mark kind="replay">Replay, {windowText(f)}</Mark>
            <span><b className={words.negative ? 'neg' : undefined}>{words.lead}</b>{words.rest}{outcomeOf(f) !== 'idle' ? `, in ${tradesText(f)}` : ''}. {f.source} prices. Not a trade.</span>
          </p>
        )}
        {example && (
          <p className="tiny quiet num">
            {example.text}, at {feeText(post.fee_pct)} a year. <i className="sq-illus">Illustrative data</i>
          </p>
        )}
        {sub && <p className="small num"><Mark kind="simulated">You follow this with {usd(sub.amount)} of test money</Mark></p>}
        <p className="sq-about-do">
          {sub
            ? <Link className="btn ink" to={`/strategy/${sub.strategy_id}`}>Open your copy</Link>
            : <Link className="btn ink" to={`/post/${post.id}?do=follow`}>Follow with test money</Link>}
          <Link className="btn line" to={`/post/${post.id}?do=remix`}>Remix</Link>
          <Link className="sq-link" to={`/post/${post.id}`}>Open the post</Link>
        </p>
        <p className="tiny quiet">
          Follow and Remix go to the server and make a private draft of your own with test money. Likes and replies stay in this browser.
        </p>
      </div>
    </section>
  )
}

/**
 * The reader's own sample post: who follows it and what its fee would come to, as an example.
 * One example follower can be put on it. Everything here is worked in the browser from example
 * numbers and changes only what this page shows.
 */
function OwnFee({ talk }: { talk: MyTalk }) {
  const { mine, simulate } = useMine()
  const has = mine.followed.includes(talk.id)
  // The button that was pressed gives way to its opposite, and focus goes with it.
  const action = useRef<HTMLButtonElement>(null)
  const pressed = useRef(false)
  useEffect(() => { if (pressed.current) { pressed.current = false; action.current?.focus() } }, [has])
  const set = (on: boolean) => { pressed.current = true; simulate(talk.id, on) }
  const fee = exampleFee(talk.feePct, 1)
  const round = (n: number) => usd(n, Number.isInteger(n) ? 0 : 2)
  return (
    <section className="sq-fee" aria-labelledby="fee-heading">
      <h3 id="fee-heading">Followers and fee, as an example</h3>
      {has ? (
        <>
          <p className="sq-follower">
            <Face name="Example follower" size={28} />
            <span className="num"><b>Example follower</b> {'\u00b7'} joined with {usd(EXAMPLE_CAPITAL, 0)} of example capital {'\u00b7'} <i className="sq-illus">Illustrative data</i></span>
          </p>
          <dl className="sq-fee-sum num">
            <div><dt>Followers</dt><dd>1 example follower</dd></div>
            <div><dt>Example capital</dt><dd>{usd(fee.capital, 0)}</dd></div>
            <div><dt>Example fee a year, at {talk.feePct}%</dt><dd>{usd(fee.perYear)}</dd></div>
            <div><dt>Example fee a day</dt><dd>about {usd(fee.perDay, 4)}</dd></div>
          </dl>
          <p className="tiny quiet num">
            {usd(fee.capital, 0)} at {talk.feePct}% is {round(fee.perYear)} a year, about {usd(fee.perDay, 4)} a day. An example worked in this browser: nobody is charged and nobody is paid.
          </p>
          <p><button ref={action} type="button" className="sq-like" onClick={() => set(false)}>Remove the example follower</button></p>
        </>
      ) : (
        <>
          <p className="small">
            Nobody follows this sample post: it is visible only to you. An example follower shows how a fee of {talk.feePct}% a year would be counted.
          </p>
          <p><button ref={action} type="button" className="btn line" onClick={() => set(true)}>Simulate a follower</button></p>
        </>
      )}
      <p className="sr" role="status">{has ? 'One example follower was added. Illustrative data.' : ''}</p>
    </section>
  )
}

/**
 * One view from the square, opened over it: what was said, the rule behind it when there is
 * one, the replies in order, and a box to add one. A reply the reader adds appears at once
 * and stays in this browser, under their account.
 */
export function TalkPanel({ id, posts, following, nod, onAgree, onClose }: {
  id: string; posts: readonly Post[]; following: readonly Subscription[]
  /** How often the reader has agreed with this view during this visit. */
  nod: number
  /** The reader liked the view or answered it: its author raises a hand once. */
  onAgree: (talk: string) => void
  onClose: () => void
}) {
  const { user, mine, reply, unreply, unpublish } = useMine()
  const scripted = talkOf(id)
  const own = mine.talks.find((t) => t.id === id)
  const sheet = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const last = useRef<HTMLLIElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState('')
  const [said, setSaid] = useState(0)

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    heading.current?.focus()
    return () => before?.focus()
  }, [id])
  // A new reply is brought into view where it lands, at the end of the thread.
  useEffect(() => { if (said > 0) last.current?.scrollIntoView({ block: 'nearest' }) }, [said])

  // While the panel covers the square, Escape closes it and Tab stays inside it, wherever focus happens to be.
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      const panel = sheet.current
      if (!panel) return
      if (event.key === 'Escape') { event.stopPropagation(); close.current(); return }
      if (event.key !== 'Tab') return
      const stops = [...panel.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), textarea')]
      const first = stops[0]
      const end = stops[stops.length - 1]
      if (!first || !end) return
      const at = document.activeElement
      if (!panel.contains(at)) { event.preventDefault(); (event.shiftKey ? end : first).focus() }
      else if (event.shiftKey && (at === first || at === heading.current)) { event.preventDefault(); end.focus() }
      else if (!event.shiftKey && at === end) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', keys)
    return () => document.removeEventListener('keydown', keys)
  }, [])

  if (!scripted && !own) return null
  const author = scripted ? authorOf(scripted.author) : undefined
  const title = scripted?.title ?? own!.title
  const body = scripted?.body ?? own!.body
  const post = scripted?.strategy ? posts.find((p) => p.id === scripted.strategy) : undefined
  const sub = post ? following.find((f) => f.post_id === post.id) : undefined
  const theirs = scripted ? repliesTo(scripted.id) : []
  const yours = mine.replies.filter((r) => r.talk === id)
  const count = scripted ? replyCount(scripted.id, mine) : yours.length
  const ready = plain(draft, REPLY_MAX) !== ''

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return
    reply(id, draft)
    setDraft('')
    setSaid((n) => n + 1)
    onAgree(id)
  }


  return (
    <div className="sq-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <aside ref={sheet} className="sq-panel" role="dialog" aria-modal="true" aria-labelledby="talk-title">
        <header>
          <p className="sq-label">{DEMO_LABEL}</p>
          <button type="button" className="btn plain" onClick={onClose}>Back to the square</button>
        </header>

        <p className="sq-who">
          <Face profile={author ? profileOf(author) : undefined} name={author?.id ?? user} size={44} />
          <span>
            <b>{author?.id ?? `You (${user})`}</b>
            <span className="num">
              {author ? `${author.personality} \u00b7 ${ago(scripted!.minutesAgo)}` : `${ago((Date.now() - own!.at) / 60_000)}`}
              {own && <> {'\u00b7'} <i className="sq-illus">Visible in this demo</i></>}
            </span>
          </span>
          {/* The author, facing the reader. They raise a hand once when the reader likes or answers. */}
          {author && <FigureMark className="sq-who-figure" look={author.figure} height={46} facing={-1} stance="look" gaze={0} agreed={nod} />}
        </p>
        <h2 id="talk-title" ref={heading} tabIndex={-1}>{title}</h2>
        <p className="sq-body">{body}</p>
        {scripted && (
          <p className="sq-under">
            <Like id={scripted.id} base={scripted.likes} onLiked={() => onAgree(scripted.id)} />
            <Link className="sq-like" to={`/home?idea=${encodeURIComponent(scripted.title)}`}>Explore this idea</Link>
            <span className="tiny quiet">Explore takes only these words to Create, where a draft of your own is checked and replayed on real prices.</span>
          </p>
        )}
        {own && (
          <>
            <OwnFee talk={own} />
            <p><button type="button" className="sq-like" onClick={() => { unpublish(own.id); onClose() }}>Remove this post</button></p>
          </>
        )}

        {post && <AboutStrategy post={post} sub={sub} />}

        <section aria-labelledby="replies-heading">
          <h3 id="replies-heading" className="num">{count === 0 ? 'No replies yet' : plural(count, 'reply', 'replies')}</h3>
          <ol className="sq-replies">
            {theirs.map((r) => {
              const who = authorOf(r.author)
              return (
                <li key={r.id}>
                  <Face profile={who ? profileOf(who) : undefined} name={r.author} size={28} />
                  <div>
                    <p className="sq-reply-by num"><b>{r.author}</b> {'\u00b7'} {ago(r.minutesAgo)}</p>
                    <p>{r.text}</p>
                    <Like id={r.id} base={r.likes} />
                  </div>
                </li>
              )
            })}
            {yours.map((r, i) => (
              <li key={r.id} ref={i === yours.length - 1 ? last : undefined} className="sq-mine">
                <Face name={user} size={28} />
                <div>
                  <p className="sq-reply-by num"><b>You</b> {'\u00b7'} {ago((Date.now() - r.at) / 60_000)} {'\u00b7'} <i className="sq-illus">Visible in this demo</i></p>
                  <p>{r.text}</p>
                  <button type="button" className="sq-like" onClick={() => { unreply(r.id); box.current?.focus() }}>Remove</button>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <form className="sq-say" onSubmit={submit}>
          <label htmlFor="talk-reply">Add a reply</label>
          <textarea
            id="talk-reply" ref={box} rows={2} maxLength={REPLY_MAX} placeholder="Ask the question a careful investor would ask"
            value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e) }}
          />
          <div className="actions">
            <button type="submit" className="btn ink" disabled={!ready}>Reply</button>
            <span className="tiny quiet">Plain text. It stays in this browser, under your account: visible in this demo, to you.</span>
          </div>
          <p className="sr" role="status">{said > 0 ? 'Your reply was added. Visible in this demo.' : ''}</p>
        </form>
      </aside>
    </div>
  )
}
