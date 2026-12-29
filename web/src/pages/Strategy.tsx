import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, get } from '@/api/client'
import { keys, runBacktest, saveVersion, useStrategy } from '@/api/queries'
import type { Backtest, Idea, Mode, Plan, Strategy, StrategyBundle } from '@/api/types'
import { Analysis } from '@/components/Analysis'
import { Mark } from '@/components/Mark'
import { PlanNotes, PlanParts, PlanSentence, type Live, type Rewrite } from '@/components/PlanSentence'
import { Publish } from '@/components/Publish'
import { Replay, type Frozen, type ReplayView } from '@/components/Replay'
import { Review } from '@/components/Review'
import { Running } from '@/components/Running'
import { DiffList, Versions } from '@/components/Versions'
import { newId, utcStamp } from '@/lib/format'
import { reducedMotion } from '@/lib/motion'
import { amountLimits } from '@/lib/plan'
import {
  planDiff, rangeLabel, readRange, redoTarget, replayCurrent, sentenceChange, sentenceMoves, sentenceStrikes, travelAt, undoTarget,
  type PlanDiff, type Trail,
} from '@/lib/replay'
import { statusView } from '@/lib/status'
import '@/styles/studio.css'

type Phase = 'idle' | 'saving' | 'replaying'
type How = 'edit' | 'words' | 'restore' | 'undo' | 'redo'

interface Pending {
  patch?: Partial<Plan>
  instruction?: string
  restore_version?: number
  how: How
  after?: (saved: Strategy) => void
}

interface Change { version: number; from: number; diff: PlanDiff; how: How; text?: string; target?: number; source?: string }
interface Note { tone: 'info' | 'error'; text: string }
interface Failure { version: number; days: number; message: string }

/** Quick successive edits within this window are saved as one version. */
const COALESCE_MS = 250
const DRAFT = new Set(['READY', 'AWAITING_CONFIRMATION'])
const FINISHED = new Set(['CANCELLED', 'CLOSED', 'EXPIRED', 'REJECTED', 'PRECHECK_FAILED'])
/** States a draft can fall into without ever having started: nothing is inked for these. */
const NEVER_STARTED = new Set(['REJECTED', 'PRECHECK_FAILED', 'EXPIRED', 'CANCELLED'])

/** A change written into the sentence: the old words are struck for this long, then the new ones are inked for this long. */
const STRIKE_MS = 620
const INK_MS = 1000
/** The moment a strategy starts: the screen settles, the sentence is brought into view if it is not, then the ink runs. */
const START_SETTLE_MS = 520
const START_MS = 2400
/** Room left above the sentence's heading when the page is moved to it. */
const HERO_AIR = 24

const isAbort = (error: unknown) => (error as { name?: string } | null)?.name === 'AbortError'
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The stored replay belongs to the strategy's current version; one from an explicit request says which version it is for. */
function officialOf(bundle: StrategyBundle): Backtest | null {
  const b = bundle.backtest
  if (!b) return null
  return (b.version ?? bundle.strategy.version) === bundle.strategy.version ? b : null
}

/** Refusals about the plan itself, which have their own explanation. Any other refusal of words is the server not reading them. */
const KNOWN_REFUSAL = /venue limits|testnet idea|switch to testnet|instruction snapshot/i

function refusal(message: string, plan: Plan): string {
  if (/venue limits/i.test(message)) {
    const { min, max } = amountLimits('Testnet')
    return plan.mode === 'Testnet'
      ? `The server refused that change because it would break the testnet limits: one ETH order of $${min}–${max}, held for five minutes at most. Nothing was saved. Make a smaller change, or run it as a simulation.`
      : 'The server refused that change because the plan would no longer be valid. Nothing was saved. Try a smaller change.'
  }
  if (/testnet idea|switch to testnet/i.test(message)) {
    return 'A rule that is a simulation or watch only cannot be moved onto the testnet, so nothing was saved. A testnet order starts as a new idea.'
  }
  if (/instruction snapshot/i.test(message)) {
    return 'No price was recorded when this idea was written, so a drop cannot be measured from it. Nothing was saved. Write a new idea to use a fixed reference price.'
  }
  return `The server refused that change: “${message}” Nothing was saved.`
}

/** Who read the reader's words, when the server says: fixed rules or the language model. Other sources need no saying. */
function readBy(source: string | undefined): string | null {
  if (!source || /restore|patch/i.test(source)) return null
  return /rule/i.test(source) ? 'fixed rules' : 'the language model'
}

/** Requests the server is known to understand, offered as one press. Ones that would change nothing are left out. */
function suggestions(plan: Plan): string[] {
  const fridays = JSON.stringify(plan.entry).includes('"friday"')
  if (plan.mode === 'Watch') return fridays ? [] : ['Only on Fridays']
  const doubled = Number(plan.amount) * 2 <= amountLimits(plan.mode).max
  return ['Make it safer', ...(doubled ? ['Double the amount'] : []), ...(fridays ? [] : ['Only on Fridays']), 'Show the opposite']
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
  // The range lives in the address so a reload keeps it, and in state so a press answers at once.
  const [asked, setAsked] = useState(() => readRange(window.location.search))
  const statusNow = bundle?.strategy.status
  const draftNow = statusNow === undefined || DRAFT.has(statusNow)
  // A started version is shown with the one replay it was confirmed on.
  const days = draftNow ? asked : 30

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
  const [rewrite, setRewrite] = useState<Rewrite | null>(null)
  /** A finished run whose sentence the reader has opened again, to change it into a new draft. */
  const [unlocked, setUnlocked] = useState(false)
  /** The strategy started while this page was open: first the page settles ('wait'), then the ink runs ('play'). */
  const [moment, setMoment] = useState<'wait' | 'play' | null>(null)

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
  /** Versions whose stored replay was in an older format and has been asked for again, so it is asked for once. */
  const renewed = useRef(new Set<number>())
  const rewriteTimers = useRef<ReturnType<typeof setTimeout>[]>([])
  const head = useRef<HTMLElement | null>(null)
  const sentence = useRef<HTMLElement | null>(null)
  const think = useRef<HTMLDivElement | null>(null)
  const thinkHeight = useRef(0)

  const read = useCallback(() => client.getQueryData<StrategyBundle>(keys.strategy(id)), [client, id])

  const setDays = useCallback((next: number) => {
    setAsked(next)
    const url = new URL(window.location.href)
    if (next === 30) url.searchParams.delete('days')
    else url.searchParams.set('days', String(next))
    window.history.replaceState(window.history.state, '', url)
  }, [])

  /**
   * The stored 30-day replay of the current version, when it can be used as it is. A draft's
   * replay in an older format cannot be confirmed on, so it counts as missing until it has been
   * calculated again; a started version keeps the replay it was confirmed on, whatever its format.
   */
  const usable = useCallback((b: StrategyBundle): Backtest | null => {
    const official = officialOf(b)
    if (!official || !DRAFT.has(b.strategy.status)) return official
    return replayCurrent(official) || renewed.current.has(b.strategy.version) ? official : null
  }, [])

  // ── A change written into the sentence ────────────────────────────────────
  const endRewrite = useCallback(() => {
    for (const t of rewriteTimers.current) clearTimeout(t)
    rewriteTimers.current = []
    setRewrite(null)
  }, [])
  /** Strike what is going, then ink what has come. With reduced motion the sentence simply reads the new rule. */
  const startRewrite = useCallback((before: Plan, after: Plan, now = false) => {
    for (const t of rewriteTimers.current) clearTimeout(t)
    rewriteTimers.current = []
    const moved = sentenceChange(before, after)
    if (reducedMotion() || !sentenceMoves(moved)) { setRewrite(null); return }
    const strikes = sentenceStrikes(moved)
    const first: Rewrite = { before, phase: strikes ? 'strike' : 'ink' }
    // Shown before the saved plan replaces the old one, so the new words never flash in unannounced.
    if (now) flushSync(() => setRewrite(first))
    else setRewrite(first)
    if (strikes) rewriteTimers.current.push(setTimeout(() => setRewrite({ before, phase: 'ink' }), STRIKE_MS))
    rewriteTimers.current.push(setTimeout(() => setRewrite(null), (strikes ? STRIKE_MS : 0) + INK_MS))
  }, [])
  const rewriting = rewrite !== null
  // The reader's hand always wins: any press, key or scroll ends the animation and leaves the new rule.
  useEffect(() => {
    if (!rewriting) return
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const e of events) window.addEventListener(e, endRewrite, { capture: true, passive: true })
    return () => { for (const e of events) window.removeEventListener(e, endRewrite, { capture: true }) }
  }, [rewriting, endRewrite])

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
          // Whatever format came back, this version has now been asked for: it is not asked for again.
          renewed.current.add(backtest.version)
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
          if (d === 30) renewed.current.add(version)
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
      // A change the reader did not make with their own hand on the sentence is written into it where it stands.
      if (item.how !== 'edit') startRewrite(base.plan, strategy.plan, true)
      client.setQueryData<StrategyBundle>(keys.strategy(id), {
        strategy,
        versions: [...(before?.versions ?? []).filter((v) => v.version < strategy.version), strategy],
        backtest: null,
      })
      setChange({
        version: strategy.version, from: base.version, diff: (diff as PlanDiff | undefined) ?? planDiff(base.plan, strategy.plan),
        how: item.how, text: item.instruction, target: item.restore_version, source: (saved as { edit_source?: string }).edit_source,
      })
      setUnlocked(false)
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
      endRewrite()
      if (isAbort(error)) return
      const message = error instanceof ApiError ? error.message : ''
      if (error instanceof ApiError && error.status === 409) {
        const running = /running/i.test(message)
        await refetch()
        setNote({
          tone: 'info',
          text: running
            ? 'That change was not saved, because this version is running. Pause and cancel it, or close its position, before changing the rule. The latest version has been loaded.'
            : 'This strategy was changed somewhere else, so that change was not saved. The latest version has been loaded: check it, then make your change again.',
        })
      } else if (error instanceof ApiError && error.status === 422 && /no change recogni[sz]ed/i.test(message)) {
        // The server understood, and the rule already says it. The words stay in the field.
        if (item.instruction) setWords(item.instruction)
        setNote({
          tone: 'info',
          text: item.instruction
            ? `“${item.instruction}” would change nothing: the rule already says that. No new version was saved.`
            : item.restore_version
              ? `Version ${item.restore_version} is the same rule as the current one, so no new version was saved.`
              : 'That would change nothing, so no new version was saved.',
        })
      } else if (error instanceof ApiError && error.status === 422 && item.instruction && !KNOWN_REFUSAL.test(message)) {
        // Words the server could not turn into a change. Its own reason is passed on, because how it reads words
        // is its business; the words stay in the field, so the reader rephrases instead of retyping.
        setWords(item.instruction)
        setNote({
          tone: 'info',
          text: `“${item.instruction}” did not become a change, so nothing was saved. The server says: “${message}” You can also change the highlighted words in the sentence.`,
        })
      } else if (error instanceof ApiError && error.status === 422) {
        if (item.instruction) setWords(item.instruction)
        setNote({ tone: 'error', text: refusal(message, base.plan) })
      } else {
        setNote({ tone: 'error', text: `${message || 'Something went wrong.'} Your change was not saved, and the rule is back at version ${base.version}.` })
      }
    }
  }, [client, id, refetch, read, replay, startRewrite, endRewrite])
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
    for (const t of rewriteTimers.current) clearTimeout(t)
    run.current?.abort.abort()
    run.current = null
  }, [])

  // The stored 30-day replay is the picture to show whenever 30 days is the chosen range.
  useEffect(() => {
    if (!bundle || days !== 30) return
    const official = usable(bundle)
    const v = bundle.strategy.version
    if (official && !(shown && shown.version === v && shown.days === 30)) setShown({ backtest: official, version: v, days: 30 })
  }, [bundle, days, shown, usable])

  // Run whatever replay is missing for the current draft: on first load, after a reload, or after a range change.
  // A started version is never replayed again here: what it shows is the replay it was confirmed on.
  useEffect(() => {
    if (!bundle || !DRAFT.has(bundle.strategy.status) || saving.current || queue.current || run.current) return
    const v = bundle.strategy.version
    if (failure && failure.version === v) return
    const need30 = usable(bundle) === null
    const needRange = days !== 30 && !refused.current.has(days) && !(shown && shown.version === v && shown.days === days)
    if (need30 || needRange) void replay(v, need30, needRange ? days : null)
  }, [bundle, days, shown, failure, phase, replay, usable])

  // ── The moment a strategy starts ──────────────────────────────────────────
  // Only a change seen while the page is open counts: a strategy that was already running when it was opened is simply shown in ink.
  const seenStatus = useRef<string | null>(null)
  const confirmed = !!bundle?.strategy.confirmation
  useLayoutEffect(() => {
    if (!statusNow) return
    const before = seenStatus.current
    seenStatus.current = statusNow
    if (!before || !DRAFT.has(before) || DRAFT.has(statusNow)) return
    if (!confirmed || NEVER_STARTED.has(statusNow) || reducedMotion()) return
    setMoment('wait')
  }, [statusNow, confirmed])

  useEffect(() => {
    if (moment !== 'wait') return
    let frame = 0
    const begin = () => setMoment('play')
    const settle = setTimeout(() => {
      const top = head.current
      const words = sentence.current?.getBoundingClientRect()
      // The sentence is where the ink starts. Only when it cannot be seen is the page moved, and the ink waits for it.
      if (!top || !words || (words.top >= 0 && words.bottom <= window.innerHeight)) { begin(); return }
      const from = window.scrollY
      const goal = () => Math.max(0, Math.min(
        top.getBoundingClientRect().top + window.scrollY - HERO_AIR,
        document.documentElement.scrollHeight - window.innerHeight,
      ))
      const length = Math.min(720, 380 + Math.abs(goal() - from) * 0.3)
      const start = performance.now()
      const step = (now: number) => {
        const k = Math.min(1, (now - start) / length)
        // The page above may still be settling, so the goal is read again on every frame.
        window.scrollTo({ top: travelAt(from, goal(), k), behavior: 'instant' })
        if (k < 1) frame = requestAnimationFrame(step)
        else begin()
      }
      frame = requestAnimationFrame(step)
    }, START_SETTLE_MS)
    // A reader who scrolls for themselves is not moved anywhere: the ink runs where the page is.
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
    for (const e of events) window.addEventListener(e, begin, { passive: true })
    return () => {
      clearTimeout(settle)
      cancelAnimationFrame(frame)
      for (const e of events) window.removeEventListener(e, begin)
    }
  }, [moment])

  useEffect(() => {
    if (moment !== 'play') return
    const done = setTimeout(() => setMoment(null), START_MS)
    return () => clearTimeout(done)
  }, [moment])

  // Whether the reader's own words could have been a testnet order, asked only where the page says something about it.
  const ideaId = bundle?.strategy.idea_id
  const offTestnet = bundle !== undefined && DRAFT.has(bundle.strategy.status) && bundle.strategy.plan.mode !== 'Testnet'
  const idea = useQuery({
    queryKey: ['studio-idea', ideaId],
    queryFn: ({ signal }) => get<Idea>(`/api/ideas/${ideaId}`, { signal }),
    enabled: offTestnet && !!ideaId,
    staleTime: Infinity,
    retry: false,
  })

  // The analysis belongs to one version. While another is being saved its place is kept, and nothing older is shown in it.
  const between = draft !== null || phase === 'saving'
  useLayoutEffect(() => {
    if (!between && think.current) thinkHeight.current = think.current.offsetHeight
  })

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
  const editable = isDraft || (finished && unlocked)
  const status = statusView(strategy.status, strategy.plan.mode)
  const official = usable(bundle)
  const busy = phase !== 'idle' || draft !== null
  const fresh = shown !== null && shown.version === strategy.version && shown.days === days && draft === null && phase !== 'saving'
  const viewPlan = shown ? versions.find((v) => v.version === shown.version)?.plan ?? null : null
  // While the old words are still being struck, the chart keeps the old rule too: both change at the same beat.
  const pictured = rewrite?.phase === 'strike' ? rewrite.before : plan

  const position: Trail = trail && trail.version === strategy.version ? trail : { at: strategy.version, top: strategy.version }
  const undoTo = undoTarget(versions, position, strategy.plan)
  const redoTo = redoTarget(versions, position, strategy.plan)
  const bringBack = (target: number, how: 'undo' | 'redo' | 'restore', after?: Pending['after']) => act({ restore_version: target, how, after })
  const stepTo = (target: number, how: 'undo' | 'redo') =>
    bringBack(target, how, (saved) => setTrail({ at: target, top: position.top, version: saved.version }))

  /** Where it runs. A rule can leave the testnet; nothing can be moved onto it. */
  const changeMode = (mode: Mode) => {
    if (mode === plan.mode) return
    if (mode === 'Testnet') {
      setNote({ tone: 'info', text: 'A rule that is a simulation or watch only cannot be moved onto the testnet. A testnet order starts as a new idea.' })
      return
    }
    const leaving = plan.mode === 'Testnet'
    edit({ mode })
    if (leaving) setNote({ tone: 'info', text: 'This rule has left the testnet, and that is one way: it cannot be put back on it, by undo or by restoring a version. A testnet order starts as a new idea.' })
  }

  /** A part of the rule added or taken away: the sentence is rewritten where it stands, as it is for a change in words. */
  const editParts = (patch: Partial<Plan>) => {
    startRewrite(plan, { ...plan, ...patch })
    edit(patch)
  }

  // What the newest version changed: the server's own diff right after a save, and the same comparison after a reload.
  const previous = versions.find((v) => v.version === strategy.version - 1)
  const latest: Change | null = change && change.version === strategy.version
    ? change
    : previous ? { version: strategy.version, from: previous.version, diff: planDiff(previous.plan, strategy.plan), how: 'edit' } : null
  const reader = latest ? readBy(latest.source) : null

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

  /** The reader's words go to the server as they were typed: only the space around them is taken off. */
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

  const confirmation = strategy.confirmation
  const frozen: Frozen | null = isDraft ? null : {
    at: confirmation?.confirmed_at ?? null,
    bound: !!shown && !!confirmation?.replay && confirmation.replay.request_id === shown.backtest.request_id,
    fresh: `/strategy/${strategy.strategy_id}/lab`,
  }
  const offered = editable ? suggestions(plan) : []

  return (
    <main className="page studio-page" data-moment={moment === 'play' ? 'started' : undefined}>
      {!isDraft && <div className="studio-running"><Running bundle={bundle} /></div>}

      <div className="studio">
        <header className="studio-head" ref={head} data-inking={moment ?? undefined}>
          <h1 className="studio-idea">You wrote: <q>{strategy.original_idea}</q></h1>
          <p className="statusline">
            <span className="studio-status"><Mark kind={status.kind}>{status.label}</Mark></span>
            <span className="num" data-testid="version">Version {strategy.version}</span>
            {strategy.created_at ? <span className="quiet num">saved {utcStamp(strategy.created_at)}</span> : null}
            {isDraft && <span className="quiet">{status.detail}</span>}
          </p>
        </header>

        <section className="studio-editor" aria-label="Your rule" ref={sentence}>
          <PlanSentence
            plan={plan}
            locked={!editable}
            inking={moment}
            rewrite={rewrite}
            onSettle={endRewrite}
            live={live}
            onLive={(v) => onLive(v, 'sentence')}
            onEdit={edit}
            onMode={changeMode}
          />
        </section>

        <div className="studio-desk">
          <div className="studio-tools">
            {editable ? (
              <>
                <form className="studio-words" onSubmit={(e: FormEvent) => { e.preventDefault(); submitWords(words) }}>
                  <p className="studio-tool-name" id="studio-words-name">Change it in words</p>
                  <div className="studio-tool-body">
                    {offered.length > 0 && (
                      <div className="chips" role="group" aria-label="Things you can ask for">
                        {offered.map((s) => (
                          <button key={s} type="button" className="chip" disabled={busy} onClick={() => submitWords(s)}>{s}</button>
                        ))}
                      </div>
                    )}
                    <div className="studio-words-row">
                      <input
                        id="studio-words-input"
                        aria-labelledby="studio-words-name"
                        value={words}
                        maxLength={280}
                        autoComplete="off"
                        placeholder="or say it your own way"
                        onChange={(e) => setWords(e.target.value)}
                      />
                      <button type="submit" className="btn line small" disabled={busy || !words.trim()}>Change it</button>
                    </div>
                  </div>
                </form>
                <div className="studio-tool">
                  <p className="studio-tool-name">Add or remove a part</p>
                  <div className="studio-tool-body"><PlanParts plan={plan} onEdit={editParts} /></div>
                </div>
              </>
            ) : (
              <div className="studio-lock">
                <p className="small quiet">
                  {finished
                    ? 'This run is finished, so its sentence is fixed and stays in the record. You can change the rule as a new draft.'
                    : 'This version has been started, so its sentence is fixed. To change the rule, pause and cancel it first.'}
                </p>
                {finished && (
                  <button type="button" className="btn line small" onClick={() => setUnlocked(true)}>Change this rule as a new draft</button>
                )}
              </div>
            )}
            {editable && !isDraft && (
              <p className="small quiet" data-testid="unlocked">
                Change anything in the sentence. Your first change is saved as version {strategy.version + 1}, a new draft, and the finished run stays in the record.
              </p>
            )}
          </div>

          <div className="studio-record">
            <div className="studio-feedback" aria-live="polite">
              {note && <p className={`notice${note.tone === 'error' ? ' error' : ''}`} role={note.tone === 'error' ? 'alert' : 'status'} data-testid="note">{note.text}</p>}
              {latest && (
                <div className="studio-change" data-testid="change">
                  <p className="small">
                    <b>Version {latest.version}</b>{' '}
                    {latest.how === 'words' ? <>from your words “{latest.text}”{reader && <>, as read by {reader}</>}</>
                      : latest.how === 'undo' ? <>undid back to version {latest.target}</>
                        : latest.how === 'redo' ? <>went forward again to version {latest.target}</>
                          : latest.how === 'restore' ? <>brought back version {latest.target} as a new draft</>
                            : <>changed version {latest.from}</>}
                    {Object.keys(latest.diff).length > 0 ? ':' : '.'}
                  </p>
                  <DiffList diff={latest.diff} basis={strategy.plan.basis} empty="Nothing in the rule changed." />
                </div>
              )}
            </div>
            <PlanNotes plan={plan} editable={editable} idea={strategy.original_idea} testnetIdea={idea.data?.understood.testnet_eligible ?? null} />
          </div>
        </div>

        <Replay
          plan={pictured}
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
          locked={!editable}
          ruleInk={editable ? false : moment === 'wait' ? false : moment === 'play' ? 'draw' : true}
          frozen={frozen}
          missing={isDraft ? undefined : 'No replay was saved with this version, so there is no picture of it to show here.'}
        />

        <div className="studio-think" ref={think} style={between && thinkHeight.current ? { minHeight: thinkHeight.current } : undefined}>
          {between
            ? <p className="small quiet">The analysis belongs to one version. It comes back when the new version is saved.</p>
            : <Analysis analysis={strategy.analysis ?? official?.analysis} />}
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
