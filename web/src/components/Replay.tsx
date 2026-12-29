import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Backtest, Plan } from '@/api/types'
import { Curve, type CurveDot, type CurveHandle } from '@/components/Curve'
import { Mark } from '@/components/Mark'
import type { Live } from '@/components/PlanSentence'
import { duration, pct, plural, usd, utcClock, utcDay, utcStamp } from '@/lib/format'
import { dropOf, knobs } from '@/lib/plan'
import {
  assumptionsAbout, countGaps, coveredDays, dayEndIndex, estimateHitDays, exactHitDates, indexAt, rangeLabel, RANGES, reasonText, ruleLine, summarise,
  tradeTitle, tradeVerb,
} from '@/lib/replay'

export interface ReplayView { backtest: Backtest; version: number; days: number }

export interface ReplayProps {
  /** What the sentence says right now: the saved plan plus any edit still on its way. */
  plan: Plan
  /** The plan the replay on screen was calculated for. */
  viewPlan: Plan | null
  view: ReplayView | null
  /** The newest saved version. */
  version: number
  /** An edit is newer than the replay on screen. */
  stale: boolean
  phase: 'idle' | 'saving' | 'replaying'
  error: string | null
  onRetry: () => void
  days: number
  onDays: (days: number) => void
  /** Why the range on screen is not the one that was asked for. */
  rangeNote: string | null
  live: Live | null
  onLive: (value: number | null) => void
  /** The chart handle was released on a new drop. */
  onDrop: (value: number) => void
  locked: boolean
}

const SPEEDS = [1, 2, 5, 10] as const
/** Seconds the whole window takes to play at 1×. */
const FULL_PLAY = 24
const DAY = 86400
const NUDGE_SETTLE = 550

const MINUS = '\u2212'
/** Tiny percentages keep enough digits to show which way they point. */
const finePct = (v: number | null | undefined, signed = true) => pct(v, v && Math.abs(v) < 0.1 ? 4 : 2, signed)
const signedUsd = (v: string | number | null | undefined) => (Number(v) > 0 ? '+' : '') + usd(v)
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)
const shortDay = (date: string) => date.slice(5)

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return reduced
}

interface Spot { x: number; y: number; index: number }

/**
 * The replay of one version: the curve with the rule drawn on it, a time machine to
 * step through it, and the result in words. Two things are kept apart throughout:
 * the day-by-day count of how often the condition was met, and the single run the
 * reader would actually be starting.
 */
export function Replay(props: ReplayProps) {
  const { plan, viewPlan, view, version, stale, phase, error, onRetry, days, onDays, rangeNote, live, onLive, onDrop, locked } = props
  const backtest = view?.backtest ?? null
  const curve = backtest?.curve ?? []
  const symbol = backtest?.symbol ?? plan.symbol
  const trades = backtest?.trades ?? []
  const reduced = useReducedMotion()

  // ── The rule line and its handle ──────────────────────────────────────────
  const committed = dropOf(plan)
  const drop = committed === null ? null : live?.value ?? committed
  const extents = backtest?.daily_ranges
  const opens = useMemo(() => {
    if (!backtest) return undefined
    const known: Record<string, number> = { ...(backtest.day_open ?? {}) }
    for (const day of backtest.daily_ranges ?? []) known[day.date] = day.open
    // An older replay only reports the reference of the days the condition was met on.
    if (viewPlan?.basis === 'utc_open') for (const hit of backtest.daily_first_hits ?? []) known[hit.date] ??= Number(hit.reference)
    return known
  }, [backtest, viewPlan])
  // A drop measured from one price: the reference the replay used, or the one the server would choose for this plan.
  // The recorded price only counts when it was already known at the start of the window; otherwise the first open stands in.
  const first = curve[0]
  const fixedReference: string | number | null = plan.basis !== 'instruction'
    ? null
    : backtest?.replay_reference?.price
      ?? (plan.reference && plan.reference_time != null && first && plan.reference_time <= first.time ? plan.reference : extents?.[0]?.open ?? first?.price ?? null)
  const fixed = fixedReference === null ? null : Number(fixedReference) || null
  const line = useMemo(() => (drop !== null && curve.length > 1 ? ruleLine(curve, drop, opens, fixed) : null), [curve, drop, opens, fixed])

  const knownDrop = viewPlan ? dropOf(viewPlan) : null
  const sameWindow = view?.days === days
  /** How many days the drop on screen would be met on, before the server has replayed it. */
  const count = useMemo(() => {
    if (drop === null || !backtest || !sameWindow) return null
    // With every day's open and low the count is the server's own arithmetic, in either direction.
    if (extents?.length) return { days: exactHitDates(extents, drop, fixedReference).length, exact: true, how: '' }
    if (!line) return null
    const known = knownDrop !== null && viewPlan?.basis === plan.basis ? { drop: knownDrop, dates: backtest.trigger_dates } : null
    const found = plural(backtest.trigger_dates.length, 'day')
    return {
      days: estimateHitDays(line.hits, drop, known),
      exact: false,
      // A deeper drop can only keep days the replay already found; a shallower one keeps them all and may add more.
      how: !known || drop === known.drop
        ? 'estimated from closing prices'
        : drop > known.drop
          ? `counted among the ${found} already found`
          : `the ${found} already found plus an estimate from closing prices`,
    }
  }, [line, drop, backtest, extents, fixedReference, sameWindow, knownDrop, viewPlan, plan.basis])

  const latest = useRef({ onLive, onDrop, drop, committed })
  latest.current = { onLive, onDrop, drop, committed }
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (settle.current) clearTimeout(settle.current) }, [])

  const base = line?.base ?? 0
  const handle = useMemo<CurveHandle | null>(() => {
    if (drop === null || locked || !base) return null
    const knob = knobs.drop!.value!
    const snap = (v: number) => Number(Math.min(knob.max, Math.max(knob.min, Math.round(v / knob.step) * knob.step)).toFixed(1))
    const release = (v: number) => {
      if (v === latest.current.committed) latest.current.onLive(null)
      else latest.current.onDrop(v)
    }
    const level = base * (1 - drop / 100)
    return {
      level,
      text: `${drop}%`,
      label: 'Drop that triggers the rule. Drag the line up or down, or use the arrow keys.',
      valueNow: drop,
      valueText: `${drop}% below the reference price, at ${usd(level)}`,
      onDrag: (to, done) => {
        const v = snap((1 - to / base) * 100)
        if (done) release(v)
        else latest.current.onLive(v)
      },
      onNudge: (direction) => {
        const v = snap((latest.current.drop ?? drop) + direction * knob.step)
        latest.current.onLive(v)
        if (settle.current) clearTimeout(settle.current)
        settle.current = setTimeout(() => { settle.current = null; release(v) }, NUDGE_SETTLE)
      },
    }
  }, [drop, locked, base])

  // ── The time machine ──────────────────────────────────────────────────────
  const [head, setHead] = useState<number | null>(null)
  const [playing, setPlaying] = useState<0 | 1 | -1>(0)
  const [speed, setSpeed] = useState<number>(1)
  const [picked, setPicked] = useState<number | null>(null)
  const [landmark, setLandmark] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  const headRef = useRef<number | null>(null)
  const t0 = curve[0]?.time ?? 0
  const t1 = curve[curve.length - 1]?.time ?? 0

  const move = useCallback((time: number | null) => {
    headRef.current = time
    setHead(time)
    if (time !== null) setTouched(true)
  }, [])

  // A different window or a different run makes the old playhead and selection meaningless.
  const runKey = `${backtest?.start}:${backtest?.end}:${view?.version}`
  useEffect(() => { move(null); setPlaying(0); setPicked(null); setLandmark(null) }, [runKey, move])

  useEffect(() => {
    if (!playing || reduced || t1 <= t0) return
    const rate = ((t1 - t0) / FULL_PLAY) * speed * playing
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const from = headRef.current ?? (playing > 0 ? t0 : t1)
      const next = Math.min(t1, Math.max(t0, from + rate * dt))
      move(next)
      if ((playing > 0 && next >= t1) || (playing < 0 && next <= t0)) { setPlaying(0); return }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, speed, reduced, t0, t1, move])

  const play = (direction: 1 | -1) => {
    setLandmark(null)
    setPicked(null)
    const at = headRef.current
    if (direction > 0 && (at === null || at >= t1)) move(t0)
    if (direction < 0 && (at === null || at <= t0)) move(t1)
    setPlaying(direction)
  }
  /** Without motion the replay moves a whole UTC day (times the chosen speed) per press. */
  const step = (direction: 1 | -1) => {
    setLandmark(null)
    setPicked(null)
    const at = headRef.current ?? (direction > 0 ? t0 : t1)
    move(Math.min(t1, Math.max(t0, at + direction * DAY * speed)))
  }
  const go = (time: number, why: string | null, trade: number | null = null) => {
    setPlaying(0)
    move(Math.min(t1, Math.max(t0, time)))
    setLandmark(why)
    setPicked(trade)
  }

  const goRef = useRef(go)
  goRef.current = go
  const tradesRef = useRef(trades)
  tradesRef.current = trades
  const goToDay = useCallback((time: number, date: string) => goRef.current(time, `The condition was first met on ${date} here.`), [])
  const goToTrade = useCallback((i: number) => {
    const all = tradesRef.current
    if (all[i]) goRef.current(all[i].time, `Trade ${i + 1} of ${all.length}.`, i)
  }, [])

  const chart = useRef<HTMLDivElement | null>(null)
  const scrub = useCallback((time: number) => {
    setPlaying(0)
    setLandmark(null)
    // Landing within a few pixels of a trade selects it, so its reason appears in words.
    const width = chart.current?.clientWidth || 1
    const reach = ((t1 - t0) / width) * 10
    let near: number | null = null
    trades.forEach((t, i) => { if (Math.abs(t.time - time) <= reach && (near === null || Math.abs(t.time - time) < Math.abs(trades[near]!.time - time))) near = i })
    setPicked(near)
    move(near === null ? time : trades[near]!.time)
  }, [trades, t0, t1, move])

  const dots = useMemo<CurveDot[]>(
    () => (stale ? [] : trades.map((t) => ({ time: t.time, price: Number(t.price), kind: 'replay' as const, title: tradeTitle(t, symbol) }))),
    [trades, stale, symbol],
  )

  // Real buttons sit over the dots the curve has drawn, so each trade can be tapped or reached with Tab.
  const [spots, setSpots] = useState<Spot[]>([])
  const [, setMeasured] = useState(0)
  useEffect(() => {
    const el = chart.current
    if (!el) return
    const observer = new ResizeObserver(() => setMeasured((n) => n + 1))
    observer.observe(el)
    return () => observer.disconnect()
  }, [backtest === null])
  useLayoutEffect(() => {
    const found: Spot[] = []
    chart.current?.querySelectorAll('svg g > title').forEach((title) => {
      const circle = title.parentElement?.querySelector('circle')
      const index = trades.findIndex((t) => tradeTitle(t, symbol) === title.textContent)
      if (circle && index >= 0) found.push({ x: Number(circle.getAttribute('cx')), y: Number(circle.getAttribute('cy')), index })
    })
    setSpots((prev) => (prev.length === found.length && prev.every((p, i) => p.x === found[i]!.x && p.y === found[i]!.y && p.index === found[i]!.index) ? prev : found))
  })

  // ── Words ────────────────────────────────────────────────────────────────
  const label = rangeLabel(view?.days ?? days)
  const busyText = phase === 'saving'
    ? `Saving your change as version ${version + 1}`
    : phase === 'replaying'
      ? `Calculating the ${rangeLabel(days)} replay for version ${version}`
      : null

  if (!backtest) {
    return (
      <>
        <div className="chart studio-chart studio-chart-empty">
          {error
            ? (
              <div className="studio-chart-message">
                <p className="notice error" role="alert">The replay could not be calculated. {error}</p>
                <button type="button" className="btn line small" onClick={onRetry}>Try the replay again</button>
              </div>
            )
            : <p className="busy studio-chart-message" role="status">{busyText ?? `Calculating the ${rangeLabel(days)} replay`}</p>}
        </div>
        <section className="studio-replay" aria-label="Replay">
          <p className="tiny quiet"><Mark kind="replay">Replay, not a trade.</Mark> Real past prices and test money. Nothing here is an order.</p>
        </section>
      </>
    )
  }

  const point = head === null ? null : curve[indexAt(curve, head)] ?? null
  const happened = point ? trades.filter((t) => t.time <= point.time) : trades
  const totalDays = backtest.daily_ranges?.length || (backtest.day_index ? Object.keys(backtest.day_index).length : coveredDays(backtest))
  const last = curve[curve.length - 1]
  const flat = trades.length === 0
  const pickedTrade = picked !== null ? trades[picked] ?? null : null
  const headIndex = head === null ? curve.length - 1 : indexAt(curve, head)

  return (
    <>
      <div className="chart studio-chart" ref={chart} data-stale={stale || undefined}>
        <Curve
          points={curve}
          segments={line?.segments}
          dots={dots}
          playhead={head}
          onScrub={scrub}
          handle={handle}
          drawIn={!touched}
          bleed
          endLabel={last ? `${usd(last.price)} at the end` : undefined}
          label={`${symbol} price over ${label}${line ? ', with the rule line' : ''} and ${plural(dots.length, 'replayed trade')}`}
        />
        {spots.map((s) => {
          const t = trades[s.index]!
          return (
            <button
              key={s.index}
              type="button"
              className="studio-dot"
              style={{ left: s.x, top: s.y }}
              aria-label={tradeTitle(t, symbol)}
              aria-pressed={picked === s.index}
              onFocus={() => setPicked(s.index)}
              onClick={() => setPicked(s.index)}
            />
          )
        })}
      </div>

      <section className="studio-replay" aria-label="Replay" data-moving={live !== null || undefined}>
        <div className="studio-caption">
          <p className="tiny quiet">
            <Mark kind="replay">Replay, not a trade.</Mark>{' '}
            Real {symbol} prices from {backtest.source}{backtest.interval ? `, ${backtest.interval === '1d' ? 'daily' : backtest.interval} bars` : ''},{' '}
            {utcDay(backtest.start)} to {utcDay(backtest.end - 1)} UTC. Test money only.
          </p>
          <div className="chips" role="group" aria-label="How far back to replay">
            {RANGES.map((r) => (
              <button key={r.days} type="button" className="chip" aria-pressed={days === r.days} onClick={() => onDays(r.days)}>{r.label}</button>
            ))}
          </div>
        </div>

        <div className="studio-states" role="status" aria-live="polite">
          {busyText && <p className="busy">{busyText}</p>}
          {stale && (
            <p className="notice pencil" data-testid="replay-stale">
              Replay out of date. The picture and the result below are still {view!.days !== days ? `the ${label} replay` : `version ${view!.version}`}
              {busyText ? '; the new one is on its way.' : '.'}
            </p>
          )}
          {rangeNote && <p className="notice" data-testid="range-note">{rangeNote}</p>}
          {error && (
            <div className="studio-error">
              <p className="notice error" role="alert">The replay could not be calculated. {error}</p>
              <button type="button" className="btn line small" onClick={onRetry}>Try the replay again</button>
            </div>
          )}
        </div>

        <div className="studio-machine">
          <div className="transport" role="group" aria-label="Time machine">
            {reduced ? (
              <>
                <button type="button" className="key" onClick={() => step(-1)} disabled={head !== null && head <= t0}>Step back</button>
                <button type="button" className="key" onClick={() => step(1)} disabled={head !== null && head >= t1}>Step forward</button>
              </>
            ) : (
              <>
                <button type="button" className="key" aria-pressed={playing === -1} onClick={() => (playing === -1 ? setPlaying(0) : play(-1))}>Play backwards</button>
                {playing
                  ? <button type="button" className="key" onClick={() => setPlaying(0)}>Pause</button>
                  : <button type="button" className="key" onClick={() => play(1)}>Play</button>}
              </>
            )}
            <span className="studio-speeds" role="group" aria-label={reduced ? 'Days per step' : 'Playback speed'}>
              {SPEEDS.map((s) => (
                <button key={s} type="button" className="key" aria-pressed={speed === s} aria-label={reduced ? `${plural(s, 'day')} per step` : `${s} times speed`} onClick={() => setSpeed(s)}>{s}×</button>
              ))}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(1, curve.length - 1)}
              step={1}
              value={headIndex}
              aria-label="Moment in the replay"
              aria-valuetext={utcStamp(curve[headIndex]?.time ?? t1)}
              onChange={(e) => go(curve[Number(e.target.value)]?.time ?? t1, null)}
            />
          </div>
          <div className="transport studio-jumps" role="group" aria-label="Jump to a moment">
            <button
              type="button"
              className="btn line small"
              disabled={flat || stale}
              onClick={() => {
                const from = headRef.current ?? -Infinity
                const next = trades.findIndex((t) => t.time > from)
                const i = next < 0 ? 0 : next
                go(trades[i]!.time, `Trade ${i + 1} of ${trades.length}.`, i)
              }}
            >
              Next trade
            </button>
            <button
              type="button"
              className="btn line small"
              disabled={flat || stale || !backtest.drawdown_time || !backtest.max_drawdown_pct}
              onClick={() => go(backtest.drawdown_time!, `The deepest loss of the run: the test account was ${finePct(backtest.max_drawdown_pct, false)} under its earlier high.`)}
            >
              Deepest loss
            </button>
            {(['best_day', 'worst_day'] as const).map((key) => {
              const date = backtest[key]
              const index = date ? dayEndIndex(backtest, date) : null
              return (
                <button
                  key={key}
                  type="button"
                  className="btn line small"
                  disabled={flat || stale || index === null}
                  onClick={() => go(curve[index!]!.time, `The end of the ${key === 'best_day' ? 'best' : 'worst'} day for the test account, ${date}.`)}
                >
                  {key === 'best_day' ? 'Best day' : 'Worst day'}
                </button>
              )
            })}
            <button type="button" className="btn plain small" disabled={head === null} onClick={() => { setPlaying(0); move(null); setLandmark(null); setPicked(null) }}>Show the whole window</button>
          </div>
          {flat && !stale && <p className="tiny quiet">The run made no trades, so there is no trade, loss or best day to jump to.</p>}

          <p className="studio-readout num" aria-live={playing ? 'off' : 'polite'} data-testid="readout">
            {point ? (
              <>
                {landmark && <>{landmark} </>}
                At <b>{utcStamp(point.as_of ?? point.time)}</b> {symbol} was <b>{usd(point.price)}</b>.{' '}
                {stale ? 'The account value is waiting for the new replay.' : (
                  <>
                    The test account was worth <b>{usd(point.equity)}</b>; buying {usd(plan.amount, 0)} of {symbol} at the start and holding it, {usd(point.benchmark)}.{' '}
                    {trades.length > 0 && (
                      <>
                        {happened.length} of {plural(trades.length, 'trade')} had happened by then
                        {happened.length > 0 && <>: {happened.map((t) => `${tradeVerb(t).toLowerCase()} at ${usd(t.price)}`).join(', then ')}</>}.
                      </>
                    )}
                  </>
                )}
              </>
            ) : reduced
              ? 'Showing the whole window. Step through it a day at a time, or drag across the chart.'
              : 'Showing the whole window. Press Play, or drag across the chart, to move through it.'}
          </p>
          {pickedTrade && !stale && (
            <p className="studio-picked" aria-live="polite" data-testid="picked-trade">
              <Mark kind="replay">Replayed trade {picked! + 1} of {trades.length}</Mark>{' '}
              {tradeVerb(pickedTrade)} {pickedTrade.quantity} {symbol} at {usd(pickedTrade.price)} on {utcStamp(pickedTrade.time)}, with a fee of {usd(pickedTrade.fee)}.{' '}
              {reasonText(pickedTrade, viewPlan ?? plan)} <span className="quiet">Reason recorded by the replay: “{pickedTrade.reason}”.</span>
            </p>
          )}
        </div>

        <div className="studio-two">
          <DayByDay
            backtest={backtest}
            totalDays={totalDays}
            stale={stale}
            live={live !== null}
            drop={drop}
            count={count}
            label={label}
            onGo={goToDay}
          />
          <SingleRun backtest={backtest} plan={viewPlan ?? plan} stale={stale} picked={picked} onPick={goToTrade} />
        </div>

        <Result backtest={backtest} plan={viewPlan ?? plan} stale={stale} asked={view!.days} label={label} totalDays={totalDays} />
      </section>
    </>
  )
}

interface DayByDayProps {
  backtest: Backtest
  totalDays: number
  stale: boolean
  live: boolean
  drop: number | null
  /** The count for a drop the server has not replayed yet: exact when the replay carries each day's open and low. */
  count: { days: number; exact: boolean; how: string } | null
  label: string
  onGo: (time: number, date: string) => void
}

/** The daily experiment: each UTC day judged on its own, whether or not anything was bought. */
const DayByDay = memo(function DayByDay({ backtest, totalDays, stale, live, drop, count, label, onGo }: DayByDayProps) {
  const hits = backtest.daily_first_hits ?? []
  const moving = live || stale
  return (
    <div className="studio-days">
      <h3>Day by day</h3>
      <p className="num" aria-live="polite" data-testid="trigger-days" data-days={moving ? undefined : backtest.trigger_days}>
        {moving && count?.exact ? (
          <>
            The condition {live ? 'would be' : 'was'} met on <b>{count.days} of {plural(totalDays, 'day')}</b> at {drop}%.{' '}
            {live ? 'Let go to save it and replay the run.' : 'The run itself is being replayed.'}
          </>
        ) : moving && count ? (
          <>
            About <b>{count.days} of {plural(totalDays, 'day')}</b> at {drop}%, {live ? `${count.how}. Let go to check.` : 'checking.'}
          </>
        ) : moving ? (
          <>Checking on how many days the new rule would have been met.</>
        ) : backtest.trigger_days === 0 ? (
          <>The condition was met on <b>0 of {plural(totalDays, 'day')}</b>.</>
        ) : (
          <>The condition was met on <b>{backtest.trigger_days} of {plural(totalDays, 'day')}</b>.</>
        )}
      </p>
      <p className="tiny quiet">
        Each UTC day in the last {label} is judged on its own, as if the rule started fresh that morning. This counts days, not trades.
      </p>
      {!moving && backtest.trigger_days === 0 && (
        <p className="notice pencil" data-testid="no-triggers">No triggers in this window. Try a smaller number, or a longer window if one is offered.</p>
      )}
      {!moving && backtest.trigger_dates.length > 0 && (
        <ul className="studio-dates" aria-label="Days the condition was met">
          {backtest.trigger_dates.map((date) => {
            const hit = hits.find((h) => h.date === date)
            const time = hit?.signal_time ?? Date.parse(date + 'T00:00:00Z') / 1000
            return (
              <li key={date}>
                <button
                  type="button"
                  className="studio-date num"
                  aria-label={hit ? `Go to ${date}: condition first met at ${utcClock(hit.signal_time)}` : `Go to ${date}`}
                  onClick={() => onGo(time, date)}
                >
                  {shortDay(date)}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
})

interface SingleRunProps { backtest: Backtest; plan: Plan; stale: boolean; picked: number | null; onPick: (index: number) => void }

/** The one run the reader would be authorising: what it traded, and why it did not trade more. */
const SingleRun = memo(function SingleRun({ backtest, plan, stale, picked, onPick }: SingleRunProps) {
  const trades = backtest.trades
  const symbol = backtest.symbol ?? plan.symbol
  const firstDay = utcDay(backtest.start)
  const run = summarise(trades, plan.side)
  const acted = plan.side === 'buy' ? 'bought' : 'sold'
  const firstHit = (backtest.daily_first_hits ?? [])[0]

  let words: ReactNode
  if (plan.mode === 'Watch') {
    words = backtest.trigger_days > 0
      ? <>Watch only never places an order. You would have been told the first time{firstHit ? <> on {utcStamp(firstHit.signal_time)}</> : null}, and the test account stays in cash.</>
      : <>Watch only never places an order, and in this window there was nothing to tell you about.</>
  } else if (trades.length === 0 && backtest.trigger_days === 0) {
    words = <>The condition was never met, so the run would have {acted} nothing.</>
  } else if (trades.length === 0 && plan.expires_at != null) {
    words = (
      <>
        Your rule is for one day only. The replay starts it on the first day of the window, {firstDay}, and lets it end that midnight UTC.
        The condition was not met that day, so the run {acted} nothing, even though it was met on {plural(backtest.trigger_days, 'other day')}.
      </>
    )
  } else if (trades.length === 0) {
    words = <>The run {acted} nothing in this window.</>
  } else {
    const first = run.entries[0]
    words = (
      <>
        {plan.installments > 1
          ? <>This rule enters in up to {plan.installments} parts. The run {acted} {times(run.entries.length)}.</>
          : <>This rule {plan.side === 'buy' ? 'buys' : 'sells'} once, so the run acts on the first hit only{first ? <>, on {utcDay(first.time)}</> : null}.{backtest.trigger_days > 1 && <> The other {plural(backtest.trigger_days - 1, 'day')} it was met are not traded.</>}</>}
        {plan.expires_at != null && <> Because the rule is for one day only, the replay starts it on {firstDay} and ends it that midnight UTC.</>}
        {run.open && <> The position was still open when the window ended, so it is valued at the last price.</>}
      </>
    )
  }

  return (
    <div className="studio-run" data-stale={stale || undefined}>
      <h3>The one run you would start</h3>
      {stale ? <p>Waiting for the new replay.</p> : <p>{words}</p>}
      {!stale && trades.length > 0 && (
        <ol className="studio-trades">
          {trades.map((t, i) => (
            <li key={`${t.time}-${i}`}>
              <button type="button" className="studio-trade num" aria-pressed={picked === i} onClick={() => onPick(i)}>
                <Mark kind="replay">{tradeVerb(t)}</Mark>
                <span>{t.quantity} {symbol} at {usd(t.price)}</span>
                <span className="quiet">{utcStamp(t.time)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {!stale && trades.length > 0 && <p className="tiny quiet">Choose a trade, or its dot on the chart, to read why it happened.</p>}
    </div>
  )
})

interface ResultProps { backtest: Backtest; plan: Plan; stale: boolean; asked: number; label: string; totalDays: number }

const Result = memo(function Result({ backtest, plan, stale, asked, label, totalDays }: ResultProps) {
  const symbol = backtest.symbol ?? plan.symbol
  const run = summarise(backtest.trades, plan.side)
  const last = backtest.curve[backtest.curve.length - 1]
  const pnl = Number(backtest.profit_loss)
  const gaps = countGaps(backtest.curve, backtest.interval)
  const covered = coveredDays(backtest)
  const entryWord = plan.side === 'buy' ? 'bought' : 'sold'
  const exitWord = plan.side === 'buy' ? 'sold' : 'bought back'
  const small = backtest.trigger_days > 0 && (backtest.trigger_days < 5 || run.entries.length < 5)
  const fees = assumptionsAbout(backtest.assumptions, /fee|slippage/i)
  const fills = assumptionsAbout(backtest.assumptions, /next-open|completed bars/i)
  const reference = backtest.replay_reference

  return (
    <div className="studio-result" data-stale={stale || undefined} aria-busy={stale}>
      <h3>Result of the single run</h3>
      <p className="result num" aria-live="polite" data-testid="result">
        {plan.mode === 'Watch' ? (
          <>Over the last {label} this would only have watched. Nothing is bought in watch only, so the test account stays at <b>{usd(backtest.final_value)}</b>.</>
        ) : backtest.trades.length === 0 ? (
          <>Over the last {label} this run would have {entryWord} nothing, so the test account stays at <b>{usd(backtest.final_value)}</b>.</>
        ) : (
          <>
            Over the last {label} this run would have {entryWord} {usd(plan.amount, 0)} of {symbol} {times(run.entries.length)}
            {run.exits.length > 0 ? <> and {exitWord} {times(run.exits.length)}</> : <> and still be holding it</>}, ending at{' '}
            <b>{usd(backtest.final_value)}</b> from {usd(backtest.initial_capital)} of test money:{' '}
            <b className={pnl < 0 ? 'neg' : undefined}>{signedUsd(backtest.profit_loss)}</b> after {usd(backtest.trading_costs)} of costs.
          </>
        )}{' '}
        {last && <>Simply buying {usd(plan.amount, 0)} of {symbol} at the start and holding it would have ended at {usd(last.benchmark)}.</>}
        <small><Mark kind="replay">Replay, not a trade.</Mark> Past prices and test money. It says nothing certain about what happens next.</small>
      </p>

      <ul className="studio-facts small">
        {small && (
          <li data-testid="small-sample">
            <b>Small sample.</b>{' '}
            {plan.mode === 'Watch'
              ? <>{plural(backtest.trigger_days, 'day')} in {label} {backtest.trigger_days === 1 ? 'is' : 'are'} too few to judge a rule by.</>
              : <>{plural(backtest.trigger_days, 'day')} and {plural(run.entries.length, 'entry', 'entries')} are too few to judge a rule by.</>}
          </li>
        )}
        {gaps > 0 && <li><b>Data gaps.</b> {plural(gaps, 'stretch', 'stretches')} of this window {gaps === 1 ? 'has' : 'have'} no prices. The line runs straight across.</li>}
        {covered < asked - 1 && <li><b>Shorter window.</b> The server had {plural(covered, 'day')} of prices, not the {asked} asked for.</li>}
        {reference && (
          <li>
            <b>Reference price.</b>{' '}
            {reference.proxy
              ? <>The price from when you wrote the idea did not exist yet at the start of this window, so the replay measures the drop from the first price in it, {usd(reference.price)}, instead.</>
              : <>The drop is measured from your recorded price, {usd(reference.price)} ({utcStamp(reference.time)}), for the whole window.</>}
          </li>
        )}
        {fees.length > 0 && <li><b>Costs assumed.</b> {fees.join(' ')}</li>}
        {fills.length > 0 && <li><b>Fills assumed.</b> {fills.join(' ')}</li>}
      </ul>

      <dl className="metrics">
        <div><dt>Initial capital (test money)</dt><dd>{usd(backtest.initial_capital)}</dd></div>
        <div><dt>Final value</dt><dd>{usd(backtest.final_value)}</dd></div>
        <div><dt>Total return</dt><dd className={backtest.total_return_pct < 0 ? 'neg' : undefined}>{finePct(backtest.total_return_pct)}</dd></div>
        <div><dt>Profit and loss</dt><dd className={pnl < 0 ? 'neg' : undefined}>{signedUsd(backtest.profit_loss)}</dd></div>
        <div><dt>Deepest loss</dt><dd className={backtest.max_drawdown_pct > 0 ? 'neg' : undefined}>{backtest.max_drawdown_pct > 0 ? MINUS + finePct(backtest.max_drawdown_pct, false) : 'None'}</dd></div>
        <div><dt>Number of trades</dt><dd>{backtest.trade_count ?? backtest.trades.length}</dd></div>
        <div><dt>Win rate</dt><dd>{backtest.win_rate_pct == null ? 'No closed trade' : pct(backtest.win_rate_pct, 0, false)}</dd></div>
        <div><dt>Best trade</dt><dd>{backtest.best_trade == null ? 'No closed trade' : signedUsd(backtest.best_trade)}</dd></div>
        <div><dt>Worst trade</dt><dd>{backtest.worst_trade == null ? 'No closed trade' : signedUsd(backtest.worst_trade)}</dd></div>
        <div><dt>Costs (fees and slippage)</dt><dd>{usd(backtest.trading_costs)}</dd></div>
        <div><dt>Time in the market</dt><dd>{finePct(backtest.time_in_market_pct, false)}</dd></div>
        <div><dt>Benchmark return (buy and hold)</dt><dd className={(backtest.benchmark_return_pct ?? 0) < 0 ? 'neg' : undefined}>{finePct(backtest.benchmark_return_pct)}</dd></div>
      </dl>
      <p className="tiny quiet">Percentages are of the whole {usd(backtest.initial_capital, 0)} test account, of which this rule uses {usd(plan.amount, 0)}.</p>

      <details className="studio-details">
        <summary>More details</summary>
        <p>
          {label === '30 days' ? 'Thirty days' : `A window of ${label}`} is a short and recent stretch of one market. The condition was met on{' '}
          {plural(backtest.trigger_days, 'day')} out of {totalDays} and the run made {plural(run.entries.length, 'entry', 'entries')}:
          far too few to tell skill from luck. Read this replay as a check that the rule does what you mean, not as evidence that it works.
        </p>
        <h4>What the replay assumes</h4>
        <ul>
          {backtest.assumptions.map((a) => <li key={a}>{a}</li>)}
        </ul>
        <h4>Where the numbers come from</h4>
        <p className="num">
          {backtest.source}{backtest.interval ? `, ${backtest.interval} bars` : ''}{backtest.sample_size ? `, ${backtest.sample_size.toLocaleString('en-US')} of them` : ''},{' '}
          from {utcStamp(backtest.start)} to {utcStamp(backtest.end)}. Each price is the close of its bar and was known when the bar ended.
          Hold time: {duration(plan.exit_minutes)}. Data fingerprint {backtest.data_version.slice(0, 12)}.
        </p>
      </details>
    </div>
  )
})
