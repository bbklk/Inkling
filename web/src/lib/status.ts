import type { Mode, Readiness } from '@/api/types'
import type { MarkKind } from '@/components/Mark'

export interface StatusView { label: string; kind: MarkKind; detail: string; running: boolean; final: boolean }

const table: Record<string, Omit<StatusView, 'kind'> & { kind?: MarkKind }> = {
  READY: { label: 'Draft', detail: 'Not running. Nothing happens until you review and start it.', running: false, final: false, kind: 'suggestion' },
  AWAITING_CONFIRMATION: { label: 'Draft', detail: 'Not running. Nothing happens until you review and start it.', running: false, final: false, kind: 'suggestion' },
  ACTIVE: { label: 'Watching the price', detail: 'Started. The server checks the price for you, even after you log out.', running: true, final: false, kind: 'waiting' },
  // The server's name for a filled entry whose position is open and being watched for its exit.
  MONITORING: { label: 'Filled, position open', detail: 'The order filled. The server watches the position until its exit, even after you log out.', running: true, final: false },
  TRIGGERED: { label: 'Condition met', detail: 'Your condition was met. The order is being prepared.', running: true, final: false, kind: 'waiting' },
  ORDER_SUBMITTED: { label: 'Order sent', detail: 'The order was sent. Waiting for the exchange to confirm it.', running: true, final: false, kind: 'waiting' },
  RECONCILING: { label: 'Checking the order', detail: 'The exchange has not confirmed the order yet. It will not be sent twice.', running: true, final: false, kind: 'waiting' },
  PARTIALLY_FILLED: { label: 'Partly filled', detail: 'Part of the order has filled. The rest is still open.', running: true, final: false },
  FILLED: { label: 'Filled', detail: 'The order filled. The position is open until its exit.', running: true, final: false },
  PAUSED: { label: 'Paused', detail: 'No new trades will be placed. Any open position stays open.', running: false, final: false, kind: 'stopped' },
  CLOSING: { label: 'Closing', detail: 'Closing the open position.', running: true, final: false, kind: 'waiting' },
  CLOSED: { label: 'Closed', detail: 'The position was closed. This run is finished.', running: false, final: true, kind: 'stopped' },
  CANCELLED: { label: 'Cancelled', detail: 'Cancelled before it traded.', running: false, final: true, kind: 'stopped' },
  EXPIRED: { label: 'Expired', detail: 'The deadline passed and the condition was never met. Nothing was bought.', running: false, final: true, kind: 'stopped' },
  PRECHECK_FAILED: { label: 'Not sent', detail: 'A check before sending the order failed, so nothing was sent.', running: false, final: true, kind: 'problem' },
  REJECTED: { label: 'Rejected', detail: 'The order was refused. Nothing was bought.', running: false, final: true, kind: 'problem' },
}

export function statusView(status: string, mode: Mode): StatusView {
  const row = table[status]
  if (!row) return { label: status.replace(/_/g, ' ').toLowerCase(), kind: 'waiting', detail: '', running: false, final: false }
  const fillKind: MarkKind = mode === 'Testnet' ? 'testnet' : mode === 'Simulation' ? 'simulated' : 'watch'
  return { ...row, kind: row.kind ?? fillKind }
}

export const modeMark = (mode: Mode): MarkKind => (mode === 'Testnet' ? 'testnet' : mode === 'Simulation' ? 'simulated' : 'watch')

export const modeName: Record<Mode, string> = { Testnet: 'Hyperliquid testnet', Simulation: 'Simulation', Watch: 'Watch only' }

export interface ReadinessView { ok: boolean; title: string; next: string }

/** Testnet entries are only offered when the latest check says ready, READY and exactly 1×. */
export function readinessView(r: Readiness | null | undefined): ReadinessView {
  if (!r) return { ok: false, title: 'Testnet has not been checked yet.', next: 'Check again to see whether orders can be sent.' }
  if (r.ready && r.reason_code === 'READY' && r.leverage === 1) return { ok: true, title: 'Testnet is ready at 1× leverage.', next: '' }
  switch (r.reason_code) {
    case 'CONFIG_PENDING': return { ok: false, title: 'Testnet trading is not set up on the server yet.', next: 'Your draft and its replay are saved. Check again later, or change where it runs.' }
    case 'AUTH_INVALID': return { ok: false, title: 'The testnet wallet authorisation needs to be verified.', next: 'No order can be signed until it is. Your draft is saved.' }
    case 'LEVERAGE_PENDING': return { ok: false, title: 'Waiting for leverage to be set to 1×.', next: 'Orders stay off until the exchange confirms 1×. Check again in a moment.' }
    case 'INSUFFICIENT_MARGIN': return { ok: false, title: 'The testnet wallet does not have enough margin for this size.', next: 'Lower the amount, or check again once funds are added.' }
    case 'VENUE_UNAVAILABLE': return { ok: false, title: 'Hyperliquid testnet is not responding right now.', next: 'Nothing was sent. Check again in a moment.' }
    case 'READY': return { ok: false, title: `Testnet reports ${r.leverage ?? 'unknown'}× leverage, and only 1× is allowed.`, next: 'Check again once leverage is 1×.' }
  }
}
