import { Fragment, type ReactNode } from 'react'
import type { Condition, Mode, Plan } from '@/api/types'
import { ChoiceToken, NumberToken } from '@/components/Token'
import { duration, usd, utcStamp } from '@/lib/format'
import { addable, amountLimits, basisText, conditionText, EXITS, exitText, knobs, opNames, planText } from '@/lib/plan'
import { addCondition, canAdd, isGroup, replaceAt, testnetBar, tidy, TESTNET_MAX_HOLD, type Path } from '@/lib/replay'

/** A number that is moving right now, and which control is moving it. */
export interface Live { value: number; from: 'sentence' | 'chart' }

export interface PlanSentenceProps {
  plan: Plan
  /** A started version cannot be edited: the sentence is shown as plain ink. */
  locked: boolean
  live: Live | null
  onLive: (value: number | null) => void
  /** Every change is a partial plan. The caller saves it as a new version. */
  onEdit: (patch: Partial<Plan>) => void
  /** Where it runs is its own kind of change: the caller decides what else has to move with it. */
  onMode: (mode: Mode) => void
}

const STOP_SEED = 3
const TAKE_SEED = 5

const SIDES = [{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }] as const
const JOINS = [{ value: 'all', label: 'and' }, { value: 'any', label: 'or' }] as const

const modeWords: Record<Mode, { lead: string; display: string; tail: string }> = {
  Testnet: { lead: 'Run it on ', display: 'the Hyperliquid testnet', tail: ', with test money.' },
  Simulation: { lead: 'Run it as ', display: 'a simulation', tail: ', with test money.' },
  Watch: { lead: 'This is ', display: 'watch only', tail: ': no order is placed.' },
}

const unitFormat = (unit: '%' | '$' | '×' | '') => (v: number) =>
  unit === '%' ? `${v}%` : unit === '$' ? usd(v, 0) : unit === '×' ? `${v}×` : String(v)

const valueLabels: Partial<Record<Condition['op'], string>> = {
  drop: 'Drop that triggers the rule, in percent',
  bounce: 'Bounce off the low, in percent',
  below: 'Price to fall below, in dollars',
  above: 'Price to rise above, in dollars',
  rsi_below: 'RSI level',
  rsi_recovery: 'RSI level to climb back above',
  volume: 'Volume compared with usual, in multiples',
}

const periodLabels: Partial<Record<Condition['op'], string>> = {
  rsi_below: 'RSI look-back, in bars',
  rsi_recovery: 'RSI look-back, in bars',
  above_sma: 'Length of the average, in bars',
  breakout: 'Look-back for the high, in bars',
}

function uses(c: Condition, test: (c: Condition) => boolean): boolean {
  return test(c) || (c.children ?? []).some((k) => uses(k, test))
}

interface WordsProps {
  c: Condition
  path: Path
  plan: Plan
  /** Set only for the single drop of a plain drop rule, which the chart can also move. */
  live: Live | null
  onLive?: (value: number | null) => void
  onEntry: (path: Path, next: Condition) => void
  onBasis: (basis: Plan['basis']) => void
}

/** One condition in words, with its numbers and choices as controls. */
function Words({ c, path, plan, live, onLive, onEntry, onBasis }: WordsProps): ReactNode {
  const knob = knobs[c.op]
  const value = knob?.value ? (
    <NumberToken
      value={live?.from === 'chart' ? live.value : c.value ?? 0}
      min={knob.value.min}
      max={knob.value.max}
      step={knob.value.step}
      perPx={knob.value.unit === '$' ? Math.max(1, (c.value ?? 0) * 0.002) : undefined}
      format={unitFormat(knob.value.unit)}
      label={valueLabels[c.op] ?? opNames[c.op]}
      onLive={onLive ? (v) => onLive(v) : undefined}
      onCommit={(v) => onEntry(path, { ...c, value: v })}
    />
  ) : null
  const period = knob?.period ? (
    <NumberToken
      value={c.period ?? 14}
      min={knob.period.min}
      max={knob.period.max}
      step={knob.period.step}
      format={String}
      label={periodLabels[c.op] ?? 'Look-back, in bars'}
      onCommit={(v) => onEntry(path, { ...c, period: v })}
    />
  ) : null

  switch (c.op) {
    case 'now': return 'right away'
    case 'drop':
      return (
        <>
          if it drops {value} from{' '}
          <ChoiceToken
            value={plan.basis}
            label="Which price the drop is measured from"
            onChange={onBasis}
            options={[
              { value: 'utc_open', label: basisText.utc_open },
              // A fixed reference only exists when the idea recorded a price at the time it was written.
              { value: 'instruction', label: plan.reference ? basisText.instruction : `${basisText.instruction} (no price was recorded for this idea)`, disabled: !plan.reference && plan.basis !== 'instruction' },
            ]}
            display={basisText[plan.basis]}
          />
        </>
      )
    case 'below': return <>if it falls below {value}</>
    case 'above': return <>if it rises above {value}</>
    case 'rsi_below': return <>if RSI({period}) is below {value}</>
    case 'rsi_recovery': return <>once RSI({period}) climbs back above {value}</>
    case 'bounce': return <>once it bounces {value} off its low</>
    case 'above_sma': return <>once it closes above its {period}-bar average</>
    case 'volume': return <>when volume runs {value} its usual</>
    case 'breakout': return <>when it breaks its {period}-bar high</>
    case 'friday': return 'on a Friday'
    case 'not': {
      const child = c.children?.[0]
      return child ? <>unless <Words c={child} path={[...path, 0]} plan={plan} live={null} onEntry={onEntry} onBasis={onBasis} /></> : null
    }
    case 'all':
    case 'any':
      return (c.children ?? []).map((child, i) => {
        const nested = child.op === 'all' || child.op === 'any'
        return (
          <Fragment key={i}>
            {i > 0 && (
              <>
                {' '}
                <ChoiceToken
                  value={c.op as 'all' | 'any'}
                  options={JOINS}
                  label="Whether all of these conditions are needed, or any one of them"
                  onChange={(op) => onEntry(path, { ...c, op })}
                />{' '}
              </>
            )}
            {nested && '('}
            <Words c={child} path={[...path, i]} plan={plan} live={null} onEntry={onEntry} onBasis={onBasis} />
            {nested && ')'}
          </Fragment>
        )
      })
  }
}

/**
 * The plan as one sentence whose values are its controls. Structure (adding or removing
 * a part of the rule) sits in the row underneath so every target is thumb-sized.
 */
export function PlanSentence({ plan, locked, live, onLive, onEdit, onMode }: PlanSentenceProps) {
  const watch = plan.mode === 'Watch'
  const where = modeWords[plan.mode]

  if (locked) {
    return (
      <div className="studio-sentence">
        <p className="plan" data-testid="plan-sentence">
          {planText(plan)}{!watch && <> {exitText(plan)}.</>} {where.lead}{where.display}{where.tail}
        </p>
      </div>
    )
  }

  const limits = amountLimits(plan.mode)
  const plainDrop = plan.entry.op === 'drop'
  const entry = (next: Condition | null) => onEdit({ entry: tidy(next ?? { op: 'now' }) })
  const onEntry = (path: Path, next: Condition) => entry(replaceAt(plan.entry, path, next))
  const members = plan.entry.op === 'all' || plan.entry.op === 'any' ? plan.entry.children ?? [] : []
  const exits = EXITS.includes(plan.exit_minutes) ? EXITS : [...EXITS, plan.exit_minutes].sort((a, b) => a - b)
  const onTestnet = plan.mode === 'Testnet'
  const barred = testnetBar(plan)

  return (
    <div className="studio-sentence">
      <p className="plan" data-testid="plan-sentence">
        {watch ? (
          <>Watch {plan.symbol} and tell me </>
        ) : (
          <>
            <ChoiceToken value={plan.side} options={SIDES} label="Buy or sell" onChange={(side) => onEdit({ side })} />{' '}
            <NumberToken
              value={Number(plan.amount)}
              min={limits.min}
              max={limits.max}
              step={limits.step}
              perPx={limits.perPx}
              format={(v) => `$${v.toLocaleString('en-US')}`}
              label="Amount, in dollars of test money"
              onCommit={(v) => onEdit({ amount: String(v) })}
            />{' '}
            of {plan.symbol}
            {plan.installments > 1 && <> in {plan.installments} parts, {plan.interval_days} days apart,</>}{' '}
          </>
        )}
        <Words
          c={plan.entry}
          path={[]}
          plan={plan}
          live={plainDrop ? live : null}
          onLive={plainDrop ? onLive : undefined}
          onEntry={onEntry}
          onBasis={(basis) => onEdit({ basis })}
        />
        .{' '}
        {!watch && (
          <>
            {plan.side === 'buy' ? 'Sell' : 'Buy back'} after{' '}
            <ChoiceToken
              value={String(plan.exit_minutes)}
              label="How long the position is held"
              onChange={(m) => onEdit({ exit_minutes: Number(m) })}
              options={exits.map((m) => ({
                value: String(m),
                label: onTestnet && m > TESTNET_MAX_HOLD ? `${duration(m)} (longer than the testnet allows)` : duration(m),
                disabled: onTestnet && m > TESTNET_MAX_HOLD,
              }))}
              display={duration(plan.exit_minutes)}
            />
            {plan.stop_pct != null && (
              <>
                , or at a{' '}
                <NumberToken value={plan.stop_pct} min={0.5} max={50} step={0.5} format={(v) => `${v}%`} label="Stop loss, in percent" onCommit={(v) => onEdit({ stop_pct: v })} />{' '}
                loss
              </>
            )}
            {plan.take_pct != null && (
              <>
                , or at a{' '}
                <NumberToken value={plan.take_pct} min={0.5} max={100} step={0.5} format={(v) => `${v}%`} label="Profit target, in percent" onCommit={(v) => onEdit({ take_pct: v })} />{' '}
                gain
              </>
            )}
            .{' '}
          </>
        )}
        {where.lead}
        <ChoiceToken
          value={plan.mode}
          label="Where it runs"
          onChange={onMode}
          options={[
            // The testnet is only offered to a plan it can take; the notes below say why when it is not.
            ...(onTestnet || barred === null ? [{ value: 'Testnet' as const, label: 'Testnet' }] : []),
            { value: 'Simulation', label: 'Simulation' },
            { value: 'Watch', label: 'Watch only' },
          ]}
          display={where.display}
        />
        {where.tail}
      </p>

      <div className="studio-parts" role="group" aria-label="Add or remove parts of the rule">
        {!watch && (plan.stop_pct == null
          ? <button type="button" className="chip" onClick={() => onEdit({ stop_pct: STOP_SEED })}>Add a stop loss</button>
          : <button type="button" className="chip on" onClick={() => onEdit({ stop_pct: null })}>Remove the stop loss</button>)}
        {!watch && (plan.take_pct == null
          ? <button type="button" className="chip" onClick={() => onEdit({ take_pct: TAKE_SEED })}>Add a profit target</button>
          : <button type="button" className="chip on" onClick={() => onEdit({ take_pct: null })}>Remove the profit target</button>)}
        {canAdd(plan.entry) && (
          <label className="chip studio-add">
            <span>Add a condition</span>
            <select
              aria-label="Add a condition"
              value=""
              onChange={(e) => {
                const item = addable.find((a) => a.op === e.target.value)
                if (item) entry(addCondition(plan.entry, item.seed))
              }}
            >
              <option value="" disabled>Choose a condition to add</option>
              {addable.map((a) => <option key={a.op} value={a.op}>{opNames[a.op]}</option>)}
            </select>
          </label>
        )}
        {members.map((child, i) => (
          <button key={i} type="button" className="chip on" onClick={() => entry(replaceAt(plan.entry, [i], null))}>
            Remove “{conditionText(child, plan.basis).replace(/^(if|once|when) /, '')}”
          </button>
        ))}
      </div>

      <ul className="studio-notes tiny quiet">
        <li>Drag a highlighted number sideways, or tap it to type. Each change is saved as a new version and replayed.</li>
        {onTestnet && <li>On the testnet an order is ${amountLimits('Testnet').min}–{amountLimits('Testnet').max} of ETH and is held for {duration(TESTNET_MAX_HOLD)} at most.</li>}
        {!onTestnet && barred && <li data-testid="testnet-bar">{barred}</li>}
        {plan.expires_at != null && <li>This rule is for one day: it stops looking at {utcStamp(plan.expires_at)}.</li>}
        {plan.basis === 'instruction' && plan.reference && (
          <li>The fixed reference price is {usd(plan.reference)}{plan.reference_time != null && <>, recorded {utcStamp(plan.reference_time)}</>}.</li>
        )}
        {uses(plan.entry, (c) => c.op === 'rsi_below' || c.op === 'rsi_recovery') && (
          <li>RSI is a 0 to 100 gauge of recent rises against recent falls. Under 30 is usually read as sold too hard.</li>
        )}
        {uses(plan.entry, (c) => !isGroup(c) && Boolean(knobs[c.op]?.period)) && (
          <li>A bar is one step of the price history: 15 minutes for ETH and BTC, one day for stocks and funds.</li>
        )}
      </ul>
    </div>
  )
}
