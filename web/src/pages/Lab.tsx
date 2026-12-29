import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { useCompare, useCouncil, useStress, useTryChange, type Analysis, type CouncilView, type PlanPatch } from '@/api/lab'
import { useHome, useStrategy } from '@/api/queries'
import { Compare } from '@/components/Compare'
import { ChangeMyMind, MakeItBetter, type Saving } from '@/components/Council'
import { Mark } from '@/components/Mark'
import { Stress } from '@/components/Stress'
import { utcDay } from '@/lib/format'
import { REPLAY_DAYS, buildLines, chooseChanges, inWords, list, patchKey, standing } from '@/lib/lab'
import { exitText, planText } from '@/lib/plan'
import { modeName, statusView } from '@/lib/status'
import '@/styles/lab.css'

/** A new version can only be saved while nothing is running and nothing has finished. */
const DRAFT = new Set(['READY', 'AWAITING_CONFIRMATION'])

/** The server's own words as one sentence, whether or not it ended them with a full stop. */
const said = (error: unknown) => (error instanceof Error && error.message ? error.message.replace(/\.?\s*$/, '.') : 'Something went wrong.')

interface Asking { isPending: boolean; isError: boolean; isFetching: boolean; error: unknown; refetch: () => unknown }

/** One question to the server that did not come back: what happened, and a way to ask again. */
function Unanswered({ query, part }: { query: Asking; part: string }) {
  const moved = query.error instanceof ApiError && query.error.status === 409
  return (
    <div className="lab-failed">
      <p className="notice error" role="alert">
        {moved
          ? 'This plan changed somewhere else while the page was open, so this answer is out of date. The page is loading the latest version.'
          : `${part} could not be loaded. ${said(query.error)} Nothing was changed.`}
      </p>
      <button type="button" className="btn line small" disabled={query.isFetching} onClick={() => query.refetch()}>Try again</button>
    </div>
  )
}

/** One part of the page: it waits on its own, fails on its own and is asked again on its own. */
function Asked({ query, waiting, part, children }: { query: Asking; waiting: ReactNode; part: string; children: ReactNode }) {
  if (query.isPending) return <>{waiting}</>
  if (query.isError) return <Unanswered query={query} part={part} />
  return <>{children}</>
}

const Busy = ({ children }: { children: ReactNode }) => <p className="busy" role="status">{children}</p>

export function LabPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const strategy = useStrategy(id)
  const home = useHome()
  const current = strategy.data?.strategy
  const [left, setLeft] = useState<number | null>(null)
  const [attempt, setAttempt] = useState<{ key: string; message?: string } | null>(null)

  // The opening run of the race gives way to the reader: if they have already scrolled, clicked or typed, it does not start.
  const acted = useRef(false)
  useEffect(() => {
    const mark = () => { acted.current = true }
    const kinds = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const kind of kinds) window.addEventListener(kind, mark, { capture: true, passive: true })
    return () => { for (const kind of kinds) window.removeEventListener(kind, mark, { capture: true }) }
  }, [])

  const ref = { strategy_id: id, version: current?.version ?? 0 }
  // After a change is saved the page is on its way out: asking about the new version here would be wasted.
  const ask = Boolean(current) && left === null
  const compare = useCompare(ref, ask)
  const stress = useStress(ref, ask)
  const council = useCouncil(ref, ask)
  const change = useTryChange(id)

  const plan = current?.plan
  const lines = useMemo(() => (compare.data ? buildLines(compare.data) : null), [compare.data])
  const settled = !compare.isPending && !stress.isPending && !council.isPending
  // The list of changes draws on all three answers, so it is put together once, when each has arrived or failed.
  const changes = useMemo(
    () => (plan && settled
      ? chooseChanges(plan, { lines, views: council.data?.views, stress: stress.data?.suggested_patches, improvements: compare.data?.improvements })
      : null),
    [plan, settled, lines, council.data, stress.data, compare.data],
  )

  if (strategy.isPending) return <main className="page"><Busy>Opening your strategy</Busy></main>
  if (strategy.isError || !current || !plan) {
    const missing = strategy.error instanceof ApiError && strategy.error.status === 404
    return (
      <main className="page lab">
        <h1 className="lab-title">Challenge this strategy</h1>
        <p className="notice error lab-caveat" role="alert">
          {missing
            ? 'This strategy could not be found in your account. A strategy can only be challenged by the person it belongs to.'
            : `Your strategy could not be loaded. ${said(strategy.error)}`}
        </p>
        <div className="actions lab-gap">
          {!missing && <button type="button" className="btn line" onClick={() => strategy.refetch()}>Try again</button>}
          <Link className="btn plain" to="/home">Go to your strategies</Link>
        </div>
      </main>
    )
  }

  const status = statusView(current.status, plan.mode)
  const draft = DRAFT.has(current.status)
  const locked = draft ? null
    : status.running || current.status === 'PAUSED'
      ? `This strategy is running (${status.label.toLowerCase()}), and a running version cannot be changed. Pause it and close or cancel it on the strategy page first; then these changes can be tried.`
      : `This strategy is ${status.label.toLowerCase()}, not a draft, so these changes cannot be saved onto it.`

  const onTry = (key: string, patch: PlanPatch) => {
    setAttempt({ key })
    change.mutate({ version: current.version, patch }, {
      onSuccess: (saved) => {
        setLeft(saved.version)
        navigate(`/strategy/${id}`)
      },
      onError: (error) => {
        const message = error instanceof ApiError && error.status === 409
          ? `Nothing was saved. ${said(error)} This page now shows the latest version of your plan: read it again, then try the change.`
          : `Nothing was saved. ${said(error)}`
        setAttempt({ key, message })
      },
    })
  }
  const saving: Saving = {
    allowed: draft,
    locked,
    busy: change.isPending ? attempt?.key ?? null : null,
    failed: attempt?.message ? { key: attempt.key, message: attempt.message } : null,
    onTry,
  }

  if (left !== null) {
    return <main className="page lab"><Busy>Saved as version {left}. Opening your strategy</Busy></main>
  }

  const profile = home.data?.profile.investor
  // An analysis is only ever read from the answers for this version, never carried over from an earlier one.
  const lone: Analysis | null = compare.data?.analysis ?? stress.data?.analysis ?? null
  const chosen = typeof profile === 'string' ? profile : lone?.investor ?? null
  const views: readonly (CouncilView | Analysis)[] = council.data?.views.length ? council.data.views : lone ? [lone] : []
  const listed = (patch: PlanPatch) => Boolean(changes && [...changes.top, ...changes.more].some((c) => c.key === patchKey(plan, patch)))

  const frozen = current.confirmation?.replay
  const waiting = [compare.isPending && 'the race', council.isPending && 'the investors\u2019 methods', stress.isPending && 'the stress test'].filter((x): x is string => Boolean(x))
  const without = [compare.isError && 'the race', council.isError && 'the investors\u2019 methods', stress.isError && 'the stress test'].filter((x): x is string => Boolean(x))
  const rules = lines?.length ?? 0

  return (
    <main className="page lab">
      <header className="lab-top">
        <div className="lab-top-plan">
          <Link className="lab-back" to={`/strategy/${id}`}>Back to your strategy</Link>
          <h1 className="lab-title">Challenge this strategy</h1>
          <p className="lab-plan">{planText(plan)}</p>
          <p className="statusline lab-status">
            <span className="num">Version {current.version}</span>
            <Mark kind={status.kind}>{status.label}</Mark>
            {plan.mode !== 'Watch' && <span>{exitText(plan)}</span>}
            <span>{modeName[plan.mode]}</span>
          </p>
        </div>
        <p className="lab-promise small">
          Everything on this page replays the last {REPLAY_DAYS} days or works through a what-if. Nothing here places an order or moves money.
        </p>
        {!draft && (
          <p className="notice lab-fresh num">
            This strategy was confirmed on a {REPLAY_DAYS}-day replay that is now frozen
            {frozen ? ` (${utcDay(frozen.start)} to ${utcDay(frozen.end - 1)} UTC)` : ''}. This page replays its rule on today&rsquo;s window
            {compare.data ? `, ${utcDay(compare.data.start)} to ${utcDay(compare.data.end - 1)} UTC` : ''}, so the figures here can differ from the ones you confirmed.
          </p>
        )}
      </header>

      <section className="lab-section lab-first" aria-labelledby="lab-compare">
        <h2 className="lab-h2" id="lab-compare">
          {rules > 1 ? `The same ${REPLAY_DAYS} days, run ${inWords(rules)} ways` : 'What if you had done something else'}
        </h2>
        <Asked
          query={compare}
          part="The race"
          waiting={(
            <div className="lab-figure" data-race="waiting">
              <div className="lab-chart lab-chart-wait"><Busy>Replaying your plan and its alternatives over the last {REPLAY_DAYS} days</Busy></div>
            </div>
          )}
        >
          {compare.data && lines && lines.length > 0
            ? <Compare key={current.version} data={compare.data} lines={lines} plan={plan} acted={() => acted.current} saving={saving} />
            : <p className="empty">No alternatives came back for this plan. Change the rule on the strategy page and come back.</p>}
        </Asked>
      </section>

      <section className="lab-section" aria-labelledby="lab-against">
        <h2 className="lab-h2" id="lab-against">Change my mind</h2>
        <p className="lab-copy lab-lede">The strongest case against this plan. It is here to disagree with you on purpose, and every piece says who wrote it.</p>
        <ChangeMyMind
          key={current.version}
          plan={plan}
          views={views}
          label={council.data?.label ?? null}
          chosen={chosen}
          replay={compare.data?.change_my_mind || null}
          listed={listed}
        >
          {council.isPending && <Busy>Asking how three investors&rsquo; methods would question it</Busy>}
          {council.isError && <Unanswered query={council} part="The investors&rsquo; methods" />}
          {council.data && views.length === 0 && !compare.data?.change_my_mind && !compare.isPending && (
            <p className="empty">No case against this plan came back.</p>
          )}
        </ChangeMyMind>
      </section>

      <section className="lab-section" aria-labelledby="lab-better">
        <h2 className="lab-h2" id="lab-better">Make it better</h2>
        <MakeItBetter changes={changes} plan={plan} current={lines ? standing(lines).current : null} saving={saving}>
          {waiting.length > 0 && <Busy>Waiting for {list(waiting)}</Busy>}
          {changes && without.length > 0 && <p className="small quiet">This list leaves out {list(without)}, which could not be loaded.</p>}
        </MakeItBetter>
      </section>

      <section className="lab-section" aria-labelledby="lab-stress">
        <h2 className="lab-h2" id="lab-stress">What would have to happen for this to hurt</h2>
        <Asked query={stress} part="The stress test" waiting={<Busy>Working through the price moves</Busy>}>
          {stress.data && <Stress key={current.version} data={stress.data} plan={plan} />}
        </Asked>
      </section>
    </main>
  )
}
