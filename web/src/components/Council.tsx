import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Analysis as AnalysisData, CouncilView, PlanPatch } from '@/api/lab'
import type { Plan } from '@/api/types'
import { Analysis } from './Analysis'
import { Mark } from './Mark'
import { against, describePatch, dollars, inWords, offer, percent, signed, writtenBy, type Backing, type Change, type Changes, type DiffRow, type Line } from '@/lib/lab'
import { withTransition } from '@/lib/transition'

/** Everything a "Try this change" button needs to know about saving. */
export interface Saving {
  /** Only a draft can take a new version. */
  allowed: boolean
  /** Why saving is off, in words, when it is. */
  locked: string | null
  /** The button whose change is being saved right now. */
  busy: string | null
  failed: { key: string; message: string } | null
  onTry: (key: string, patch: PlanPatch) => void
}

/** Posts one of the server's patches, untouched, as the next version of the draft. */
export function TryChange({ id, patch, name, saving }: { id: string; patch: PlanPatch; name: string; saving: Saving }) {
  if (!saving.allowed) return null
  return (
    <>
      <button type="button" className="btn small ink" disabled={saving.busy !== null} onClick={() => saving.onTry(id, patch)}>
        Try this change<span className="sr">: {name}</span>
      </button>
      {saving.busy === id && <span className="busy" role="status">Saving it as a new version</span>}
    </>
  )
}

export const Failed = ({ id, saving }: { id: string; saving: Saving }) =>
  saving.failed?.key === id ? <p className="notice error lab-failnote" role="alert">{saving.failed.message}</p> : null

/** What a patch changes, field by field: the new value, then the one it replaces. */
export function Diff({ rows }: { rows: readonly DiffRow[] }) {
  if (rows.length === 0) return null
  return (
    <dl className="lab-diff diff num">
      {rows.map((row) => (
        <div key={row.key}>
          <dt>{row.label}</dt>
          <dd><ins>{row.after}</ins> <span className="sr">instead of </span><del>{row.before}</del></dd>
        </div>
      ))}
    </dl>
  )
}

type View = CouncilView | AnalysisData

const possessive = (name: string) => `${name}\u2019s`
const own = (view: View) => view.investor === 'Custom'
const method = (view: View) => (own(view) ? 'Your own approach' : `${possessive(view.investor)} method`)

/** Who an objection follows and who wrote it. A method is never shown as the person speaking. */
function Whose({ view, chosen }: { view: View; chosen: string | null }) {
  const author = writtenBy(view.source)
  if (own(view)) return <>Against the approach saved in your profile. Written by {author}.</>
  return (
    <>
      Through {method(view)}{view.investor === chosen ? ', the one you chose' : ''}. Written by {author} from {possessive(view.investor)} published
      approach; these are not {possessive(view.investor)} words.
    </>
  )
}

export interface AgainstProps {
  plan: Plan
  /** The server's views, the reader's chosen investor first. */
  views: readonly View[]
  /** How the server labels the views as a set. */
  label: string | null
  /** The investor saved in the reader's profile, if any. */
  chosen: string | null
  /** The server's own sentence against the plan, drawn from the replay. */
  replay: string | null
  /** Whether a change this page lists further down is the one a view asks for. */
  listed: (patch: PlanPatch) => boolean
  /** Where the views are still loading or could not be loaded, that state. */
  children?: ReactNode
}

/**
 * The strongest case against the plan, in the server's words: one objection at full weight, who
 * it follows, what it rests on and the question it leaves. The other methods wait below it and
 * take its place when the reader asks for them.
 */
export function ChangeMyMind({ plan, views, label, chosen, replay, listed, children }: AgainstProps) {
  const [at, setAt] = useState(0)
  const index = Math.min(at, Math.max(0, views.length - 1))
  const view = views[index]
  const others = views.length - 1
  const patch = view && 'suggested_patch' in view ? view.suggested_patch : undefined
  const words = view && patch !== undefined ? describePatch(plan, patch) : null
  const takeable = patch !== undefined && offer(plan, patch) === 'change'

  return (
    <div className="lab-against">
      {view && (
        <div className="lab-objection">
          <div className="lab-objection-lead">
            <p className="lab-who small quiet">
              <Mark kind="suggestion">{label ?? 'Illustrative research perspective'}</Mark>{' '}
              <Whose view={view} chosen={chosen} />
            </p>
            <p className="lab-claim" style={{ viewTransitionName: `lab-view-${index}` }}>{view.counterargument}</p>
            {'review' in view && view.review && view.review !== view.summary && <p className="lab-copy">{view.review}</p>}
            {replay && <Rests replay={replay} />}
            {words && (
              <p className="lab-copy small lab-method-change">
                {takeable ? (
                  <>
                    What this method would change: <b>{words.title}.</b>{' '}
                    {listed(patch!) ? <>It is listed under <a href="#lab-better">Make it better</a>.</> : null}
                  </>
                ) : (
                  <>This method asks for no change to the plan as it stands.</>
                )}
              </p>
            )}
          </div>
          <div className="lab-objection-note">
            <Analysis analysis={view} />
          </div>
        </div>
      )}
      {!view && replay && <div className="lab-objection-lead"><Rests replay={replay} weight /></div>}
      {children}
      {view && !chosen && (
        <p className="lab-copy small quiet lab-choose">
          You have not chosen an investor, so this starts with three well-known methods.{' '}
          <Link to="/onboarding?step=investor">Choose whose method leads</Link>
        </p>
      )}
      {others > 0 && view && (
        <div className="lab-others">
          <h3 className="lab-h3">{othersHeading(others, views.filter((other, i) => i !== index && differs(other, view)).length)}</h3>
          <ul className="lab-other-list">
            {views.map((other, i) => (i === index ? null : (
              <li key={`${other.investor}-${i}`}>
                <button type="button" className="lab-other" onClick={() => withTransition(() => setAt(i))}>
                  <span className="lab-other-who">{method(other)}{other.investor === chosen ? ', the one you chose' : ''}</span>
                  {differs(other, view)
                    ? <span className="lab-other-claim" style={{ viewTransitionName: `lab-view-${i}` }}>{other.counterargument}</span>
                    : <span className="lab-other-reading">{('review' in other && other.review) || other.summary}</span>}
                  <span className="lab-other-go">Read this one<span className="sr">: {method(other)}</span></span>
                </button>
              </li>
            )))}
          </ul>
        </div>
      )}
    </div>
  )
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** Whether another method's objection is a different sentence from the one in the leading place. */
const differs = (other: View, lead: View) => other.counterargument.trim() !== lead.counterargument.trim()

/** The other methods are only said to object differently when the server's sentences really differ. */
function othersHeading(others: number, different: number): string {
  const count = others === 1 ? 'One more method' : `${capital(inWords(others))} more methods`
  if (different === others) return `${count} ${others === 1 ? 'objects' : 'object'} differently`
  if (different === 0) return `${count} ${others === 1 ? 'raises' : 'raise'} the same objection and ${others === 1 ? 'reads' : 'read'} the plan differently`
  return `${count} on the same plan`
}

/** What the objection rests on in the reader's own replay, as the server put it. */
function Rests({ replay, weight = false }: { replay: string; weight?: boolean }) {
  return (
    <div className="lab-rests">
      <h3 className="lab-label">What your own replay adds</h3>
      <p className={weight ? 'lab-claim' : 'lab-rests-text num'}>{replay}</p>
      <p className="tiny quiet">
        Written by fixed rules from the replay above. It covers the same 30 days as the plan itself, so it is not independent validation.
      </p>
    </div>
  )
}

/** Why a change is on the list: every part of the server that sent it. */
function Because({ backing }: { backing: readonly Backing[] }) {
  const reasons = backing.filter((b) => b.reason)
  const said: string[] = []
  if (backing.some((b) => b.origin === 'race')) said.push('It ran in the race above')
  for (const b of backing) {
    if (b.origin !== 'method' || !b.investor) continue
    said.push(b.investor === 'Custom'
      ? `Your own approach asks for it (written by ${writtenBy(b.source)})`
      : `${possessive(b.investor)} method asks for it (written by ${writtenBy(b.source)}, not ${possessive(b.investor)} words)`)
  }
  if (backing.some((b) => b.origin === 'stress')) said.push('The stress test below suggests it')
  if (reasons.some((b) => b.origin === 'server')) said.push(`The reason given was written by ${writtenBy('Rules')} from the replay`)
  return (
    <>
      {reasons.map((b) => <p key={b.reason} className="lab-copy lab-reason num">{b.reason}</p>)}
      {said.length > 0 && <p className="tiny quiet">{said.join('. ')}.</p>}
    </>
  )
}

function ChangeRow({ change, plan, current, saving }: { change: Change; plan: Plan; current: Line | null; saving: Saving }) {
  const id = `change:${change.key}`
  return (
    <li className="lab-change" data-change={change.title}>
      <div className="lab-change-what">
        <h3 className="lab-change-title">{change.title}</h3>
        <p className="lab-copy small quiet">Your plan would become: {change.becomes}</p>
      </div>
      <div className="lab-change-how">
        <Diff rows={change.rows} />
        <Because backing={change.backing} />
      </div>
      <div className="lab-change-then">
        <h4 className="lab-label">Over the same 30 days</h4>
        {change.replay && current ? (
          <>
            <p className="lab-change-result num">
              <b className={change.replay.pnl < 0 ? 'neg' : undefined}>{signed(change.replay.pnl)}</b>
              <span className="small quiet"> against {signed(current.pnl)} for your plan</span>
            </p>
            <p className="tiny quiet num">
              <Mark kind="replay">Replay, not a trade.</Mark>
              {signed(change.replay.pnl) === signed(current.pnl) && change.replay.rank !== current.rank ? ` It ${against(change.replay, current)}.` : ''}
              {change.replay.budgetPct !== null ? ` That is ${percent(change.replay.budgetPct)} of the ${dollars(change.replay.sent.allocation_usd ?? plan.amount)} planned budget.` : ''}
              {change.replay.sent.holding_note ? ` ${change.replay.sent.holding_note}` : ''}
            </p>
          </>
        ) : (
          <p className="small quiet">This change was not in the race, so it has no replay yet. Trying it opens your strategy, where the new version is replayed before you can confirm it.</p>
        )}
        <div className="actions"><TryChange id={id} patch={change.patch} name={change.title} saving={saving} /></div>
        <Failed id={id} saving={saving} />
      </div>
    </li>
  )
}

export interface BetterProps {
  /** Null until every answer this list draws on has arrived or failed. */
  changes: Changes | null
  plan: Plan
  current: Line | null
  saving: Saving
  /** What the list is still waiting for, and what it has to do without. */
  children?: ReactNode
}

/** Up to three concrete changes from the server, each with what it changes and what it did over the same month. */
export function MakeItBetter({ changes, plan, current, saving, children }: BetterProps) {
  const count = changes ? changes.top.length + changes.more.length : 0
  return (
    <div className="lab-better">
      <p className="lab-copy">
        &ldquo;Better&rdquo; here means &ldquo;did better in this one replay&rdquo;, nothing more. A change you try is saved as the next version of your
        draft. Nothing runs until that version has been replayed and you have confirmed it.
      </p>
      {saving.locked && <p className="notice lab-caveat">{saving.locked}</p>}
      {changes && changes.alternatives > 0 && (
        <p className="lab-copy lab-better-count num" aria-live="polite">
          {changes.better === 0
            ? <>{changes.alternatives === 1 ? 'The one alternative did no better' : `None of the ${inWords(changes.alternatives)} alternatives did better`} than your plan over these 30 days.{count > 0 ? ' The changes below alter its risk. The replay does not say they would have earned more.' : ''}</>
            : <>{capital(inWords(changes.better))} of the {inWords(changes.alternatives)} alternatives ended ahead of your plan over these 30 days.</>}
        </p>
      )}
      {changes && changes.top.length > 0 && (
        <ul className="lab-changes">
          {changes.top.map((change) => <ChangeRow key={change.key} change={change} plan={plan} current={current} saving={saving} />)}
        </ul>
      )}
      {changes && changes.more.length > 0 && (
        <details className="lab-more">
          <summary>{changes.more.length === 1 ? 'One more change' : `${capital(inWords(changes.more.length))} more changes`}</summary>
          <ul className="lab-changes">
            {changes.more.map((change) => <ChangeRow key={change.key} change={change} plan={plan} current={current} saving={saving} />)}
          </ul>
        </details>
      )}
      {children}
      {changes && count === 0 && <p className="empty">No change is suggested for this plan as it stands.</p>}
    </div>
  )
}
