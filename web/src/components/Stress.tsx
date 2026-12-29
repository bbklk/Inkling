import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import type { StressResponse } from '@/api/lab'
import type { Plan } from '@/api/types'
import { ChoiceToken, NumberToken } from './Token'
import { duration, pct, usd } from '@/lib/format'
import { dollars, moveWords, outcomeWords, sortedScenarios, stressAt } from '@/lib/lab'

type Direction = 'falls' | 'rises'

const short = (value: string | number) => (Number(value) > 0 ? '+' : '') + dollars(Math.round(Number(value) * 100) / 100)

/**
 * The server's scenarios on one true scale, with a position the reader can drag.
 * Between two scenarios the figure is read off the straight line that joins them.
 */
export function Stress({ data, plan }: { data: StressResponse; plan: Plan }) {
  const steps = useMemo(() => sortedScenarios(data.scenarios), [data.scenarios])
  const lo = steps[0]?.change_pct ?? 0
  const hi = steps[steps.length - 1]?.change_pct ?? 0
  const clamp = (v: number) => Math.min(hi, Math.max(lo, Math.round(v)))
  // Start where the move works against the plan: a fall for a buy, a rise for a sale.
  const [move, setMove] = useState(() => clamp(plan.side === 'buy' ? -20 : 20))
  const [direction, setDirection] = useState<Direction>(move > 0 ? 'rises' : 'falls')
  const track = useRef<HTMLDivElement | null>(null)
  const dragging = useRef(false)

  if (steps.length === 0 || hi === lo) return <p className="empty">The server sent no scenarios for this plan, so there is nothing to work through yet.</p>

  const set = (next: number) => {
    const value = clamp(next)
    setMove(value)
    if (value !== 0) setDirection(value < 0 ? 'falls' : 'rises')
  }
  const turn = (to: Direction) => {
    setDirection(to)
    const size = Math.min(Math.abs(move), to === 'falls' ? -lo : hi)
    setMove(to === 'falls' ? -size : size)
  }
  const sized = (size: number) => set(direction === 'falls' ? -size : size)

  const at = (v: number) => ((v - lo) / (hi - lo)) * 100
  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = track.current!.getBoundingClientRect()
    set(lo + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (hi - lo))
  }
  const key = (e: KeyboardEvent<HTMLSpanElement>) => {
    const big = e.shiftKey ? 10 : 1
    const to = { ArrowLeft: move - big, ArrowDown: move - big, ArrowRight: move + big, ArrowUp: move + big, PageDown: move - 10, PageUp: move + 10, Home: lo, End: hi }[e.key]
    if (to === undefined) return
    e.preventDefault()
    set(to)
  }

  const reading = stressAt(steps, move)!
  const symbol = plan.symbol
  const amount = Number(plan.amount)
  const full = dollars(amount)
  const half = dollars(Math.round(amount * 50) / 100)
  const watching = plan.mode === 'Watch'
  const hurts = reading.full < 0
  const closes = plan.side === 'buy' ? 'sells' : 'buys back'
  const stopAt = plan.stop_pct ? (plan.side === 'buy' ? -plan.stop_pct : plan.stop_pct) : null
  const zeroInside = lo < 0 && hi > 0

  return (
    <div className="lab-stress">
      <p className="lab-say">
        If {symbol}{' '}
        <ChoiceToken
          value={direction}
          options={[{ value: 'falls', label: 'falls', disabled: lo >= 0 }, { value: 'rises', label: 'rises', disabled: hi <= 0 }]}
          label="Direction of the price move"
          onChange={turn}
        />{' '}
        <NumberToken
          value={Math.abs(move)}
          min={0}
          max={direction === 'falls' ? -lo : hi}
          step={1}
          perPx={0.2}
          format={(v) => `${v}%`}
          label="Size of the price move, in percent"
          onLive={sized}
          onCommit={sized}
        />
        {watching ? ' after a buy' : ''}, <span aria-live="polite" className="lab-outcome num">{outcomeWords(reading.full)} before any exit.</span>
      </p>
      <p className="lab-copy num">
        With half the amount, {half}, {outcomeWords(reading.half)}.
        {reading.between && <> This sits between two of the steps below, {pct(reading.between[0], 0)} and {pct(reading.between[1], 0)}, and is read off the line that joins them.</>}
      </p>
      <p className="lab-copy tiny quiet">Drag the number sideways, tap it to type, or drag the marker along the scale.</p>

      <div className="lab-scale">
        <div className="lab-scale-heads" aria-hidden="true">
          <span>Price move</span>
          <span>With all {full}</span>
          <span>With half, {half}</span>
        </div>
        <div
          className="lab-track"
          ref={track}
          onPointerDown={(e) => { if (e.button > 0) return; dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); fromPointer(e) }}
          onPointerMove={(e) => { if (dragging.current) fromPointer(e) }}
          onPointerUp={() => { dragging.current = false }}
          onPointerCancel={() => { dragging.current = false }}
        >
          <span className="lab-track-line" />
          {zeroInside && (
            <span className={`lab-track-fill ${hurts ? 'loss' : 'gain'}`} style={{ left: `${Math.min(at(0), at(move))}%`, width: `${Math.abs(at(move) - at(0))}%` }} />
          )}
          {steps.map((s) => <span key={s.change_pct} className="lab-tick" style={{ left: `${at(s.change_pct)}%` }} />)}
          {zeroInside && <span className="lab-tick zero" style={{ left: `${at(0)}%` }} />}
          {stopAt !== null && stopAt > lo && stopAt < hi && (
            <span className={`lab-stopmark${stopAt < 0 ? ' left' : ''}`} style={{ left: `${at(stopAt)}%` }}>
              <span>your {plan.stop_pct}% stop</span>
            </span>
          )}
          <span
            className="lab-marker"
            role="slider"
            tabIndex={0}
            style={{ left: `${at(move)}%` }}
            aria-label="Price move on the scale"
            aria-valuemin={lo}
            aria-valuemax={hi}
            aria-valuenow={move}
            aria-valuetext={`${symbol} ${moveWords(move)}: ${outcomeWords(reading.full)}`}
            onKeyDown={key}
          />
          <span className="lab-ticklabels num" aria-hidden="true">
            {steps.map((s) => <span key={s.change_pct} style={{ left: `${at(s.change_pct)}%` }}>{pct(s.change_pct, 0)}</span>)}
            {zeroInside && <span style={{ left: `${at(0)}%` }}>0%</span>}
          </span>
        </div>
        <ol className="lab-steps num">
          {steps.map((s) => (
            <li key={s.change_pct} style={{ '--at': `${at(s.change_pct)}%` } as CSSProperties} className={s.change_pct === move ? 'here' : undefined}>
              <span className="lab-step-move">{pct(s.change_pct, 0)}<span className="sr">: </span></span>
              <span className={Number(s.profit_loss) < 0 ? 'neg' : undefined}>{short(s.profit_loss)}<span className="sr"> with all {full}, </span></span>
              <span className="lab-step-half">{short(s.half_allocation)}<span className="sr"> with half</span></span>
            </li>
          ))}
        </ol>
      </div>

      <p className="notice pencil lab-caveat">
        <b>{data.label}.</b>{' '}
        In plain words: these figures assume the whole {full} is already in {symbol}, and leave out your exit, any stop and the fees.
        They are arithmetic on the amount, not a forecast and not a trade.
      </p>

      {watching ? (
        <p className="lab-copy">
          This plan only watches, so none of this money is at risk. These are the figures for the same {full} if the plan traded.
        </p>
      ) : (
        <>
          <p className="lab-copy" aria-live="polite">
            {hurts
              ? <>For this plan to lose that, {symbol} would have to {move < 0 ? 'fall' : 'rise'} {Math.abs(move)}% while the plan is holding it, and it holds for {duration(plan.exit_minutes)}.</>
              : reading.full > 0
                ? <>A move in that direction helps this plan. It is the other direction that hurts.</>
                : <>With no move there is nothing to gain or lose but the fees.</>}
          </p>
          <p className="lab-copy">
            {plan.stop_pct
              ? <>Your plan has a {plan.stop_pct}% stop. If it fills, it ends the trade near a {usd((amount * plan.stop_pct) / 100)} loss instead of riding a larger move. A stop is not guaranteed to fill at its level: in a fast move it can fill at a worse price.</>
              : <>Your plan has no stop. Nothing in it ends the trade early, so a move like this would run until the plan {closes} after {duration(plan.exit_minutes)}.</>}
          </p>
        </>
      )}
    </div>
  )
}
