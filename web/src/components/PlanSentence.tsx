import { createElement, Fragment, useMemo, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Condition, Mode, Plan } from '@/api/types'
import { ChoiceToken, NumberToken } from '@/components/Token'
import { duration, usd, utcStamp } from '@/lib/format'
import { addable, amountLimits, basisText, conditionText, EXITS, knobs, opNames } from '@/lib/plan'
import { addCondition, canAdd, isGroup, replaceAt, sentenceChange, testnetBar, tidy, TESTNET_MAX_HOLD, type Path, type Presence } from '@/lib/replay'

/** A number that is moving right now, and which control is moving it. */
export interface Live { value: number; from: 'sentence' | 'chart' }

/**
 * A change that is being written into the sentence where it stands. While `phase` is
 * 'strike' the sentence still reads as `before`, with the words that are about to go
 * struck through; in 'ink' it reads as the new plan and the new words are written in.
 */
export interface Rewrite { before: Plan; phase: 'strike' | 'ink' }

export interface PlanSentenceProps {
  plan: Plan
  /** A started version cannot be edited: the sentence is shown as plain ink. */
  locked: boolean
  /**
   * The moment a strategy starts. 'wait' keeps the highlights of the draft while the page
   * brings the sentence into view; 'play' lets them drain and the ink run through the words.
   */
  inking?: 'wait' | 'play' | null
  rewrite?: Rewrite | null
  /** The reader pressed a key in a sentence that is still being rewritten: show the end state now. */
  onSettle?: () => void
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

const dollars = (v: number) => `$${v.toLocaleString('en-US')}`
const percent = (v: number) => `${v}%`

const valueLabels: Partial<Record<Condition['op'], string>> = {
  drop: 'Drop that triggers the rule, in percent',
  bounce: 'Bounce off the low, in percent',
  below: 'Price to fall below, in dollars',
  above: 'Price to rise above, in dollars',
  rsi_below: 'RSI level',
  rsi_above: 'RSI level',
  rsi_recovery: 'RSI level to climb back above',
  volume: 'Volume compared with usual, in multiples',
}

const periodLabels: Partial<Record<Condition['op'], string>> = {
  rsi_below: 'RSI look-back, in bars',
  rsi_above: 'RSI look-back, in bars',
  rsi_recovery: 'RSI look-back, in bars',
  above_sma: 'Length of the average, in bars',
  breakout: 'Look-back for the high, in bars',
}

function uses(c: Condition, test: (c: Condition) => boolean): boolean {
  return test(c) || (c.children ?? []).some((k) => uses(k, test))
}

/** What happens to a stretch of the sentence in a rewrite: struck out, written in over what was there, or sketched in new. */
type Mark = 'out' | 'in' | 'new' | null

const joinedUp = (...parts: ReactNode[]) => createElement(Fragment, null, ...parts)

/**
 * The plan as one sentence whose values are its controls.
 *
 * Every word and every value is its own element, numbered in reading order, so that a
 * change can be struck through and written in exactly where it stands, and so that the
 * whole sentence can be inked from its first word to its last when the strategy starts.
 */
export function PlanSentence({ plan: current, locked, inking, rewrite, onSettle, live, onLive, onEdit, onMode }: PlanSentenceProps) {
  const striking = rewrite?.phase === 'strike'
  // While the old words are being struck the sentence still reads as it did.
  const plan = striking ? rewrite.before : current
  const change = useMemo(() => (rewrite ? sentenceChange(rewrite.before, current) : null), [rewrite, current])

  let i = 0
  const place = (): CSSProperties => ({ '--i': i++ }) as CSSProperties

  /** Plain words, each one on its own so it can be struck, sketched or inked by itself. */
  const say = (text: string): ReactNode =>
    joinedUp(...text.split(/(\s+)/).filter(Boolean).map((piece) => (/^\s+$/.test(piece) ? piece : <span className="studio-w" style={place()}>{piece}</span>)))

  /**
   * A value: a control in a draft, plain words once the version has started. A control is one
   * unbreakable box, and the browser may break the line on either side of such a box, so the
   * punctuation that touches it (`head` before, `tail` after) is tied to it.
   */
  const value = (text: string, control: () => ReactNode, tail = '', head = ''): ReactNode => {
    const before = head ? <span className="studio-w studio-t" style={place()}>{head}</span> : null
    const unit = locked ? <span className="studio-v" style={place()}>{text}</span> : <span className="studio-u" style={place()}>{control()}</span>
    const after = tail ? <span className="studio-w studio-t" style={place()}>{tail}</span> : null
    return before || after ? <span className="studio-nb">{before}{unit}{after}</span> : unit
  }

  /** A stretch of the sentence that a rewrite can mark as a whole. */
  const stretch = (mark: Mark, build: () => ReactNode): ReactNode => {
    const from = i
    const body = build()
    return <span className="studio-rw" data-rw={mark ?? undefined} style={{ '--i0': from } as CSSProperties}>{body}</span>
  }

  const swapped = (on: boolean | undefined): Mark => (on ? (striking ? 'out' : 'in') : null)
  const arriving = (p: Presence | undefined): Mark => (p === 'removed' ? 'out' : p === 'added' ? 'new' : null)

  const entry = (next: Condition | null) => onEdit({ entry: tidy(next ?? { op: 'now' }) })
  const onEntry = (path: Path, next: Condition) => entry(replaceAt(plan.entry, path, next))
  const plainDrop = plan.entry.op === 'drop'
  const how = change?.entry ?? null
  const moved = (path: Path, field: 'value' | 'period') => how?.kind === 'values' && how.moved.includes(`${path.join('.')}:${field}`)

  /**
   * One condition in words, with its numbers and choices as controls. `end` is the punctuation
   * that closes it, handed down so it stays with the last word or value.
   */
  const condition = (c: Condition, path: Path, end = ''): ReactNode => {
    const knob = knobs[c.op]
    const number = (tail = '') => {
      if (!knob?.value) return null
      const format = unitFormat(knob.value.unit)
      const shown = path.length === 0 && plainDrop && live?.from === 'chart' ? live.value : c.value ?? 0
      return stretch(swapped(moved(path, 'value')), () => value(format(shown), () => (
        <NumberToken
          value={shown}
          min={knob.value!.min}
          max={knob.value!.max}
          step={knob.value!.step}
          perPx={knob.value!.unit === '$' ? Math.max(1, (c.value ?? 0) * 0.002) : undefined}
          format={format}
          label={valueLabels[c.op] ?? opNames[c.op]}
          onLive={path.length === 0 && plainDrop ? (v) => onLive(v) : undefined}
          onCommit={(v) => onEntry(path, { ...c, value: v })}
        />
      ), tail))
    }
    const period = (tail: string, head = '') => {
      if (!knob?.period) return null
      return stretch(swapped(moved(path, 'period')), () => value(String(c.period ?? 14), () => (
        <NumberToken
          value={c.period ?? 14}
          min={knob.period!.min}
          max={knob.period!.max}
          step={knob.period!.step}
          format={String}
          label={periodLabels[c.op] ?? 'Look-back, in bars'}
          onCommit={(v) => onEntry(path, { ...c, period: v })}
        />
      ), tail, head))
    }
    const basis = (tail: string) => stretch(swapped(change?.basis), () => value(basisText[plan.basis], () => (
      <ChoiceToken
        value={plan.basis}
        label="Which price the drop is measured from"
        onChange={(basis) => onEdit({ basis })}
        options={[
          { value: 'utc_open', label: basisText.utc_open },
          // A fixed reference only exists when the idea recorded a price at the time it was written.
          { value: 'instruction', label: plan.reference ? basisText.instruction : `${basisText.instruction} (no price was recorded for this idea)`, disabled: !plan.reference && plan.basis !== 'instruction' },
        ]}
        display={basisText[plan.basis]}
      />
    ), tail))

    switch (c.op) {
      case 'now': return say(`right away${end}`)
      case 'drop': return joinedUp(say('if it drops '), number(), say(' from '), basis(end))
      case 'below': return joinedUp(say('if it falls below '), number(end))
      case 'above': return joinedUp(say('if it rises above '), number(end))
      case 'rsi_below': return joinedUp(say('if '), period(')', 'RSI('), say(' is below '), number(end))
      case 'rsi_above': return joinedUp(say('if '), period(')', 'RSI('), say(' is above '), number(end))
      case 'rsi_recovery': return joinedUp(say('once '), period(')', 'RSI('), say(' climbs back above '), number(end))
      case 'bounce': return joinedUp(say('once it bounces '), number(), say(` off its low${end}`))
      case 'above_sma': return joinedUp(say('once it closes above its '), period('-bar'), say(` average${end}`))
      case 'volume': return joinedUp(say('when volume runs '), number(), say(` its usual${end}`))
      case 'breakout': return joinedUp(say('when it breaks its '), period('-bar'), say(` high${end}`))
      case 'friday': return say(`on a Friday${end}`)
      case 'not': {
        const child = c.children?.[0]
        return child ? joinedUp(say('unless '), condition(child, [...path, 0], end)) : null
      }
      case 'all':
      case 'any': {
        const children = c.children ?? []
        return joinedUp(...children.map((child, k) => {
          const nested = child.op === 'all' || child.op === 'any'
          // A condition joined on or taken off is marked together with the word that joins it.
          const mark: Mark = path.length === 0 && how?.kind === 'members'
            ? (striking ? (how.removed.includes(k) ? 'out' : null) : how.added.includes(k) ? 'new' : null)
            : null
          return stretch(mark, () => joinedUp(
            k > 0 ? ' ' : null,
            k > 0 ? value(c.op === 'all' ? 'and' : 'or', () => (
              <ChoiceToken
                value={c.op as 'all' | 'any'}
                options={JOINS}
                label="Whether all of these conditions are needed, or any one of them"
                onChange={(op) => onEntry(path, { ...c, op })}
              />
            )) : null,
            k > 0 ? ' ' : null,
            nested ? say('(') : null,
            condition(child, [...path, k], (nested ? ')' : '') + (k === children.length - 1 ? end : '')),
          ))
        }))
      }
    }
  }

  const watch = plan.mode === 'Watch'
  const where = modeWords[plan.mode]
  const limits = amountLimits(plan.mode)
  const onTestnet = plan.mode === 'Testnet'
  const exits = EXITS.includes(plan.exit_minutes) ? EXITS : [...EXITS, plan.exit_minutes].sort((a, b) => a - b)
  // A stretch that is marked as a whole does not mark its values a second time.
  const within = (whole: Mark, own: Mark): Mark => (whole ? null : own)

  const openingMark = swapped(change?.opening)
  const opening = stretch(openingMark, () => (watch
    ? say(`Watch ${plan.symbol} and tell me `)
    : joinedUp(
      stretch(within(openingMark, swapped(change?.side)), () => value(plan.side === 'buy' ? 'Buy' : 'Sell', () => (
        <ChoiceToken value={plan.side} options={SIDES} label="Buy or sell" onChange={(side) => onEdit({ side })} />
      ))),
      ' ',
      stretch(within(openingMark, swapped(change?.amount)), () => value(dollars(Number(plan.amount)), () => (
        <NumberToken
          value={Number(plan.amount)}
          min={limits.min}
          max={limits.max}
          step={limits.step}
          perPx={limits.perPx}
          format={dollars}
          label="Amount, in dollars of test money"
          onCommit={(v) => onEdit({ amount: String(v) })}
        />
      ))),
      say(` of ${plan.symbol}${plan.installments > 1 ? ` in ${plan.installments} parts, ${plan.interval_days} days apart,` : ''} `),
    )))

  const rule = how?.kind === 'replaced' ? stretch(swapped(true), () => condition(plan.entry, [], '.')) : condition(plan.entry, [], '.')

  const exitMark = arriving(change?.exit)
  const hasStop = plan.stop_pct != null
  const hasTake = plan.take_pct != null
  /** ", or at a 3% loss": the comma belongs to the clause unless it has to stay with the value before it. */
  const clause = (mark: Mark, first: boolean, amount: number, word: string, control: () => ReactNode, inner: Mark) => stretch(mark, () => joinedUp(
    say(first ? ' or at a ' : ', or at a '),
    stretch(within(mark, inner), () => value(percent(amount), control)),
    say(` ${word}`),
  ))
  const exit = watch ? null : stretch(exitMark, () => joinedUp(
    stretch(within(exitMark, swapped(change?.side)), () => say(plan.side === 'buy' ? 'Sell after ' : 'Buy back after ')),
    stretch(within(exitMark, swapped(change?.hold)), () => value(duration(plan.exit_minutes), () => (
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
    ), hasStop || hasTake ? ',' : '.')),
    hasStop
      ? clause(within(exitMark, arriving(change?.stop)), true, plan.stop_pct!, 'loss', () => (
        <NumberToken value={plan.stop_pct!} min={0.5} max={50} step={0.5} format={percent} label="Stop loss, in percent" onCommit={(v) => onEdit({ stop_pct: v })} />
      ), swapped(change?.stop === 'changed'))
      : null,
    hasTake
      ? clause(within(exitMark, arriving(change?.take)), !hasStop, plan.take_pct!, 'gain', () => (
        <NumberToken value={plan.take_pct!} min={0.5} max={100} step={0.5} format={percent} label="Profit target, in percent" onCommit={(v) => onEdit({ take_pct: v })} />
      ), swapped(change?.take === 'changed'))
      : null,
    hasStop || hasTake ? say('.') : null,
    ' ',
  ))

  const venue = stretch(swapped(change?.where), () => joinedUp(
    say(where.lead),
    value(where.display, () => (
      <ChoiceToken
        value={plan.mode}
        label="Where it runs"
        onChange={onMode}
        options={[
          // The testnet is where a rule starts, never somewhere it can be moved to.
          ...(onTestnet ? [{ value: 'Testnet' as const, label: 'Testnet' }] : []),
          // Leaving the testnet cannot be taken back, so each way out says so before it is chosen.
          { value: 'Simulation', label: onTestnet ? 'Simulation (one way: it cannot come back to the testnet)' : 'Simulation' },
          { value: 'Watch', label: onTestnet ? 'Watch only (one way: it cannot come back to the testnet)' : 'Watch only' },
        ]}
        display={where.display}
      />
    ), where.tail.slice(0, 1)),
    say(where.tail.slice(1)),
  ))

  // A key pressed while the old words are still on screen would act on a value that is about to change.
  const hold = (e: KeyboardEvent) => {
    if (!striking || e.key === 'Tab') return
    e.preventDefault()
    e.stopPropagation()
    onSettle?.()
  }

  return (
    <div className="studio-sentence" data-rewriting={rewrite?.phase} data-inking={locked ? inking ?? undefined : undefined}>
      <p className="plan" data-testid="plan-sentence" data-travel="plan" style={{ '--n': Math.max(1, i) } as CSSProperties} onKeyDownCapture={hold}>
        {opening}{rule}{' '}{exit}{venue}
      </p>
    </div>
  )
}

/** Adding or removing a part of the rule: a few buttons beside the line for words, so each is one press. */
export function PlanParts({ plan, onEdit }: { plan: Plan; onEdit: (patch: Partial<Plan>) => void }) {
  const watch = plan.mode === 'Watch'
  const entry = (next: Condition | null) => onEdit({ entry: tidy(next ?? { op: 'now' }) })
  const members = plan.entry.op === 'all' || plan.entry.op === 'any' ? plan.entry.children ?? [] : []
  return (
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
      {members.length > 0 && (
        <label className="chip on studio-add">
          <span>Remove a condition</span>
          <select
            aria-label="Remove a condition"
            value=""
            onChange={(e) => { if (e.target.value !== '') entry(replaceAt(plan.entry, [Number(e.target.value)], null)) }}
          >
            <option value="" disabled>Choose a condition to remove</option>
            {members.map((child, k) => (
              <option key={k} value={k}>{conditionText(child, plan.basis).replace(/^(if|once|when) /, '')}</option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}

export interface PlanNotesProps {
  plan: Plan
  /** The sentence can be changed right now. A started version only keeps the notes that explain its words. */
  editable: boolean
  /** The reader's own words, to start a new idea from. */
  idea: string
  /** Whether those words could become a testnet order, as far as the server has said. Unknown while it has not. */
  testnetIdea?: boolean | null
}

/** What the reader needs to know to use the sentence, and what this particular rule cannot do. */
export function PlanNotes({ plan, editable, idea, testnetIdea }: PlanNotesProps) {
  const onTestnet = plan.mode === 'Testnet'
  const barred = testnetBar(plan)
  const limits = amountLimits('Testnet')
  const fresh = `/home?idea=${encodeURIComponent(idea)}`
  return (
    <ul className="studio-notes tiny quiet">
      {editable && <li>Drag a highlighted number sideways, or click it to type. Each change is saved as a new version and replayed.</li>}
      {editable && onTestnet && (
        <li data-testid="testnet-way">
          On the testnet an order is ${limits.min}–{limits.max} of ETH, held for {duration(TESTNET_MAX_HOLD)} at most.
          Moving this rule to a simulation or to watch only is one way: it cannot come back onto the testnet.
        </li>
      )}
      {editable && !onTestnet && (
        <li data-testid="testnet-way">
          {barred
            ? <>{barred} </>
            : <>The testnet is not offered here: a rule saved as a simulation or as watch only can never become a testnet order. </>}
          {barred || testnetIdea === false
            ? <>A testnet order starts as a new idea, and it takes a plain ETH order. <Link to="/home">Write a new idea</Link>.</>
            : <Link to={fresh}>Start a new testnet idea from your words</Link>}
        </li>
      )}
      {plan.expires_at != null && <li>This rule is for one day: it stops looking at {utcStamp(plan.expires_at)}.</li>}
      {plan.basis === 'instruction' && plan.reference && (
        <li>The fixed reference price is {usd(plan.reference)}{plan.reference_time != null && <>, recorded {utcStamp(plan.reference_time)}</>}.</li>
      )}
      {uses(plan.entry, (c) => c.op === 'rsi_below' || c.op === 'rsi_above' || c.op === 'rsi_recovery') && (
        <li>RSI is a 0 to 100 gauge of recent rises against recent falls. Under 30 is usually read as sold too hard.</li>
      )}
      {uses(plan.entry, (c) => !isGroup(c) && Boolean(knobs[c.op]?.period)) && (
        <li>A bar is one step of the price history: 15 minutes for ETH and BTC, one day for stocks and funds.</li>
      )}
    </ul>
  )
}
