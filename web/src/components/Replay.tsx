import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import type { Backtest, Plan } from '@/api/types'
import { LinePath, useLine } from '@/components/Line'
import { Mark } from '@/components/Mark'
import type { Live } from '@/components/PlanSentence'
import { DayByDay, finePct, fineUsd, Result, signedUsd, SingleRun, times } from '@/components/studio/Figures'
import { Stage, type Riding, type StageHit, type StageMark, type StageRule } from '@/components/studio/Stage'
import { TimeMachine, type MachineHandle, type Reading } from '@/components/studio/TimeMachine'
import { dollars, plural, usd, utcDay, utcStamp } from '@/lib/format'
import { segment } from '@/lib/line'
import { dropOf, knobs } from '@/lib/plan'
import {
  coveredDays, dayEndIndex, estimateHitDays, exactHitDates, happenedBy, indexAt, Playhead, rangeLabel, reasonText,
  ruleLine, runCounts, tradeRole, tradeTitle, tradeVerb,
} from '@/lib/replay'

export interface ReplayView { backtest: Backtest; version: number; days: number }

/** The replay a started version was confirmed on. It is a record, so no other window is offered in its place. */
export interface Frozen {
  /** When the reader confirmed, or null when the server did not record it. */
  at: number | null
  /** The confirmation names this very replay. */
  bound: boolean
  /** Where a fresh window can be had. */
  fresh: string
}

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
  /** The rule line was let go on a new drop. */
  onDrop: (value: number) => void
  locked: boolean
  /** The rule line is ink: the version has been confirmed. Pencil otherwise. */
  inked?: boolean
  frozen?: Frozen | null
  /** Said in place of the chart when no replay is stored and none will be calculated. */
  missing?: string
  /** Where the full figures go: the layer they lie on, when the page has one. */
  figures: HTMLElement | null
  /** The reader has put a hand on the line or on the time machine. */
  onHand?: () => void
}

export interface ReplayHandle {
  /** Run the replay on screen from its first bar. */
  play(): void
  /** Let a running replay come to rest. */
  stop(): void
}

const NUDGE_SETTLE = 550

/**
 * The replay of one version, in two places on the page: the stage, where the price is in ink
 * with the rule drawn on it, and the time machine under it, which moves a playhead along that
 * line. The full ledger of figures lies on a layer of its own. Two things are kept apart
 * throughout: the day-by-day count of how often the condition was met, and the single run the
 * reader would actually be starting.
 */
export const Replay = forwardRef<ReplayHandle, ReplayProps>(function Replay(props, ref) {
  const { plan, viewPlan, view, version, stale, phase, error, onRetry, days, onDays, rangeNote, live, onLive, onDrop, locked, inked = false, frozen = null, missing, figures, onHand } = props
  const backtest = view?.backtest ?? null
  const curve = backtest?.curve ?? EMPTY
  const symbol = backtest?.symbol ?? plan.symbol
  const trades = backtest?.trades ?? NO_TRADES

  // ── The rule line and the hand on it ──────────────────────────────────────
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

  const latest = useRef({ onLive, onDrop, drop, committed, onHand })
  latest.current = { onLive, onDrop, drop, committed, onHand }
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (settle.current) clearTimeout(settle.current) }, [])

  const base = line?.base ?? 0
  const control = useMemo<StageRule['control']>(() => {
    if (drop === null || locked || !base) return null
    const knob = knobs.drop!.value!
    const snap = (v: number) => Number(Math.min(knob.max, Math.max(knob.min, Math.round(v / knob.step) * knob.step)).toFixed(1))
    const release = (v: number) => {
      if (v === latest.current.committed) latest.current.onLive(null)
      else latest.current.onDrop(v)
    }
    return {
      // The line and the number in the sentence are one control: this always reads the value the rule really has.
      value: drop,
      text: `${drop}%`,
      label: 'Drop that triggers the rule. Drag the line up or down, or use the arrow keys.',
      valueText: `${drop}% below the reference price, at ${usd(base * (1 - drop / 100))}`,
      onMove: (raw, done) => {
        const v = snap(raw)
        latest.current.onHand?.()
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

  const rule = useMemo<StageRule | null>(() => (line ? {
    segments: line.segments,
    references: line.days.map((d) => d.open),
    matter: inked ? 'ink' : 'pencil',
    held: live !== null,
    control,
  } : null), [line, inked, live !== null, control]) // eslint-disable-line react-hooks/exhaustive-deps

  // Where the condition was first met on each day: the server's own moments once it has replayed
  // this rule, an estimate from closing prices while the number is still moving.
  const settled = !stale && live === null && sameWindow && knownDrop !== null && knownDrop === drop
  const hits = useMemo<StageHit[]>(() => {
    if (!line || !backtest) return []
    const found = backtest.daily_first_hits ?? []
    if (settled && backtest.daily_first_hits) {
      return found.map((h) => ({ time: h.signal_time, level: (fixed ?? Number(h.reference)) * (1 - drop! / 100), sure: true }))
    }
    return line.hits.map((h) => ({ time: h.time, level: h.level, sure: false }))
  }, [line, backtest, settled, fixed, drop])

  // ── The playhead ──────────────────────────────────────────────────────────
  const head = useMemo(() => new Playhead(), [])
  const machine = useRef<MachineHandle>(null)
  /** The bar the playhead rests on. */
  const [at, setAt] = useState(0)
  const [landmark, setLandmark] = useState<string | null>(null)
  /** A trade the reader asked for by name, which wins over another on the same bar. */
  const wanted = useRef<number | null>(null)

  const runKey = `${backtest?.start}:${backtest?.end}:${view?.version}`
  useEffect(() => { setLandmark(null); wanted.current = null }, [runKey])

  const tradeBars = useMemo(() => trades.map((t) => indexAt(curve, t.time)), [trades, curve])
  const marks = useMemo<StageMark[]>(
    () => (stale ? [] : trades.map((t, i) => ({
      bar: tradeBars[i]!, time: t.time, price: Number(t.price), role: tradeRole(t, plan.side), word: tradeVerb(t), title: tradeTitle(t, symbol),
    }))),
    [trades, tradeBars, stale, symbol, plan.side],
  )
  // Resting on the bar of a trade is asking about that trade.
  const here = tradeBars.map((b, i) => (b === at ? i : -1)).filter((i) => i >= 0)
  const picked = stale || here.length === 0 ? null : wanted.current !== null && here.includes(wanted.current) ? wanted.current : here[0]!

  const hand = useCallback(() => {
    setLandmark(null)
    wanted.current = null
    latest.current.onHand?.()
  }, [])
  const goTo = useCallback((index: number, why: string | null, trade: number | null = null) => {
    latest.current.onHand?.()
    wanted.current = trade
    setLandmark(why)
    machine.current?.travel(index)
  }, [])
  const goToDay = useCallback((time: number, date: string) => goTo(indexAt(curve, time), `The condition was first met on ${date} here.`), [goTo, curve])
  const goToTrade = useCallback((i: number) => { if (tradeBars[i] !== undefined) goTo(tradeBars[i]!, null, i) }, [goTo, tradeBars])
  const scrub = useCallback((pos: number, done: boolean) => {
    if (!done) hand()
    machine.current?.scrub(pos, done)
  }, [hand])

  useImperativeHandle(ref, () => ({ play: () => machine.current?.playFromStart(), stop: () => machine.current?.stop() }), [])

  // ── Words and figures that follow the playhead ────────────────────────────
  const label = rangeLabel(view?.days ?? days)
  const startMoney = Number(backtest?.initial_capital ?? curve[0]?.equity ?? 0)
  const tradeTimes = useMemo(() => trades.map((t) => t.time), [trades])
  const counts = useMemo(() => (backtest ? runCounts(backtest, plan.side) : null), [backtest, plan.side])
  const watch = (viewPlan ?? plan).mode === 'Watch'
  const side = (viewPlan ?? plan).side

  const read = useCallback((index: number): Reading => {
    const p = curve[index]
    if (!p) return { moment: '', price: '', result: '', tone: 'flat' }
    const soFar = Number(p.equity) - startMoney
    return {
      moment: utcStamp(p.as_of ?? p.time).slice(0, 16),
      price: usd(p.price),
      result: stale ? '' : signedUsd(soFar),
      tone: stale || soFar === 0 ? 'flat' : soFar < 0 ? 'loss' : 'gain',
    }
  }, [curve, startMoney, stale])

  const riding = useCallback((index: number, atEnd: boolean): Riding => {
    const p = curve[index]
    if (!p || !backtest) return { money: '', tone: 'flat', words: '' }
    const known = utcStamp(p.as_of ?? p.time)
    if (stale) return { money: usd(p.price), tone: 'flat', words: `was the price of ${symbol} by ${known}. The account figures are waiting for the new replay.` }
    const tone = (v: number): Riding['tone'] => (v < 0 ? 'loss' : v > 0 ? 'gain' : 'flat')
    if (atEnd) {
      if (watch) return { money: usd(backtest.final_value), tone: 'flat', words: `stays in the test account over the last ${label}, replayed: watch only never places an order.` }
      const acted = side === 'buy' ? 'bought' : 'sold'
      const closed = side === 'buy' ? 'sold' : 'bought back'
      const pnl = Number(backtest.profit_loss)
      if (trades.length === 0) return { money: signedUsd(backtest.profit_loss), tone: tone(pnl), words: `over the last ${label}, replayed: this run would have ${acted} nothing.` }
      return {
        money: signedUsd(backtest.profit_loss),
        tone: tone(pnl),
        words: `over the last ${label}, replayed: ${acted} ${times(counts!.entries)}${counts!.exits > 0 ? `, ${closed} ${times(counts!.exits)}` : ', still holding'}, ${usd(backtest.trading_costs)} of costs taken off.`,
      }
    }
    const soFar = Number(p.equity) - startMoney
    const done = happenedBy(tradeTimes, p.time)
    const tail = watch
      ? 'watch only never places an order'
      : trades.length === 0 ? 'no trade in this window' : `${done} of ${plural(trades.length, 'trade')} made`
    return { money: signedUsd(soFar), tone: tone(soFar), words: `so far in this replay, by ${known}: ${tail}.` }
  }, [curve, backtest, stale, symbol, watch, side, label, trades, counts, startMoney, tradeTimes])

  const widths = useMemo(() => {
    let price = 0
    let swing = 0
    for (const p of curve) {
      if (p.price > price) price = p.price
      swing = Math.max(swing, Math.abs(Number(p.equity) - startMoney))
    }
    return { moment: 16, price: usd(price).length, result: Math.max(6, signedUsd(-(Number.isFinite(swing) ? swing : 0) || -0.01).length) }
  }, [curve, startMoney])

  const say = useCallback((index: number) => {
    const p = curve[index]
    return p ? `${utcStamp(p.as_of ?? p.time)}, ${symbol} at ${usd(p.price)}` : ''
  }, [curve, symbol])

  const busyText = phase === 'saving'
    ? `Saving your change as version ${version + 1}`
    : phase === 'replaying'
      ? `Calculating the ${rangeLabel(days)} replay for version ${version}`
      : null

  if (!backtest) {
    return (
      <>
        <section className="studio-stage" aria-label="Replay" data-empty="">
          <div className="studio-plot">
            <Waiting busy={!error && !missing} />
            <div className="studio-plot-message">
              {error
                ? (
                  <>
                    <p className="notice error" role="alert">The replay could not be calculated. {error}</p>
                    <button type="button" className="btn line small" onClick={onRetry}>Try the replay again</button>
                  </>
                )
                : missing
                  ? <p className="quiet">{missing}</p>
                  : <p className="busy" role="status">{busyText ?? `Calculating the ${rangeLabel(days)} replay`}</p>}
            </div>
          </div>
          <div className="studio-caption">
            <p className="tiny quiet"><Mark kind="replay">Replay, not a trade.</Mark> Real past prices and test money. Nothing here is an order.</p>
          </div>
        </section>
        <section className="studio-machine" aria-label="Time machine" data-empty="">
          <p className="small quiet">The time machine runs on a replay. It has nothing to play yet.</p>
        </section>
      </>
    )
  }

  const fell = !!backtest.drawdown_time && backtest.max_drawdown_pct > 0
  const deepest = fell
    ? { go: () => goTo(indexAt(curve, backtest.drawdown_time!), `The deepest loss of the run: the test account was ${finePct(backtest.max_drawdown_pct, false)} under its earlier high.`) }
    : { why: trades.length === 0 ? 'The run made no trades, so the test account never fell.' : backtest.drawdown_time ? 'The test account never fell below an earlier high.' : 'This replay does not say when its deepest loss was.' }
  const totalDays = backtest.daily_ranges?.length || (backtest.day_index ? Object.keys(backtest.day_index).length : coveredDays(backtest))
  const flat = trades.length === 0
  const pickedTrade = picked !== null ? trades[picked] ?? null : null
  const moving = live !== null || stale
  const last = curve.length - 1

  return (
    <>
      <section className="studio-stage" aria-label="Replay" data-moving={live !== null || undefined}>
        <div className="studio-says" role="status" aria-live="polite">
          {error ? (
            <p className="studio-error">
              <span className="notice error" role="alert">The replay could not be calculated. {error}</span>
              <button type="button" className="btn line small" onClick={onRetry}>Try the replay again</button>
            </p>
          ) : rangeNote ? (
            <p className="small" data-testid="range-note">{rangeNote}</p>
          ) : stale ? (
            <p className="small" data-testid="replay-stale">
              <span className="studio-pencil-word">Replay out of date.</span> The trades and the result here are still {view!.days !== days ? `the ${label} replay` : `version ${view!.version}`}
              {busyText ? '; the new one is on its way.' : '.'}
            </p>
          ) : live !== null && count ? (
            <p className="small num" data-testid="live-count">
              {count.exact
                ? <>At <b>{drop}%</b> the condition would be met on <b>{count.days} of {plural(totalDays, 'day')}</b>. Let go to save it and replay the run.</>
                : <>At <b>{drop}%</b>, about <b>{count.days} of {plural(totalDays, 'day')}</b>, {count.how}. Let go to check.</>}
            </p>
          ) : (
            <p className="small num">
              {(viewPlan ?? plan).entry.op === 'now'
                ? <>This rule acts right away, so there is no condition to wait for.</>
                : <>The condition was met on <b>{backtest.trigger_days} of {plural(totalDays, 'day')}</b>.</>}{' '}
              {watch
                ? 'Watch only never places an order.'
                : flat
                  ? `The one run you would start ${side === 'buy' ? 'bought' : 'sold'} nothing.`
                  : backtest.holding_note
                    ? <span data-testid="holding-said">{backtest.holding_note}</span>
                    : `The one run you would start ${side === 'buy' ? 'bought' : 'sold'} ${times(counts!.entries)}${line ? ', where the price first crossed the pencil line' : ''}.`}
            </p>
          )}
        </div>

        <Strip backtest={backtest} plan={viewPlan ?? plan} stale={stale || live !== null} />

        <Stage
          points={curve}
          rule={rule}
          marks={marks}
          hits={hits}
          head={head}
          riding={riding}
          stale={stale}
          thinking={phase !== 'idle'}
          picked={picked}
          onPick={goToTrade}
          onScrub={scrub}
          label={`${symbol} price over ${label}${line ? ', with the rule line' : ''} and ${plural(marks.length, 'replayed trade')}`}
        >
          {pickedTrade && (
            <p className="studio-picked tiny" data-testid="picked-trade">
              <Mark kind="replay">Replayed trade {picked! + 1} of {trades.length}</Mark>{' '}
              {tradeVerb(pickedTrade)} {pickedTrade.quantity} {symbol} at {usd(pickedTrade.price)} on {utcStamp(pickedTrade.time)}, with a fee of {fineUsd(pickedTrade.fee)}.{' '}
              {reasonText(pickedTrade, viewPlan ?? plan)} <span className="quiet">Reason recorded by the replay: “{pickedTrade.reason}”.</span>
            </p>
          )}
          {!pickedTrade && landmark && !stale && <p className="studio-picked tiny" data-testid="landmark">{landmark}</p>}
        </Stage>

        <div className="studio-caption">
          <p className="tiny quiet">
            <Mark kind="replay">Replay, not a trade.</Mark>{' '}
            {frozen && (frozen.bound
              ? <>This is the replay version {view!.version} was confirmed on{frozen.at !== null && <>, frozen at {utcStamp(frozen.at)}</>}. </>
              : <>This is the 30-day replay saved with version {view!.version}{frozen.at !== null && <>, which was confirmed at {utcStamp(frozen.at)}</>}. </>)}
            Real {symbol} prices from {backtest.source}{backtest.interval ? `, ${backtest.interval === '1d' ? 'daily' : backtest.interval} bars` : ''},{' '}
            {utcDay(backtest.start)} to {utcDay(backtest.end - 1)} UTC. Test money only.
            {frozen && <> For a fresh window, <Link to={frozen.fresh}>challenge this strategy</Link>.</>}
          </p>
        </div>
      </section>

      <TimeMachine
        ref={machine}
        bars={curve}
        tradeBars={tradeBars}
        head={head}
        read={read}
        widths={widths}
        symbol={symbol}
        say={say}
        deepest={deepest}
        stale={stale}
        days={days}
        onDays={frozen ? null : onDays}
        onRest={setAt}
        onHand={hand}
      />

      {figures && createPortal(
        <div className="studio-figures" data-moving={live !== null || undefined}>
          <h2>{label === '1 year' ? 'The last year, replayed' : `The last ${label}, replayed`}</h2>
          <div className="studio-jumps" role="group" aria-label="Go to a moment">
            {(['best_day', 'worst_day'] as const).map((key) => {
              const date = backtest[key]
              const index = date ? dayEndIndex(backtest, date) : null
              return (
                <button
                  key={key}
                  type="button"
                  className="btn line small"
                  disabled={flat || stale || index === null}
                  onClick={() => goTo(index!, `The end of the ${key === 'best_day' ? 'best' : 'worst'} day for the test account, ${date}.`)}
                >
                  {key === 'best_day' ? 'Best day' : 'Worst day'}
                </button>
              )
            })}
            <button type="button" className="btn plain small" disabled={at >= last} onClick={() => goTo(last, null)}>Show the whole window</button>
            {flat && !stale && <span className="tiny quiet">The run made no trades, so there is no loss or best day to go to.</span>}
          </div>
          <DayByDay backtest={backtest} totalDays={totalDays} stale={stale} live={live !== null} drop={drop} count={count} label={label} onGo={goToDay} />
          <SingleRun backtest={backtest} plan={viewPlan ?? plan} stale={stale} picked={picked} onPick={goToTrade} />
          <Result backtest={backtest} plan={viewPlan ?? plan} stale={stale} asked={view!.days} label={label} totalDays={totalDays} />
          {moving && <p className="tiny quiet">These figures are of the rule as it was last replayed.</p>}
        </div>,
        figures,
      )}
    </>
  )
})

const given = <T,>(v: T | null | undefined): v is T => v !== null && v !== undefined

/**
 * The run's figures, beside the line: each with what it is a figure of, so the return on the money
 * the rule uses is never read as the effect on the whole account. Every value is the server's own;
 * one it did not send says so.
 */
const Strip = memo(function Strip({ backtest, plan, stale }: { backtest: Backtest; plan: Plan; stale: boolean }) {
  const watch = plan.mode === 'Watch'
  const budget = dollars(backtest.allocation_usd ?? plan.amount)
  const account = usd(backtest.initial_capital, 0)
  const fills = backtest.fill_count
  const trips = backtest.round_trip_count
  const none = 'not in this replay'
  return (
    <dl className="studio-strip num" data-testid="strip" data-stale={stale || undefined}>
      <div>
        <dt><span>Return on the {budget} it uses</span><abbr aria-hidden="true">On its {budget}</abbr></dt>
        <dd data-tone={given(backtest.allocation_return_pct) && backtest.allocation_return_pct < 0 ? 'loss' : undefined}>
          {watch ? 'none: watch only' : given(backtest.allocation_return_pct) ? finePct(backtest.allocation_return_pct) : none}
        </dd>
      </div>
      <div>
        <dt><span>Effect on the whole {account} test account</span><abbr aria-hidden="true">On the whole account</abbr></dt>
        <dd data-tone={Number(backtest.account_impact_usd) < 0 ? 'loss' : undefined}>
          {given(backtest.account_impact_usd) ? signedUsd(backtest.account_impact_usd) : none}
          {given(backtest.portfolio_return_pct) && <span> ({finePct(backtest.portfolio_return_pct)})</span>}
        </dd>
      </div>
      <div>
        <dt><span>Deepest loss of the account</span><abbr aria-hidden="true">Deepest loss</abbr></dt>
        <dd data-tone={backtest.max_drawdown_pct > 0 ? 'loss' : undefined}>
          {backtest.max_drawdown_pct > 0 ? `\u2212${finePct(backtest.max_drawdown_pct, false)}` : 'none'}
        </dd>
      </div>
      <div>
        <dt>Fills</dt>
        <dd>
          {given(fills) ? fills : none}
          {given(fills) && given(trips) && <span>{trips === 0 ? (fills > 0 ? ', still holding' : '') : `, ${plural(trips, 'round trip')}`}</span>}
        </dd>
      </div>
    </dl>
  )
})

const EMPTY: Backtest['curve'] = []
const NO_TRADES: Backtest['trades'] = []

/** With no replay to show yet, a pencil line still lies across the stage, breathing while one is on its way. */
function Waiting({ busy }: { busy: boolean }) {
  const line = useLine({ n: 48, breath: busy ? 5 : 0, seed: 11 })
  const box = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const lay = () => line.setTarget(segment([0, 60], [Math.max(40, el.clientWidth), 60], 48), { immediate: true })
    lay()
    const observer = new ResizeObserver(lay)
    observer.observe(el)
    return () => observer.disconnect()
  }, [line])
  return (
    <svg ref={box} className="studio-waiting" height={120} aria-hidden="true">
      <LinePath line={line} ink="rule" />
    </svg>
  )
}
