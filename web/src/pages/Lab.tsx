import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { useCompare, useCouncil, useStress, useTryChange } from '@/api/lab'
import { useStrategy } from '@/api/queries'
import type { Plan } from '@/api/types'
import { Compare } from '@/components/Compare'
import { ChangeMyMind, Council, MakeItBetter, type Saving, type Sources } from '@/components/Council'
import { Mark } from '@/components/Mark'
import { Stress } from '@/components/Stress'
import { REPLAY_DAYS, buildLines, type Facts } from '@/lib/lab'
import { exitText, planText } from '@/lib/plan'
import { modeName, statusView } from '@/lib/status'
import '@/styles/lab.css'

/** A new version can only be saved while nothing is running and nothing has finished. */
const DRAFT = new Set(['READY', 'AWAITING_CONFIRMATION'])

/** The server's own words as one sentence, whether or not it ended them with a full stop. */
const said = (error: unknown) => (error instanceof Error && error.message ? error.message.replace(/\.?\s*$/, '.') : 'Something went wrong.')

const COUNT = ['', 'One investor looks', 'Two investors look', 'Three investors look', 'Four investors look', 'Five investors look']

const stage = (query: { isPending: boolean; isError: boolean }) => (query.isError ? 'failed' : query.isPending ? 'loading' : 'ready')

/** One question to the server: its own wait, its own failure, its own retry. */
function Asked({ query, waiting, children }: {
  query: { isPending: boolean; isError: boolean; isFetching: boolean; error: unknown; refetch: () => unknown }
  waiting: string
  children: ReactNode
}) {
  if (query.isPending) return <p className="busy" role="status">{waiting}</p>
  if (query.isError) {
    const moved = query.error instanceof ApiError && query.error.status === 409
    return (
      <div className="lab-failed">
        <p className="notice error" role="alert">
          {moved
            ? 'This plan changed somewhere else while the page was open, so this answer is out of date. The page is loading the latest version.'
            : `This part could not be loaded. ${said(query.error)} Nothing was changed.`}
        </p>
        <button type="button" className="btn line small" disabled={query.isFetching} onClick={() => query.refetch()}>Try again</button>
      </div>
    )
  }
  return <>{children}</>
}

export function LabPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const strategy = useStrategy(id)
  const current = strategy.data?.strategy
  const [left, setLeft] = useState<number | null>(null)
  const [attempt, setAttempt] = useState<{ key: string; message?: string } | null>(null)

  const ref = { strategy_id: id, version: current?.version ?? 0 }
  // After a change is saved the page is on its way out: asking about the new version here would be wasted.
  const ask = Boolean(current) && left === null
  const compare = useCompare(ref, ask)
  const stress = useStress(ref, ask)
  const council = useCouncil(ref, ask)
  const change = useTryChange(id)

  const plan = current?.plan
  const lines = useMemo(() => (compare.data && plan ? buildLines(compare.data.comparisons, plan) : null), [compare.data, plan])
  const facts = useMemo<Facts | null>(
    () => (plan ? { plan, lines, stress: stress.data?.scenarios ?? null } : null),
    [plan, lines, stress.data],
  )

  if (strategy.isPending) return <main className="page"><p className="busy" role="status">Opening your strategy</p></main>
  if (strategy.isError || !current || !plan || !facts) {
    const missing = strategy.error instanceof ApiError && strategy.error.status === 404
    return (
      <main className="page lab">
        <h1 className="lab-title">Challenge this strategy</h1>
        <p className="notice error lab-caveat" role="alert">
          {missing
            ? 'This strategy could not be found. It may have been opened from another account.'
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
      ? `This strategy is running (${status.label.toLowerCase()}), so its plan cannot be changed from here. Pause it and close or cancel it on the strategy page first; then these changes can be tried.`
      : `This strategy is ${status.label.toLowerCase()}, not a draft, so these changes cannot be saved onto it.`

  const onTry = (key: string, patch: Partial<Plan>) => {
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

  const sources: Sources = { compare: stage(compare), stress: stage(stress) }

  if (left !== null) {
    return <main className="page lab"><p className="busy" role="status">Saved as version {left}. Opening your strategy</p></main>
  }

  return (
    <main className="page lab">
      <header className="lab-top">
        <Link className="lab-back" to={`/strategy/${id}`}>Back to your strategy</Link>
        <h1 className="lab-title">Challenge this strategy</h1>
        <p className="lab-plan">{planText(plan)}</p>
        <p className="statusline lab-status">
          <span className="num">Version {current.version}</span>
          <Mark kind={status.kind}>{status.label}</Mark>
          {plan.mode !== 'Watch' && <span>{exitText(plan)}</span>}
          <span>{modeName[plan.mode]}</span>
        </p>
        <p className="lab-copy lab-promise">
          <Mark kind="replay">Replay or hypothetical, never a trade.</Mark>{' '}
          Everything on this page replays the last {REPLAY_DAYS} days or works through a what-if. Nothing here places an order or moves money.
        </p>
      </header>

      <section className="lab-section" aria-labelledby="lab-compare">
        <h2 className="lab-h2" id="lab-compare">What if you had done something else</h2>
        <Asked query={compare} waiting={`Replaying your plan and its alternatives over the last ${REPLAY_DAYS} days`}>
          {lines && lines.length > 0
            ? <Compare key={current.version} lines={lines} plan={plan} />
            : <p className="empty">The server sent no alternatives for this plan. Change the rule on the strategy page and come back.</p>}
        </Asked>
      </section>

      <section className="lab-section" aria-labelledby="lab-stress">
        <h2 className="lab-h2" id="lab-stress">What would have to be true for this to hurt</h2>
        <Asked query={stress} waiting="Working through the price moves">
          {stress.data && <Stress key={current.version} data={stress.data} plan={plan} />}
        </Asked>
      </section>

      <section className="lab-section" aria-labelledby="lab-council">
        <h2 className="lab-h2" id="lab-council">{COUNT[council.data?.views.length ?? 3] || 'Investors look'} at it</h2>
        {locked && <p className="notice lab-caveat">{locked}</p>}
        <Asked query={council} waiting="Gathering the three perspectives">
          {council.data && <Council data={council.data} facts={facts} saving={saving} />}
        </Asked>
        <ChangeMyMind facts={facts} sources={sources} />
        <MakeItBetter facts={facts} sources={sources} saving={saving} />
      </section>
    </main>
  )
}
