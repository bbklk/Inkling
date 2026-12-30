import { memo, type ReactNode } from 'react'
import type { Backtest, Plan } from '@/api/types'
import { Mark } from '@/components/Mark'
import { dollars, duration, pct, plural, usd, utcClock, utcDay, utcStamp } from '@/lib/format'
import { assumptionsAbout, countGaps, coveredDays, runCounts, summarise, tradeVerb } from '@/lib/replay'

const MINUS = '\u2212'
/** Tiny percentages keep enough digits to show which way they point. */
export const finePct = (v: number | null | undefined, signed = true) => pct(v, v && Math.abs(v) < 0.1 ? 4 : 2, signed)
export const signedUsd = (v: string | number | null | undefined) => (Number(v) > 0 ? '+' : '') + usd(v)
/** Fees on a small order are fractions of a cent, so amounts under a dollar keep four decimals. */
export const fineUsd = (v: string | number | null | undefined) => usd(v, Number(v) !== 0 && Math.abs(Number(v)) < 1 ? 4 : 2)
export const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)
const shortDay = (date: string) => date.slice(5)
const present = <T,>(v: T | null | undefined): v is T => v !== null && v !== undefined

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

/** First step: each UTC day judged on its own, whether or not anything was bought. */
export const DayByDay = memo(function DayByDay({ backtest, totalDays, stale, live, drop, count, label, onGo }: DayByDayProps) {
  const hits = backtest.daily_first_hits ?? []
  const moving = live || stale
  return (
    <div className="studio-step studio-days">
      <h3>Day by day</h3>
      <div>
        <p className="studio-lead num" aria-live="polite" data-testid="trigger-days" data-days={moving ? undefined : backtest.trigger_days}>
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
    </div>
  )
})

interface SingleRunProps { backtest: Backtest; plan: Plan; stale: boolean; picked: number | null; onPick: (index: number) => void }

/** Second step: the one run the reader would be authorising, what it traded, and why it did not trade more. */
export const SingleRun = memo(function SingleRun({ backtest, plan, stale, picked, onPick }: SingleRunProps) {
  const trades = backtest.trades
  const symbol = backtest.symbol ?? plan.symbol
  const legacyDay = plan.expires_at != null && !backtest.replay_entry_policy ? utcDay(backtest.start) : null
  const run = summarise(trades, plan.side)
  const counts = runCounts(backtest, plan.side)
  const acted = plan.side === 'buy' ? 'bought' : 'sold'
  const firstHit = (backtest.daily_first_hits ?? [])[0]

  let words: ReactNode
  if (plan.mode === 'Watch') {
    words = backtest.trigger_days > 0
      ? <>Watch only never places an order. You would have been told the first time{firstHit ? <> on {utcStamp(firstHit.signal_time)}</> : null}, and the test account stays in cash.</>
      : <>Watch only never places an order, and in this window there was nothing to tell you about.</>
  } else if (trades.length === 0 && backtest.trigger_days === 0) {
    words = <>The condition was never met, so the run would have {acted} nothing.</>
  } else if (trades.length === 0 && backtest.no_entry_reason) {
    words = <>The run {acted} nothing. {backtest.no_entry_reason}</>
  } else if (trades.length === 0 && legacyDay) {
    words = (
      <>
        Your rule is for one day only. The replay starts it on the first day of the window, {legacyDay}, and lets it end that midnight UTC.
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
          ? <>This rule enters in up to {plan.installments} parts. The run {acted} {times(counts.entries)}.</>
          : <>But this rule {plan.side === 'buy' ? 'buys' : 'sells'} once, so the run takes the first eligible entry{first ? <>, on {utcDay(first.time)}</> : null}.{backtest.trigger_days > 1 && <> The other {plural(backtest.trigger_days - 1, 'day')} it was met are not traded.</>}</>}
        {legacyDay && <> Because the rule is for one day only, the replay starts it on {legacyDay} and ends it that midnight UTC.</>}
        {backtest.replay_entry_policy === 'daily_until_first_entry' && <> Once activated, the actual rule expires at midnight UTC and does not renew.</>}
        {counts.open && <> The position was still open when the window ended, so it is valued at the last price.</>}
      </>
    )
  }

  return (
    <div className="studio-step studio-run" data-stale={stale || undefined}>
      <h3>The one run you would start</h3>
      <div>
        {stale ? <p className="studio-lead">Waiting for the new replay.</p> : <p className="studio-lead">{words}</p>}
        {!stale && backtest.holding_note && <p className="small quiet" data-testid="holding-note">{backtest.holding_note}</p>}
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
    </div>
  )
})

interface ResultProps { backtest: Backtest; plan: Plan; stale: boolean; asked: number; label: string; totalDays: number }

/** Third step: what that one run came to. Every percentage says in words what it is a percentage of. */
export const Result = memo(function Result({ backtest, plan, stale, asked, label, totalDays }: ResultProps) {
  const symbol = backtest.symbol ?? plan.symbol
  const counts = runCounts(backtest, plan.side)
  const last = backtest.curve[backtest.curve.length - 1]
  const pnl = Number(backtest.profit_loss)
  const gaps = countGaps(backtest.curve, backtest.interval)
  const covered = coveredDays(backtest)
  const entryWord = plan.side === 'buy' ? 'bought' : 'sold'
  const exitWord = plan.side === 'buy' ? 'sold' : 'bought back'
  const small = backtest.trigger_days > 0 && (backtest.trigger_days < 5 || counts.entries < 5)
  const fees = assumptionsAbout(backtest.assumptions, /fee|slippage/i)
  const fills = assumptionsAbout(backtest.assumptions, /next-open|completed bars/i)
  const reference = backtest.replay_reference
  const budget = dollars(plan.amount)
  const account = usd(backtest.initial_capital, 0)
  const split = present(backtest.fees) && present(backtest.slippage)
  const held = backtest.actual_hold_minutes ?? backtest.elapsed_hold_minutes
  const noClose = 'No position closed'

  const rows: [string, ReactNode, boolean?][] = []
  const row = (name: string, value: ReactNode, negative = false) => rows.push([name, value, negative])
  row('Profit or loss', signedUsd(backtest.profit_loss), pnl < 0)
  if (present(backtest.allocation_return_pct)) row(`Return on the ${budget} this rule uses`, finePct(backtest.allocation_return_pct), backtest.allocation_return_pct < 0)
  row(`Return on the whole ${account} test account`, finePct(backtest.total_return_pct), backtest.total_return_pct < 0)
  if (present(backtest.account_impact_usd)) {
    row(
      `Effect on the ${account} test account`,
      <>{signedUsd(backtest.account_impact_usd)}{present(backtest.account_impact_pp) && <> ({finePct(backtest.account_impact_pp).replace('%', '')} points)</>}</>,
      Number(backtest.account_impact_usd) < 0,
    )
  }
  if (present(backtest.portfolio_return_pct)) row('Return of the test account, idle cash included', finePct(backtest.portfolio_return_pct), backtest.portfolio_return_pct < 0)
  row(`Buying and holding, on the same ${account} account`, finePct(backtest.benchmark_return_pct), (backtest.benchmark_return_pct ?? 0) < 0)
  if (present(backtest.benchmark_price_return_pct)) row(`${symbol} itself, start of the window to its end`, finePct(backtest.benchmark_price_return_pct), backtest.benchmark_price_return_pct < 0)
  row('Deepest loss, below the account\u2019s earlier high', backtest.max_drawdown_pct > 0 ? MINUS + finePct(backtest.max_drawdown_pct, false) : 'None', backtest.max_drawdown_pct > 0)
  row('Fills', counts.fills)
  if (counts.closed !== null) row('Positions closed', counts.closed)
  row('Win rate, of closed positions', backtest.win_rate_pct == null ? noClose : pct(backtest.win_rate_pct, 0, false))
  row('Best closed position', backtest.best_trade == null ? noClose : signedUsd(backtest.best_trade), Number(backtest.best_trade) < 0)
  row('Worst closed position', backtest.worst_trade == null ? noClose : signedUsd(backtest.worst_trade), Number(backtest.worst_trade) < 0)
  if (split) {
    row('Fees', fineUsd(backtest.fees))
    row('Slippage, already inside the fill prices', fineUsd(backtest.slippage))
  }
  row(split ? 'Fees and slippage together' : 'Costs (fees and slippage)', usd(backtest.trading_costs))
  if (present(held)) {
    row('Held for', <>{duration(held)}{present(backtest.requested_hold_minutes) && backtest.requested_hold_minutes !== held && <>, {duration(backtest.requested_hold_minutes)} asked for</>}</>)
  }
  row('Time in the market, of the bars in the window', finePct(backtest.time_in_market_pct, false))
  row('Test money at the start', usd(backtest.initial_capital))
  row('Test money at the end', usd(backtest.final_value))

  return (
    <div className="studio-step studio-result" data-stale={stale || undefined} aria-busy={stale}>
      <h3>What that run came to</h3>
      <div>
        <p className="studio-lead result num" aria-live="polite" data-testid="result">
          {plan.mode === 'Watch' ? (
            <>Over the last {label} this would only have watched. Nothing is bought in watch only, so the test account stays at <b>{usd(backtest.final_value)}</b>.</>
          ) : backtest.trades.length === 0 ? (
            <>Over the last {label} this run would have {entryWord} nothing, so the test account stays at <b>{usd(backtest.final_value)}</b>.</>
          ) : (
            <>
              Over the last {label} that run would have {entryWord} {budget} of {symbol} {times(counts.entries)}
              {counts.exits > 0 ? <> and {exitWord} {times(counts.exits)}</> : <> and still be holding it</>}, ending at{' '}
              <b>{usd(backtest.final_value)}</b> from {usd(backtest.initial_capital)} of test money: <b className={pnl < 0 ? 'neg' : undefined}>{signedUsd(backtest.profit_loss)}</b>
              {present(backtest.allocation_return_pct) && <>, which is <b className={pnl < 0 ? 'neg' : undefined}>{finePct(backtest.allocation_return_pct)}</b> of the {budget} this rule uses</>}
              {' '}({finePct(backtest.total_return_pct)} of the whole {account} test account).{' '}
              {split
                ? <>That is after {fineUsd(backtest.fees)} in fees and {fineUsd(backtest.slippage)} in slippage, which the replay has already taken out.</>
                : <>That is after {usd(backtest.trading_costs)} of costs.</>}
            </>
          )}{' '}
          {last && (
            <>
              Simply buying {budget} of {symbol} at the start and holding it would have ended at {usd(last.benchmark)}
              {present(backtest.benchmark_price_return_pct) && <>, because {symbol} itself moved {finePct(backtest.benchmark_price_return_pct)}</>}.
            </>
          )}
          <small><Mark kind="replay">Replay, not a trade.</Mark> Past prices and test money. It says nothing certain about what happens next.</small>
        </p>

        <dl className="studio-ledger num">
          {rows.map(([name, value, negative]) => (
            <div key={name}><dt>{name}</dt><dd className={negative ? 'neg' : undefined}>{value}</dd></div>
          ))}
        </dl>

        <ul className="studio-facts small">
          {small && (
            <li data-testid="small-sample">
              <b>Small sample.</b>{' '}
              {plan.mode === 'Watch'
                ? <>{plural(backtest.trigger_days, 'day')} in {label} {backtest.trigger_days === 1 ? 'is' : 'are'} too few to judge a rule by.</>
                : <>{plural(backtest.trigger_days, 'day')} and {plural(counts.entries, 'entry', 'entries')} are too few to judge a rule by.</>}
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
          {fees.length > 0 && <li><b>Costs, as the replay counts them.</b> {fees.join(' ')}</li>}
          {fills.length > 0 && <li><b>Fills, as the replay makes them.</b> {fills.join(' ')}</li>}
        </ul>

        <details className="studio-details">
          <summary>More details</summary>
          <p>
            {label === '30 days' ? 'Thirty days' : `A window of ${label}`} is a short and recent stretch of one market. The condition was met on{' '}
            {plural(backtest.trigger_days, 'day')} out of {totalDays} and the run made {plural(counts.entries, 'entry', 'entries')}:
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
            Hold time asked for: {duration(plan.exit_minutes)}.{present(backtest.profit_loss_exact) && <> Profit or loss before rounding: {backtest.profit_loss_exact}.</>}
            {present(backtest.replay_version) && <> Replay format {backtest.replay_version}.</>} Data fingerprint {backtest.data_version.slice(0, 12)}.
          </p>
        </details>
      </div>
    </div>
  )
})
