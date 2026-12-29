import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { keys, useActivate } from '@/api/queries'
import type { Backtest, Mode, Readiness, Strategy, StrategyBundle } from '@/api/types'
import { Mark } from '@/components/Mark'
import { Outline, SheetList, useLedger, useNow } from '@/components/Running'
import {
  IMMEDIATE_SEND_SECONDS, confirmationKey, immediateWindow, modeNote, passBaton, refusal, sheetRows, sizeWarning, span, type Refusal,
} from '@/lib/execution'
import { nowSeconds, usd, utcClockSeconds, utcStamp } from '@/lib/format'
import { readinessView, statusView } from '@/lib/status'
import { withTransition } from '@/lib/transition'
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

/** The newer of two readiness checks. A refused confirmation carries one that can be fresher than the page's. */
const fresher = (a: Readiness | null | undefined, b: Readiness | null | undefined) =>
  a && b ? (b.checked_at >= a.checked_at ? b : a) : (a ?? b ?? null)

export function Review({ strategy, backtest, busy, onRecheck, onChangeMode }: ReviewProps) {
  const activate = useActivate()
  const client = useQueryClient()
  const ledger = useLedger()
  const now = useNow()
  const plan = strategy.plan
  const { strategy_id: id, version } = strategy
  const [refused, setRefused] = useState<Refusal | null>(null)
  const [checking, setChecking] = useState(false)
  const [signed, setSigned] = useState(false)
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // A refusal belongs to the version it was given for. A new version starts clean.
  const reset = activate.reset
  useEffect(() => { setRefused(null); reset() }, [id, version, reset])
  useEffect(() => () => { if (checkTimer.current) clearTimeout(checkTimer.current) }, [])
  // This sheet only leaves the page when the draft has stopped being a draft: tell the view that takes its place.
  useEffect(() => () => passBaton(id, false, performance.now()), [id])

  const testnet = plan.mode === 'Testnet'
  const readiness = testnet ? fresher(strategy.execution_readiness, refused?.readiness) : null
  const ready = readinessView(readiness)
  // A replay restored with the strategy carries no version of its own: the server only ever
  // returns the one for the current version. A replay that names another version is refused.
  const replayOf = backtest as { strategy_id?: string; version?: number } | null
  const otherVersion = !!replayOf && replayOf.version !== undefined && (replayOf.version !== version || (replayOf.strategy_id !== undefined && replayOf.strategy_id !== id))
  const replayed = !!backtest && !otherVersion
  const started = signed || (activate.isSuccess && activate.data.strategy_id === id && activate.data.version === version)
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
        onSuccess: (data) => {
          if (data.strategy_id !== id || data.version !== version) return
          passBaton(id, true, performance.now())
          // Drawn before the change below, so the browser has the signed sheet to travel from.
          flushSync(() => setSigned(true))
          // The server's answer is the started strategy. Showing it now, in one step, lets the sheet
          // fold into the record of what was agreed instead of blinking out while the page re-reads.
          withTransition(
            () => client.setQueryData<StrategyBundle>(keys.strategy(id), (before) => (before ? { ...before, strategy: { ...before.strategy, ...data } } : before)),
            () => document.querySelector('.exec-run') !== null,
            600,
          )
        },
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

  // The replay belongs to the page around this sheet; the review points at it and never runs it.
  const toReplay = () => document.querySelector('[aria-label="Replay"]')?.scrollIntoView({ block: 'center' })

  const tight = sizeWarning(plan, ledger.data)
  const immediate = immediateWindow(plan, strategy.created_at)
  const left = immediate?.confirmBy != null ? immediate.confirmBy - now : null
  const elsewhere = testnet && (!ready.ok || refused?.kind === 'readiness' || refused?.kind === 'in-use' || refused?.kind === 'limits' || refused?.kind === 'origin')
  const down = activate.isPending || started

  return (
    <section className="panel exec-review" aria-label="Review your strategy">
      <h2>Review your strategy</h2>
      <p className="exec-lede">Read every line. This is exactly what will run, and nothing runs until you confirm.</p>

      <div className="exec-paper" data-exec-travel={signed ? 'agreed' : undefined}>
        <Outline />
        <SheetList rows={sheetRows(plan)} />

        {tight && (
          <div className="notice pencil exec-warn" role="note" data-warn="size">
            <p><b>This is more test money than the simulation has free.</b></p>
            <p className="small num">
              {tight.entries > 1 ? `Each of the ${tight.entries} entries is ${usd(tight.each)}` : `The order is ${usd(tight.each)}`}, and about {usd(tight.room)} is free right now.
              You can still start it, but if that is still so when the order is due, the simulation refuses the order and nothing is bought. A smaller amount fits.
            </p>
          </div>
        )}

        {immediate && (
          <div className="notice pencil exec-warn" role="note" data-warn="window">
            <p><b>This order goes out as soon as you confirm, so the price has to be fresh.</b></p>
            <p className="small num">
              After you confirm, the server has {IMMEDIATE_SEND_SECONDS} seconds to send the order at the current price. If the testnet cannot take it in that time, it expires and nothing is bought.{' '}
              {left === null ? 'A draft like this must also be confirmed within 15 minutes of when it was saved.'
                : left > 0 ? `Confirm by ${utcClockSeconds(immediate.confirmBy!)}, ${span(left)} from now: a draft like this is only good for 15 minutes after it was saved.`
                : `This draft was saved more than 15 minutes ago (the limit passed at ${utcClockSeconds(immediate.confirmBy!)}), so the server will not send it. Change anything in the rule to make a fresh version.`}
            </p>
          </div>
        )}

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

        <div className="exec-go">
          <p className="exec-sign serif num">You are agreeing to version {version}</p>
          <span className="exec-key" data-down={down || undefined}>
            <button type="button" className="btn ink" onClick={confirm} disabled={!!blocked || down} aria-busy={activate.isPending || undefined} aria-describedby="exec-go-note">
              {activate.isPending ? 'Starting' : 'Confirm and start'}
            </button>
          </span>
          <p id="exec-go-note" className="small" aria-live="polite">
            {started
              ? <span role="status">Started. Version {version} is now running.</span>
              : blocked
                ? <span className="exec-why">{blocked}</span>
                : <span className="quiet">Starts version {version}. {modeNote[plan.mode]}</span>}
          </p>

          {refused && (
            <div className="notice error exec-refused" role="alert">
              <p><b>{refused.title}</b></p>
              <p>{refused.next}</p>
              {refused.readiness && <p className="small">{readinessView(refused.readiness).title}</p>}
              <div className="actions">
                {(refused.kind === 'version' || refused.kind === 'replay' || refused.kind === 'other') && (
                  <button type="button" className="btn line" onClick={recheck}>Load the latest version</button>
                )}
                {refused.kind === 'old-replay' && <button type="button" className="btn line" onClick={toReplay}>Go to the 30-day replay</button>}
                {refused.kind === 'cooldown' && <Link className="btn line" to="/onboarding">Open your investor profile</Link>}
                {refused.kind === 'in-use' && <Link className="btn line" to="/portfolio">See what is running</Link>}
                {refused.kind === 'signed-out' && <Link className="btn line" to="/login">Log in</Link>}
              </div>
            </div>
          )}
        </div>
      </div>

      {elsewhere && (
        <div className="exec-choices">
          <p className="small">Or choose yourself where it runs. Either choice makes a new version to replay and confirm; this draft and its replay stay saved.</p>
          <div className="actions">
            <button type="button" className="btn line" disabled={busy} onClick={() => onChangeMode('Simulation')}>Run it with test money instead</button>
            <button type="button" className="btn line" disabled={busy} onClick={() => onChangeMode('Watch')}>Just watch it</button>
          </div>
        </div>
      )}
    </section>
  )
}
