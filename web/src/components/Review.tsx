import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { useActivate } from '@/api/queries'
import type { Backtest, Mode, Readiness, Strategy } from '@/api/types'
import { Mark } from '@/components/Mark'
import { confirmationKey, refusal, usesReference, type Refusal } from '@/lib/execution'
import { nowSeconds, usd, utcClockSeconds, utcStamp } from '@/lib/format'
import { conditionText, exitText } from '@/lib/plan'
import { modeMark, modeName, readinessView, statusView } from '@/lib/status'
import '@/styles/execution.css'

export interface ReviewProps {
  /** The exact version the reader is about to agree to. */
  strategy: Strategy
  /** Latest replay for that same version, or null while it is still being computed. */
  backtest: Backtest | null
  /** True while an edit is being saved or replayed: confirming must wait for it. */
  busy: boolean
  /** Ask the server for a fresh readiness check (refetches the strategy). */
  onRecheck: () => void
  /** The reader chose to run somewhere else. This is an edit and creates a new version. */
  onChangeMode: (mode: Mode) => void
}

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const modeNote: Record<Mode, string> = {
  Simulation: 'Test money, no exchange. Fills are simulated at the live price.',
  Testnet: 'A real order on an exchange test network, paid with test funds. Never real money.',
  Watch: 'Nothing will be bought. You get an alert in your activity when the condition is met.',
}

/** The newer of two readiness checks. A refused confirmation carries one that can be fresher than the page's. */
const fresher = (a: Readiness | null | undefined, b: Readiness | null | undefined) =>
  a && b ? (b.checked_at >= a.checked_at ? b : a) : (a ?? b ?? null)

export function Review({ strategy, backtest, busy, onRecheck, onChangeMode }: ReviewProps) {
  const activate = useActivate()
  const plan = strategy.plan
  const { strategy_id: id, version } = strategy
  const [refused, setRefused] = useState<Refusal | null>(null)
  const [checking, setChecking] = useState(false)
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // A refusal belongs to the version it was given for. A new version starts clean.
  const reset = activate.reset
  useEffect(() => { setRefused(null); reset() }, [id, version, reset])
  useEffect(() => () => { if (checkTimer.current) clearTimeout(checkTimer.current) }, [])

  const testnet = plan.mode === 'Testnet'
  const watch = plan.mode === 'Watch'
  const readiness = testnet ? fresher(strategy.execution_readiness, refused?.readiness) : null
  const ready = readinessView(readiness)
  // A replay restored with the strategy carries no version of its own: the server only ever
  // returns the one for the current version. A replay that names another version is refused.
  const replayOf = backtest as { strategy_id?: string; version?: number } | null
  const otherVersion = !!replayOf && replayOf.version !== undefined && (replayOf.version !== version || (replayOf.strategy_id !== undefined && replayOf.strategy_id !== id))
  const replayed = !!backtest && !otherVersion
  const started = activate.isSuccess && activate.data.strategy_id === id && activate.data.version === version
  const draft = strategy.status === 'READY' || strategy.status === 'AWAITING_CONFIRMATION'

  const blocked =
    busy ? 'Your change is being saved and replayed. You can confirm as soon as the replay of this version is done.'
    : otherVersion && replayOf?.strategy_id === id ? `The replay above is for version ${replayOf.version}. Version ${version} needs its own 30-day replay before you can confirm it.`
    : !replayed ? `Confirming needs a 30-day replay of exactly this version, and version ${version} has not been replayed yet.`
    : !draft ? `Version ${version} was already started. Its state is: ${statusView(strategy.status, plan.mode).label.toLowerCase()}.`
    : plan.expires_at && plan.expires_at <= nowSeconds() ? `The deadline in this rule, ${utcStamp(plan.expires_at)}, has passed. Set a later expiry to start it.`
    : testnet && !ready.ok ? `${ready.title} Orders stay off until the testnet is ready at 1× leverage.`
    : null

  const confirm = () => {
    if (blocked || activate.isPending || started) return
    setRefused(null)
    activate.mutate(
      { strategy_id: id, version, idempotency_key: confirmationKey(id, version) },
      {
        onError: (error) => {
          const r = error instanceof ApiError
            ? refusal(error.status, error.detail, error.message)
            : refusal(-1, null, 'Something went wrong before the confirmation was sent.')
          setRefused(r)
          // The server's view moved (another version, another state, new readiness): show the latest.
          if (r.kind === 'version' || r.kind === 'replay' || r.kind === 'readiness') onRecheck()
        },
      },
    )
  }

  const recheck = () => {
    setChecking(true)
    onRecheck()
    if (checkTimer.current) clearTimeout(checkTimer.current)
    checkTimer.current = setTimeout(() => setChecking(false), 1200)
  }

  const reference = !usesReference(plan.entry) ? 'Not used by this trigger'
    : plan.basis === 'instruction'
      ? `${plan.reference ? usd(plan.reference) : 'The price'}, fixed when you gave the instruction${plan.reference_time ? ` (${utcStamp(plan.reference_time)})` : ''}`
      : 'The UTC open: the price at 00:00 UTC on the day it is checked'

  const each = plan.installments > 1 ? Number(plan.amount) / plan.installments : null
  const elsewhere = testnet && (!ready.ok || refused?.kind === 'readiness' || refused?.kind === 'in-use' || refused?.kind === 'limits')

  return (
    <section className="panel exec-review" aria-label="Review your strategy">
      <h2>Review your strategy</h2>
      <p className="exec-lede">Read every line. This is exactly what will run, and nothing runs until you confirm.</p>

      <dl className="sheet exec-sheet">
        <dt>Asset</dt><dd>{plan.symbol}</dd>
        <dt>Instrument</dt>
        <dd>{testnet ? `${plan.symbol} perpetual on the Hyperliquid testnet` : watch ? 'None. Watch only' : `Simulated ${plan.symbol}, no exchange`}</dd>
        {watch ? (
          <><dt>Orders</dt><dd>None. Nothing will be bought or sold</dd></>
        ) : (
          <>
            <dt>Direction</dt><dd>{plan.side === 'buy' ? 'Long: buy first, sell at the exit' : 'Short: sell first, buy back at the exit'}</dd>
            <dt>Size</dt><dd>{usd(plan.amount)} of {testnet ? 'test funds' : 'test money'}{each ? `, ${usd(each)} per entry` : ''}</dd>
            <dt>Leverage</dt><dd>1×, fixed</dd>
          </>
        )}
        <dt>Trigger</dt><dd>{cap(conditionText(plan.entry, plan.basis))}</dd>
        <dt>Reference</dt><dd>{reference}</dd>
        <dt>Expires</dt><dd>{plan.expires_at ? utcStamp(plan.expires_at) : 'Does not expire'}</dd>
        {!watch && (
          <>
            <dt>Maximum entries</dt><dd>{plan.installments}{plan.installments > 1 ? `, one every ${plan.interval_days} day${plan.interval_days === 1 ? '' : 's'}` : ''}</dd>
            <dt>Exit</dt><dd>{exitText(plan)}</dd>
          </>
        )}
        <dt>Runs on</dt>
        <dd><Mark kind={modeMark(plan.mode)}>{modeName[plan.mode]}</Mark><span className="exec-note">{modeNote[plan.mode]}</span></dd>
        <dt>Version</dt><dd>You are agreeing to version {version}</dd>
      </dl>

      {testnet && (
        <div className={ready.ok ? 'exec-ready' : 'notice pencil exec-ready'} data-ready={ready.ok} aria-live="polite">
          <p><Mark kind={ready.ok ? 'testnet' : 'waiting'}>{ready.title}</Mark></p>
          {!ready.ok && <p className="small">{ready.next}</p>}
          <p className="tiny quiet num">
            {checking ? 'Checking' : readiness ? `Checked at ${utcClockSeconds(readiness.checked_at)}. The server looks again about every 20 seconds.` : 'Not checked yet.'}
          </p>
          {!ready.ok && (
            <div className="actions">
              <button type="button" className="btn line" onClick={recheck} disabled={checking || busy}>Check again</button>
            </div>
          )}
        </div>
      )}

      {refused && (
        <div className="notice error exec-refused" role="alert">
          <p><b>{refused.title}</b></p>
          <p>{refused.next}</p>
          {refused.readiness && <p className="small">{readinessView(refused.readiness).title}</p>}
          <div className="actions">
            {(refused.kind === 'version' || refused.kind === 'replay' || refused.kind === 'other') && (
              <button type="button" className="btn line" onClick={recheck}>Load the latest version</button>
            )}
            {refused.kind === 'cooldown' && <Link className="btn line" to="/onboarding">Open your investor profile</Link>}
            {refused.kind === 'in-use' && <Link className="btn line" to="/portfolio">See what is running</Link>}
            {refused.kind === 'signed-out' && <Link className="btn line" to="/login">Log in</Link>}
          </div>
        </div>
      )}

      {elsewhere && (
        <div className="exec-choices">
          <p className="small">Or choose yourself where it runs. Either choice makes a new version to replay and confirm; this draft and its replay stay saved.</p>
          <div className="actions">
            <button type="button" className="btn line" disabled={busy} onClick={() => onChangeMode('Simulation')}>Run it with test money instead</button>
            <button type="button" className="btn line" disabled={busy} onClick={() => onChangeMode('Watch')}>Just watch it</button>
          </div>
        </div>
      )}

      <div className="exec-go">
        <button type="button" className="btn ink" onClick={confirm} disabled={!!blocked || activate.isPending || started} aria-describedby="exec-go-note">
          {activate.isPending ? 'Starting' : 'Confirm and start'}
        </button>
        <p id="exec-go-note" className="small" aria-live="polite">
          {started
            ? <span role="status">Started. Version {version} is now {statusView(activate.data.status, plan.mode).label.toLowerCase()}.</span>
            : blocked
              ? <span className="exec-why">{blocked}</span>
              : <span className="quiet">Starts version {version}. {modeNote[plan.mode]}</span>}
        </p>
      </div>
    </section>
  )
}
