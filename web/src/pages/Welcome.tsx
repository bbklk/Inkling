import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useWelcomeReplay, type WelcomeReplay } from '@/api/welcome'
import { Curve, type CurveDot } from '@/components/Curve'
import { Glyph, Mark } from '@/components/Mark'
import { ChoiceToken, NumberToken } from '@/components/Token'
import { nowSeconds, plural, usd, utcDay, utcStamp } from '@/lib/format'
import { useReducedMotion } from '@/lib/motion'
import type { Point } from '@/lib/rule'
import {
  ASSETS, DROP, HOLDS, SPANS, chartFloor, countDays, estimatedRings, happened, holdMinutes, isDated, penEase, pricePoints,
  readRule, readRun, resultWords, ruleSearch, ruleSegments, runDetail, settledRings, spanDays, spanWords, splitDays,
  type Asset, type Hold, type Ring, type Rule, type Segment, type Span,
} from '@/lib/welcome'
import { useSession } from '@/state/session'
import '@/styles/welcome.css'

/** How long the pen takes to follow the whole window. */
const PEN_MS = 2600
/** The pause between the answer landing and the hint that the number can be dragged. */
const NUDGE_AFTER_MS = 640
/** How long a ring that just appeared under a drag keeps its stamp. */
const STAMP_MS = 300

/** The arrival plays once per load of the app. Coming back to the page shows the finished picture. */
let arrived = false

type Outcome = 'pending' | 'played' | 'skipped'

/**
 * The one sequence of the page: the pen follows the price line once, then the drop number
 * nudges to say it can be dragged. Any press, key, scroll or touch ends it at its end state,
 * and with reduced motion it never starts. The pen itself is moved by the stage, which calls
 * `arrive` when it reaches the end of the line.
 */
function useArrival(ready: boolean) {
  const still = useReducedMotion()
  const [outcome, setOutcome] = useState<Outcome>(() => (arrived || still ? 'skipped' : 'pending'))
  const [hint, setHint] = useState<'none' | 'due' | 'on' | 'over'>(() => (arrived || still ? 'over' : 'none'))
  const interruptible = outcome === 'pending' || hint === 'due' || hint === 'on'

  useEffect(() => {
    if (still && outcome === 'pending') { arrived = true; setOutcome('skipped'); setHint('over') }
  }, [still, outcome])

  useEffect(() => {
    if (!interruptible) return
    const stop = (e: Event) => {
      if (e.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta'].includes((e as KeyboardEvent).key)) return
      // A new page is scrolled to its top by the app itself; that is not the reader.
      if (e.type === 'scroll' && window.scrollY === 0) return
      arrived = true
      setOutcome((o) => (o === 'pending' ? 'skipped' : o))
      setHint('over')
    }
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const
    for (const name of events) window.addEventListener(name, stop, { capture: true, passive: true })
    return () => { for (const name of events) window.removeEventListener(name, stop, { capture: true }) }
  }, [interruptible])

  useEffect(() => {
    if (hint !== 'due') return
    const timer = setTimeout(() => setHint('on'), NUDGE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [hint])

  const arrive = useCallback(() => {
    arrived = true
    setOutcome((o) => (o === 'pending' ? 'played' : o))
    setHint((h) => (h === 'none' ? 'due' : h))
  }, [])
  const endNudge = useCallback(() => setHint('over'), [])

  return { outcome, drawing: outcome === 'pending' && ready, nudging: hint === 'on', arrive, endNudge }
}

/**
 * A settled figure runs to its new value. A figure under the reader's hand (`instant`), or the
 * first one of a picture that did not play its arrival (`epoch` changed), is simply shown.
 */
function useRun(target: number, epoch: string, instant: boolean, ms = 420): number {
  const still = useReducedMotion()
  const [shown, setShown] = useState(target)
  const from = useRef(target)
  const seen = useRef(epoch)
  const jump = instant || still || seen.current !== epoch || !Number.isFinite(target)
  useEffect(() => {
    seen.current = epoch
    if (jump || from.current === target) { from.current = target; setShown(target); return }
    const started = performance.now()
    const a = from.current
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, Math.max(0, (now - started) / ms))
      from.current = t === 1 ? target : a + (target - a) * (1 - Math.pow(1 - t, 3))
      setShown(from.current)
      if (t < 1) frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [target, epoch, jump, ms])
  return jump ? target : shown
}

/**
 * Rings as marks on the curve. During the arrival each one is stamped as the pen passes it.
 * Under a drag only a ring for a day that just started to count is stamped; the rest re-place at once.
 */
function useRingDots(rings: readonly Ring[], titles: readonly string[] | null, drawing: boolean, underHand: boolean): CurveDot[] {
  const births = useRef(new Map<string, number>())
  const now = performance.now()
  const next = new Map<string, number>()
  const dots = rings.map((ring, i): CurveDot => {
    const born = births.current.get(ring.date) ?? (underHand ? now : -Infinity)
    next.set(ring.date, born)
    return { time: ring.time, price: ring.price, kind: 'replay', title: titles?.[i], stamp: drawing || now - born < STAMP_MS }
  })
  useEffect(() => { births.current = next })
  return dots
}

interface StageProps {
  points: readonly Point[]
  segments: readonly Segment[]
  rings: readonly Ring[]
  /** One per ring once the server has placed them. A ring under a drag has none: nobody can hover it. */
  titles: readonly string[] | null
  t0: number
  t1: number
  drawing: boolean
  underHand: boolean
  axis: 'clock' | 'day'
  endLabel?: string
  label: string
  /** How many rings the pen has passed, reported only when that number changes. */
  onPass: (count: number) => void
  onArrive: () => void
}

/**
 * The curve and its pen. The pen's position changes every frame, so it is kept here and the
 * rest of the page hears from it only when a ring is passed and when the pen arrives.
 */
const Stage = memo(function Stage({ points, segments, rings, titles, t0, t1, drawing, underHand, axis, endLabel, label, onPass, onArrive }: StageProps) {
  const [progress, setProgress] = useState(0)
  useEffect(() => {
    if (!drawing) return
    const started = performance.now()
    let frame = requestAnimationFrame(function step(now) {
      const k = Math.min(1, Math.max(0, (now - started) / PEN_MS))
      if (k < 1) { setProgress(k); frame = requestAnimationFrame(step) }
      else onArrive()
    })
    return () => cancelAnimationFrame(frame)
  }, [drawing, onArrive])

  const head = drawing ? t0 + penEase(progress) * (t1 - t0) : null
  const passed = head === null ? rings.length : rings.reduce((n, ring) => n + (ring.time <= head ? 1 : 0), 0)
  useEffect(() => { if (drawing) onPass(passed) }, [drawing, passed, onPass])
  const dots = useRingDots(rings, titles, drawing, underHand)

  return <Curve points={points} segments={segments} dots={dots} playhead={head} head="pen" endLabel={endLabel} axis={axis} bleed label={label} />
})

/** Everything about a replay that is drawn, worked out once per response. */
function picture(replay: WelcomeReplay) {
  const points = pricePoints(replay.curve, replay.daily_ranges, replay.start)
  const last = points[points.length - 1]
  return {
    points,
    days: splitDays(replay.curve, replay.daily_ranges),
    floor: chartFloor(points),
    t0: points[0]?.time ?? replay.start,
    t1: last?.time ?? replay.end,
    endLabel: last ? `${usd(last.price)} at the end` : undefined,
  }
}

const percent = (v: number) => `${v.toFixed(1)}%`

const Topbar = memo(function Topbar({ member }: { member: boolean }) {
  return (
    <header className="topbar">
      <Link className="wordmark" to="/" aria-label="Inkling">inkling</Link>
      <nav aria-label="Account">
        <a href="#how">How it works</a>
        {member ? <Link className="btn small" to="/home">Open Inkling</Link> : (
          <>
            <Link to="/login">Log in</Link>
            <Link className="btn small" to="/signup">Sign up</Link>
          </>
        )}
      </nav>
    </header>
  )
})

interface SentenceProps {
  rule: Rule
  nudging: boolean
  onNudged: () => void
  onLiveDrop: (drop: number) => void
  onDrop: (drop: number) => void
  onSymbol: (symbol: Asset) => void
  onHold: (hold: Hold) => void
}

/** The rule as a sentence. Its lemon words are the controls. */
const RuleSentence = memo(function RuleSentence({ rule, nudging, onNudged, onLiveDrop, onDrop, onSymbol, onHold }: SentenceProps) {
  return (
    <div className="wel-copy">
      <h1>What if you were right?</h1>
      <p className="wel-say">
        Buy $100 of{' '}
        <ChoiceToken value={rule.symbol} options={ASSETS} label="Which asset" onChange={onSymbol} />{' '}
        when it falls{' '}
        <span className={nudging ? 'wel-nudge m-nudge' : 'wel-nudge'} onAnimationEnd={onNudged}>
          <NumberToken
            value={rule.drop} min={DROP.min} max={DROP.max} step={DROP.step} perPx={0.03}
            format={percent} label="How far it falls below where its day began, in percent"
            onLive={onLiveDrop} onCommit={onDrop}
          />
        </span>{' '}
        below where its day began,<br /> and sell it{' '}
        <ChoiceToken value={rule.hold} options={HOLDS} label="When to sell" onChange={onHold} />.
      </p>
      <p className="wel-hint">Drag the number sideways, or click it and type. Click a highlighted word to change it.</p>
    </div>
  )
})

const Source = memo(function Source({ replay, dated }: { replay: WelcomeReplay | null; dated: boolean }) {
  return (
    <p className="wel-source num">
      {replay && (
        <>
          <Mark kind="replay">Replay, not a trade.</Mark>{' '}
          {replay.symbol} prices from {replay.source}, {replay.interval === '15m' ? '15-minute' : replay.interval} bars,{' '}
          {replay.days <= 1
            ? <>one complete UTC day, {utcDay(replay.start)}</>
            : <>{replay.days} complete UTC days, {utcDay(replay.start)} to {utcDay(replay.end - 1)}</>}.
          {dated && <> These prices are not current, so this is a dated example.</>} Test money only.
        </>
      )}
    </p>
  )
})

const EXAMPLES = [
  'Biotech is going to be massive.',
  'I\u2019m nervous about the market this month.',
  'Buy ETH when it stops falling like a knife.',
]

/** Below the fold: the four marks on one line from pencil to ink, then the invitation. Nothing here moves. */
const Below = memo(function Below({ member }: { member: boolean }) {
  return (
    <>
      <section className="wel-how" id="how" aria-labelledby="wel-how-title">
        <h2 id="wel-how-title">Pencil is a maybe. Ink is real.</h2>
        <p className="wel-lead">
          Everything in Inkling carries one of four marks, so you can always tell an idea from a test, and a test from an order.
        </p>
        <div className="wel-path">
          <svg className="wel-path-line" aria-hidden="true" focusable="false">
            <line x1="0" x2="50%" y1="1" y2="1" stroke="#8a8f98" strokeWidth="1.6" strokeDasharray="2 5" strokeLinecap="round" />
            <line x1="50%" x2="100%" y1="1" y2="1" stroke="#3157f6" strokeWidth="2" />
          </svg>
          <p className="wel-confirm" aria-hidden="true">you confirm</p>
          <ol>
            <li>
              <span className="wel-stop"><Glyph kind="suggestion" size={22} /></span>
              <h3>Suggestion</h3>
              <p>You write what you think will happen. Inkling turns it into one rule, in pencil. Nothing is agreed, and every highlighted word is yours to change.</p>
            </li>
            <li>
              <span className="wel-stop"><Glyph kind="replay" size={22} /></span>
              <h3>Replay</h3>
              <p>The rule is run over the last 30 days of recorded prices, as it was above. A ring marks a moment it would have acted. A replay is not a trade.</p>
            </li>
            <li>
              <span className="wel-stop"><Glyph kind="simulated" size={22} /></span>
              <h3>Simulated fill</h3>
              <p>Once you confirm, the rule is in ink and Inkling keeps watch. In a simulation a fill moves test money on Inkling&rsquo;s own books. No exchange is involved.</p>
            </li>
            <li>
              <span className="wel-stop"><Glyph kind="testnet" size={22} /></span>
              <h3>Testnet fill</h3>
              <p>Or the order goes to the Hyperliquid testnet, an exchange&rsquo;s practice ground, and comes back with its order id. Still test money. Never real money.</p>
            </li>
          </ol>
        </div>
      </section>

      <section className="wel-yours" aria-labelledby="wel-yours-title">
        <h2 id="wel-yours-title">Now say what you think.</h2>
        <p className="wel-lead">
          It does not have to be a rule. A view or a worry will do, and Inkling asks about whatever it could not know.
        </p>
        <ul className="wel-examples" aria-label="Things people start with">
          {EXAMPLES.map((text) => <li key={text}>{text}</li>)}
        </ul>
        <div className="wel-next">
          {member ? <Link className="btn" to="/home">Open Inkling</Link> : (
            <>
              <Link className="btn" to="/signup">Sign up</Link>
              <Link className="btn plain" to="/login">Log in</Link>
            </>
          )}
          <p>You start with $10,000 of test money. Inkling never touches real money.</p>
        </div>
      </section>
    </>
  )
})

export function Welcome() {
  const member = useSession((s) => s.phase === 'member')
  const location = useLocation()
  const [rule, setRule] = useState(() => readRule(window.location.search))
  // The drop as it is under the reader's hand. It becomes part of the rule, and a request, when they let go.
  const [liveDrop, setLiveDrop] = useState(rule.drop)
  const days = spanDays(rule.span)
  const query = useWelcomeReplay({ symbol: rule.symbol, days, dropPct: rule.drop, exitMinutes: holdMinutes(rule.hold) })
  const { refetch } = query

  const onDrop = useCallback((drop: number) => { setLiveDrop(drop); setRule((r) => ({ ...r, drop })) }, [])
  const onSymbol = useCallback((symbol: Asset) => setRule((r) => ({ ...r, symbol })), [])
  const onHold = useCallback((hold: Hold) => setRule((r) => ({ ...r, hold })), [])
  const onSpan = useCallback((span: Span) => setRule((r) => ({ ...r, span })), [])
  const retry = useCallback(() => { void refetch() }, [refetch])

  useEffect(() => {
    const wanted = `?${ruleSearch(rule)}`
    if (window.location.pathname === '/' && window.location.search !== wanted) {
      history.replaceState(history.state, '', `${window.location.pathname}${wanted}${window.location.hash}`)
    }
  }, [rule, location.key])

  // The answer to the rule as it stands. While it loads or fails, the last good picture stays up.
  const fresh = query.isSuccess && !query.isPlaceholderData ? query.data : null
  const kept = useRef<WelcomeReplay | null>(null)
  useEffect(() => { if (fresh) kept.current = fresh }, [fresh])
  const shown = query.data ?? kept.current
  const view = useMemo(() => (shown && shown.curve.length > 1 ? picture(shown) : null), [shown])

  const arrival = useArrival(view !== null)
  const playing = arrival.drawing
  const [passed, setPassed] = useState(0)

  /** The picture matches the drop under the reader's hand, so its marks and count are the server's own. */
  const exact = shown !== null && shown.drop_pct === liveDrop
  const sameWindow = shown !== null && shown.symbol === rule.symbol && shown.days === days
  const dragging = liveDrop !== rule.drop
  const loading = !fresh && !query.isError
  const problem = query.isError ? (query.error instanceof Error ? query.error.message : 'Something went wrong.') : null
  const symbol = shown?.symbol ?? rule.symbol
  const shownDays = shown?.days ?? days

  const rings = useMemo(() => {
    if (!shown || !view) return []
    const all = exact
      ? settledRings(shown.daily_first_hits, shown.drop_pct)
      : estimatedRings(view.days, liveDrop, { drop: shown.drop_pct, hits: shown.daily_first_hits })
    return all.filter((ring) => ring.price >= view.floor)
  }, [shown, view, exact, liveDrop])
  const titles = useMemo(
    () => (exact && shown
      ? rings.map((ring) => `${shown.symbol} reached ${usd(ring.price)}, ${percent(shown.drop_pct)} below the day\u2019s start of ${usd(ring.open)}, by ${utcStamp(ring.time)}`)
      : null),
    [rings, exact, shown],
  )
  const segments = useMemo(
    () => (shown && view ? ruleSegments(shown.daily_ranges, liveDrop, view.t1, view.floor) : []),
    [shown, view, liveDrop],
  )
  const count = !shown ? 0 : exact ? shown.trigger_days : countDays(shown.daily_ranges, liveDrop)

  // Figures: the count follows the pen, then the hand; the money only ever comes from the server.
  const epoch = arrival.outcome === 'skipped' ? (view ? 'shown' : 'empty') : 'arrival'
  const countShown = Math.round(useRun(playing ? passed : count, epoch, playing || !exact))
  const run = useMemo(() => (shown ? readRun(shown) : null), [shown])
  const stake = shown?.allocation_usd ?? shown?.amount ?? '100'
  const profitTarget = shown && arrival.outcome !== 'pending' ? Number(shown.profit_loss) : 0
  const profit = useRun(profitTarget, epoch, false)
  const result = run ? resultWords(run, profit, stake, profitTarget) : null
  const losing = (Math.round(Math.abs(profit) * 100) === 0 ? profitTarget : profit) < 0
  const detail = useMemo(
    () => (run && shown ? runDetail({ run, amount: stake, costs: shown.trading_costs, allocationPct: shown.allocation_return_pct ?? null }) : ''),
    [run, shown, stake],
  )

  // While the pen is on its way the count is a tally of the rings behind it. A window with
  // nothing to count, or a single day, waits for the pen instead.
  const tally = playing && shown !== null && shown.trigger_days > 0 && shownDays > 1
  const counted = tally
    ? { before: 'that happened on ', figure: plural(countShown, 'day'), after: '' }
    : happened(countShown, shownDays)
  const answerReady = !playing && shown !== null
  const moneyStale = !fresh || !exact

  // A screen reader hears the answer once it is settled, never the frames on the way there.
  const settled = fresh !== null && exact && arrival.outcome !== 'pending'
  const sentence = useMemo(() => {
    if (!settled || !shown || !run) return null
    const final = resultWords(run, Number(shown.profit_loss), stake)
    return [
      `Over the last ${spanWords(shown.days)}, ${shown.symbol} fell ${percent(shown.drop_pct)} below where its day began ${
        shown.trigger_days <= 0 ? 'on no day' : shown.days <= 1 ? 'once' : `on ${plural(shown.trigger_days, 'day')}`
      }.`,
      final ? `${final.before}${final.figure}${final.after}` : '',
      detail,
    ].filter(Boolean).join(' ')
  }, [settled, shown, run, stake, detail])
  const [spoken, setSpoken] = useState('')
  useEffect(() => { if (sentence) setSpoken(sentence) }, [sentence])

  const dated = shown ? shown.stale === true || isDated(shown.end, nowSeconds()) : false
  const label = shown
    ? `${symbol} price over ${spanWords(shown.days)}, with a pencil line ${percent(liveDrop)} below where each day began and a ring on ${count === 1 ? 'the 1 day' : `each of the ${count} days`} the price reached it`
    : ''

  return (
    <div className="wel">
      <div className="wel-first">
        <Topbar member={member} />
        <main className="wel-main">
          <RuleSentence
            rule={rule} nudging={arrival.nudging} onNudged={arrival.endNudge}
            onLiveDrop={setLiveDrop} onDrop={onDrop} onSymbol={onSymbol} onHold={onHold}
          />

          <div className={`wel-plot${playing ? ' is-arriving' : ''}`}>
            {view && shown ? (
              <Stage
                points={view.points} segments={segments} rings={rings} titles={titles} t0={view.t0} t1={view.t1}
                drawing={playing} underHand={!exact} axis={shown.days <= 1 ? 'clock' : 'day'} endLabel={view.endLabel} label={label}
                onPass={setPassed} onArrive={arrival.arrive}
              />
            ) : problem ? (
              <div className="wel-missing">
                <p className="notice error" role="alert">
                  The replay of {rule.symbol} over the last {spanWords(days)} did not load, so there is nothing to draw yet. {problem}
                </p>
                <button className="btn line small" onClick={retry}>Try again</button>
              </div>
            ) : (
              <p className="busy wel-waiting" role="status">Replaying the last {spanWords(days)} of {rule.symbol} prices</p>
            )}
          </div>

          <div className="wel-below">
            <div className="wel-result">
              <p className="wel-answer num">
                Over the last{' '}
                <ChoiceToken value={rule.span} options={SPANS} label="How far back to look" onChange={onSpan} />,{' '}
                {shown ? (
                  <span aria-hidden="true">
                    <span className={`wel-counted${answerReady || tally ? '' : ' is-waiting'}${sameWindow ? '' : ' is-stale'}`}>
                      {counted.before}<b className={exact ? 'wel-figure' : 'wel-figure is-pencil'}>{counted.figure}</b>{counted.after}.
                    </span>{' '}
                    {result && !problem && (
                      <span className={`wel-money${answerReady ? '' : ' is-waiting'}${moneyStale ? ' is-stale' : ''}`}>
                        {result.before}{result.figure && <b className={losing ? 'wel-figure is-loss' : 'wel-figure'}>{result.figure}</b>}{result.after}
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="wel-pending">{problem ? 'there is no replay to read yet.' : '\u2026'}</span>
                )}
              </p>
              <p className="sr wel-settled" role="status">{spoken}</p>
              <p className="wel-status" aria-hidden="true">
                {dragging ? <span className="wel-pencil-note">Counted from each day&rsquo;s low. Let go to replay it.</span>
                  : loading && shown ? <span className="busy">Replaying on the server</span>
                  : null}
              </p>
              <div className="wel-next">
                {member
                  ? <Link className="btn" to="/home">Open Inkling</Link>
                  : <Link className="btn" to="/signup">Sign up</Link>}
                <p>That was one idea, and not yours. Write your own and try it with $10,000 of test money.</p>
              </div>
            </div>

            <div className="wel-fine">
              <ul className="wel-key" aria-label="What is drawn on the chart">
                <li>
                  <svg width="26" height="16" viewBox="0 0 26 16" aria-hidden="true"><path d="M1 8H25" fill="none" stroke="#8a8f98" strokeWidth="1.6" strokeDasharray="2 5" strokeLinecap="round" /></svg>
                  <span>Pencil line: <span className="num">{percent(liveDrop)}</span> below where each day began</span>
                </li>
                <li><Glyph kind="replay" /> <span>Ring: the first moment in a day {symbol} fell that far</span></li>
              </ul>
              {problem && shown ? (
                <div className="wel-trouble">
                  <p className="notice error" role="alert">
                    The replay of this rule did not come back. {problem} The chart and the day count are still {symbol} over {spanWords(shown.days)}; the count comes from each day&rsquo;s open and low.
                  </p>
                  <button className="btn line small" onClick={retry}>Try again</button>
                </div>
              ) : (
                <p className={`wel-run num${answerReady ? '' : ' is-waiting'}${moneyStale ? ' is-stale' : ''}`}>{detail}</p>
              )}
            </div>

            <Source replay={shown} dated={dated} />
          </div>
        </main>
      </div>

      <Below member={member} />
    </div>
  )
}
