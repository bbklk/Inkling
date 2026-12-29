import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import type { PortfolioContext, StressResponse } from '@/api/lab'
import type { Plan } from '@/api/types'
import { Mark } from './Mark'
import { duration, pct, plural, usd } from '@/lib/format'
import { dollars, moveWords, nearestStep, openingStep, outcomeWords, signed, sortedScenarios } from '@/lib/lab'
import { useTween } from '@/lib/motion'

/** The reader's own test portfolio as the server summarises it. It comes before any hypothetical row. */
function Portfolio({ context }: { context: PortfolioContext }) {
  const positions = typeof context.positions === 'number' ? context.positions : null
  const facts: [string, string][] = []
  if (context.equity != null) facts.push(['Equity', usd(context.equity)])
  if (context.cash != null) facts.push(['Cash', usd(context.cash)])
  if (context.net_exposure != null) facts.push(['Net exposure', usd(context.net_exposure)])
  if (context.gross_exposure != null) facts.push(['Gross exposure', usd(context.gross_exposure)])
  if (positions !== null) facts.push(['Open positions', String(positions)])
  if (!context.summary && facts.length === 0) return null
  return (
    <div className="lab-portfolio">
      <h3 className="lab-label">Your test portfolio now</h3>
      {context.summary && <p className="lab-copy num">{context.summary}</p>}
      {facts.length > 0 && (
        <dl className="lab-portfolio-facts num">
          {facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        </dl>
      )}
    </div>
  )
}

/**
 * The server's price moves on one true scale, with one marker the reader slides from step to
 * step. Every figure read out is one the server sent for that step.
 */
export function Stress({ data, plan }: { data: StressResponse; plan: Plan }) {
  const steps = useMemo(() => sortedScenarios(data.scenarios), [data.scenarios])
  const [at, setAt] = useState(() => openingStep(steps))
  const track = useRef<HTMLDivElement | null>(null)
  const dragging = useRef(false)

  const step = steps[Math.min(at, steps.length - 1)]
  const full = Number(step?.profit_loss ?? 0)
  const half = Number(step?.half_allocation ?? 0)
  // The figure runs to its new value when the reader moves the marker, and rests on the server's own.
  const shownFull = useTween(full)
  const shownHalf = useTween(half)

  const lo = steps[0]?.change_pct ?? 0
  const hi = steps[steps.length - 1]?.change_pct ?? 0
  if (!step || hi === lo) {
    return (
      <div className="lab-stress">
        {data.portfolio_context && <Portfolio context={data.portfolio_context} />}
        <p className="empty">No price moves came back for this plan, so there is nothing to work through yet.</p>
      </div>
    )
  }

  const where = (v: number) => ((v - lo) / (hi - lo)) * 100
  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = track.current!.getBoundingClientRect()
    setAt(nearestStep(steps, lo + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (hi - lo)))
  }
  const key = (e: KeyboardEvent<HTMLSpanElement>) => {
    const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, PageDown: at - 2, PageUp: at + 2, Home: 0, End: steps.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    setAt(Math.min(steps.length - 1, Math.max(0, to)))
  }

  const symbol = plan.symbol
  const amount = dollars(plan.amount)
  const move = step.change_pct
  const watching = plan.mode === 'Watch'
  const stopAt = plan.stop_pct ? (plan.side === 'buy' ? -plan.stop_pct : plan.stop_pct) : null
  const zero = lo < 0 && hi > 0 ? where(0) : null
  const closes = plan.side === 'buy' ? 'sells' : 'buys back'

  return (
    <div className="lab-stress">
      {data.portfolio_context && <Portfolio context={data.portfolio_context} />}

      <p className="lab-say">
        If {symbol} {moveWords(move)} while this plan held it, the {amount} it puts in would be{' '}
        <span className={`lab-outcome num${full < 0 ? ' neg' : ''}`}>{outcomeWords(shownFull)}</span>.
      </p>
      <p className="lab-copy num">
        With half the amount it would be {outcomeWords(shownHalf)}. <Mark kind="suggestion">{data.label}.</Mark>
      </p>
      <p className="sr" aria-live="polite">
        If {symbol} {moveWords(move)}, the {amount} would be {outcomeWords(full)}; with half the amount, {outcomeWords(half)}.
      </p>

      <div className="lab-scale">
        <div className="lab-scale-heads" aria-hidden="true">
          <span>If the price moved</span>
          <span>All {amount}</span>
          <span>Half of it</span>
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
          {zero !== null && (
            <span className={`lab-track-fill ${full < 0 ? 'loss' : 'gain'}`} style={{ left: `${Math.min(zero, where(move))}%`, width: `${Math.abs(where(move) - zero)}%` }} />
          )}
          {steps.map((s) => <span key={s.change_pct} className={`lab-tick${s.change_pct === 0 ? ' zero' : ''}`} style={{ left: `${where(s.change_pct)}%` }} />)}
          {stopAt !== null && stopAt > lo && stopAt < hi && (
            <span className={`lab-stopmark${stopAt < 0 ? ' left' : ''}`} style={{ left: `${where(stopAt)}%` }}>
              <span>your {plan.stop_pct}% stop</span>
            </span>
          )}
          <span
            className="lab-marker"
            role="slider"
            tabIndex={0}
            style={{ left: `${where(move)}%` }}
            aria-label={`If the price of ${symbol} moved by`}
            aria-valuemin={lo}
            aria-valuemax={hi}
            aria-valuenow={move}
            aria-valuetext={`${symbol} ${moveWords(move)}: ${outcomeWords(full)}`}
            onKeyDown={key}
          />
        </div>
        <ol className="lab-steps num">
          {steps.map((s, i) => (
            <li key={s.change_pct} style={{ '--at': `${where(s.change_pct)}%` } as CSSProperties} className={i === at ? 'here' : undefined}>
              <span className="lab-step-move">{pct(s.change_pct, 0)}<span className="sr">: </span></span>
              <span className={Number(s.profit_loss) < 0 ? 'neg' : undefined}>{signed(Number(s.profit_loss))}<span className="sr"> with all {amount}, </span></span>
              <span className="lab-step-half">{signed(Number(s.half_allocation))}<span className="sr"> with half</span></span>
            </li>
          ))}
        </ol>
      </div>
      <p className="lab-copy tiny quiet">
        Slide the marker, or focus it and use the arrow keys. It stops only on the {plural(steps.length, 'move')} worked out for this plan; nothing is estimated in between.
      </p>

      <div className="lab-stress-notes">
        <p className="lab-copy small">
          These rows are hypothetical. They assume the whole {amount} is already in {symbol} and leave out your exit, any stop and the fees.
          They are arithmetic on the amount, not a forecast and not a trade.
        </p>
        {watching ? (
          <p className="lab-copy small">This plan only watches, so none of this money is at risk. These are the figures for the same {amount} if the plan traded.</p>
        ) : (
          <p className="lab-copy small">
            {plan.stop_pct
              ? <>Your plan has a {plan.stop_pct}% stop, marked on the scale. If it fills, it ends the trade before a larger move. A stop is not guaranteed to fill at its level: in a fast move it can fill at a worse price.</>
              : <>Your plan has no stop. Nothing in it ends the trade early, so a move like this would run until the plan {closes} after {duration(plan.exit_minutes)}.</>}
          </p>
        )}
      </div>
    </div>
  )
}
