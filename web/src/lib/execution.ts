/**
 * Pure logic for confirming and running a strategy: the confirmation key, what a refusal
 * means, what was agreed, how far the price is from the trigger, which actions a state
 * accepts, which records are new on screen, and how the server's records read in plain words.
 */
import type {
  Activity, Condition, ExecutionEventFields, ExplanationResponse, Fill, LastCheck, Mode, Money, Order, Plan, Portfolio, Position, Readiness, Strategy, UTC, WhyEvidence,
} from '@contract'
import type { Pt } from './line'
import type { SignatureSpec } from './signature'
import type { MarkKind } from '@/components/Mark'
import { conditionText, describeDiff, exitText } from './plan'
import { dollars, usd, utcClockSeconds, utcDay, utcStamp } from './format'
import { modeMark, modeName } from './status'

/** One recorded event from either feed: the account's activity, or one strategy's own trail in an explanation. */
export interface Recorded extends ExecutionEventFields { cursor?: number; time: UTC; type: string; strategy_id?: string; version?: number; [field: string]: unknown }

// ── Formatting ──────────────────────────────────────────────────────────────

/** Fees on a $20 order are fractions of a cent, so small amounts keep four decimals. */
export function money(value: Money | number | null | undefined): string {
  const n = Number(value)
  return usd(value, Number.isFinite(n) && n !== 0 && Math.abs(n) < 1 ? 4 : 2)
}

/** 2026-12-29 14:32:07 UTC */
export const stamp = (t: UTC) => `${utcDay(t)} ${utcClockSeconds(t)}`

/** "9 hours 12 minutes", "45 seconds". Two units at most, so it stays readable while it ticks. */
export function span(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? '' : 's'}`
  if (s < 60) return unit(s, 'second')
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d) return h ? `${unit(d, 'day')} ${unit(h, 'hour')}` : unit(d, 'day')
  if (h) return m ? `${unit(h, 'hour')} ${unit(m, 'minute')}` : unit(h, 'hour')
  return unit(m, 'minute')
}

/** "3 seconds ago". Clocks differ a little between the browser and the server, so it never goes negative. */
export const ago = (t: UTC, now: number) => `${span(now - t)} ago`

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const modeOf = (value: unknown): Mode | undefined => (value === 'Simulation' || value === 'Testnet' || value === 'Watch' ? value : undefined)

// ── What is being agreed ────────────────────────────────────────────────────

export const modeNote: Record<Mode, string> = {
  Simulation: 'Test money, no exchange. Fills are simulated at the live price.',
  Testnet: 'A real order on an exchange test network, paid with test funds. Never real money.',
  Watch: 'Nothing will be bought. You get an alert in your activity when the condition is met.',
}

/** The price a drop is measured from, as the server fixes it: the day's open, or the quote taken with the instruction. */
export const referenceName = (plan: Plan) => (plan.basis === 'instruction' ? 'the price when you gave the instruction' : 'today\u2019s UTC open')

/** True when any part of the rule measures a move from the reference price. */
export function usesReference(c: Condition): boolean {
  return c.op === 'drop' || (c.children ?? []).some(usesReference)
}

export interface SheetRow { key: string; label: string; value: string; note?: string; mark?: MarkKind }

/**
 * Every fact of a plan, one per line. The review lists these before confirming and the
 * record of what was agreed lists the same lines afterwards, from the plan the server stored.
 */
export function sheetRows(plan: Plan): SheetRow[] {
  const testnet = plan.mode === 'Testnet'
  const watch = plan.mode === 'Watch'
  const each = plan.installments > 1 ? Number(plan.amount) / plan.installments : null
  const reference = !usesReference(plan.entry) ? 'Not used by this trigger'
    : plan.basis === 'instruction'
      ? `${plan.reference ? usd(plan.reference) : 'The price'}, fixed when you gave the instruction${plan.reference_time ? ` (${utcStamp(plan.reference_time)})` : ''}`
      : 'The UTC open: the price at 00:00 UTC on the day it is checked'
  const rows: SheetRow[] = [
    { key: 'asset', label: 'Asset', value: plan.symbol },
    { key: 'instrument', label: 'Instrument', value: testnet ? `${plan.symbol} perpetual on the Hyperliquid testnet` : watch ? 'None. Watch only' : `Simulated ${plan.symbol}, no exchange` },
  ]
  if (watch) rows.push({ key: 'orders', label: 'Orders', value: 'None. Nothing will be bought or sold' })
  else {
    rows.push(
      { key: 'direction', label: 'Direction', value: plan.side === 'buy' ? 'Long: buy first, sell at the exit' : 'Short: sell first, buy back at the exit' },
      { key: 'size', label: 'Size', value: `${usd(plan.amount)} of ${testnet ? 'test funds' : 'test money'}${each ? `, ${usd(each)} per entry` : ''}` },
      { key: 'leverage', label: 'Leverage', value: '1×, fixed' },
    )
  }
  rows.push(
    { key: 'trigger', label: 'Trigger', value: cap(conditionText(plan.entry, plan.basis)) },
    { key: 'reference', label: 'Reference', value: reference },
    { key: 'expires', label: 'Expires', value: plan.expires_at ? utcStamp(plan.expires_at) : 'Does not expire' },
  )
  if (!watch) {
    rows.push(
      { key: 'entries', label: 'Maximum entries', value: `${plan.installments}${plan.installments > 1 ? `, one every ${plan.interval_days} day${plan.interval_days === 1 ? '' : 's'}` : ''}` },
      { key: 'exit', label: 'Exit', value: exitText(plan) },
    )
  }
  rows.push({ key: 'mode', label: 'Runs on', value: modeName[plan.mode], note: modeNote[plan.mode], mark: modeMark(plan.mode) })
  return rows
}

export interface Agreement {
  version: number
  at: UTC
  /** The plan exactly as the server stored it with the confirmation. */
  plan: Plan
  leverage: number
  /** The 30-day replay the plan was judged on. Confirmations stored before the server kept it have none. */
  replay: { start: UTC; end: UTC; data_version: string } | null
}

type Confirmed = Pick<Strategy, 'confirmation' | 'version'>

/** What the reader confirmed for the version that is running, or null for a draft. */
export function agreement(strategy: Confirmed): Agreement | null {
  const c = strategy.confirmation
  if (!c || typeof c.confirmed_at !== 'number' || !c.plan || c.version !== strategy.version) return null
  return {
    version: c.confirmed_version,
    at: c.confirmed_at,
    plan: c.plan,
    leverage: c.leverage,
    replay: c.replay ? { start: c.replay.start, end: c.replay.end, data_version: c.replay.data_version } : null,
  }
}

export const confirmedAt = (strategy: Confirmed): UTC | null => agreement(strategy)?.at ?? null

/** "You agreed to version 3 at 15:14:34 UTC", with the date once it is no longer today. */
export const agreedLine = (a: Agreement, now: UTC) =>
  `You agreed to version ${a.version} at ${utcClockSeconds(a.at)}${utcDay(a.at) !== utcDay(now) ? ` on ${utcDay(a.at)}` : ''}`

/** "2026-11-29 to 2026-12-28": the end the server sends is the first second after the window. */
export const windowDays = (start: UTC, end: UTC) => `${utcDay(start)} to ${utcDay(Math.max(start, end - 1))}`

// ── Confirming ──────────────────────────────────────────────────────────────

type Store = Pick<Storage, 'getItem' | 'setItem'>

/**
 * One key per strategy and version. It is derived from both, so a double click, a retry
 * after a lost response and a reload all send the same key and the server starts the
 * version at most once. The key is kept in session storage so the value sent first stays
 * the value sent on every later attempt from this tab.
 */
export function confirmationKey(strategyId: string, version: number, store?: Store | null): string {
  const slot = `inkling.confirm.${strategyId}.${version}`
  const keep = store === undefined ? sessionStore() : store
  try {
    const kept = keep?.getItem(slot)
    if (kept && kept.length >= 8 && kept.length <= 120) return kept
  } catch { /* storage can be blocked; the derived key is the same anyway */ }
  const key = `confirm-${strategyId}-v${version}`.slice(0, 120)
  try { keep?.setItem(slot, key) } catch { /* see above */ }
  return key
}

function sessionStore(): Store | null {
  try { return globalThis.sessionStorage ?? null } catch { return null }
}

export type RefusalKind = 'readiness' | 'version' | 'replay' | 'old-replay' | 'expired' | 'cooldown' | 'stale' | 'in-use' | 'origin' | 'limits' | 'signed-out' | 'other'

export interface Refusal {
  kind: RefusalKind
  title: string
  next: string
  /** Fresh readiness from the server, when that is why it refused. */
  readiness?: Readiness
  /** What the server itself said, word for word, when it said anything. */
  said?: string
}

/**
 * What a refused confirmation means and what to do next. The server answers 409 with either
 * fresh execution readiness or one of a few fixed messages.
 */
export function refusal(status: number, detail: unknown, fallback: string): Refusal {
  const said = text(detail).trim()
  const read = classify(status, detail, fallback)
  return said ? { ...read, said } : read
}

function classify(status: number, detail: unknown, fallback: string): Refusal {
  if (detail && typeof detail === 'object' && 'execution_readiness' in detail) {
    const readiness = (detail as { execution_readiness: Readiness }).execution_readiness
    return { kind: 'readiness', title: 'The testnet was checked again just now and cannot take this order.', next: 'Nothing was started. Check again later, or choose where to run it below.', readiness }
  }
  const said = text(detail)
  if (status === 401) return { kind: 'signed-out', title: 'Your session has ended.', next: 'Log in again. Your draft and its replay are saved.' }
  if (/reload the latest version/i.test(said)) return { kind: 'version', title: 'This strategy changed somewhere else, so this is no longer the latest version.', next: 'Nothing was started. Load the latest version and review it again.' }
  if (/replay the exact current plan/i.test(said)) return { kind: 'old-replay', title: 'The 30-day replay of this version is older than the server accepts.', next: 'Nothing was started. A version is started only against a replay of exactly this plan made under the server\u2019s current replay rules, and that replay is then kept with your confirmation. This version needs a fresh replay first; changing anything in the rule also makes a new version with its own.' }
  if (/replay and confirm this version/i.test(said)) return { kind: 'replay', title: 'This version cannot be started as it stands.', next: 'It needs a 30-day replay of exactly this version, and a version can only be started once. Load the latest state to see which applies.' }
  if (/immediate order proposal expired/i.test(said)) return { kind: 'stale', title: 'The price this buy-now order was drafted at is more than 15 minutes old.', next: 'Nothing was sent. Change anything in the rule to make a fresh version, replay it and confirm within 15 minutes.' }
  if (/^expired$/i.test(said)) return { kind: 'expired', title: 'The deadline in this rule has already passed.', next: 'Nothing was started. Set a later expiry, then replay and confirm the new version.' }
  if (/cooldown/i.test(said)) return { kind: 'cooldown', title: 'Your cooling-off period is still running.', next: 'You set it in your investor profile. Nothing can be started until it ends; your draft is saved.' }
  if (/already active/i.test(said)) return { kind: 'in-use', title: 'You already have a strategy running on the testnet.', next: 'Only one testnet strategy can run at a time. Close or cancel the other one first, or choose where to run this one below.' }
  if (/fresh testnet proposal/i.test(said)) return { kind: 'origin', title: 'This draft did not start as a testnet idea, so it cannot be sent to the testnet.', next: 'Nothing was started. Write a new idea that names ETH and the testnet, or choose where to run this one below.' }
  if (/key already used/i.test(said)) return { kind: 'other', title: 'This confirmation was already used for another strategy.', next: 'Nothing was started. Reload the page and confirm again.' }
  if (status === 422 || /venue limits/i.test(said)) return { kind: 'limits', title: 'This size or rule is outside what the testnet accepts.', next: 'The testnet takes one ETH order of $15 to $100, held for five minutes at most. Change the amount, or run it with test money.' }
  if (status === 0) return { kind: 'other', title: 'The server could not be reached.', next: 'Nothing was started. It is safe to start it again: the same confirmation is never started twice.' }
  return { kind: 'other', title: fallback, next: 'Nothing was started. Load the latest state and try again.' }
}

/**
 * Test money the simulation can still put into a new position, counted the way the server
 * counts it when an order is due: what is in cash, less twice what open short positions
 * brought in (their proceeds sit in cash but are owed back). For a warning only.
 */
export function simulationRoom(portfolio: Pick<Portfolio, 'accounts' | 'positions'>): number | null {
  const account = portfolio.accounts.find((a) => a.mode === 'Simulation')
  const cash = Number(account?.cash)
  if (!account || !Number.isFinite(cash)) return null
  const shorts = portfolio.positions
    .filter((p) => p.open && p.mode === 'Simulation' && p.side === 'sell')
    .reduce((sum, p) => sum + Number(p.quantity) * Number(p.price), 0)
  return cash - 2 * (Number.isFinite(shorts) ? shorts : 0)
}

export interface SizeWarning { each: number; room: number; entries: number }

/** Set when one entry of a simulation plan is larger than the test money that is free for it. */
export function sizeWarning(plan: Plan, portfolio: Pick<Portfolio, 'accounts' | 'positions'> | null | undefined): SizeWarning | null {
  if (plan.mode !== 'Simulation' || !portfolio) return null
  const room = simulationRoom(portfolio)
  const entries = Math.max(1, plan.installments)
  const each = Number(plan.amount) / entries
  // The fee is charged on top of the order, so an order of exactly what is free does not fit either.
  if (room === null || !Number.isFinite(each) || each * 1.001 <= room) return null
  return { each, room: Math.max(0, room), entries }
}

/**
 * The server's two limits for an order that buys right away on the testnet. They are fixed in
 * the server and not part of any response, so they are stated here to warn before confirming.
 */
export const IMMEDIATE_CONFIRM_SECONDS = 900
export const IMMEDIATE_SEND_SECONDS = 60

/** For a right-away testnet order: the time this version must be confirmed by, when the server said when it was saved. */
export function immediateWindow(plan: Plan, savedAt: UTC | null | undefined): { confirmBy: UTC | null } | null {
  if (plan.mode !== 'Testnet' || plan.entry.op !== 'now') return null
  return { confirmBy: typeof savedAt === 'number' ? savedAt + IMMEDIATE_CONFIRM_SECONDS : null }
}

// ── From the review to the running view ─────────────────────────────────────

export interface Baton { strategy_id: string; at: number; pressed: boolean }

let baton: Baton | null = null

/**
 * The review leaves this behind when it goes: `pressed` when the reader confirmed on this
 * screen, plain when the draft simply stopped being a draft while it was open. The running
 * view that takes its place a moment later reads it, and so knows it is arriving rather than
 * being opened on a strategy that was already running.
 */
export function passBaton(strategy_id: string, pressed: boolean, at: number): void {
  const held = baton && baton.strategy_id === strategy_id && baton.pressed && at - baton.at < PRESSED_MS
  baton = { strategy_id, at, pressed: pressed || !!held }
}

const PRESSED_MS = 3000
const LEFT_MS = 400

export function takeBaton(strategy_id: string, now: number): Baton | null {
  if (!baton || baton.strategy_id !== strategy_id) return null
  return now - baton.at <= (baton.pressed ? PRESSED_MS : LEFT_MS) ? baton : null
}

// ── What is about to be agreed ──────────────────────────────────────────────

/** One line of what is about to be agreed. `ink` marks what the reader commits: the rest is the rule, still in pencil. */
export interface Term extends SheetRow { ink?: boolean }

export interface Pledge {
  /** Ten lines, in the order they are read, all of them shown before anything can be started. */
  rows: Term[]
  /** The name of the one control that starts it, saying what starts and with what. */
  action: string
}

/** Whether the place a strategy runs can take it at this moment, in words. */
export interface Availability { ok: boolean; text: string }

/**
 * Exactly what starting commits the reader to, with nothing folded away: the instrument, the
 * direction, the amount, the trigger and what it is measured from, the deadline, the number of
 * entries, the leverage, the exit, where it runs, and whether that place can take it right now.
 */
export function pledge(plan: Plan, available: Availability): Pledge {
  const watch = plan.mode === 'Watch'
  const testnet = plan.mode === 'Testnet'
  const each = plan.installments > 1 ? Number(plan.amount) / plan.installments : null
  const money = testnet ? 'test funds' : 'test money'
  const from = !usesReference(plan.entry) ? undefined
    : plan.basis === 'instruction'
      ? `Measured from ${plan.reference ? usd(plan.reference) : 'the price'}, fixed when you gave the instruction${plan.reference_time ? ` (${utcStamp(plan.reference_time)})` : ''}.`
      : 'Measured from the UTC open: the price at 00:00 UTC on the day it is checked.'
  const rows: Term[] = [
    { key: 'instrument', label: 'Instrument', value: testnet ? `${plan.symbol} perpetual on the Hyperliquid testnet` : watch ? `${plan.symbol}, watched and never traded` : `Simulated ${plan.symbol}, no exchange` },
    { key: 'direction', label: 'Direction', value: watch ? 'None: nothing is bought or sold' : plan.side === 'buy' ? 'Long: buy first, sell at the exit' : 'Short: sell first, buy back at the exit' },
    { key: 'amount', label: 'Amount', value: watch ? 'None' : `${usd(plan.amount)} of ${money}`, ink: true },
    { key: 'basis', label: 'Trigger and basis', value: cap(conditionText(plan.entry, plan.basis)), note: from },
    { key: 'deadline', label: 'Deadline', value: plan.expires_at ? utcStamp(plan.expires_at) : 'None: it does not expire' },
    {
      key: 'entries', label: 'Entries',
      value: watch ? 'None' : each ? `${plan.installments} of ${usd(each)}, one every ${plan.interval_days} day${plan.interval_days === 1 ? '' : 's'} at most` : '1',
    },
    { key: 'leverage', label: 'Leverage', value: watch ? 'None' : '1×, fixed', ink: true },
    { key: 'exit', label: 'Exit', value: watch ? 'None: there is nothing to sell' : exitText(plan) },
    { key: 'where', label: 'Runs on', value: modeName[plan.mode], note: modeNote[plan.mode], mark: modeMark(plan.mode), ink: true },
    { key: 'available', label: 'Available now', value: available.text, ink: true },
  ]
  const action = watch ? 'Start watching' : `Start with ${usd(plan.amount)} of ${money}`
  return { rows, action }
}

// ── The ink of a start ──────────────────────────────────────────────────────

/** While the request is on its way the ink creeps toward this far and no further: the end belongs to the answer. */
const FLIGHT_REACH = 0.86
/** About how long the ink takes to cover most of that, in seconds. */
const FLIGHT_TIME = 1.1
/** Above 1, so the ink starts slowly and then gathers pace. */
const FLIGHT_SLOW = 1.7
/** When the server agrees the ink is pulled to the end hard: it is there in about a sixth of a second. */
const LAND_PULL = 1600
const LAND_DRAG = 2 * Math.sqrt(LAND_PULL)
/** When it refuses, the ink is pulled back to the start. */
const BACK_PULL = 600
const BACK_DRAG = 2 * Math.sqrt(BACK_PULL)
const INK_STEP = 1 / 240

export type InkPhase = 'rest' | 'flight' | 'landing' | 'full' | 'back'

/**
 * The ink that runs while a start is being asked of the server. It follows the request and not
 * the hand: it sets off when the request goes out, slowly at first, and never reaches the end
 * while the answer is still unknown. When the server agrees it is pulled to the end on a spring;
 * when the server refuses, or the answer is lost, it is pulled back to the start.
 */
export class RequestInk {
  /** How far the ink has run, 0 to 1. */
  value = 0
  velocity = 0
  phase: InkPhase = 'rest'
  private flown = 0

  /** The request went out. Sending the same request again while it is on its way changes nothing here. */
  send(): void {
    if (this.phase === 'flight' || this.phase === 'landing' || this.phase === 'full') return
    this.phase = 'flight'
    this.flown = 0
    this.velocity = 0
  }

  /** The server agreed: the ink runs to the end. */
  agree(): void {
    if (this.phase !== 'full') this.phase = 'landing'
  }

  /** The server refused, or nothing is known: the ink runs back and nothing is left on the page. */
  refuse(): void {
    if (this.phase !== 'rest') this.phase = 'back'
  }

  /** The whole stroke at once, for a reader who asked for less motion. */
  fill(): void {
    this.value = 1
    this.velocity = 0
    this.phase = 'full'
  }

  /** True when nothing is moving: there is no reason to draw another frame. */
  get resting(): boolean {
    return this.phase === 'rest' || this.phase === 'full'
  }

  /** Moves the ink on by `seconds`. Returns true on the one step in which it reaches the end. */
  step(seconds: number): boolean {
    let left = Math.min(Math.max(seconds, 0), 0.25)
    while (left > 1e-9 && !this.resting) {
      const h = Math.min(INK_STEP, left)
      left -= h
      if (this.phase === 'flight') {
        this.flown += h
        const before = this.value
        this.value = Math.max(before, FLIGHT_REACH * (1 - Math.exp(-Math.pow(this.flown / FLIGHT_TIME, FLIGHT_SLOW))))
        this.velocity = (this.value - before) / h
        continue
      }
      const landing = this.phase === 'landing'
      const force = landing ? LAND_PULL * (1 - this.value) - LAND_DRAG * this.velocity : -BACK_PULL * this.value - BACK_DRAG * this.velocity
      this.velocity += force * h
      this.value += this.velocity * h
      if (landing && this.value >= 0.994) {
        this.fill()
        return true
      }
      if (!landing && this.value <= 0.002) {
        this.value = 0
        this.velocity = 0
        this.phase = 'rest'
      }
    }
    return false
  }
}

/** How long a start may go unanswered before the page says it is waiting and offers to send the same request again. */
export const SLOW_ANSWER_MS = 4000

/**
 * True when a failed start leaves it unknown whether the server took it: the request or its
 * answer was lost on the way, or the server broke while handling it. Then the strategy is read
 * again before anything is said about what happened.
 */
export const outcomeUnknown = (status: number) => status === 0 || status >= 500

// ── An order whose outcome is not known ─────────────────────────────────────

type Checked = Pick<Order, 'reconciliation_started_at' | 'reconciliation_resolved_at' | 'last_checked_at' | 'manual_review_requested_at'>

/**
 * True while the server does not know what became of an order and is asking the venue. Such an
 * order is neither filled nor failed: it is shown as being checked, and read again until it is known.
 */
export const isChecking = (order: Checked) => !!order.reconciliation_started_at && !order.reconciliation_resolved_at

/** When the venue was last asked about an order that is being checked, and whether a person has been asked to look. */
export function checkingText(order: Checked): string {
  const last = order.last_checked_at ? `Last checked at ${utcClockSeconds(order.last_checked_at)}.` : 'Not checked yet.'
  return order.manual_review_requested_at ? `${last} It has also been passed to a person to review.` : last
}

/** Why the testnet will not take a new order although it can be reached, in plain words. Null when nothing blocks it. */
export function blockingText(readiness: Pick<Readiness, 'blocking_reason'> | null | undefined): string | null {
  switch (readiness?.blocking_reason) {
    case 'ENTRIES_PAUSED': return 'New orders are paused on the testnet for now.'
    case 'WALLET_OCCUPIED': return 'The testnet wallet is in use by another order, and it takes one at a time.'
    case 'DAILY_LIMIT_REACHED': return 'The limit of testnet orders for today has been reached.'
    default: return null
  }
}

// ── The strategy's signature ────────────────────────────────────────────────

/** The first plain condition inside a rule, for a rule made of several. */
function leaf(c: Condition): Condition {
  return c.children?.length ? leaf(c.children[0]!) : c
}

/** How each kind of entry opens the signature: the drawing knows a handful of gestures. */
const OPENING: Partial<Record<Condition['op'], string>> = {
  below: 'drop', bounce: 'drop', rsi_recovery: 'rsi_below', above: 'above_sma', breakout: 'above_sma', friday: 'now',
}

interface Replayed {
  start: UTC
  end: UTC
  curve: readonly { time: UTC; price: number }[]
  trades: readonly { role?: 'entry' | 'exit' | null; time: UTC; side: string }[]
  total_return_pct: number
}

/**
 * What a strategy's signature is drawn from: the plan that was agreed and the replay it was
 * judged on. The same plan and replay always give the same stroke.
 */
export function signatureSpec(strategy: Pick<Strategy, 'strategy_id' | 'plan'>, replay: Replayed | null | undefined): SignatureSpec {
  const plan = strategy.plan
  const op = leaf(plan.entry).op
  const spec: SignatureSpec = { id: strategy.strategy_id, side: plan.side, entry: OPENING[op] ?? op, holdMinutes: plan.exit_minutes }
  if (!replay) return spec
  const length = replay.end - replay.start
  const entries = replay.trades.filter((t) => (t.role ? t.role === 'entry' : t.side === plan.side))
  return {
    ...spec,
    prices: replay.curve.map((p) => p.price),
    acted: length > 0 ? entries.map((t) => Math.min(1, Math.max(0, (t.time - replay.start) / length))) : [],
    outcome: replay.trades.length ? replay.total_return_pct / 100 : null,
  }
}

// ── The live line ───────────────────────────────────────────────────────────

/** One observed price: a check the server made, or a point of the replay. */
export interface Tick { time: UTC; price: number }

/** Adds an observed price to those seen so far, oldest first, one per moment. Returns the same list when there is nothing new. */
export function addTick(ticks: readonly Tick[], seen: { time: UTC; price: Money | number } | null | undefined): readonly Tick[] {
  if (!seen) return ticks
  const price = Number(seen.price)
  if (!(price > 0) || !Number.isFinite(seen.time)) return ticks
  const last = ticks[ticks.length - 1]
  if (!last || seen.time > last.time) return [...ticks, { time: seen.time, price }]
  if (ticks.some((t) => t.time === seen.time)) return ticks
  return [...ticks, { time: seen.time, price }].sort((a, b) => a.time - b.time)
}

/**
 * How many seconds the live part of the line covers. It starts at one minute and doubles each
 * time the newest price nears its end, so the line is redrawn at a new scale seldom and in one step.
 */
export function liveSpan(elapsed: number): number {
  let seconds = 60
  while (elapsed > seconds * 0.85) seconds *= 2
  return seconds
}

/** One order's fills as one mark: where it first filled, and how much of the order has filled so far. */
export interface FillStamp {
  key: string
  time: UTC
  price: number
  mode: Mode
  side: 'buy' | 'sell'
  /** 0 to 1: the share of the order that has filled. A whole ring is a whole order. */
  share: number
  /** How many fills make it up. */
  parts: number
}

const WHOLE = new Set(['FILLED', 'CLOSED', 'MONITORING'])

/**
 * Groups fills by the order they belong to. An order filled in parts is one mark whose ring is
 * as complete as the order is; the order's own quantity says what whole is, and without it a
 * fill is taken as whole.
 */
export function stampsOf(fills: readonly Fill[], orders: readonly Pick<Order, 'cloid' | 'quantity' | 'status'>[] = []): FillStamp[] {
  const byOrder = new Map<string, Fill[]>()
  for (const f of fills) {
    const key = f.cloid || fillKey(f)
    byOrder.set(key, [...(byOrder.get(key) ?? []), f])
  }
  const out: FillStamp[] = []
  for (const [key, parts] of byOrder) {
    const sorted = [...parts].sort((a, b) => a.time - b.time)
    const first = sorted[0]!
    const order = orders.find((o) => o.cloid === key)
    const wanted = Number(order?.quantity)
    const filled = sorted.reduce((n, f) => n + Number(f.quantity), 0)
    const share = !order || WHOLE.has(order.status) || !(wanted > 0) ? 1 : Math.min(1, filled / wanted)
    out.push({ key, time: first.time, price: Number(first.price), mode: first.mode, side: first.side, share: share > 0.999 ? 1 : share, parts: sorted.length })
  }
  return out.sort((a, b) => a.time - b.time)
}

export interface LivePlotInput {
  /** The end of the replay the strategy was confirmed on, oldest first. */
  past: readonly Tick[]
  /** Prices observed since this screen opened, oldest first. */
  ticks: readonly Tick[]
  stamps?: readonly FillStamp[]
  /** The price the rule waits for, when it waits for a price. */
  target?: number | null
  width: number
  height: number
}

export interface LivePlot {
  past: Pt[]
  live: Pt[]
  /** The newest observed price: where the pen is. */
  tip: Pt | null
  /** Where the live part begins, in x. */
  split: number
  /** The rule's line when it is on the drawing, or which way it lies when it is too far to draw to scale. */
  rule: { y: number; price: number; off: null } | { y: null; price: number; off: 'above' | 'below' } | null
  stamps: { stamp: FillStamp; x: number; y: number }[]
  low: number
  high: number
  /** Seconds covered by the live part. */
  span: number
}

const PLOT_TOP = 18
const PLOT_BOTTOM = 18
const PLOT_LEFT = 2
const PLOT_RIGHT = 22
const PLOT_GAP = 22

/**
 * Where everything on the live line sits. Every point is an observed price at its own time,
 * placed by the same two straight scales: nothing is smoothed and nothing is invented between
 * points. The replay's end takes the left part and the prices observed on this screen the
 * right, with a gap between them because nobody was looking in between.
 */
export function plotLive({ past, ticks, stamps = [], target = null, width, height }: LivePlotInput): LivePlot {
  const prices = [...past.map((p) => p.price), ...ticks.map((t) => t.price), ...stamps.map((s) => s.price)]
  let low = prices.length ? Math.min(...prices) : (target ?? 0)
  let high = prices.length ? Math.max(...prices) : (target ?? 1)
  const range = Math.max(high - low, high * 0.0008, 1e-9)
  let off: 'above' | 'below' | null = null
  if (target != null && target > 0) {
    // A line within sight is drawn to scale. One much further off than the prices have moved would
    // flatten them into a ruler, so it is named at the edge instead.
    if (target < low - range * 2.5) off = 'below'
    else if (target > high + range * 2.5) off = 'above'
    else {
      low = Math.min(low, target)
      high = Math.max(high, target)
    }
  }
  const room = Math.max(high - low, high * 0.0008, 1e-9) * 0.16
  low -= room
  high += room
  const y = (price: number) => PLOT_TOP + ((high - price) / (high - low)) * (height - PLOT_TOP - PLOT_BOTTOM)

  const hasPast = past.length > 1
  const split = hasPast ? Math.round(width * 0.34) : PLOT_LEFT
  const pastEnd = split - PLOT_GAP
  const p0 = hasPast ? past[0]!.time : 0
  const p1 = hasPast ? past[past.length - 1]!.time : 1
  const pastPts: Pt[] = hasPast ? past.map((p) => [PLOT_LEFT + ((p.time - p0) / (p1 - p0 || 1)) * (pastEnd - PLOT_LEFT), y(p.price)] as Pt) : []

  const start = ticks.length ? ticks[0]!.time : stamps.length ? stamps[0]!.time : 0
  const newest = Math.max(ticks.length ? ticks[ticks.length - 1]!.time : start, stamps.length ? stamps[stamps.length - 1]!.time : start)
  const span = liveSpan(newest - start)
  const x = (time: number) => split + (Math.max(0, time - start) / span) * (width - PLOT_RIGHT - split)
  const live: Pt[] = ticks.map((t) => [x(t.time), y(t.price)] as Pt)

  return {
    past: pastPts,
    live,
    tip: live.length ? live[live.length - 1]! : null,
    split,
    rule: target != null && target > 0 ? (off ? { y: null, price: target, off } : { y: y(target), price: target, off: null }) : null,
    // A fill from before anybody was looking sits in the gap, at its own price.
    stamps: stamps.map((stamp) => ({ stamp, x: stamp.time < start && hasPast ? split - PLOT_GAP / 2 : x(stamp.time), y: y(stamp.price) })),
    low,
    high,
    span,
  }
}

// ── Distance to the trigger ─────────────────────────────────────────────────

export interface Distance {
  price: number
  reference: number
  /** The line the server is watching for. */
  target: number
  drop: number
  /** Move from the reference so far, in points. Negative when the price is below it. */
  movePct: number
  /** How far the price is above the line, in points of the line. Zero or less means reached. */
  awayPct: number
  /** 0 at the reference, 1 at the line. */
  progress: number
  reached: boolean
}

/**
 * Only a plain drop has a line to measure against. Anything else returns null: no distance is
 * invented. The line and the distance are the server's; a check recorded before it sent them
 * falls back to the same arithmetic.
 */
export function distance(plan: Plan, check: LastCheck | null | undefined): Distance | null {
  if (!check || plan.entry.op !== 'drop' || typeof plan.entry.value !== 'number') return null
  const price = Number(check.price)
  const reference = Number(check.reference)
  if (!(price > 0) || !(reference > 0)) return null
  const drop = plan.entry.value
  const served = Number(check.target)
  const target = served > 0 ? served : reference * (1 - drop / 100)
  if (!(target > 0) || target >= reference) return null
  const awayPct = typeof check.distance_pct === 'number' ? check.distance_pct : (price / target - 1) * 100
  return {
    price, reference, target, drop,
    movePct: (price / reference - 1) * 100,
    awayPct,
    progress: Math.min(1, Math.max(0, (reference - price) / (reference - target))),
    reached: price <= target,
  }
}

/** "0.6% away". Two decimals close to the line, where one would round to nothing. */
export function awayText(d: Distance): string {
  if (d.reached) return 'At your line'
  const a = Math.abs(d.awayPct)
  return `${a < 1 ? a.toFixed(2) : a.toFixed(1)}% away`
}

// ── Actions ─────────────────────────────────────────────────────────────────

export type Action = 'pause' | 'resume' | 'cancel' | 'close'

/** The states each action is accepted in. Every other combination answers 409. */
const accepted: Record<Action, readonly string[]> = {
  pause: ['ACTIVE'],
  resume: ['PAUSED'],
  cancel: ['ACTIVE', 'PAUSED'],
  close: ['MONITORING', 'PARTIALLY_FILLED'],
}

export const actionsFor = (status: string): Action[] =>
  (Object.keys(accepted) as Action[]).filter((a) => accepted[a].includes(status))

export const actionCopy: Record<Action, { name: string; does: string; doing: string; done: string }> = {
  pause: { name: 'Pause new trades', does: 'Stops watching for now. Nothing is bought while it is paused, and the deadline keeps running.', doing: 'Pausing', done: 'Paused. No new trades will be placed.' },
  resume: { name: 'Resume', does: 'Starts watching the price again with the same rule.', doing: 'Resuming', done: 'Resumed. Watching the price again.' },
  cancel: { name: 'Cancel open orders', does: 'Withdraws the waiting order for good. Nothing is bought, and this version cannot be started again.', doing: 'Cancelling', done: 'Cancelled. Nothing was bought.' },
  close: { name: 'Close position', does: 'Ends the position now at the current price instead of waiting for its exit.', doing: 'Closing', done: 'Closing the position at the next price check.' },
}

/** The one-line explanation under an action. Watching only has no orders, so it says so. */
export function actionDoes(action: Action, mode: Mode): string {
  if (mode === 'Watch' && action === 'pause') return 'Stops watching for now. No alert is raised while it is paused, and the deadline keeps running.'
  if (mode === 'Watch' && action === 'cancel') return 'Stops watching for good. There are no orders in this mode, and this version cannot be started again.'
  return actionCopy[action].does
}

/** Why there is nothing to press in the states that accept no action. */
export function noActionReason(status: string): string {
  switch (status) {
    case 'TRIGGERED': case 'ORDER_SUBMITTED': case 'RECONCILING':
      return 'An order is on its way. It cannot be changed until the exchange has answered, which takes a few seconds.'
    case 'FILLED':
      return 'The fill is being recorded. Closing becomes available in a moment.'
    case 'CLOSING':
      return 'The position is being closed. There is nothing else to do.'
    case 'CLOSED': case 'CANCELLED': case 'EXPIRED': case 'REJECTED':
      return 'This run is finished. Changing the rule makes a new version that you can replay and start.'
    default:
      return 'There is nothing to do in this state.'
  }
}

// ── Records in plain words ──────────────────────────────────────────────────

const EXITS = new Set(['Requested close', 'Holding limit', 'Stop loss', 'Take profit'])

/** A fill or a trigger that ends the position, as opposed to one that opens or adds to it. */
export const isExitReason = (reason: unknown) => typeof reason === 'string' && EXITS.has(reason)

const exitWhy: Record<string, string> = {
  'Requested close': 'you asked to close it',
  'Holding limit': 'its holding time ended',
  'Stop loss': 'the price hit your stop',
  'Take profit': 'the price hit your target',
}

const refusedWhy: Record<string, string> = {
  'Shared wallet capacity': 'The shared testnet wallet was in use or had reached its limit for today, so the order was not sent. Nothing was bought.',
  'Simulation budget': 'There was not enough test money left for this size. Nothing was bought.',
  'Venue rejected the order': 'The exchange refused the order. Nothing was bought.',
  REJECTED: 'The exchange refused the order. Nothing was bought.',
  PRECHECK_FAILED: 'The order did not pass the checks made just before sending (testnet readiness, size and margin), so it was never sent. Nothing was bought.',
}

/** Why the server went back to closing by itself. Without a reason, the reader asked for the close. */
const closingWhy: Record<string, string> = {
  'Residual quantity after partial close': 'Part of the position is still open. Closing the rest',
  'Venue rejected the order': 'The exchange refused the closing order. The position is still open, and it will be tried again',
  REJECTED: 'The exchange refused the closing order. The position is still open, and it will be tried again',
  PRECHECK_FAILED: 'The closing order did not pass the checks made before sending. The position is still open, and it will be tried again in 20 seconds',
}

export interface Told { text: string; kind: MarkKind | null }

/** What is known about the strategy an event belongs to. Only used for events recorded before they said it themselves. */
export interface Context { symbol?: string; side?: 'buy' | 'sell'; mode?: Mode }

const fillKind = (mode: unknown): MarkKind => (mode === 'Testnet' ? 'testnet' : 'simulated')

/** True for a fill that reduces the position. Newer events say so; older ones only carry the reason. */
export const isClosingFill = (event: Recorded) => event.reduce_only ?? isExitReason(event.reason)

/**
 * One event as a sentence, from what the event itself says. `context` and `previous` (the type
 * of the event just before it for the same strategy) only fill in for older events that do not
 * carry their asset, side or action: those record a confirmation and a resume alike as ACTIVE.
 */
export function tell(event: Recorded, context: Context = {}, previous?: string): Told {
  const symbol = event.symbol ?? context.symbol
  const what = symbol ?? 'The price'
  const mode = modeOf(event.mode) ?? context.mode
  const reason = text(event.reason)
  const action = event.action ?? ''
  const at = event.price !== undefined ? ` at ${usd(event.price)}` : ''
  switch (event.type) {
    case 'REGISTERED':
      return { text: `Your account opened with ${usd(text(event.amount))} of test money`, kind: null }
    case 'READY':
      return { text: (event.version ?? 1) > 1 ? `Your strategy was changed to version ${event.version}` : 'Your strategy was drafted', kind: 'suggestion' }
    case 'ACTIVE':
      if (action === 'resume' || (!action && previous === 'PAUSED')) return { text: 'You resumed your strategy', kind: 'waiting' }
      return { text: mode === 'Watch' ? 'Your strategy was confirmed. It only watches' : 'Your strategy was confirmed', kind: mode === 'Watch' ? 'watch' : 'waiting' }
    case 'PAUSED':
      return { text: 'You paused new trades', kind: 'stopped' }
    case 'CANCELLED':
      return { text: `You cancelled it before anything was ${(event.side ?? context.side) === 'sell' ? 'sold' : 'bought'}`, kind: 'stopped' }
    case 'TRIGGERED':
      if (isExitReason(reason)) return { text: `Closing the position because ${exitWhy[reason]}${at ? ` (${what}${at})` : ''}`, kind: 'waiting' }
      if (reason === 'Scheduled entry') return { text: `Time for the next scheduled entry${at ? ` (${what}${at})` : ''}`, kind: 'waiting' }
      if (reason === 'now') return { text: `Your rule said right away${at ? `: ${what} was${at}` : ''}`, kind: 'waiting' }
      if (reason === 'drop' || reason === 'below' || reason === 'above') return { text: `${what} reached your line${at}`, kind: 'waiting' }
      return { text: `Your condition was met${at ? ` with ${what}${at}` : ''}`, kind: 'waiting' }
    case 'ORDER_SUBMITTED':
      return { text: `${event.reduce_only ? 'Closing order' : 'Order'} sent to the testnet`, kind: 'waiting' }
    case 'RECONCILING':
      return { text: 'The exchange has not confirmed the order yet. The same order is being checked, and it is never sent again under a new id', kind: 'waiting' }
    case 'FILLED':
    case 'PARTIALLY_FILLED': {
      const partly = event.type === 'PARTIALLY_FILLED'
      const where = mode === 'Testnet' ? 'on the testnet' : 'with test money'
      const closing = isClosingFill(event)
      if (event.side && event.quantity && event.price) {
        const did = event.side === 'buy' ? 'bought' : 'sold'
        const many = (event.fill_count ?? 1) > 1
        return {
          text: `${partly ? `Partly filled: ${did}` : cap(did)} ${event.quantity}${symbol ? ` ${symbol}` : ''} at ${many ? 'an average of ' : ''}${usd(event.price)}${many ? ` in ${event.fill_count} fills` : ''} ${where}`
            + (closing ? (partly ? ', closing part of the position' : ', closing the position') : ''),
          kind: fillKind(mode),
        }
      }
      return { text: `${closing ? 'Closing order' : 'Order'} ${partly ? 'partly filled' : 'filled'} ${where}`, kind: fillKind(mode) }
    }
    case 'MONITORING':
      if (/deferred/i.test(reason)) return { text: 'The next scheduled entry was put off: there is not enough test money for it. The position stays open', kind: 'problem' }
      if (reason) return { text: 'The exchange refused the closing order. The position is still open', kind: 'problem' }
      return { text: 'Position open. Watching for the exit', kind: 'waiting' }
    case 'CLOSING':
      if (reason) return { text: closingWhy[reason] ?? 'Still closing the position', kind: reason.startsWith('Residual') ? 'waiting' : 'problem' }
      return { text: 'You asked to close the position', kind: 'waiting' }
    case 'CLOSED':
      if (action === 'alert' || reason === 'Alert triggered') return { text: `${what} met your condition${at}. Watch only, so nothing was bought`, kind: 'watch' }
      return { text: 'Position closed. This run is finished', kind: 'stopped' }
    case 'EXPIRED':
      return { text: reason ? 'The 60 seconds for an immediate testnet order ran out. Nothing was bought' : 'The deadline passed before your condition was met. Nothing was bought', kind: 'stopped' }
    case 'REJECTED':
      return { text: (refusedWhy[reason] ?? 'The order was refused. Nothing was bought.').replace(/\.$/, ''), kind: 'problem' }
    case 'POSITION_MISMATCH':
      return { text: 'The testnet wallet no longer agrees with the position recorded for this strategy. Nothing is assigned or changed automatically', kind: 'problem' }
    case 'POSITION_RECONCILED':
      return { text: 'The testnet wallet agrees with this strategy\u2019s position again', kind: 'testnet' }
    case 'FOLLOWED':
      return { text: `Someone joined a strategy you shared with ${usd(text(event.amount))} of test money`, kind: null }
    default:
      return { text: cap(event.type.replace(/_/g, ' ').toLowerCase()), kind: null }
  }
}

export interface Line<E extends Recorded = Recorded> { event: E; told: Told }

/** Sentences for a list in the order it happened (oldest first). */
export function narrate<E extends Recorded>(events: readonly E[], contextOf: (strategyId: string | undefined) => Context | undefined): Line<E>[] {
  const last = new Map<string, string>()
  return events.map((event) => {
    const id = event.strategy_id ?? ''
    const told = tell(event, contextOf(event.strategy_id) ?? {}, last.get(id))
    if (id) last.set(id, event.type)
    return { event, told }
  })
}

/** The history first, then anything the live stream added, one entry per cursor, oldest first. */
export function mergeEvents(...lists: readonly (readonly Activity[] | undefined)[]): Activity[] {
  const seen = new Map<number, Activity>()
  for (const list of lists) for (const event of list ?? []) if (typeof event.cursor === 'number') seen.set(event.cursor, event)
  return [...seen.values()].sort((a, b) => a.cursor - b.cursor)
}

/** One name per fill, the same wherever the fill is listed. */
export const fillKey = (fill: Pick<Fill, 'oid'> & Partial<Pick<Fill, 'cloid' | 'trade_id'>>) => `${fill.cloid ?? ''}:${fill.oid}:${fill.trade_id ?? ''}`

/** Fills from several sources without repeats, newest first. */
export function mergeFills(...lists: readonly (readonly Fill[] | undefined)[]): Fill[] {
  const seen = new Map<string, Fill>()
  for (const list of lists) for (const fill of list ?? []) seen.set(fillKey(fill), fill)
  return [...seen.values()].sort((a, b) => b.time - a.time)
}

/** The names in `now` that were not on screen before. */
export function arrivals<K>(seen: ReadonlySet<K>, now: readonly K[]): K[] {
  return now.filter((key, i) => !seen.has(key) && now.indexOf(key) === i)
}

// ── The portfolio at a glance ───────────────────────────────────────────────

const counted = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']
const list = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

/** One sentence each for what is held and what is running, with simulation and testnet named apart. */
export function glance(positions: readonly Pick<Position, 'open' | 'mode' | 'side' | 'symbol' | 'quantity'>[], running: readonly { mode: Mode }[]): { holds: string; runs: string } {
  // One clause per ledger and direction, so two positions in the same ledger are not introduced twice.
  const groups = new Map<string, string[]>()
  for (const p of positions) {
    if (!p.open) continue
    const key = `${p.side === 'sell' ? 'are short' : 'hold'}|${p.mode === 'Testnet' ? 'on the testnet' : 'in the simulation'}`
    groups.set(key, [...(groups.get(key) ?? []), `${p.quantity} ${p.symbol}`])
  }
  const held = [...groups].map(([key, items]) => { const [verb, where] = key.split('|'); return `${verb} ${list(items)} ${where}` })
  const holds = held.length ? `You ${list(held)}.` : 'You hold nothing right now.'
  const n = running.length
  if (n === 0) return { holds, runs: 'Nothing is running.' }
  const watching = running.filter((s) => s.mode === 'Watch').length
  const head = `${counted[n] ?? String(n)} ${n === 1 ? 'strategy is' : 'strategies are'} running`
  const tail = watching === 0 ? '' : watching === n ? (n === 1 ? ', and it only watches' : ', and they only watch') : `, ${watching === 1 ? 'one' : (counted[watching] ?? String(watching)).toLowerCase()} of them only watching`
  return { holds, runs: `${head}${tail}.` }
}

// ── Asking why ──────────────────────────────────────────────────────────────

export type Question = 'bought' | 'waiting' | 'changed'

export function questionText(q: Question, plan: Plan): string {
  if (plan.mode === 'Watch') return q === 'bought' ? 'Why did you alert me?' : q === 'waiting' ? 'Why haven\u2019t you alerted me yet?' : 'What changed?'
  const sell = plan.side === 'sell'
  return q === 'bought' ? (sell ? 'Why did you sell?' : 'Why did you buy?') : q === 'waiting' ? (sell ? 'Why haven\u2019t you sold yet?' : 'Why haven\u2019t you bought yet?') : 'What changed?'
}

/** The server's own answer to the question that was sent, or null when it sent none. */
export const serverAnswer = (x: Pick<ExplanationResponse, 'reason'>): string | null => text(x.reason).trim() || null

/** One thing an answer rests on. `kind` says which sort of fact it is, so a suggestion is never read as a fill. */
export interface BasisLine { kind: 'version' | 'rule' | 'suggestion' | 'replay' | 'record' | 'check'; label: string; text: string; note?: string }

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * What the server says its answer rests on, line by line and in its own figures: the version and
 * where it runs, the rule, the suggestion it began as, the 30-day replay, and what is on record.
 * What the answer itself already says is not repeated. Empty when the server sent no evidence.
 */
export function basisOf(e: WhyEvidence | null | undefined, said: string | null = null): BasisLine[] {
  if (!e) return []
  const where = e.mode === 'Testnet' ? 'on the Hyperliquid testnet' : e.mode === 'Simulation' ? 'in the simulation' : 'watch only'
  const lines: BasisLine[] = [{ kind: 'version', label: 'Version', text: `Version ${e.version}, ${e.symbol}, ${where}` }]
  if (text(e.rule).trim()) lines.push({ kind: 'rule', label: 'The rule', text: e.rule.trim() })
  if (text(e.recommendation).trim()) lines.push({ kind: 'suggestion', label: 'Suggestion it began as', text: e.recommendation.trim() })
  const h = e.historical
  lines.push(h
    ? {
        kind: 'replay',
        label: 'Historical replay',
        text: `${utcStamp(h.start)} to ${utcStamp(h.end)}, ${h.source}. The condition was met on ${count(h.trigger_days, 'day', 'days')}; `
          + `${count(h.fill_count, 'simulated fill', 'simulated fills')} (${h.entry_count} in, ${h.exit_count} out, ${count(h.round_trip_count, 'round trip', 'round trips')}).`,
        ...(text(h.note).trim() ? { note: h.note.trim() } : {}),
      }
    : { kind: 'replay', label: 'Historical replay', text: 'No replay of this version is on record.' })
  const fills = e.mode === 'Testnet' ? 'Testnet fills on record' : e.mode === 'Simulation' ? 'Simulated fills on record' : 'Fills on record'
  const happened = text(e.execution).trim()
  lines.push({ kind: 'record', label: fills, text: e.fill_count === 0 ? 'None' : String(e.fill_count), ...(happened && !(said ?? '').includes(happened) ? { note: happened } : {}) })
  lines.push({ kind: 'check', label: 'Last price check', text: e.last_check_time ? utcStamp(e.last_check_time) : 'None yet' })
  return lines
}

/** What each version changed from the one before it, as the versions themselves show. */
export function versionChanges(versions: readonly Pick<Strategy, 'version' | 'plan'>[]): string[] {
  const out: string[] = []
  for (let i = 1; i < versions.length; i++) {
    const before = versions[i - 1]!.plan
    const after = versions[i]!.plan
    for (const key of Object.keys(after) as (keyof Plan)[]) {
      if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
      const d = describeDiff(key, before[key], after[key], after.basis)
      out.push(`Version ${versions[i]!.version}: ${d.label.toLowerCase()} went from ${d.before} to ${d.after}.`)
    }
  }
  return out
}

const lastOf = (events: readonly Recorded[], type: string) => [...events].reverse().find((e) => e.type === type)

function waitingWhy(x: ExplanationResponse, plan: Plan): string {
  const symbol = plan.symbol
  const act = plan.side === 'sell' ? 'sell' : 'buy'
  const rule = conditionText(plan.entry, plan.basis)
  const check = x.last_check
  switch (x.status) {
    case 'READY': case 'AWAITING_CONFIRMATION':
      return 'This strategy is still a draft. Nothing happens until you review it and start it.'
    case 'ACTIVE': {
      if (!check) return `Your rule is to ${act} ${rule}. It was started, and the first price check has not been recorded yet.`
      const d = distance(plan, check)
      if (d) {
        return `Your rule waits for ${symbol} to drop ${d.drop}% from ${referenceName(plan)} (${usd(d.reference)}), which puts your line at ${usd(d.target)}. `
          + `At the last check, ${utcClockSeconds(check.time)}, ${symbol} was at ${usd(d.price)}, ${awayText(d).replace(' away', '')} above the line, so the condition has not been met.`
      }
      return `Your rule is to ${act} ${rule}. At the last check, ${utcClockSeconds(check.time)}, ${symbol} was at ${usd(check.price)} and the condition was not met.`
    }
    case 'PAUSED': {
      const paused = lastOf(x.events, 'PAUSED')
      return `You paused new trades${paused ? ` at ${utcClockSeconds(paused.time)}` : ''}. Nothing is bought or sold until you resume.`
    }
    case 'CANCELLED': {
      const e = lastOf(x.events, 'CANCELLED')
      return `You cancelled it${e ? ` at ${utcClockSeconds(e.time)}` : ''}, before the condition was met.`
    }
    case 'EXPIRED': {
      const e = lastOf(x.events, 'EXPIRED')
      return e && e.reason
        ? 'An immediate order on the testnet has 60 seconds to go out after you confirm. That time ran out, so nothing was sent.'
        : `The deadline passed${e ? ` at ${utcClockSeconds(e.time)}` : ''} before the condition was met.`
    }
    case 'REJECTED': {
      const e = lastOf(x.events, 'REJECTED')
      return refusedWhy[text(e?.reason)] ?? 'The order was refused, so nothing was bought.'
    }
    case 'TRIGGERED': case 'ORDER_SUBMITTED': case 'RECONCILING':
      return 'The condition was met and the order has gone out. The exchange has not confirmed a fill yet, and the order will not be sent twice.'
    case 'CLOSED':
      if (plan.mode === 'Watch') return 'This strategy only watches. Nothing is bought in this mode.'
      return 'This run finished without a fill for this version.'
    default:
      return 'No fill has been recorded for this version.'
  }
}

/**
 * A plain answer built only from what the server recorded. The server answers the question
 * itself (`serverAnswer`); this stands in only when that answer is empty.
 */
export function answer(q: Question, x: ExplanationResponse, strategy: Pick<Strategy, 'plan'>, versions: readonly Pick<Strategy, 'version' | 'plan'>[] = []): string[] {
  const plan = strategy.plan
  const symbol = plan.symbol
  const did = plan.side === 'sell' ? 'sold' : 'bought'
  const entries = x.fills.filter((f) => f.side === plan.side).sort((a, b) => a.time - b.time)
  const exits = x.fills.filter((f) => f.side !== plan.side).sort((a, b) => a.time - b.time)
  const withWhat = plan.mode === 'Testnet' ? 'on the Hyperliquid testnet' : 'with test money, in the simulation'
  const fillLine = (f: Fill) => `${f.quantity} ${symbol} at ${usd(f.price)} on ${stamp(f.time)}`

  if (plan.mode === 'Watch' && q !== 'changed') {
    const alert = x.events.find((e) => e.type === 'CLOSED' && (e.action === 'alert' || e.reason === 'Alert triggered'))
    if (alert) return [`${symbol} met your condition at ${usd(alert.price)} on ${stamp(alert.time)}, so the alert was raised. This strategy only watches: nothing was bought.`]
    return q === 'bought' ? ['No alert has been raised yet.', waitingWhy(x, plan)] : [waitingWhy(x, plan)]
  }

  if (q === 'changed') {
    const out: string[] = []
    const changes = versionChanges(versions)
    out.push(changes.length ? `This is version ${x.version}. ${changes.join(' ')}` : `This is version ${x.version}. The rule has not changed since it was drafted.`)
    const lines = narrate(x.events, () => ({ symbol, side: plan.side, mode: plan.mode }))
    const latest = lines[lines.length - 1]
    if (latest) out.push(`${lines.length === 1 ? 'One thing has' : `${lines.length} things have`} been recorded for it. The latest, at ${utcClockSeconds(latest.event.time)} on ${utcDay(latest.event.time)}: ${latest.told.text.charAt(0).toLowerCase() + latest.told.text.slice(1)}.`)
    return out
  }

  if (!entries.length) {
    return q === 'bought'
      ? [`Nothing has been ${did} for this version.`, waitingWhy(x, plan)]
      : [waitingWhy(x, plan)]
  }

  const first = entries[0]!
  const trigger = x.events.find((e) => e.type === 'TRIGGERED' && !isExitReason(e.reason))
  const out: string[] = []
  if (q === 'waiting') out.push(`It already has: ${did} ${fillLine(first)}, ${withWhat}.`)
  else {
    const rule = conditionText(plan.entry, plan.basis)
    out.push(
      `Because your rule was to ${plan.side === 'sell' ? 'sell' : 'buy'} ${dollars(plan.amount)} of ${symbol} ${rule}`
      + (trigger?.price !== undefined ? `, and when the price was checked at ${utcClockSeconds(trigger.time)}, ${symbol} was at ${usd(trigger.price)}, which met it.` : ', and the condition was met.'),
    )
    out.push(`${cap(did)} ${fillLine(first)}, ${withWhat}. The fee was ${money(first.fee)}.`)
    if (entries.length > 1) out.push(`${entries.length - 1} more ${entries.length === 2 ? 'entry' : 'entries'} followed on schedule.`)
  }
  if (exits.length) {
    const last = exits[exits.length - 1]!
    const closing = [...x.events].reverse().find((e) => e.type === 'TRIGGERED' && isExitReason(e.reason))
    const why = closing ? exitWhy[text(closing.reason)] : undefined
    out.push(`The position was closed at ${usd(last.price)} on ${stamp(last.time)}${why ? `, because ${why}` : ''}.`)
  }
  return out
}
