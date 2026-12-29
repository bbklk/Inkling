import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, get } from '@/api/client'
import { keys, useActivate } from '@/api/queries'
import type { Backtest, Mode, Readiness, Strategy, StrategyBundle } from '@/api/types'
import { Mark } from '@/components/Mark'
import { Outline, revealInPlace, useLedger, useNow } from '@/components/Running'
import { Start, holdClearer, type Asked } from '@/components/execution/Start'
import {
  IMMEDIATE_SEND_SECONDS, SLOW_ANSWER_MS, blockingText, confirmationKey, immediateWindow, modeNote, outcomeUnknown, passBaton, pledge, refusal, sizeWarning, span,
  type Availability, type Refusal,
} from '@/lib/execution'
import { nowSeconds, usd, utcClockSeconds, utcStamp } from '@/lib/format'
import { useReducedMotion } from '@/lib/motion'
import { readinessView, statusView } from '@/lib/status'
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

/** The first sentence of a note: all there is room for where the sheet is narrow. */
const firstSentence = (note: string) => note.slice(0, note.indexOf('. ') + 1 || note.length)

/** What is known about a start whose answer never arrived. */
type Lost = 'reading' | 'not-started' | 'unread'

export function Review({ strategy, backtest, busy, onRecheck, onChangeMode }: ReviewProps) {
  const activate = useActivate()
  const client = useQueryClient()
  const ledger = useLedger()
  const now = useNow()
  const still = useReducedMotion()
  const plan = strategy.plan
  const { strategy_id: id, version } = strategy
  const [asked, setAsked] = useState<Asked>('no')
  const [refused, setRefused] = useState<Refusal | null>(null)
  const [slow, setSlow] = useState(false)
  const [lost, setLost] = useState<Lost | null>(null)
  const [checking, setChecking] = useState(false)
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const root = useRef<HTMLElement>(null)
  /** True from the click until the server's answer is known: a second click sends nothing. */
  const flying = useRef(false)
  /** How many times this one request has gone out. Past the first, a refusal may only mean the first one got there. */
  const sends = useRef(0)
  /** The server's answer, kept until the ink has reached the end. */
  const answer = useRef<Strategy | null>(null)

  // A refusal belongs to the version it was given for. A new version starts clean.
  const reset = activate.reset
  useEffect(() => {
    setRefused(null); setAsked('no'); setSlow(false); setLost(null)
    flying.current = false
    sends.current = 0
    answer.current = null
    reset()
  }, [id, version, reset])
  useEffect(() => () => {
    if (checkTimer.current) clearTimeout(checkTimer.current)
    if (slowTimer.current) clearTimeout(slowTimer.current)
  }, [])
  // This sheet only leaves the page when the draft has stopped being a draft: tell the view that takes its place.
  useEffect(() => () => passBaton(id, false, performance.now()), [id])
  // Leaving the page ends what is shown about the request, never the request.
  useEffect(() => (root.current ? holdClearer(root.current) : undefined), [])

  const testnet = plan.mode === 'Testnet'
  const readiness = testnet ? fresher(strategy.execution_readiness, refused?.readiness) : null
  const ready = readinessView(readiness)
  // What the server names as blocking a new order, when it names anything, comes before the general state.
  const why = !ready.ok ? blockingText(readiness) : null
  const most = readiness?.max_order_amount
  // A replay restored with the strategy carries no version of its own: the server only ever
  // returns the one for the current version. A replay that names another version is refused.
  const replayOf = backtest as { strategy_id?: string; version?: number } | null
  const otherVersion = !!replayOf && replayOf.version !== undefined && (replayOf.version !== version || (replayOf.strategy_id !== undefined && replayOf.strategy_id !== id))
  const replayed = !!backtest && !otherVersion
  const draft = strategy.status === 'READY' || strategy.status === 'AWAITING_CONFIRMATION'

  const blocked =
    busy ? 'Your change is being saved and replayed. You can start it as soon as the replay of this version is done.'
    : otherVersion && replayOf?.strategy_id === id ? `The replay above is for version ${replayOf.version}. Version ${version} needs its own 30-day replay before you can start it.`
    : !replayed ? `Starting needs a 30-day replay of exactly this version, and version ${version} has not been replayed yet.`
    : !draft ? `Version ${version} was already started. Its state is: ${statusView(strategy.status, plan.mode).label.toLowerCase()}.`
    : plan.expires_at && plan.expires_at <= nowSeconds() ? `The deadline in this rule, ${utcStamp(plan.expires_at)}, has passed. Set a later expiry to start it.`
    : testnet && !ready.ok ? `${why ?? ready.title} Orders stay off until the testnet is ready at 1× leverage.`
    : null

  const quiet = () => {
    if (slowTimer.current) clearTimeout(slowTimer.current)
    slowTimer.current = null
    setSlow(false)
  }

  /** The server agreed. The ink runs to the end first; `land` then shows what was started. */
  const agreed = (data: Strategy) => {
    quiet()
    setLost(null)
    answer.current = data
    setAsked('agreed')
  }

  const land = () => {
    const data = answer.current
    if (!data) return
    passBaton(id, true, performance.now())
    // The server's answer is the started strategy. Showing it at once lets the signature be
    // written where the reader is looking, instead of after the page has read it all again.
    client.setQueryData<StrategyBundle>(keys.strategy(id), (before) => (before ? { ...before, strategy: { ...before.strategy, ...data } } : before))
  }

  const turnedDown = (r: Refusal) => {
    quiet()
    flying.current = false
    setLost(null)
    setAsked('refused')
    setRefused(r)
    // The server's view moved (another version, another state, new readiness): show the latest.
    if (r.kind === 'version' || r.kind === 'replay' || r.kind === 'readiness') onRecheck()
  }

  /**
   * The answer was lost, so it is not known whether the server started this version. The strategy
   * is read again, and only what the server says about it is believed.
   */
  const reread = async (otherwise: Refusal | null) => {
    quiet()
    setLost('reading')
    try {
      const fresh = await get<StrategyBundle>(`/api/strategies/${id}`)
      const s = fresh.strategy
      if (s.version === version && s.confirmation && s.status !== 'READY' && s.status !== 'AWAITING_CONFIRMATION') { agreed(s); return }
      if (otherwise) { turnedDown(otherwise); return }
      flying.current = false
      setAsked('refused')
      setLost('not-started')
    } catch {
      flying.current = false
      setAsked('refused')
      setLost('unread')
    }
  }

  /** Sends the one confirmation this version can have. Sent again, it is the same request with the same key. */
  const send = () => {
    flying.current = true
    sends.current += 1
    const again = sends.current > 1
    setRefused(null)
    setLost(null)
    setSlow(false)
    setAsked('sent')
    if (slowTimer.current) clearTimeout(slowTimer.current)
    slowTimer.current = setTimeout(() => setSlow(true), SLOW_ANSWER_MS)
    activate.mutate(
      { strategy_id: id, version, idempotency_key: confirmationKey(id, version) },
      {
        onSuccess: (data) => { if (data.strategy_id === id && data.version === version) agreed(data) },
        onError: (error) => {
          const status = error instanceof ApiError ? error.status : -1
          const r = error instanceof ApiError
            ? refusal(error.status, error.detail, error.message)
            : refusal(-1, null, 'Something went wrong before the confirmation was sent.')
          if (outcomeUnknown(status)) void reread(null)
          // A request sent twice can be refused the second time only because the first one got there.
          else if (again && r.kind !== 'signed-out') void reread(r)
          else turnedDown(r)
        },
      },
    )
  }

  /** The one click. A second click while the first is on its way sends nothing. */
  const start = () => {
    if (blocked || flying.current || asked === 'agreed') return
    send()
  }
  /** The reader asked for the same request to be sent again while the first has not been answered. */
  const retry = () => {
    if (blocked || asked === 'agreed') return
    send()
  }

  const recheck = () => {
    setChecking(true)
    onRecheck()
    if (checkTimer.current) clearTimeout(checkTimer.current)
    checkTimer.current = setTimeout(() => setChecking(false), 1200)
  }

  // What the server said has to be seen: inside a sheet that scrolls, it is brought into view when it appears.
  const reveal = (el: HTMLElement | null) => { if (el) revealInPlace(el) }

  // The replay belongs to the page around this sheet; the review points at it and never runs it.
  const toReplay = () => document.querySelector('[aria-label="Replay"]')?.scrollIntoView({ block: 'nearest' })

  const available: Availability = !testnet
    ? { ok: true, text: plan.mode === 'Watch' ? 'Yes. Watching needs no exchange.' : 'Yes. The simulation is always open.' }
    : { ok: ready.ok, text: `${ready.ok ? 'Yes.' : 'Not now.'} ${why ?? ready.title}` }
  const terms = pledge(plan, available)
  const tight = sizeWarning(plan, ledger.data)
  const immediate = immediateWindow(plan, strategy.created_at)
  const left = immediate?.confirmBy != null ? immediate.confirmBy - now : null
  const elsewhere = testnet && (!ready.ok || refused?.kind === 'readiness' || refused?.kind === 'in-use' || refused?.kind === 'limits' || refused?.kind === 'origin')
  const sent = asked === 'sent'
  const started = asked === 'agreed'

  return (
    <section className="panel exec-review" aria-label="Review your strategy" ref={root}>
      <h2>Review your strategy</h2>
      <p className="exec-lede">Your rule is still in pencil. These ten lines are what you agree to when you start it, and nothing runs until you do.</p>

      <div className="exec-paper">
        <Outline />

        <div className="exec-terms">
          <p className="exec-sign serif num">You are agreeing to version {version}</p>
          <dl className="exec-pledge">
            {terms.rows.map((row) => (
              <div key={row.key} data-term={row.key} data-matter={row.ink ? 'ink' : 'pencil'} data-ok={row.key === 'available' ? available.ok : undefined}>
                <dt>{row.label}</dt>
                <dd className="num">
                  {row.mark ? <Mark kind={row.mark}>{row.value}</Mark> : row.value}
                  {row.note && <span className="exec-note">{firstSentence(row.note)}<span className="exec-note-more">{row.note.slice(firstSentence(row.note).length)}</span></span>}
                </dd>
              </div>
            ))}
          </dl>
        </div>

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
            <p><Mark kind={ready.ok ? 'testnet' : 'waiting'}>{why ?? ready.title}</Mark></p>
            {!ready.ok && !why && <p className="small">{ready.next}</p>}
            {most != null && <p className="small num" data-testid="most">The most the testnet takes in one order right now is {usd(most)}.</p>}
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

        <div className="exec-go" data-asked={asked}>
          <div className="exec-bar">
          <Start
            label={terms.action}
            doneLabel={`Started version ${version}`}
            disabled={!!blocked}
            asked={asked}
            still={still}
            onPress={start}
            onLanded={land}
            describedBy="exec-go-note"
          />
          <div id="exec-go-note" className="small" aria-live="polite">
            {started
              ? <p role="status">Started. Version {version} is now running.</p>
              : lost === 'reading'
                ? <p role="status">Checking. The answer did not arrive, so the strategy is being read again to see whether it started.</p>
                : sent && slow
                  ? (
                    <p className="exec-slow" role="status">
                      <span>Waiting for the server…</span>
                      <button type="button" className="btn line" onClick={retry}>Retry</button>
                      <span className="quiet">Retry sends the same request again. It can never start twice.</span>
                    </p>
                  )
                  : sent
                    ? <p role="status">Starting version {version}.</p>
                    : blocked
                      ? <p className="exec-why">{blocked}</p>
                      : <p className="quiet">One click starts version {version}.<span className="exec-mode-note"> {modeNote[plan.mode]}</span></p>}
          </div>
          </div>

          {lost === 'not-started' && (
            <div className="notice error exec-refused" role="alert" data-lost="not-started" ref={reveal}>
              <p><b>It did not start.</b></p>
              <p>The answer to your click never arrived, so the strategy was read again: it is still a draft, and nothing was started. Starting it again sends the same request.</p>
            </div>
          )}
          {lost === 'unread' && (
            <div className="notice error exec-refused" role="alert" data-lost="unread" ref={reveal}>
              <p><b>It is not known yet whether this started.</b></p>
              <p>The answer to your click never arrived, and the strategy could not be read again either. Check again reads it from the server. Starting it again is safe too: the same request can never start twice.</p>
              <div className="actions">
                <button type="button" className="btn line" onClick={() => void reread(null)}>Check again</button>
              </div>
            </div>
          )}
          {refused && (
            <div className="notice error exec-refused" role="alert" ref={reveal}>
              <p><b>{refused.title}</b></p>
              {refused.said && <p className="exec-said-by-server">The server said: <q>{refused.said}</q></p>}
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
