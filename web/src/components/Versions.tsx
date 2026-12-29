import { useState } from 'react'
import type { Plan, Strategy } from '@/api/types'
import { utcStamp } from '@/lib/format'
import { describeDiff, exitText, planText } from '@/lib/plan'
import { planDiff, samePlan, type PlanDiff } from '@/lib/replay'
import { modeName } from '@/lib/status'

export interface VersionsProps {
  versions: readonly Strategy[]
  current: Strategy
  /** An edit is being saved or replayed: restoring has to wait for it. */
  busy: boolean
  /** Why versions cannot be restored right now, or null when they can. */
  blocked: string | null
  undoTo: number | null
  redoTo: number | null
  onUndo: () => void
  onRedo: () => void
  onRestore: (version: number) => void
}

/** One line per changed field: the old value struck through, the new one highlighted. */
export function DiffList({ diff, basis, empty }: { diff: PlanDiff; basis: Plan['basis']; empty?: string }) {
  const keys = Object.keys(diff) as (keyof Plan)[]
  if (keys.length === 0) return empty ? <p className="small quiet">{empty}</p> : null
  return (
    <ul className="studio-diff small" data-testid="diff">
      {keys.map((key) => {
        const [before, after] = diff[key]!
        const d = describeDiff(key, before, after, basis)
        return (
          <li key={key} className="diff">
            <span className="quiet">{d.label}:</span> <del>{d.before}</del> <ins>{d.after}</ins>
          </li>
        )
      })}
    </ul>
  )
}

const sentence = (plan: Plan) =>
  `${planText(plan)}${plan.mode === 'Watch' ? '' : ` ${exitText(plan)}.`} ${modeName[plan.mode]}.`

/** Every saved version, newest first. Restoring never rewrites history: it saves the old rule as a new draft. */
export function Versions({ versions, current, busy, blocked, undoTo, redoTo, onUndo, onRedo, onRestore }: VersionsProps) {
  const [compared, setCompared] = useState<number | null>(null)
  const confirmed = current.confirmation?.confirmed_version ?? versions.find((v) => v.confirmation)?.version ?? null
  const off = busy || blocked !== null
  const list = [...versions].sort((a, b) => b.version - a.version)

  return (
    <section className="panel studio-versions" aria-labelledby="studio-versions-title">
      <h2 id="studio-versions-title">Versions</h2>
      <div className="actions">
        <button type="button" className="btn line small" disabled={off || undoTo === null} onClick={onUndo}>
          {undoTo === null ? 'Undo' : `Undo, back to version ${undoTo}`}
        </button>
        <button type="button" className="btn line small" disabled={off || redoTo === null} onClick={onRedo}>
          {redoTo === null ? 'Redo' : `Redo, forward to version ${redoTo}`}
        </button>
        <p className="tiny quiet">Nothing is ever overwritten. Undo, redo and restore each save the older rule again as a new draft.</p>
      </div>
      {blocked && <p className="notice small">{blocked}</p>}

      <ol className="rows studio-version-list" reversed>
        {list.map((v) => {
          const isCurrent = v.version === current.version
          const same = samePlan(v.plan, current.plan)
          const open = compared === v.version
          return (
            <li key={v.version} data-version={v.version}>
              <div className="row">
                <span className="title">{sentence(v.plan)}</span>
                <span className="meta num">
                  Version {v.version}
                  {v.created_at ? ` · saved ${utcStamp(v.created_at)}` : ''}
                  {isCurrent && <> · <b>Current</b></>}
                  {confirmed === v.version && (
                    <>
                      {' · '}
                      <span className="studio-confirmed">
                        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        Confirmed{current.confirmation && 'confirmed_at' in current.confirmation ? ` ${utcStamp(Number((current.confirmation as { confirmed_at?: number }).confirmed_at))}` : ''}
                      </span>
                    </>
                  )}
                  {!isCurrent && same && ' · same rule as the current version'}
                </span>
                {!isCurrent && (
                  <span className="side studio-version-actions">
                    {!same && (
                      <button type="button" className="btn plain small" aria-expanded={open} onClick={() => setCompared(open ? null : v.version)}>
                        {open ? 'Hide the comparison' : 'Compare with current'}
                      </button>
                    )}
                    <button type="button" className="btn line small" disabled={off || same} onClick={() => onRestore(v.version)}>
                      Restore as a new draft
                    </button>
                  </span>
                )}
              </div>
              {open && (
                <div className="studio-compare">
                  <p className="tiny quiet">From version {v.version} to the current version {current.version}:</p>
                  <DiffList diff={planDiff(v.plan, current.plan)} basis={current.plan.basis} />
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
