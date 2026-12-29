import { useEffect, useMemo, useRef, useState } from 'react'
import type { Comparison, CompareResponse } from '@/api/lab'
import type { Plan } from '@/api/types'
import { Because, Diff, Failed, TryChange, type Saving } from './Council'
import { Universe, budPlace, type At, type Phase, type UniverseHandle } from './lab/Universe'
import { Mark } from './Mark'
import { duration, pct, plural, usd, utcDay } from '@/lib/format'
import {
  REPLAY_DAYS, against, describePatch, differenceWords, dollars, inWords, nextFill, offer, ownRecord, percent, planSummary, signed, standing, stillOpen, verdict,
  type Change, type Changes, type Line, type LinePoint, type SavedReplay,
} from '@/lib/lab'
import { useReducedMotion } from '@/lib/motion'

type Tone = 'current' | 'pencil' | 'ink'

function Swatch({ tone }: { tone: Tone }) {
  return (
    <svg className={`lab-swatch ${tone}`} width="26" height="12" viewBox="0 0 26 12" aria-hidden="true">
      <path d="M1 8 8 4l6 3 11-5" />
    </svg>
  )
}

/** How long the replay held, beside how long the rule asked for, from the server's own fields. */
function Held({ sent }: { sent: Comparison }) {
  const asked = typeof sent.requested_hold_minutes === 'number' ? duration(sent.requested_hold_minutes) : null
  const status = sent.position_status
    ?? (typeof sent.actual_hold_minutes === 'number' ? 'closed' : typeof sent.elapsed_hold_minutes === 'number' ? 'open' : null)
  const known = status !== null || sent.holding_note
  if (!known) return <>{'\u2014'}</>
  return (
    <>
      {status === 'closed' && typeof sent.actual_hold_minutes === 'number' && (
        <>{duration(sent.actual_hold_minutes)}{asked && <span className="lab-sub">asked for {asked}</span>}</>
      )}
      {status === 'closed' && typeof sent.actual_hold_minutes !== 'number' && <>Closed</>}
      {status === 'open' && (
        <>
          Still open
          {typeof sent.elapsed_hold_minutes === 'number' && <span className="lab-sub">after {duration(sent.elapsed_hold_minutes)}{asked ? `, asked for ${asked}` : ''}</span>}
        </>
      )}
      {status === 'no_entry' && <>Never entered</>}
      {sent.holding_note && <span className="lab-sub lab-note">{sent.holding_note}</span>}
    </>
  )
}

/** Fees and slippage, named apart as the replay reports them, and only where a fill paid any. */
const costsOf = (sent: Comparison) => [
  Number(sent.fees) > 0 && `${usd(sent.fees)} fees`,
  Number(sent.slippage) > 0 && `${usd(sent.slippage)} slippage`,
].filter(Boolean).join(', ')

interface OutcomeProps {
  line: Line
  current: Line | null
  plan: Plan
  saving: Saving
  /** The playhead has crossed the window at least once, so the result may be said. */
  seen: boolean
  onClose: () => void
}

/** What pulling one strand forward shows beside it: the plan it stands for, what changes, how it ended, and the way to take it. */
function Outcome({ line, current, plan, saving, seen, onClose }: OutcomeProps) {
  const words = describePatch(plan, line.patch)
  const what = offer(plan, line.patch)
  const id = `race:${line.name}`
  const costs = costsOf(line.sent)
  return (
    <>
      <div className="uni-panel-top">
        <h3 className="uni-panel-name">{line.label}</h3>
        <button type="button" className="uni-panel-close" onClick={onClose}>Put it back</button>
      </div>
      <p className="uni-panel-becomes">
        {line.current ? planSummary(plan) : what === 'nothing' ? 'The same as your plan as it stands.' : <>Your plan would become: {words.becomes}</>}
      </p>
      <Diff rows={words.rows} />
      {seen ? (
        <div className="uni-panel-result num">
          <p className="uni-panel-figure">
            <b className={line.pnl < 0 ? 'neg' : undefined}>{signed(line.pnl)}</b>
            <span className="tiny">over these {REPLAY_DAYS} days</span>
            <span className="tiny"><Mark kind="replay">Replay, not a trade.</Mark></span>
          </p>
          {!line.current && current && <p className="small">It {against(line, current)}.</p>}
          {(line.budgetPct !== null || costs) && (
            <p className="tiny quiet">
              {line.budgetPct !== null ? `${percent(line.budgetPct)} of the ${dollars(line.sent.allocation_usd ?? plan.amount)} planned budget` : 'This result is'}
              {costs ? `${line.budgetPct !== null ? ',' : ''} after ${costs}` : ''}.
            </p>
          )}
          {stillOpen(line) && (
            <p className="tiny uni-panel-open"><b>Its position was still open when the {REPLAY_DAYS} days ended.</b> {line.sent.holding_note}</p>
          )}
          {!stillOpen(line) && line.sent.holding_note && <p className="tiny quiet">{line.sent.holding_note}</p>}
        </div>
      ) : (
        <p className="small quiet uni-panel-result">Run the {REPLAY_DAYS} days to see how it ended.</p>
      )}
      <div className="uni-panel-act">
        {what === 'change' && <div className="actions"><TryChange id={id} patch={line.patch} name={line.label} saving={saving} /></div>}
        {what === 'change' && !saving.allowed && saving.locked && <p className="tiny quiet">{saving.locked}</p>}
        {what === 'testnet' && <p className="tiny quiet">This would move the plan onto the testnet. A testnet plan can only be started from a new idea, so it cannot be tried from here.</p>}
        <Failed id={id} saving={saving} />
      </div>
    </>
  )
}

/** A change the race did not run, opened from its bud on the knot. */
function Bud({ change, saving, onClose }: { change: Change; saving: Saving; onClose: () => void }) {
  const id = `change:${change.key}`
  return (
    <>
      <div className="uni-panel-top">
        <h3 className="uni-panel-name">{change.title}</h3>
        <button type="button" className="uni-panel-close" onClick={onClose}>Close</button>
      </div>
      <p className="tiny"><Mark kind="suggestion">Suggestion.</Mark> <span className="quiet">A strand that has not been run.</span></p>
      <p className="uni-panel-becomes">Your plan would become: {change.becomes}</p>
      <Diff rows={change.rows} />
      <div className="uni-panel-why"><Because backing={change.backing} /></div>
      <p className="tiny quiet uni-panel-result">
        This change was not in the {REPLAY_DAYS}-day run, so it has no replay yet. Trying it opens your strategy, where the new version is replayed before you can confirm it.
      </p>
      <div className="uni-panel-act">
        <div className="actions"><TryChange id={id} patch={change.patch} name={change.title} saving={saving} /></div>
        {!saving.allowed && saving.locked && <p className="tiny quiet">{saving.locked}</p>}
        <Failed id={id} saving={saving} />
      </div>
    </>
  )
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export interface CompareProps {
  data: CompareResponse
  lines: readonly Line[]
  plan: Plan
  /** Every change the server sent, once the other answers are in: the ones it did not replay wait at the knot. */
  changes: Changes | null
  /** The saved replay of the plan itself, which records its fills and its deepest moment. */
  saved: SavedReplay | null
  saving: Saving
}

/**
 * The parallel universe: every rule the server compared leaves one knot as a pencil strand, and
 * running the 30 days draws them all through the same history together. Pulling a strand forward
 * opens what it would mean for the plan. The table under it says the same thing without the stage.
 */
export function Compare({ data, lines, plan, changes, saved, saving }: CompareProps) {
  const still = useReducedMotion()
  const stage = useRef<UniverseHandle>(null)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const [picked, setPicked] = useState<string | null>(null)
  // What opens beside the strands takes the keyboard with it, and gives it back to whatever opened it.
  const panel = useRef<HTMLElement>(null)
  const opener = useRef<Element | null>(null)
  const was = useRef<string | null>(null)
  useEffect(() => {
    if (picked) {
      if (!was.current) opener.current = document.activeElement
      panel.current?.focus({ preventScroll: true })
    } else if (was.current) {
      const back = opener.current
      if ((back instanceof HTMLElement || back instanceof SVGElement) && document.contains(back)) back.focus({ preventScroll: true })
      opener.current = null
    }
    was.current = picked
  }, [picked])

  const drawable = useMemo(() => lines.filter((l) => l.points.length > 1), [lines])
  // The line with the most bars is the clock every other line is read against.
  const grid = useMemo(() => drawable.reduce<readonly LinePoint[]>((longest, l) => (l.points.length > longest.length ? l.points : longest), []), [drawable])
  const [phase, setPhase] = useState<Phase>(() => (still || grid.length < 3 ? 'done' : 'ready'))
  const [at, setAt] = useState<At>(() => (phase === 'done' ? 'end' : 'start'))
  const shown = useMemo(() => drawable.filter((l) => !hidden.has(l.name)), [drawable, hidden])
  const words = useMemo(() => Object.fromEntries(lines.map((l) => [l.name, l.current ? 'as it stands' : differenceWords(plan, l.patch)])), [lines, plan])
  const buds = useMemo(() => (changes ? [...changes.top, ...changes.more].filter((c) => !c.replay).slice(0, 4) : []), [changes])

  const show = (name: string, on: boolean) => {
    setHidden((h) => { const next = new Set(h); if (on) next.delete(name); else next.add(name); return next })
    if (!on) setPicked((p) => (p === name ? null : p))
  }
  const pick = (name: string | null) => {
    setPicked((p) => (p === name ? null : name))
    if (name) setHidden((h) => { if (!h.has(name)) return h; const next = new Set(h); next.delete(name); return next })
  }

  const s = standing(lines)
  const current = s.current
  const start = Number(data.initial_capital)
  const final = data.end - 1
  const account = usd(start, 0)
  const seen = phase === 'done'
  const chosen = picked ? shown.find((l) => l.name === picked) ?? null : null
  const grown = picked ? buds.find((b) => `bud:${b.key}` === picked) ?? null : null
  const [speed, setSpeed] = useState(1)
  const run = () => { stage.current?.rewind(); setPhase('running') }
  // The fills and the deepest moment are the plan's own, so they are offered while its strand is on the stage.
  const record = useMemo(
    () => (shown.some((l) => l.current) ? ownRecord(saved, data, grid, plan.symbol) : null),
    [shown, saved, data, grid, plan.symbol],
  )
  const [moment, setMoment] = useState<number | null>(null)
  const here = record && moment !== null ? { fills: record.fills.filter((f) => f.index === moment), deepest: record.deepest === moment } : null
  const reading = Boolean(here && (here.fills.length > 0 || here.deepest))
  const drawdown = current?.drawdownPct ?? null

  return (
    <div className="lab-compare" onKeyDown={(e) => { if (e.key === 'Escape' && picked) setPicked(null) }}>
      <div className="lab-figure" data-race={phase}>
        {grid.length > 1 ? (
          <Universe
            ref={stage}
            lines={shown}
            grid={grid}
            start={start}
            phase={phase}
            onPhase={setPhase}
            speed={speed}
            onAt={setAt}
            picked={chosen?.name ?? null}
            onPick={(name) => setPicked(name)}
            words={words}
            beside={Boolean(chosen || grown)}
            buds={buds.length}
            record={record}
            onMoment={setMoment}
            label={`Account value from ${utcDay(data.start)} to ${utcDay(final)} UTC for ${shown.map((l) => l.label).join(', ') || 'no rules'}`}
          >
            {(layout) => (
              <>
                {buds.length > 0 && (
                  <ul className="uni-buds" aria-label="Changes that were not run in these 30 days">
                    {buds.map((bud, i) => {
                      const [x, y] = budPlace(layout.knot, i)
                      const open = picked === `bud:${bud.key}`
                      return (
                        <li key={bud.key} style={{ left: x, top: y }}>
                          <button type="button" className="uni-bud" aria-expanded={open} onClick={() => setPicked(open ? null : `bud:${bud.key}`)}>
                            <span className="uni-bud-dot" aria-hidden="true" />
                            <span className="uni-bud-name">{bud.title}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
                {(chosen || grown) && (
                  <aside
                    ref={panel}
                    tabIndex={-1}
                    className={`uni-panel${grown ? ' is-bud' : ''}`}
                    style={{ left: layout.panelLeft, width: layout.panelWidth }}
                    aria-live="polite"
                    aria-label={chosen ? `What ${chosen.label} would mean` : 'A change that was not run'}
                    key={picked}
                  >
                    {chosen && <Outcome line={chosen} current={current} plan={plan} saving={saving} seen={seen} onClose={() => setPicked(null)} />}
                    {grown && <Bud change={grown} saving={saving} onClose={() => setPicked(null)} />}
                  </aside>
                )}
              </>
            )}
          </Universe>
        ) : (
          <p className="empty">No account history came back for these rules, so there is nothing to draw. The results are in the table below.</p>
        )}
      </div>

      <div className="uni-after">
        <div className="uni-said">
          {phase === 'ready' && (
            <p className="uni-invite">
              {capital(inWords(shown.length))} ways the same {REPLAY_DAYS} days could have gone, from one starting point. Nothing has run yet.
            </p>
          )}
          {phase === 'running' && <p className="uni-invite quiet">Every strand is being drawn through the same {REPLAY_DAYS} days.</p>}
          {phase === 'paused' && <p className="uni-invite">Held here. Behind the playhead is what happened; ahead of it, nothing is known yet.</p>}
          <p className="lab-verdict" aria-live="polite">
            {seen && <span className={still ? undefined : 'm-rise'}>{verdict(lines)}</span>}
          </p>
          {/* What the playhead rests on takes the place of the general caption, so nothing under it moves. */}
          {here && reading && (
            <p className="uni-moment" aria-live="polite">
              {here.fills.map((fill, i) => (
                <span key={i}><Mark kind="simulated">Simulated fill of your plan.</Mark> {fill.words} </span>
              ))}
              {here.deepest && (
                <span className="uni-moment-risk">
                  This is where your plan stood furthest below its earlier high in this replay
                  {drawdown !== null && drawdown > 0 ? `: ${pct(drawdown, drawdown < 0.1 ? 3 : 2, false)} of the account` : ''}.{' '}
                </span>
              )}
              <span className="tiny"><Mark kind="replay">Replay, not a trade.</Mark></span>
            </p>
          )}
          {seen && !reading && (
            <p className="tiny quiet uni-caption">
              <Mark kind="replay">Replay, not a trade.</Mark>{' '}
              Each strand is the same {account} of test money following one rule from {utcDay(data.start)} to {utcDay(final)} UTC, with estimated fees and
              slippage taken off every fill.{data.source ? ` Prices: ${data.source}.` : ''}
            </p>
          )}
        </div>
        {grid.length > 1 && (
          <div className="uni-controls">
            <div className="actions">
              {phase === 'ready' && <button type="button" className="btn ink" onClick={run}>Run the {REPLAY_DAYS} days</button>}
              {phase === 'running' && <button type="button" className="btn small line" onClick={() => setPhase('paused')}>Pause</button>}
              {phase === 'paused' && <button type="button" className="btn ink" onClick={() => setPhase('running')}>Carry on</button>}
              {(phase === 'running' || phase === 'paused') && (
                <button type="button" className="btn small line" onClick={() => stage.current?.finish()}>Skip to the end</button>
              )}
              {seen && at !== 'end' && <button type="button" className="btn small line" onClick={() => stage.current?.finish()}>Back to the end</button>}
              {seen && !still && <button type="button" className="btn small line" onClick={run}>Run it again</button>}
              {!still && (
                <span className="uni-speed" role="group" aria-label="Speed of the run">
                  {[1, 2, 4].map((times) => (
                    <button key={times} type="button" aria-pressed={speed === times} onClick={() => setSpeed(times)}>
                      {times}{'\u00d7'}<span className="sr"> speed</span>
                    </button>
                  ))}
                </span>
              )}
            </div>
            {record && (
              <div className="uni-goto" role="group" aria-label="Moments of your plan">
                <span className="tiny quiet">Go to</span>
                {record.fills.length > 0 && (
                  <button type="button" onClick={() => { const to = nextFill(record.fills, stage.current?.where() ?? -1); if (to !== null) stage.current?.seek(to) }}>
                    the next fill of your plan
                  </button>
                )}
                {record.deepest !== null && (
                  <button type="button" onClick={() => stage.current?.seek(record.deepest!)}>its largest drawdown</button>
                )}
              </div>
            )}
            <p className="tiny quiet">
              {phase === 'ready'
                ? 'Brush a strand to pluck it. Click one to pull it forward.'
                : 'Click or drag along the dates to read every strand at one moment; the arrow keys step it.'}
            </p>
          </div>
        )}
      </div>

      <details className="uni-details">
        <summary>The same results as a table</summary>
        <div className="lab-tablebox" role="region" aria-label="Results of each rule" tabIndex={0}>
          <table className="lab-table">
            <thead>
              <tr>
                <th scope="col">On stage</th>
                <th scope="col">Rule</th>
                <th scope="col" className="r">Result over {REPLAY_DAYS} days</th>
                <th scope="col" className="r">Deepest fall</th>
                <th scope="col" className="r">Fills</th>
                <th scope="col">Held for</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const tone: Tone = line.current ? 'current' : line.name === picked ? 'ink' : 'pencil'
                const on = !hidden.has(line.name)
                const plain = line.points.length < 2
                const sent = line.sent
                const budget = dollars(sent.allocation_usd ?? plan.amount)
                const counts = [
                  typeof sent.entry_count === 'number' && plural(sent.entry_count, 'entry', 'entries'),
                  typeof sent.exit_count === 'number' && plural(sent.exit_count, 'exit'),
                ].filter(Boolean).join(', ')
                const costs = costsOf(sent)
                // The plan's own share of the account's change, said only when it is not the whole of it.
                const share = typeof sent.account_impact_pp === 'number' && sent.account_impact_pp !== line.accountPct ? sent.account_impact_pp : null
                return (
                  <tr key={line.name} data-rule={line.name} className={line.current ? 'current' : undefined}>
                    <td>
                      <label className="lab-check">
                        <input type="checkbox" checked={on && !plain} disabled={plain} onChange={(e) => show(line.name, e.target.checked)} />
                        <span className="sr">Show {line.label} on the stage</span>
                      </label>
                    </td>
                    <th scope="row">
                      <button type="button" className="lab-name" aria-pressed={line.name === picked} aria-label={`Pull ${line.label} forward`} disabled={plain} onClick={() => pick(line.name)}>
                        <Swatch tone={tone} />{line.label}
                      </button>
                      <span className="lab-about">
                        {line.current ? 'The rule as it stands.' : offer(plan, line.patch) === 'nothing' ? 'The same as your plan as it stands.' : describePatch(plan, line.patch).becomes}
                      </span>
                    </th>
                    <td className="r num">
                      <span className={line.pnl < 0 ? 'neg' : undefined}>{signed(line.pnl)}</span>
                      {line.budgetPct !== null && <span className="lab-sub">{percent(line.budgetPct)} of the {budget} planned budget</span>}
                      {line.accountPct !== null && <span className="lab-sub">{percent(line.accountPct)} of the {account} account</span>}
                      {share !== null && <span className="lab-sub">{percent(share)} points of it from this rule alone</span>}
                      {costs && <span className="lab-sub">after {costs}</span>}
                    </td>
                    <td className="r num">
                      {line.drawdownPct === null ? '\u2014' : line.drawdownPct > 0 ? (
                        <>
                          {usd(-(line.drawdownPct / 100) * start)}
                          <span className="lab-sub">{pct(line.drawdownPct, line.drawdownPct < 0.1 ? 3 : 2, false)} of the account</span>
                        </>
                      ) : 'None'}
                    </td>
                    <td className="r num">
                      {line.fills}
                      {counts && <span className="lab-sub">{counts}</span>}
                      {typeof sent.round_trip_count === 'number' && <span className="lab-sub">{plural(sent.round_trip_count, 'round trip')}</span>}
                      {typeof sent.trigger_days === 'number' && <span className="lab-sub">signal on {plural(sent.trigger_days, 'day')}</span>}
                    </td>
                    <td className="lab-held"><Held sent={sent} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="lab-copy tiny quiet">
          Tick a rule to show or hide its strand. Press a name to pull that strand forward and see what it would change in your plan.
          Deepest fall is the largest drop from an earlier high, as a share of the {account} test account. Fees and slippage are estimates
          the replay has already taken off each result, so they are not to be subtracted again. Fills counts every buy and every sell;
          a signal day is a day the rule{'\u2019'}s condition was met. This is one window of {inWords(lines.length)} rules: it shows what
          happened then, not what happens next.
        </p>
      </details>
    </div>
  )
}
