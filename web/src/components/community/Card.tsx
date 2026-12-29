import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import {
  exampleAudience, followersText, outcomeOf, remixesText, resultWords, seenIn, signatureSpec, tradesText, useCardReplay, windowText,
  type Post, type Seen, type Subscription,
} from '@/api/community'
import { Face } from '@/components/community/Face'
import { LinePath, useFrame, useLine } from '@/components/Line'
import { Mark } from '@/components/Mark'
import { Signature } from '@/components/Signature'
import { plural, usd, utcDay } from '@/lib/format'
import { Spring, segment, withLoops, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'
import { exitText, planText } from '@/lib/plan'

export const ruleOf = (post: Pick<Post, 'plan'>) => `${planText(post.plan)} ${exitText(post.plan)}.`

// The signature is drawn in a box of 300 by 100, and what comes up behind it shares that box.
const W = 300
const H = 100

/**
 * A card under the pointer lifts and leans a little toward it, on springs, and settles back
 * when the pointer leaves. The transform is written straight to the element once a frame;
 * nothing is measured while it moves.
 */
function useTilt(card: RefObject<HTMLElement | null>, lifted: boolean) {
  const still = useReducedMotion()
  const springs = useRef({ rx: new Spring(0, { stiffness: 190, damping: 15 }), ry: new Spring(0, { stiffness: 190, damping: 15 }), lift: new Spring(0, { stiffness: 230, damping: 17 }) })
  const box = useRef<DOMRect | null>(null)
  const [moving, setMoving] = useState(false)

  useEffect(() => {
    const s = springs.current
    s.lift.target = lifted ? 1 : 0
    if (!lifted) { s.rx.target = 0; s.ry.target = 0; box.current = null }
    setMoving(true)
  }, [lifted])

  useFrame((dt) => {
    const el = card.current
    if (!el) return
    const s = springs.current
    const rx = s.rx.step(dt)
    const ry = s.ry.step(dt)
    const lift = s.lift.step(dt)
    if (s.rx.resting && s.ry.resting && s.lift.resting) {
      setMoving(false)
      if (s.lift.target === 0) { el.style.transform = ''; el.style.removeProperty('--lift'); return }
    }
    el.style.transform = `perspective(900px) translate3d(${(ry * -0.5).toFixed(2)}px, ${(-8 * lift + rx * 0.5).toFixed(2)}px, 0) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale(${(1 + 0.022 * lift).toFixed(4)})`
    el.style.setProperty('--lift', lift.toFixed(3))
  }, moving && !still)

  /** Where the pointer is over the card decides which way it leans. The card is measured once, as the pointer arrives. */
  const lean = (event: PointerEvent<HTMLElement>) => {
    if (still || event.pointerType === 'touch') return
    const el = card.current
    if (!el) return
    box.current ??= el.getBoundingClientRect()
    const r = box.current
    const px = Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)) - 0.5
    const py = Math.min(1, Math.max(0, (event.clientY - r.top) / r.height)) - 0.5
    // The edge nearest the pointer rises toward it.
    springs.current.ry.target = px * -9
    springs.current.rx.target = py * 7
    setMoving(true)
  }
  return lean
}

/** The observed prices as exact points in the signature's box, oldest on the left. */
function pricePoints(prices: readonly number[]): Pt[] {
  let lo = Infinity
  let hi = -Infinity
  for (const p of prices) { lo = Math.min(lo, p); hi = Math.max(hi, p) }
  const span = hi - lo || 1
  return prices.map((p, i) => [6 + (i / Math.max(1, prices.length - 1)) * (W - 12), H - 8 - ((p - lo) / span) * (H - 16)] as Pt)
}

const REST: Pt[] = segment([6, H * 0.62], [W - 6, H * 0.62], 48)

/**
 * What a signature was made from: the asset's real price over the replayed days, behind the
 * stroke. While the replay is being fetched a pencil line ties loops, for as long as the request
 * takes. When the prices arrive the pencil travels onto them, front first, and turns to thin
 * cobalt ink on the exact observed points; only then do the dates appear. It never moves again.
 */
export function PriceBehind({ seen, waiting, onInk }: { seen: Seen | null; waiting: boolean; onInk: () => void }) {
  const line = useLine({ n: 64, stiffness: 170, damping: 15, tension: 260, viscosity: 9, breath: 1.3, seed: 7 })
  const exact = useMemo(() => (seen && seen.prices.length > 1 ? pricePoints(seen.prices) : null), [seen])
  const landed = useRef(false)
  const told = useRef(onInk)
  told.current = onInk

  useEffect(() => { line.setTarget(REST, { immediate: true }) }, [line])
  useEffect(() => {
    line.gesture = waiting && !exact ? (points, time) => withLoops(points, { at: 0.12 + ((time * 0.3) % 0.76), count: 3, radius: 7, spread: 0.2, density: 3 }) : null
  }, [line, waiting, exact])
  useEffect(() => {
    if (!exact) return
    landed.current = false
    line.setTarget(exact, { byX: true, over: 0.42 })
  }, [line, exact])

  // Pencil becomes a record once it has reached the observed points.
  useFrame(() => {
    if (!exact || landed.current || line.changing || line.distance() > 0.9) return
    landed.current = true
    line.toInk(exact)
    told.current()
  }, exact !== null)

  return (
    <svg className="com-behind" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
      <LinePath line={line} ink="market" />
    </svg>
  )
}

/** The moment a card comes under the pointer or takes the keyboard's focus, and when it lets go. */
function useReach(dwell = 140) {
  const [reached, setReached] = useState(false)
  const [wanted, setWanted] = useState(false)
  // Counts the times the card was reached for, so each one can be told from the last.
  const [visit, setVisit] = useState(0)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const reach = () => {
    if (!reached) setVisit((n) => n + 1)
    setReached(true)
    // A pointer that only passes over asks the server for nothing.
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setWanted(true), dwell)
  }
  const release = () => {
    setReached(false)
    window.clearTimeout(timer.current)
  }
  return { reached, wanted, visit, reach, release }
}

/** Who made a post: their face, their name, and under it what kind of investor they are and the post's theme. */
export function Maker({ post }: { post: Post }) {
  const profile = post.creator_profile
  const more = [profile?.personality, post.theme].filter(Boolean).join(' \u00b7 ')
  return (
    <p className="com-who">
      <Face profile={profile} name={post.creator} size={32} />
      <span>
        <b>{post.creator}</b>
        {more && <span>{more}</span>}
      </span>
    </p>
  )
}

export interface CardProps {
  post: Post
  sub?: Subscription
  /** Whether the reader is holding this card to compare it. */
  held: boolean
  /** Whether another card can still be picked up. */
  canHold: boolean
  onHold: (post: Post, stage: HTMLElement | null) => void
  onOpen?: (post: Post, stage: HTMLElement | null) => void
  /** What the maker said about this rule in the Community Square, when they said something. */
  said?: { title: string; replies: number; onOpen: () => void }
}

/**
 * One strategy on the wall, as a card. Its face is the strategy's signature; under it the rule
 * in one sentence, who made it, and how the replay ended, money first. Reaching for the card
 * lifts it, writes the signature again and brings up the real prices it was drawn from.
 */
export function StrategyCard({ post, sub, held, canHold, onHold, onOpen, said }: CardProps) {
  const card = useRef<HTMLElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const { reached, wanted, visit, reach, release } = useReach()
  const lean = useTilt(card, reached)
  const detail = useCardReplay(post.id, wanted)
  const seen = useMemo(() => (detail.data ? seenIn(detail.data.backtest) : null), [detail.data])
  const spec = useMemo(() => signatureSpec(post, seen), [post, seen])
  const [inked, setInked] = useState(false)
  // The line behind stays for a moment after the pointer has left, then the card is at rest again.
  const [behind, setBehind] = useState(false)
  useEffect(() => {
    if (reached) { setBehind(true); return }
    setInked(false)
    const gone = window.setTimeout(() => setBehind(false), 260)
    return () => window.clearTimeout(gone)
  }, [reached])
  // With the full replay already known the stroke is written again as the card is reached.
  // Otherwise it waits for the prices and is written over them as they land.
  const write = reached && (seen !== null || detail.isError) ? visit : undefined

  const f = post.replay ?? null
  const words = f ? resultWords(f, post.plan) : null
  const traded = f ? outcomeOf(f) !== 'idle' : false
  const example = exampleAudience(post)
  const followers = followersText(post)
  const remixes = remixesText(post)
  const to = `/post/${post.id}`
  const back = detail.data?.backtest

  let doing: ReactNode
  if (post.is_owner) {
    doing = <><b>Yours.</b> <Link to="/earnings">See your simulated fees</Link></>
  } else if (sub) {
    doing = <><Link to={`/strategy/${sub.strategy_id}`}>Open your copy</Link> <Link to={`${to}?do=remix`}>Remix</Link></>
  } else {
    doing = <><Link to={`${to}?do=follow`}>Follow with test money</Link> <Link to={`${to}?do=remix`}>Remix</Link></>
  }

  return (
    <article
      ref={card} className="com-card" data-lifted={reached || undefined} data-held={held || undefined}
      onPointerEnter={reach} onPointerMove={lean} onPointerLeave={release} onFocus={reach}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) release() }}
    >
      <p className="com-card-name">
        <b>{post.title}</b>
        {post.demo && <span className="com-demo">Demo</span>}
      </p>
      <div ref={stage} className="com-stage" data-inked={inked || undefined}>
        {behind && <PriceBehind seen={seen} waiting={reached && detail.isFetching} onInk={() => setInked(true)} />}
        <Signature spec={spec} matter="ink" write={write} label={`Signature of ${post.title}: a drawing made from the rule and its replay, not a chart`} />
        <p className="com-dates num" aria-hidden={!inked}>
          {inked && back ? (
            <>
              <span>{utcDay(back.start)}</span>
              <span>{utcDay(back.end - 1)}</span>
              <span className="com-source">{post.plan.symbol} price, {back.source}{back.interval ? `, ${back.interval} bars` : ''}</span>
            </>
          ) : reached && detail.isError ? <span className="com-source">The replay could not be run just now.</span> : null}
        </p>
      </div>
      <Link
        className="com-card-open" to={to}
        onClick={(e) => { if (onOpen && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); onOpen(post, stage.current) } }}
      >
        <span className="com-card-rule">{ruleOf(post)}</span>
        <span className="sr"> {post.title}</span>
      </Link>
      <Maker post={post} />
      {said && (
        <button type="button" className="com-card-said" onClick={said.onOpen}>
          <span>{'\u201C'}{said.title}{'\u201D'}</span>
          <span className="num">{plural(said.replies, 'reply', 'replies')} in the square</span>
        </button>
      )}
      {f && words ? (
        <p className="com-card-result num">
          <Mark kind="replay">Replay, {windowText(f)}</Mark>
          <span><b className={words.negative ? 'neg' : undefined}>{words.lead}</b>{words.rest}{traded ? `, in ${tradesText(f)}` : ''}.</span>
          <span className="tiny quiet">{f.source} prices. Not a trade.</span>
        </p>
      ) : (
        <p className="com-card-result">
          <Mark kind="replay">No replay to show yet</Mark>
          <span className="tiny quiet">{post.replay_error ? `The server says: \u201C${post.replay_error}\u201D` : 'The server sent no replay with this post.'} Nothing is known about how this rule did.</span>
        </p>
      )}
      <p className="com-card-aud tiny num">
        {example && <span><i>{example.label}</i> {example.text}.</span>}
        {post.demo
          ? (followers && followers !== 'No followers yet' || remixes) && <span>Registered users: {[followers !== 'No followers yet' ? followers : null, remixes].filter(Boolean).join(' \u00b7 ')}</span>
          : <span>{[followers, remixes].filter(Boolean).join(' \u00b7 ')}</span>}
        {sub && <Mark kind="simulated">You follow this with {usd(sub.amount)} of test money</Mark>}
      </p>
      <p className="com-card-do">
        {doing}
        <button
          type="button" className="com-pick" aria-pressed={held} disabled={!held && !canHold}
          title={!held && !canHold ? 'You are holding two cards. Put one down first.' : undefined}
          onClick={() => onHold(post, stage.current)}
        >
          {held ? 'Put down' : 'Pick up'}
        </button>
      </p>
    </article>
  )
}
