import { useId, useMemo, useState } from 'react'
import type { CouncilResponse, CouncilView } from '@/api/lab'
import type { Plan } from '@/api/types'
import { Mark } from './Mark'
import { REPLAY_DAYS, caseAgainst, describePatch, improvements, whyNot, type Facts, type PatchWords } from '@/lib/lab'

/** Everything a "Try this change" button needs to know about saving. */
export interface Saving {
  /** Only a draft can take a new version. */
  allowed: boolean
  /** Why saving is off, in words, when it is. */
  locked: string | null
  /** The button whose change is being saved right now. */
  busy: string | null
  failed: { key: string; message: string } | null
  onTry: (key: string, patch: Partial<Plan>) => void
}

function TryChange({ id, patch, saving }: { id: string; patch: Partial<Plan>; saving: Saving }) {
  if (!saving.allowed) return null
  return (
    <>
      <button type="button" className="btn small ink" disabled={saving.busy !== null} onClick={() => saving.onTry(id, patch)}>Try this change</button>
      {saving.busy === id && <span className="busy" role="status">Saving it as a new version</span>}
    </>
  )
}

const Failed = ({ id, saving }: { id: string; saving: Saving }) =>
  saving.failed?.key === id ? <p className="notice error" role="alert">{saving.failed.message}</p> : null

function Changes({ words }: { words: PatchWords }) {
  if (words.changes.length === 0) return null
  return (
    <span className="lab-diff diff num">
      {words.changes.map((c) => (
        <span key={c.key}>{c.label}: <del>{c.before}</del> <ins>{c.after}</ins></span>
      ))}
    </span>
  )
}

/** How a view was written, in the reader's words. Unknown values are shown as the server sent them. */
const writtenBy = (source: string) => ({ Rules: 'Written by fixed rules, not by a person', Agno: 'Written by the research agent, not by a person' })[source] ?? `Source: ${source}`

/** Only ordinary web links are followed; anything else is shown as plain text. */
const safeLink = (url: string) => /^https?:\/\//i.test(url)

function View({ view, index, facts, saving }: { view: CouncilView; index: number; facts: Facts; saving: Saving }) {
  const [open, setOpen] = useState(false)
  const panel = useId()
  const words = useMemo(() => describePatch(facts.plan, view.suggested_patch ?? {}), [facts.plan, view.suggested_patch])
  const id = `view:${index}`
  return (
    <li className="lab-view">
      <h3 className="lab-h3">{view.investor}</h3>
      <p className="small quiet">
        <Mark kind="suggestion">Illustrative perspective</Mark> Lens: {view.lens}
        {view.source && <>. {writtenBy(view.source)}</>}
      </p>
      <p className="lab-question">{view.question}</p>
      <p className="lab-copy">{view.review}</p>
      <p className="lab-copy">
        <span className="quiet">Suggested change: </span>
        {words.noop ? <>none. Your plan already does what this perspective would ask for.</> : <b>{words.title}.</b>}
        {' '}<Changes words={words} />
      </p>
      <div className="actions">
        {!words.noop && <TryChange id={id} patch={view.suggested_patch} saving={saving} />}
        <button type="button" className="btn small line" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>Show me why not</button>
      </div>
      <Failed id={id} saving={saving} />
      <div id={panel} className="lab-why" hidden={!open}>
        <p>What in your plan raises this question:</p>
        <ul className="lab-points">
          {whyNot(facts, view.suggested_patch ?? {}).map((line) => <li key={line}>{line}</li>)}
        </ul>
        {view.checks && view.checks.length > 0 && (
          <>
            <p className="lab-why-more">What this lens would look into next:</p>
            <ul className="lab-points">{view.checks.map((line) => <li key={line}>{line}</li>)}</ul>
          </>
        )}
        {view.counterargument && <p className="lab-why-more">Where this lens itself can go wrong: {view.counterargument}</p>}
      </div>
      {view.sources && view.sources.length > 0 && (
        <p className="tiny quiet">
          Public material this lens is drawn from:{' '}
          {view.sources.map((source, i) => (
            <span key={`${source.url}-${i}`}>
              {i > 0 && ', '}
              {safeLink(source.url) ? <a href={source.url} target="_blank" rel="noreferrer noopener">{source.title}</a> : source.title}
            </span>
          ))}
          .
        </p>
      )}
    </li>
  )
}

/** The server's views, one short block each. They are illustrations, and the page says so. */
export function Council({ data, facts, saving }: { data: CouncilResponse; facts: Facts; saving: Saving }) {
  if (data.views.length === 0) return <p className="empty">The server sent no perspectives for this plan. The two blocks below still work from the replay and the stress table.</p>
  return (
    <>
      <p className="notice pencil lab-caveat">
        <b>{data.label}.</b>{' '}
        Each one is written in the style of that investor&rsquo;s public approach. They are not statements by these people, and they are not advice.
      </p>
      <ul className="lab-views">
        {data.views.map((view, i) => <View key={`${view.investor}-${i}`} view={view} index={i} facts={facts} saving={saving} />)}
      </ul>
    </>
  )
}

/** Where the two questions the derived blocks rest on have got to. */
export interface Sources { compare: 'loading' | 'ready' | 'failed'; stress: 'loading' | 'ready' | 'failed' }

const named = (sources: Sources, state: 'loading' | 'failed') =>
  [sources.compare === state && 'the comparison', sources.stress === state && 'the stress table'].filter(Boolean).join(' and ')

/** Says what a block is still waiting for, and what it has to do without. */
function Gaps({ sources }: { sources: Sources }) {
  const waiting = named(sources, 'loading')
  const failed = named(sources, 'failed')
  return (
    <>
      {waiting && <p className="busy" role="status">Waiting for {waiting}</p>}
      {failed && <p className="small quiet">This leaves out {failed}, which could not be loaded.</p>}
    </>
  )
}

const complete = (sources: Sources) => sources.compare === 'ready' && sources.stress === 'ready'

/** The strongest case against the plan, from facts already on the page. */
export function ChangeMyMind({ facts, sources }: { facts: Facts; sources: Sources }) {
  const points = useMemo(() => caseAgainst(facts), [facts])
  return (
    <div className="lab-block">
      <h3 className="lab-h3">Change my mind</h3>
      <p className="lab-copy">The strongest case against this plan, built only from the figures on this page.</p>
      {points.length > 0 && <ul className="lab-points num">{points.map((p) => <li key={p}>{p}</li>)}</ul>}
      <Gaps sources={sources} />
      {points.length === 0 && complete(sources) && <p className="empty">Nothing on this page counts against the plan. That is one {REPLAY_DAYS}-day window, not proof.</p>}
      <p className="lab-copy small quiet">None of this predicts anything. It is what the last {REPLAY_DAYS} days and plain arithmetic say.</p>
    </div>
  )
}

/** Up to three changes, each with the fact behind it. */
export function MakeItBetter({ facts, sources, saving }: { facts: Facts; sources: Sources; saving: Saving }) {
  const ideas = useMemo(() => improvements(facts), [facts])
  return (
    <div className="lab-block">
      <h3 className="lab-h3">Make it better</h3>
      <p className="lab-copy">
        &ldquo;Better&rdquo; here means &ldquo;did better in this replay&rdquo;, nothing more. Where the replay did not test a change, its reason says so.
      </p>
      {saving.locked && <p className="notice lab-caveat">{saving.locked}</p>}
      {ideas.length > 0 && (
        <ul className="lab-ideas">
          {ideas.map((idea) => {
            const id = `idea:${idea.key}`
            return (
              <li key={idea.key}>
                <p className="lab-idea-title">{idea.title}</p>
                <p className="lab-copy num">{idea.reason}</p>
                {idea.becomes && <p className="lab-copy small quiet num">Your plan would become: {idea.becomes}</p>}
                <div className="actions"><TryChange id={id} patch={idea.patch} saving={saving} /></div>
                <Failed id={id} saving={saving} />
              </li>
            )
          })}
        </ul>
      )}
      <Gaps sources={sources} />
      {ideas.length === 0 && complete(sources) && (
        <p className="empty">Nothing on this page points to a change that did better. That is one {REPLAY_DAYS}-day window, not proof the plan is right.</p>
      )}
    </div>
  )
}
