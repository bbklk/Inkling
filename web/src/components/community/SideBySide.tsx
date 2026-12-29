import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  accountWords, dipText, exampleAudience, feeText, finePct, fineUsd, followersText, outcomeOf, remixesText, resultWords, seenIn, signatureSpec,
  stillOpen, tradesText, useCardReplay, windowText, type Post,
} from '@/api/community'
import { Maker, ruleOf } from '@/components/community/Card'
import { travelName } from '@/components/community/travel'
import { Mark } from '@/components/Mark'
import { Signature } from '@/components/Signature'

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A held card's signature, with its full body when the replay behind it has already been read. */
function HeldSignature({ post }: { post: Post }) {
  const detail = useCardReplay(post.id, false)
  const spec = useMemo(() => signatureSpec(post, detail.data ? seenIn(detail.data.backtest) : null), [post, detail.data])
  return <Signature spec={spec} matter="ink" label={`Signature of ${post.title}`} />
}

/** One card in the hand while the reader looks for a second one to set beside it. */
export function HoldingOne({ post, onPutDown }: { post: Post; onPutDown: () => void }) {
  return (
    <aside className="com-holding" aria-label="In your hand">
      <div className="com-holding-card" style={{ viewTransitionName: travelName(post.id) }}><HeldSignature post={post} /></div>
      <p>
        <b>You picked up {'\u201C'}{post.title}{'\u201D'}.</b>
        <span className="quiet"> Pick up one more card to set the two side by side.</span>
      </p>
      <button type="button" className="btn plain" onClick={onPutDown}>Put it down</button>
    </aside>
  )
}

interface Row { label: string; cell: (post: Post) => ReactNode }

/** The server's figures for a post, one row per figure. Every percentage is written with what it is a percentage of. */
const ROWS: readonly Row[] = [
  {
    label: 'Result, on the money the rule uses',
    cell: (p) => {
      if (!p.replay) return p.replay_error ? `No replay yet. The server says: \u201C${p.replay_error}\u201D` : 'No replay yet.'
      const words = resultWords(p.replay, p.plan)
      return <><b className={words.negative ? 'neg' : undefined}>{words.lead}</b>{words.rest}.</>
    },
  },
  { label: 'On the whole test account', cell: (p) => (p.replay ? `${finePct(p.replay.total_return_pct)} of ${accountWords(p.replay)}.` : 'Not known.') },
  {
    label: 'Deepest dip',
    cell: (p) => (p.replay && outcomeOf(p.replay) !== 'idle' && p.replay.max_drawdown_pct > 0 ? `${capital(dipText(p.replay))}.` : 'None.'),
  },
  {
    label: 'Trades',
    cell: (p) => {
      if (!p.replay) return 'Not known.'
      return `${capital(tradesText(p.replay))}. ${stillOpen(p.replay) ? 'Still holding at the end, so the last price sets the result.' : ''}`
    },
  },
  {
    label: 'Costs',
    cell: (p) => (p.replay?.fees != null && p.replay.slippage != null && outcomeOf(p.replay) !== 'idle'
      ? `Fees ${fineUsd(p.replay.fees)} and slippage ${fineUsd(p.replay.slippage)}, already inside the result.`
      : 'None recorded.'),
  },
  { label: 'Replayed over', cell: (p) => (p.replay ? `${windowText(p.replay)}, ${p.replay.source} prices.` : 'Not known.') },
  { label: 'Simulated fee', cell: (p) => `${feeText(p.fee_pct)} a year on test money that follows. Never charged.` },
  {
    label: 'Audience',
    cell: (p) => {
      const example = exampleAudience(p)
      const real = [followersText(p), remixesText(p)].filter(Boolean).join(' \u00b7 ')
      if (!example) return real ? `${real}.` : 'Not known.'
      return <><i>{example.label}</i> {example.text}.{real && <><br />Registered users: {real}.</>}</>
    },
  },
]

/**
 * Two cards held side by side: both signatures, both sentences and both sets of the server's
 * figures, row against row. It opens over the wall as a sheet and closes with Escape.
 */
export function SideBySide({ posts, onPutDown, onClose }: { posts: readonly [Post, Post]; onPutDown: (id: string) => void; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    heading.current?.focus()
    return () => before?.focus()
  }, [])

  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); return }
    if (event.key !== 'Tab' || !sheet.current) return
    // Focus stays on the sheet while it covers the wall.
    const stops = [...sheet.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)')]
    const first = stops[0]
    const last = stops[stops.length - 1]
    if (!first || !last) return
    if (event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  return (
    <div className="com-table-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={sheet} className="com-table" role="dialog" aria-modal="true" aria-labelledby="side-heading" onKeyDown={keys}>
        <header>
          <div>
            <h2 id="side-heading" ref={heading} tabIndex={-1}>Side by side</h2>
            <p className="small quiet">
              <Mark kind="replay">Two 30-day replays on real past prices.</Mark>{' '}
              Neither is a trade and neither says what happens next. A percentage is only set beside another that is measured on the same thing.
            </p>
          </div>
          <button type="button" className="btn line" onClick={onClose}>Put both down</button>
        </header>
        <table>
          <thead>
            <tr>
              <td />
              {posts.map((p) => (
                <th key={p.id} scope="col">
                  <div className="com-table-sign" style={{ viewTransitionName: travelName(p.id) }}><HeldSignature post={p} /></div>
                  <span className="com-card-name"><b>{p.title}</b>{p.demo && <span className="com-demo">Demo</span>}</span>
                  <span className="com-card-rule">{ruleOf(p)}</span>
                  <Maker post={p} />
                  <span className="com-table-do">
                    <Link to={`/post/${p.id}`}>Open the post</Link>
                    <button type="button" className="com-pick" onClick={() => onPutDown(p.id)}>Put down</button>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="num">
            {ROWS.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {posts.map((p) => <td key={p.id}>{row.cell(p)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
