import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { keys, runBacktest, saveVersion, useStrategy } from '@/api/queries'
import type { Backtest, Mode, Plan, Strategy, StrategyBundle } from '@/api/types'
import { Mark } from '@/components/Mark'
import { PlanSentence, type Live } from '@/components/PlanSentence'
import { Replay, type ReplayView } from '@/components/Replay'
import { Review } from '@/components/Review'
import { Running } from '@/components/Running'
import { DiffList, Versions } from '@/components/Versions'
import { newId, utcStamp } from '@/lib/format'
import { amountLimits } from '@/lib/plan'
import {
  modeAdjustments, modePatch, planDiff, rangeLabel, readRange, redoTarget, restorePatch, undoTarget, type PlanDiff, type Trail,
} from '@/lib/replay'
import { statusView } from '@/lib/status'
import '@/styles/studio.css'
import { Analysis } from '@/components/Analysis'
import { Publish } from '@/components/Publish'

type Phase = 'idle' | 'saving' | 'replaying'
type How = 'edit' | 'words' | 'restore' | 'undo' | 'redo'

interface Pending {
  patch?: Partial<Plan>
  instruction?: string
  restore_version?: number
  how: How
  after?: (saved: Strategy) => void
}

interface Change { version: number; from: number; diff: PlanDiff; how: How; text?: string; target?: number }
interface Note { tone: 'info' | 'error'; text: string }
interface Failure { version: number; days: number; message: string }

/** Quick successive edits within this window are saved as one version. */
const COALESCE_MS = 250
const DRAFT = new Set(['READY', 'AWAITING_CONFIRMATION'])
const FINISHED = new Set(['CANCELLED', 'CLOSED', 'EXPIRED', 'REJECTED'])
const SUGGESTIONS = ['Make it safer', 'Double the amount', 'Only on Fridays', 'Add a stop loss']

const isAbort = (error: unknown) => (error as { name?: string } | null)?.name === 'AbortError'
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The stored replay belongs to the strategy's current version; one from an explicit request says which version it is for. */
function officialOf(bundle: StrategyBundle): Backtest | null {
  const b = bundle.backtest
  if (!b) return null
  return (b.version ?? bundle.strategy.version) === bundle.strategy.version ? b : null
}

function refusal(message: string, plan: Plan): string {
  if (/venue limits/i.test(message)) {
    const { min, max } = amountLimits('Testnet')
    return plan.mode === 'Testnet'
      ? `The server refused that change because it would break the testnet limits: one ETH order of $${min}–${max}, held for five minutes at most. Nothing was saved. Make a smaller change, or run it as a simulation first.`
      : 'The server refused that change because the plan would no longer be valid. Nothing was saved. Try a smaller change.'
  }
  if (/switch to Testnet/i.test(message)) {
    return `The server refused that change: “${message}” Nothing was saved. To move this rule to the testnet, choose it under “where it runs” in the sentence, which restates all four.`
  }
  if (/instruction snapshot/i.test(message)) {
    return 'No price was recorded when this idea was written, so a drop cannot be measured from it. Nothing was saved. Write a new idea to use a fixed reference price.'
  }
  return `The server refused that change: “${message}” Nothing was saved.`
}

export function StrategyPage() {
  const { id = '' } = useParams()
  return <Workbench key={id} id={id} />
}

function Workbench({ id }: { id: string }) {
  const client = useQueryClient()
  const query = useStrategy(id)
  const bundle = query.data
  const refetch = query.refetch
  const [search, setSearch] = useSearchParams()
  const days = readRange(search.toString())

  /** The plan with edits that are not saved yet, so the sentence answers at once. */
  const [draft, setDraft] = useState<Plan | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [note, setNote] = useState<Note | null>(null)
  const [change, setChange] = useState<Change | null>(null)
  const [shown, setShown] = useState<ReplayView | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [rangeNote, setRangeNote] = useState<string | null>(null)
  const [live, setLive] = useState<Live | null>(null)
  const [trail, setTrail] = useState<(Trail & { version: number }) | null>(null)
  const [words, setWords] = useState('')

  const queue = useRef<Pending | null>(null)
  const saving = useRef(false)
  /** The newest replay request. Anything older is aborted and its answer ignored. */
  const run = useRef<{ abort: AbortController } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const daysRef = useRef(days)
  daysRef.current = days
  const shownRef = useRef(shown)
  shownRef.current = shown
  /** Ranges the server has refused for this asset, so they are not asked for again until the reader chooses them again. */
  const refused = useRef(new Set<number>())

  const read = useCallback(() => client.getQueryData<StrategyBundle>(keys.strategy(id)), [client, id])

  const setDays = useCallback((next: number) => {
    setSearch((current) => {
      const params = new URLSearchParams(current)
      if (next === 30) params.delete('days')
      else params.set('days', String(next))
      return params
    }, { replace: true })
  }, [setSearch])

  const replay = useCallback(async (version: number, need30: boolean, range: number | null) => {
    const wants = [...(need30 ? [30] : []), ...(range !== null && range !== 30 ? [range] : [])]
    if (wants.length === 0) return
    run.current?.abort.abort()
    const mine = { abort: new AbortController() }
    run.current = mine
    setPhase('replaying')
    setFailure(null)
    const results = await Promise.allSettled(wants.map(async (d) => {
      const request_id = newId()
      const backtest = await runBacktest({ strategy_id: id, version, days: d, request_id }, mine.abort.signal)
      return { backtest, request_id }
    }))
    if (run.current !== mine) return
    run.current = null
    setPhase(saving.current ? 'saving' : 'idle')

    for (const [i, result] of results.entries()) {
      const d = wants[i]!
      if (result.status === 'fulfilled') {
        const { backtest, request_id } = result.value
        if (backtest.request_id !== request_id) {
          setFailure({ version, days: d, message: 'The answer did not match the request that was sent.' })
          continue
        }
        // The strategy may have moved on while this was being calculated.
        if (backtest.version !== read()?.strategy.version) continue
        if (d === 30) {
          await client.cancelQueries({ queryKey: keys.strategy(id) })
          const before = read()
          if (!before || before.strategy.version !== backtest.version) continue
          client.setQueryData<StrategyBundle>(keys.strategy(id), { ...before, backtest })
          // A first 30-day replay moves a draft on to "awaiting confirmation": ask the server rather than assume.
          if (before.strategy.status === 'READY') void client.invalidateQueries({ queryKey: keys.strategy(id) })
        }
        if (d === daysRef.current) {
          setShown({ backtest, version: backtest.version, days: d })
          setRangeNote(null)
        }
      } else {
        const error = result.reason as unknown
        if (isAbort(error)) continue
        const message = error instanceof ApiError ? error.message : 'Something went wrong while calculating.'
        if (error instanceof ApiError && error.status === 409) {
          await refetch()
          setNote({ tone: 'info', text: 'This strategy changed while its replay was being calculated. The latest version has been loaded.' })
        } else if (d !== 30 && error instanceof ApiError && error.status === 422) {
          // The server cannot replay this far back for this asset: say so, and keep what it can do.
          refused.current.add(d)
          if (daysRef.current !== d) continue
          const last = shownRef.current
          const back = last && last.days !== d ? last.days : 30
          const symbol = read()?.strategy.plan.symbol ?? 'this asset'
          setRangeNote(`${capital(rangeLabel(d))} is not available for ${symbol}. The server says: “${message}” Showing ${rangeLabel(back)} instead.`)
          setDays(back)
        } else {
          setFailure({ version, days: d, message })
        }
      }
    }
  }, [client, id, refetch, read, setDays])

  const flush = useCallback(async () => {
    if (saving.current) return
    const item = queue.current
    const base = read()?.strategy
    if (!item || !base) return
    queue.current = null
    // Any replay still running is for a version that is about to be replaced.
    run.current?.abort.abort()
    run.current = null
    saving.current = true
    setPhase('saving')
    setFailure(null)
    const request_id = newId()
    try {
      const saved = await saveVersion({
        strategy_id: id, version: base.version, request_id,
        patch: item.patch, instruction: item.instruction, restore_version: item.restore_version,
      })
      if (saved.request_id !== request_id) throw new ApiError(0, null, 'The answer did not match the request that was sent.')
      await client.cancelQueries({ queryKey: keys.strategy(id) })
      const { diff, ...strategy } = saved
      const before = read()
      client.setQueryData<StrategyBundle>(keys.strategy(id), {
        strategy,
        versions: [...(before?.versions ?? []).filter((v) => v.version < strategy.version), strategy],
        backtest: null,
      })
      setChange({
        version: strategy.version, from: base.version, diff: (diff as PlanDiff | undefined) ?? planDiff(base.plan, strategy.plan),
        how: item.how, text: item.instruction, target: item.restore_version,
      })
      item.after?.(saved)
      void client.invalidateQueries({ queryKey: keys.home })
      saving.current = false
      const next = queue.current as Pending | null
      if (next) {
        setDraft({ ...strategy.plan, ...next.patch })
        void flushRef.current()
      } else {
        setDraft(null)
        void replay(strategy.version, true, daysRef.current)
      }
    } catch (error) {
      saving.current = false
      queue.current = null
      setDraft(null)
      setLive(null)
      setPhase('idle')
      if (isAbort(error)) return
      if (error instanceof ApiError && error.status === 409) {
        const running = /running/i.test(error.message)
        await refetch()
        setNote({
          tone: 'info',
          text: running
            ? 'That change was not saved, because this version is running. Pause and cancel it, or close its position, before changing the rule. The latest version has been loaded.'
            : 'This strategy was changed somewhere else, so that change was not saved. The latest version has been loaded: check it, then make your change again.',
        })
      } else if (error instanceof ApiError && error.status === 422 && item.instruction && /no change recogni[sz]ed/i.test(error.message)) {
        // The words stay in the field, so the reader rephrases instead of retyping.
        setWords(item.instruction)
        setNote({
          tone: 'info',
          text: `“${item.instruction}” did not change the rule, so no new version was saved. In words, the server understands a few requests so far: safer, double, opposite, a stop loss and Fridays. For anything else, change the highlighted words in the sentence.`,
        })
      } else if (error instanceof ApiError && error.status === 422) {
        if (item.instruction) setWords(item.instruction)
        setNote({ tone: 'error', text: refusal(error.message, base.plan) })
      } else {
        const message = error instanceof ApiError ? error.message : 'Something went wrong.'
        setNote({ tone: 'error', text: `${message} Your change was not saved, and the rule is back at version ${base.version}.` })
      }
    }
  }, [client, id, refetch, read, replay])
  const flushRef = useRef(flush)
  flushRef.current = flush

  /** A change to the plan. Changes made close together, or while a save is on its way, go out as one version. */
  const edit = useCallback((patch: Partial<Plan>) => {
    const base = read()?.strategy
    if (!base) return
    const merged = { ...queue.current?.patch, ...patch }
    queue.current = { patch: merged, how: 'edit' }
    setDraft((d) => ({ ...(d ?? base.plan), ...patch }))
    setLive(null)
    setNote(null)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => { timer.current = null; void flushRef.current() }, COALESCE_MS)
  }, [read])

  /** A whole-version action (words, restore, undo, redo). Only offered while nothing else is on its way. */
  const act = useCallback((item: Pending) => {
    if (saving.current || queue.current) return
    queue.current = item
    setNote(null)
    void flushRef.current()
  }, [])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
    run.current?.abort.abort()
    run.current = null
  }, [])

  // The stored 30-day replay is the picture to show whenever 30 days is the chosen range.
  useEffect(() => {
    if (!bundle || days !== 30) return
    const official = officialOf(bundle)
    const v = bundle.strategy.version
    if (official && !(shown && shown.version === v && shown.days === 30)) setShown({ backtest: official, version: v, days: 30 })
  }, [bundle, days, shown])

  // Run whatever replay is missing for the current version: on first load, after a reload, or after a range change.
  useEffect(() => {
    if (!bundle || saving.current || queue.current || run.current) return
    const v = bundle.strategy.version
    if (failure && failure.version === v) return
    const need30 = officialOf(bundle) === null
    const needRange = days !== 30 && !refused.current.has(days) && !(shown && shown.version === v && shown.days === days)
    if (need30 || needRange) void replay(v, need30, needRange ? days : null)
  }, [bundle, days, shown, failure, phase, replay])

  if (query.isPending) return <main className="page"><p className="busy" role="status">Opening your strategy</p></main>
  if (!bundle) {
    const missing = query.error instanceof ApiError && query.error.status === 404
    return (
      <main className="page narrow">
        <p className="notice error" role="alert">
          {missing
            ? 'This strategy could not be found. It may have been made with a different account.'
            : `This strategy could not be loaded. ${query.error instanceof ApiError ? query.error.message : 'Check your connection and try again.'}`}
        </p>
        <div className="actions" style={{ marginTop: 16 }}>
          {!missing && <button type="button" className="btn line" onClick={() => void refetch()}>Try again</button>}
          <Link className="btn plain" to="/home">Write a new idea</Link>
        </div>
      </main>
    )
  }

  const { strategy, versions } = bundle
  const plan = draft ?? strategy.plan
  const isDraft = DRAFT.has(strategy.status)
  const finished = FINISHED.has(strategy.status)
  const status = statusView(strategy.status, strategy.plan.mode)
  const official = officialOf(bundle)
  const busy = phase !== 'idle' || draft !== null
  const fresh = shown !== null && shown.version === strategy.version && shown.days === days && draft === null && phase !== 'saving'
  const viewPlan = shown ? versions.find((v) => v.version === shown.version)?.plan ?? null : null

  const position: Trail = trail && trail.version === strategy.version ? trail : { at: strategy.version, top: strategy.version }
  const undoTo = undoTarget(versions, position, strategy.plan)
  const redoTo = redoTarget(versions, position, strategy.plan)
  const bringBack = (target: number, how: 'undo' | 'redo' | 'restore', after?: Pending['after']) => {
    const older = versions.find((v) => v.version === target)?.plan
    act({ restore_version: target, patch: older && restorePatch(older, strategy.plan), how, after })
  }
  const stepTo = (target: number, how: 'undo' | 'redo') =>
    bringBack(target, how, (saved) => setTrail({ at: target, top: position.top, version: saved.version }))

  /** Where it runs. A move to the testnet may also bring the amount and holding time inside its limits: say so when it does. */
  const changeMode = (mode: Mode) => {
    if (mode === plan.mode) return
    const patch = modePatch(plan, mode)
    edit(patch)
    const adjusted = modeAdjustments(plan, patch)
    if (adjusted) setNote({ tone: 'info', text: adjusted })
  }

  // What the newest version changed: the server's own diff right after a save, and the same comparison after a reload.
  const previous = versions.find((v) => v.version === strategy.version - 1)
  const latest: Change | null = change && change.version === strategy.version
    ? change
    : previous ? { version: strategy.version, from: previous.version, diff: planDiff(previous.plan, strategy.plan), how: 'edit' } : null

  const chooseRange = (d: number) => {
    if (d === days) return
    // A replay still running for the range being left is no longer wanted.
    if (run.current && !saving.current) {
      run.current.abort.abort()
      run.current = null
      setPhase('idle')
    }
    refused.current.delete(d)
    setRangeNote(null)
    setFailure(null)
    setDays(d)
  }

  const submitWords = (text: string) => {
    const instruction = text.trim()
    if (!instruction || busy) return
    setWords('')
    act({ instruction, how: 'words' })
  }

  const onLive = (value: number | null, from: Live['from']) => {
    const saved = plan.entry.op === 'drop' ? plan.entry.value : undefined
    setLive(value === null || value === saved ? null : { value, from })
  }

  return (
    <main className="page studio-page">
      {!isDraft && <div className="studio-running"><Running bundle={bundle} /></div>}

      <div className="studio">
        <header className="studio-head">
          <h1 className="studio-idea">You wrote: <q>{strategy.original_idea}</q></h1>
          <p className="statusline">
            <Mark kind={status.kind}>{status.label}</Mark>
            <span className="num" data-testid="version">Version {strategy.version}</span>
            {strategy.created_at ? <span className="quiet num">saved {utcStamp(strategy.created_at)}</span> : null}
            {isDraft && <span className="quiet">{status.detail}</span>}
          </p>
        </header>

        <section className="studio-editor" aria-label="Your rule">
          <PlanSentence plan={plan} locked={!isDraft} live={live} onLive={(v) => onLive(v, 'sentence')} onEdit={edit} onMode={changeMode} />

          {!isDraft && (
            <div className="studio-lock">
              <p className="small quiet">
                {finished
                  ? 'This run is finished, so its sentence is fixed. To change the rule, start a new draft from it.'
                  : 'This version has been started, so its sentence is fixed. To change the rule, pause and cancel it first.'}
              </p>
              {finished && (
                <button type="button" className="btn line small" disabled={busy} onClick={() => bringBack(strategy.version, 'restore')}>
                  Start a new draft from this version
                </button>
              )}
            </div>
          )}

          <div className="studio-feedback" aria-live="polite">
            {note && <p className={`notice${note.tone === 'error' ? ' error' : ''}`} role={note.tone === 'error' ? 'alert' : 'status'} data-testid="note">{note.text}</p>}
            {latest && (
              <div className="studio-change" data-testid="change">
                <p className="small">
                  <b>Version {latest.version}</b>{' '}
                  {latest.how === 'words' ? <>from your words “{latest.text}”</>
                    : latest.how === 'undo' ? <>undid back to version {latest.target}</>
                      : latest.how === 'redo' ? <>went forward again to version {latest.target}</>
                        : latest.how === 'restore' ? <>brought back version {latest.target} as a new draft</>
                          : <>changed version {latest.from}</>}
                  {Object.keys(latest.diff).length > 0 ? ':' : '.'}
                </p>
                <DiffList
                  diff={latest.diff}
                  basis={strategy.plan.basis}
                  empty={latest.how === 'words'
                    ? 'Nothing in the rule changed. The server understands only a few requests so far: safer, double, opposite, stop loss and Fridays. For anything else, change the highlighted words in the sentence.'
                    : 'Nothing in the rule changed.'}
                />
              </div>
            )}
          </div>

          {isDraft && (
            <form className="studio-words" onSubmit={(e: FormEvent) => { e.preventDefault(); submitWords(words) }}>
              <label htmlFor="studio-words-input">Change it in words</label>
              <div className="studio-words-row">
                <input
                  id="studio-words-input"
                  value={words}
                  maxLength={200}
                  autoComplete="off"
                  placeholder="Make it safer"
                  onChange={(e) => setWords(e.target.value)}
                />
                <button type="submit" className="btn small" disabled={busy || !words.trim()}>Change it</button>
              </div>
              <div className="chips" role="group" aria-label="Things you can ask for">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="chip" disabled={busy} onClick={() => submitWords(s)}>{s}</button>
                ))}
              </div>
            </form>
          )}
        </section>

        <Replay
          plan={plan}
          viewPlan={viewPlan}
          view={shown}
          version={strategy.version}
          stale={shown !== null && !fresh}
          phase={phase === 'idle' && draft ? 'saving' : phase}
          error={failure && failure.version === strategy.version ? failure.message : null}
          onRetry={() => setFailure(null)}
          days={days}
          onDays={chooseRange}
          rangeNote={rangeNote}
          live={live}
          onLive={(v) => onLive(v, 'chart')}
          onDrop={(value) => edit({ entry: { op: 'drop', value } })}
          locked={!isDraft}
        />

        <div className="studio-think">
          <Analysis analysis={strategy.analysis ?? official?.analysis} />
          <p className="studio-challenge">
            <Link className="btn line" to={`/strategy/${strategy.strategy_id}/lab`}>Challenge this strategy</Link>
            <span className="small quiet">See what else you could have done, what would have to happen for it to hurt, and how three investors would question it.</span>
          </p>
        </div>

        {isDraft && (
          <div className="studio-review">
            <Review
              strategy={strategy}
              backtest={official}
              busy={busy}
              onRecheck={() => void refetch()}
              onChangeMode={changeMode}
            />
          </div>
        )}

        <Versions
          versions={versions}
          current={strategy}
          busy={busy}
          blocked={isDraft || finished ? null : 'This version is running. Pause and cancel it, or close its position, before bringing back another version.'}
          undoTo={undoTo}
          redoTo={redoTo}
          onUndo={() => undoTo !== null && stepTo(undoTo, 'undo')}
          onRedo={() => redoTo !== null && stepTo(redoTo, 'redo')}
          onRestore={(v) => bringBack(v, 'restore')}
        />

        <div className="studio-publish">
          <Publish strategy={strategy} versions={versions} backtest={official} />
        </div>
      </div>
    </main>
  )
}
