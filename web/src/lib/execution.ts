/**
 * Pure logic for confirming and running a strategy: the confirmation key, what a refusal
 * means, how far the price is from the trigger, which actions a state accepts, and how the
 * server's records read in plain words.
 */
import type { Activity, Condition, Explanation, Fill, LastCheck, Mode, Money, Plan, Readiness, Strategy, UTC } from '@/api/types'
import type { MarkKind } from '@/components/Mark'
import { conditionText, describeDiff } from './plan'
import { usd, utcClockSeconds, utcDay } from './format'

// ── Shapes the live API returns beyond the published types ──────────────────

/** The worker adds the line and the distance to it when the entry is a plain drop. */
export interface Check extends LastCheck { target?: Money; distance_pct?: number }

/** A stored confirmation also says when it was given. */
export interface Confirmed { confirmed_at?: UTC; version?: number }

/** Explain returns the trail without cursors; the activity feed has them. */
export interface Happening { cursor?: number; time: UTC; type: string; strategy_id?: string; version?: number; [field: string]: unknown }

export const confirmedAt = (s: Strategy): UTC | null => (s.confirmation as Confirmed | null)?.confirmed_at ?? null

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

/** The price a drop is measured from, as the server fixes it: the day's open, or the quote taken with the instruction. */
export const referenceName = (plan: Plan) => (plan.basis === 'instruction' ? 'the price when you gave the instruction' : 'today\u2019s UTC open')

/** True when any part of the rule measures a move from the reference price. */
export function usesReference(c: Condition): boolean {
  return c.op === 'drop' || (c.children ?? []).some(usesReference)
}

export type RefusalKind = 'readiness' | 'version' | 'replay' | 'expired' | 'cooldown' | 'stale' | 'in-use' | 'limits' | 'signed-out' | 'other'

export interface Refusal {
  kind: RefusalKind
  title: string
  next: string
  /** Fresh readiness from the server, when that is why it refused. */
  readiness?: Readiness
}

/**
 * What a refused confirmation means and what to do next. The server answers 409 with either
 * fresh execution readiness or one of a few fixed messages.
 */
export function refusal(status: number, detail: unknown, fallback: string): Refusal {
  if (detail && typeof detail === 'object' && 'execution_readiness' in detail) {
    const readiness = (detail as { execution_readiness: Readiness }).execution_readiness
    return { kind: 'readiness', title: 'The testnet was checked again just now and cannot take this order.', next: 'Nothing was started. Check again later, or choose where to run it below.', readiness }
  }
  const text = typeof detail === 'string' ? detail : ''
  if (status === 401) return { kind: 'signed-out', title: 'Your session has ended.', next: 'Log in again. Your draft and its replay are saved.' }
  if (/reload the latest version/i.test(text)) return { kind: 'version', title: 'This strategy changed somewhere else, so this is no longer the latest version.', next: 'Nothing was started. Load the latest version and review it again.' }
  if (/replay and confirm this version/i.test(text)) return { kind: 'replay', title: 'This version cannot be started as it stands.', next: 'It needs a 30-day replay of exactly this version, and a version can only be started once. Load the latest state to see which applies.' }
  if (/immediate order proposal expired/i.test(text)) return { kind: 'stale', title: 'The price this buy-now order was drafted at is more than 15 minutes old.', next: 'Nothing was sent. Change anything in the rule to make a fresh version, replay it and confirm within 15 minutes.' }
  if (/^expired$/i.test(text)) return { kind: 'expired', title: 'The deadline in this rule has already passed.', next: 'Nothing was started. Set a later expiry, then replay and confirm the new version.' }
  if (/cooldown/i.test(text)) return { kind: 'cooldown', title: 'Your cooling-off period is still running.', next: 'You set it in your investor profile. Nothing can be started until it ends; your draft is saved.' }
  if (/already active/i.test(text)) return { kind: 'in-use', title: 'You already have a strategy running on the testnet.', next: 'Only one testnet strategy can run at a time. Close or cancel the other one first, or choose where to run this one below.' }
  if (/key already used/i.test(text)) return { kind: 'other', title: 'This confirmation was already used for another strategy.', next: 'Nothing was started. Reload the page and confirm again.' }
  if (status === 422 || /venue limits/i.test(text)) return { kind: 'limits', title: 'This size or rule is outside what the testnet accepts.', next: 'The testnet takes one ETH order of $15 to $100, held for five minutes at most. Change the amount, or run it with test money.' }
  if (status === 0) return { kind: 'other', title: 'The server could not be reached.', next: 'It is safe to press Confirm and start again: the same confirmation is never started twice.' }
  return { kind: 'other', title: fallback, next: 'Nothing was started. Load the latest state and try again.' }
}

// ── Distance to the trigger ─────────────────────────────────────────────────

export interface Distance {
  price: number
  reference: number
  /** The line: reference × (1 − drop%). */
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

/** Only a plain drop has a line to measure against. Anything else returns null: no distance is invented. */
export function distance(plan: Plan, check: Check | null | undefined): Distance | null {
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

export interface Context { symbol?: string; side?: 'buy' | 'sell'; mode?: Mode }

const fillKind = (mode: unknown): MarkKind => (mode === 'Testnet' ? 'testnet' : 'simulated')

/**
 * One event as a sentence. `previous` is the type of the event just before it for the same
 * strategy: the server records both a confirmation and a resume as ACTIVE, and only the
 * order tells them apart.
 */
export function tell(event: Happening, context: Context = {}, previous?: string): Told {
  const what = context.symbol ?? 'The price'
  const mode = (event.mode as Mode | undefined) ?? context.mode
  const reason = typeof event.reason === 'string' ? event.reason : ''
  const at = event.price !== undefined ? ` at ${usd(event.price as Money)}` : ''
  const trade = context.side === 'sell' ? 'sold' : 'bought'
  switch (event.type) {
    case 'REGISTERED':
      return { text: `Your account opened with ${usd(event.amount as Money)} of test money`, kind: null }
    case 'READY':
      return { text: (event.version ?? 1) > 1 ? `Your strategy was changed to version ${event.version}` : 'Your strategy was drafted', kind: 'suggestion' }
    case 'ACTIVE':
      if (previous === 'PAUSED') return { text: 'You resumed your strategy', kind: 'waiting' }
      return { text: mode === 'Watch' ? 'Your strategy was confirmed. It only watches' : 'Your strategy was confirmed', kind: mode === 'Watch' ? 'watch' : 'waiting' }
    case 'PAUSED':
      return { text: 'You paused new trades', kind: 'stopped' }
    case 'CANCELLED':
      return { text: `You cancelled it before anything was ${trade}`, kind: 'stopped' }
    case 'TRIGGERED':
      if (isExitReason(reason)) return { text: `Closing the position because ${exitWhy[reason]}${at ? ` (${what}${at})` : ''}`, kind: 'waiting' }
      if (reason === 'Scheduled entry') return { text: `Time for the next scheduled entry${at ? ` (${what}${at})` : ''}`, kind: 'waiting' }
      if (reason === 'now') return { text: `Your rule said right away${at ? `: ${what} was${at}` : ''}`, kind: 'waiting' }
      if (reason === 'drop' || reason === 'below' || reason === 'above') return { text: `${what} reached your line${at}`, kind: 'waiting' }
      return { text: `Your condition was met${at ? ` with ${what}${at}` : ''}`, kind: 'waiting' }
    case 'ORDER_SUBMITTED':
      return { text: 'Order sent to the testnet', kind: 'waiting' }
    case 'RECONCILING':
      return { text: 'Waiting for the exchange to confirm the order', kind: 'waiting' }
    case 'FILLED':
    case 'PARTIALLY_FILLED': {
      const part = event.type === 'PARTIALLY_FILLED' ? 'partly filled' : 'filled'
      const where = mode === 'Testnet' ? 'on the testnet' : 'with test money'
      return { text: `${isExitReason(reason) ? 'Closing order' : 'Order'} ${part} ${where}`, kind: fillKind(mode) }
    }
    case 'MONITORING':
      if (reason) return { text: 'The exchange refused the closing order. The position is still open', kind: 'problem' }
      return { text: 'Position open. Watching for the exit', kind: 'waiting' }
    case 'CLOSING':
      if (reason) return { text: closingWhy[reason] ?? 'Still closing the position', kind: reason.startsWith('Residual') ? 'waiting' : 'problem' }
      return { text: 'You asked to close the position', kind: 'waiting' }
    case 'CLOSED':
      if (reason === 'Alert triggered') return { text: `${what} met your condition${at}. Watch only, so nothing was bought`, kind: 'watch' }
      return { text: 'Position closed. This run is finished', kind: 'stopped' }
    case 'EXPIRED':
      return { text: reason ? 'The 60 seconds for an immediate testnet order ran out. Nothing was bought' : 'The deadline passed before your condition was met. Nothing was bought', kind: 'stopped' }
    case 'REJECTED':
      return { text: (refusedWhy[reason] ?? 'The order was refused. Nothing was bought.').replace(/\.$/, ''), kind: 'problem' }
    case 'FOLLOWED':
      return { text: `Someone joined a strategy you shared with ${usd(event.amount as Money)} of test money`, kind: null }
    default:
      return { text: cap(event.type.replace(/_/g, ' ').toLowerCase()), kind: null }
  }
}

export interface Line<E extends Happening = Happening> { event: E; told: Told }

/** Sentences for a list in the order it happened (oldest first). */
export function narrate<E extends Happening>(events: readonly E[], contextOf: (strategyId: string | undefined) => Context | undefined): Line<E>[] {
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

/** Fills from several sources without repeats, newest first. */
export function mergeFills(...lists: readonly (readonly Fill[] | undefined)[]): Fill[] {
  const seen = new Map<string, Fill>()
  for (const list of lists) for (const fill of list ?? []) seen.set(`${fill.cloid ?? ''}:${fill.oid}:${fill.trade_id ?? ''}`, fill)
  return [...seen.values()].sort((a, b) => b.time - a.time)
}

// ── Asking why ──────────────────────────────────────────────────────────────

export type Question = 'bought' | 'waiting' | 'changed'

export function questionText(q: Question, plan: Plan): string {
  if (plan.mode === 'Watch') return q === 'bought' ? 'Why did you alert me?' : q === 'waiting' ? 'Why haven\u2019t you alerted me yet?' : 'What changed?'
  const sell = plan.side === 'sell'
  return q === 'bought' ? (sell ? 'Why did you sell?' : 'Why did you buy?') : q === 'waiting' ? (sell ? 'Why haven\u2019t you sold yet?' : 'Why haven\u2019t you bought yet?') : 'What changed?'
}

const lastOf = (events: readonly Happening[], type: string) => [...events].reverse().find((e) => e.type === type)

function waitingWhy(x: Explanation, plan: Plan): string {
  const symbol = plan.symbol
  const act = plan.side === 'sell' ? 'sell' : 'buy'
  const rule = conditionText(plan.entry, plan.basis)
  const check = x.last_check as Check | null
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
      return refusedWhy[String(e?.reason ?? '')] ?? 'The order was refused, so nothing was bought.'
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

/** A plain answer to one question, built only from what the server recorded. */
export function answer(q: Question, x: Explanation, strategy: Strategy, versions: readonly Strategy[] = []): string[] {
  const plan = strategy.plan
  const symbol = plan.symbol
  const did = plan.side === 'sell' ? 'sold' : 'bought'
  const entries = x.fills.filter((f) => f.side === plan.side).sort((a, b) => a.time - b.time)
  const exits = x.fills.filter((f) => f.side !== plan.side).sort((a, b) => a.time - b.time)
  const withWhat = plan.mode === 'Testnet' ? 'on the Hyperliquid testnet' : 'with test money, in the simulation'
  const fillLine = (f: Fill) => `${f.quantity} ${symbol} at ${usd(f.price)} on ${stamp(f.time)}`

  if (plan.mode === 'Watch' && q !== 'changed') {
    const alert = x.events.find((e) => e.type === 'CLOSED' && e.reason === 'Alert triggered')
    if (alert) return [`${symbol} met your condition at ${usd(alert.price as Money)} on ${stamp(alert.time)}, so the alert was raised. This strategy only watches: nothing was bought.`]
    return q === 'bought' ? ['No alert has been raised yet.', waitingWhy(x, plan)] : [waitingWhy(x, plan)]
  }

  if (q === 'changed') {
    const out: string[] = []
    const changes: string[] = []
    for (let i = 1; i < versions.length; i++) {
      const before = versions[i - 1]!.plan
      const after = versions[i]!.plan
      for (const key of Object.keys(after) as (keyof Plan)[]) {
        if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
        const d = describeDiff(key, before[key], after[key], after.basis)
        changes.push(`Version ${versions[i]!.version}: ${d.label.toLowerCase()} went from ${d.before} to ${d.after}.`)
      }
    }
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
      `Because your rule was to ${plan.side === 'sell' ? 'sell' : 'buy'} ${usd(plan.amount, 0)} of ${symbol} ${rule}`
      + (trigger?.price !== undefined ? `, and when the price was checked at ${utcClockSeconds(trigger.time)}, ${symbol} was at ${usd(trigger.price as Money)}, which met it.` : ', and the condition was met.'),
    )
    out.push(`${cap(did)} ${fillLine(first)}, ${withWhat}. The fee was ${money(first.fee)}.`)
    if (entries.length > 1) out.push(`${entries.length - 1} more ${entries.length === 2 ? 'entry' : 'entries'} followed on schedule.`)
  }
  if (exits.length) {
    const last = exits[exits.length - 1]!
    const closing = [...x.events].reverse().find((e) => e.type === 'TRIGGERED' && isExitReason(e.reason))
    const why = closing ? exitWhy[String(closing.reason)] : undefined
    out.push(`The position was closed at ${usd(last.price)} on ${stamp(last.time)}${why ? `, because ${why}` : ''}.`)
  }
  return out
}
