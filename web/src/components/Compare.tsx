import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { CompareResponse } from '@/api/lab'
import type { Plan } from '@/api/types'
import { Diff, Failed, TryChange, type Saving } from './Council'
import { Mark } from './Mark'
import { duration, pct, plural, usd, utcDay, utcStamp } from '@/lib/format'
import {
  against, describePatch, dollars, inWords, keepOrder, nearestIndex, offer, percent, placeLabels, reduce, signed, standing, valueAt, verdict,
  type Line, type LinePoint,
} from '@/lib/lab'
import type { Comparison } from '@/api/lab'
import { useReducedMotion } from '@/lib/motion'

/** Ink for the reader's own plan, pencil for an alternative, black ink for the one alternative the reader picks. */
type Tone = 'current' | 'pencil' | 'ink'
interface Drawn { line: Line; tone: Tone }

const PAD_TOP = 30
const PAD_BOTTOM = 30
const LABEL_GAP = 18
const AXIS_GUTTER = 96
/** How long the opening run takes to cross the window. */
const RACE_MS = 3000
/** Labels only change places once their lines are this many pixels apart. */
const SWAP_SLACK = 3

/** The playhead moves at an almost even pace, a little slower as it leaves and as it arrives. */
const pace = (t: number) => 0.72 * t + 0.28 * (1 - Math.cos(Math.PI * t)) / 2

function useSize<T extends Element>() {
  const ref = useRef<T | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const r = el.getBoundingClientRect()
      setSize((s) => (Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }))
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

function Swatch({ tone }: { tone: Tone }) {
  return (
    <svg className={`lab-swatch ${tone}`} width="26" height="12" viewBox="0 0 26 12" aria-hidden="true">
      <path d="M1 8 8 4l6 3 11-5" />
    </svg>
  )
}

interface RaceProps {
  drawn: readonly Drawn[]
  /** The bars every line shares: the playhead always rests on one of them. */
  grid: readonly LinePoint[]
  start: number
  /** The bar the playhead is on, or null when every line is shown to its end. */
  head: number | null
  /** While the opening run plays nothing ahead of the playhead is shown. */
  racing: boolean
  onHead: (index: number | null) => void
  label: string
}

/**
 * Every rule as one account line on one true scale: x is linear in time, y is linear in dollars,
 * nothing is smoothed. One playhead cuts all of them at the same moment, and each line carries
 * its name and its gain or loss at that moment.
 */
function Race({ drawn, grid, start, head, racing, onHead, label }: RaceProps) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const clip = useId()
  const dragging = useRef(false)
  const order = useRef<{ of: unknown; order: number[] }>({ of: null, order: [] })

  const g = useMemo(() => {
    const shown = drawn.filter((d) => d.line.points.length > 1)
    const first = grid[0]
    const final = grid[grid.length - 1]
    if (!first || !final || final.time <= first.time || w < 10 || h < 10) return null
    const t0 = first.time
    const t1 = final.time
    let min = start
    let max = start
    for (const { line } of shown) for (const p of line.points) { if (p.value < min) min = p.value; if (p.value > max) max = p.value }
    // A set of flat lines still needs a scale: one dollar, centred on them.
    const mid = (min + max) / 2
    const lo = max - min < 1 ? mid - 0.5 : min
    const hi = max - min < 1 ? mid + 0.5 : max
    const domain = { lo: lo - (hi - lo) * 0.08, hi: hi + (hi - lo) * 0.08 }
    // Room on the right for the longest name and its figure once the playhead reaches the end.
    const widest = Math.max(8, ...shown.map((d) => d.line.label.length)) + 9
    const left = AXIS_GUTTER
    const right = w - Math.min(w * 0.32, widest * 7 + 26)
    const x = (t: number) => left + ((t - t0) / (t1 - t0)) * (right - left)
    const y = (v: number) => PAD_TOP + ((domain.hi - v) / (domain.hi - domain.lo)) * (h - PAD_TOP - PAD_BOTTOM)
    const tInv = (px: number) => t0 + ((Math.min(right, Math.max(left, px)) - left) / (right - left)) * (t1 - t0)
    const columns = Math.max(1, Math.round(right - left))
    const rank: Record<Tone, number> = { pencil: 0, ink: 1, current: 2 }
    const paths = shown.map((d) => {
      let path = ''
      for (const p of reduce(d.line.points, t0, t1, columns)) path += (path ? 'L' : 'M') + x(p.time).toFixed(1) + ' ' + y(p.value).toFixed(1)
      return { ...d, path, end: d.line.points[d.line.points.length - 1]!.value }
    }).sort((a, b) => rank[a.tone] - rank[b.tone])
    return { paths, x, y, tInv, t0, t1, min, max, left, right }
  }, [drawn, grid, start, w, h])

  // The lines themselves only change when a rule is shown, hidden or picked, never with the playhead.
  const lines = useMemo(() => g?.paths.map((p) => (
    <path key={p.line.name} className={`lab-line ${p.tone}`} data-series={p.line.name} d={p.path} />
  )), [g])
  const ghosts = useMemo(() => g?.paths.map((p) => <path key={p.line.name} className="lab-line ghost" d={p.path} />), [g])

  const last = grid.length - 1
  const index = head === null ? last : Math.min(last, Math.max(0, head))
  const move = (to: number) => onHead(to >= last ? null : Math.max(0, to))
  const scrub = (e: PointerEvent<SVGRectElement>) => {
    if (!g) return
    const box = ref.current!.getBoundingClientRect()
    move(nearestIndex(grid, g.tInv(e.clientX - box.left)))
  }
  const key = (e: KeyboardEvent<SVGRectElement>) => {
    // One press moves about a sixtieth of the window; Shift moves a single bar.
    const step = e.shiftKey ? 1 : Math.max(1, Math.round(grid.length / 60))
    const to = { ArrowLeft: index - step, ArrowRight: index + step, PageDown: index - step * 10, PageUp: index + step * 10, Home: 0, End: last }[e.key]
    if (to === undefined) return
    e.preventDefault()
    move(to)
  }

  if (!g) return <div className="lab-chart" ref={ref} />

  const time = grid[index]!.time
  const headX = g.x(time)
  const startY = g.y(start)
  const values = g.paths.map((p) => (head === null ? p.end : valueAt(p.line, time)))
  const ys = values.map(g.y)
  if (order.current.of !== g) order.current = { of: g, order: [] }
  order.current.order = keepOrder(order.current.order, ys, SWAP_SLACK)
  const labelY = placeLabels(order.current.order, ys, PAD_TOP + 6, h - PAD_BOTTOM - 2, LABEL_GAP)
  const far = (yy: number) => Math.abs(yy - startY) > 26
  const stampX = Math.min(g.right - 64, Math.max(g.left + 64, headX))

  return (
    <div className="lab-chart" ref={ref}>
      <svg viewBox={`0 0 ${w} ${h}`} role="group" aria-label={label}>
        <clipPath id={clip}><rect x={0} y={0} width={Math.max(0, headX)} height={h} /></clipPath>
        <path className="lab-startline" d={`M${g.left} ${startY.toFixed(1)}H${g.right.toFixed(1)}`} />
        <g className="lab-axis" aria-hidden="true">
          <text x={g.left - 14} y={startY + 4} textAnchor="end">{usd(start)}</text>
          <text x={g.left - 14} y={startY + 19} textAnchor="end">each, at the start</text>
          {g.max > start && far(g.y(g.max) - 8) && <text x={g.left - 14} y={g.y(g.max) + 4} textAnchor="end">{signed(g.max - start)}</text>}
          {g.min < start && far(g.y(g.min) - 8) && <text x={g.left - 14} y={g.y(g.min) + 4} textAnchor="end">{signed(g.min - start)}</text>}
          <text x={g.left} y={h - 8}>{utcDay(g.t0)}</text>
          <text x={g.right} y={h - 8} textAnchor="end">{utcDay(g.t1)} UTC</text>
        </g>
        {head !== null && !racing && <g className="lab-ghosts" aria-hidden="true">{ghosts}</g>}
        <g className="lab-lines" clipPath={head !== null ? `url(#${clip})` : undefined}>{lines}</g>
        <circle className="lab-startdot" cx={g.left} cy={startY} r={3.5} />
        {head !== null && (
          <g className="lab-head" aria-hidden="true">
            <line x1={headX} x2={headX} y1={PAD_TOP - 10} y2={h - PAD_BOTTOM + 4} />
            <text x={stampX} y={12} textAnchor="middle">{utcStamp(time)}</text>
          </g>
        )}
        <g className="lab-ends" aria-hidden="true">
          {g.paths.map((p, i) => {
            const off = labelY[i]! - ys[i]!
            return (
              <g key={p.line.name} className={`lab-end ${p.tone}`} data-label={p.line.name} transform={`translate(${headX.toFixed(1)} ${ys[i]!.toFixed(1)})`}>
                <line x1={5} y1={0} x2={13} y2={off.toFixed(1)} />
                <circle r={3.5} />
                <g className="lab-end-text" style={{ transform: `translateY(${off.toFixed(1)}px)` }}>
                  <text x={17} y={4}>{p.line.label} {signed(head === null ? p.line.pnl : values[i]! - start)}</text>
                </g>
              </g>
            )
          })}
        </g>
        <rect
          className="lab-scrub"
          x={g.left}
          y={0}
          width={g.right - g.left}
          height={h}
          fill="transparent"
          role="slider"
          tabIndex={0}
          aria-label="Moment in the replay"
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={index}
          aria-valuetext={`${utcStamp(time)}. ${g.paths.map((p, i) => `${p.line.label} ${usd(values[i])}`).join(', ')}`}
          onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); scrub(e) }}
          onPointerMove={(e) => { if (dragging.current) scrub(e) }}
          onPointerUp={() => { dragging.current = false }}
          onPointerCancel={() => { dragging.current = false }}
          onKeyDown={key}
        />
      </svg>
    </div>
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

export interface CompareProps {
  data: CompareResponse
  lines: readonly Line[]
  plan: Plan
  /** True when the reader had already scrolled, clicked or typed before the answer arrived. */
  acted: () => boolean
  saving: Saving
}

/**
 * The same month under each rule, run as a race from one starting point. On arrival the lines
 * grow together once and the verdict lands when they finish; after that the page is still and the
 * reader moves the shared playhead. The table under it says the same thing without the chart.
 */
export function Compare({ data, lines, plan, acted, saving }: CompareProps) {
  const still = useReducedMotion()
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const [picked, setPicked] = useState<string | null>(null)

  const drawable = useMemo(() => lines.filter((l) => l.points.length > 1), [lines])
  // The line with the most bars is the clock every other line is read against.
  const grid = useMemo(() => drawable.reduce<readonly LinePoint[]>((longest, l) => (l.points.length > longest.length ? l.points : longest), []), [drawable])
  const last = grid.length - 1

  const [run, setRun] = useState<'running' | 'ran' | 'settled'>(() => (still || last < 2 || acted() ? 'settled' : 'running'))
  const [head, setHead] = useState<number | null>(() => (run === 'running' ? 0 : null))
  const racing = run === 'running'

  // The opening run: one pass of the playhead across the window. Any input from the reader ends it where the lines end.
  useEffect(() => {
    if (!racing) return
    if (still) { setHead(null); setRun('settled'); return }
    const began = performance.now()
    let frame = 0
    const step = (now: number) => {
      // A frame can carry a time from just before the run began.
      const t = Math.min(1, Math.max(0, (now - began) / RACE_MS))
      if (t >= 1) { setHead(null); setRun('ran'); return }
      setHead(Math.round(pace(t) * last))
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    const stop = () => { setHead(null); setRun('settled') }
    const kinds = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const kind of kinds) window.addEventListener(kind, stop, { capture: true, passive: true })
    return () => {
      cancelAnimationFrame(frame)
      for (const kind of kinds) window.removeEventListener(kind, stop, { capture: true })
    }
  }, [racing, still, last])

  const drawn = useMemo(() => {
    const toneOf = (line: Line): Tone => (line.current ? 'current' : line.name === picked ? 'ink' : 'pencil')
    return drawable.filter((l) => !hidden.has(l.name)).map((line): Drawn => ({ line, tone: toneOf(line) }))
  }, [drawable, hidden, picked])

  const show = (name: string, on: boolean) => {
    setHidden((h) => { const next = new Set(h); if (on) next.delete(name); else next.add(name); return next })
    if (!on) setPicked((p) => (p === name ? null : p))
  }
  const pick = (name: string) => {
    setPicked((p) => (p === name ? null : name))
    setHidden((h) => { if (!h.has(name)) return h; const next = new Set(h); next.delete(name); return next })
  }

  const s = standing(lines)
  const current = s.current
  const start = Number(data.initial_capital)
  const final = data.end - 1
  const at = grid[head === null ? last : Math.min(last, Math.max(0, head))]?.time ?? final
  const reading = head !== null && !racing
  const account = usd(start, 0)
  const chosen = picked ? lines.find((l) => l.name === picked) ?? null : null
  const chosenWords = chosen ? describePatch(plan, chosen.patch) : null
  const chosenOffer = chosen ? offer(plan, chosen.patch) : 'nothing'

  return (
    <div className="lab-compare">
      <p className="lab-copy small lab-race-note">
        <Mark kind="replay">Replay, not a trade.</Mark>{' '}
        Each line is the same {account} of test money following one rule from {utcDay(data.start)} to {utcDay(final)} UTC,
        with estimated fees and slippage taken off every fill. Yours is the blue line, the alternatives are in pencil.
        {data.source ? ` Prices: ${data.source}.` : ''}
      </p>

      <div className="lab-figure" data-race={racing ? 'running' : 'done'}>
        {grid.length > 1 ? (
          <Race
            drawn={drawn}
            grid={grid}
            start={start}
            head={head}
            racing={racing}
            onHead={setHead}
            label={`Account value from ${utcDay(data.start)} to ${utcDay(final)} UTC for ${drawn.map((d) => d.line.label).join(', ') || 'no rules'}`}
          />
        ) : (
          <p className="empty">No account history came back for these rules, so there is nothing to draw. The results are in the table below.</p>
        )}
      </div>

      <div className="lab-after">
        <p className="lab-verdict" aria-live="polite">
          <span key={racing ? 'waiting' : 'said'} className={racing ? 'lab-pending' : run === 'ran' ? 'm-rise' : undefined} aria-hidden={racing || undefined}>
            {verdict(lines)}
          </span>
        </p>
        {grid.length > 1 && (
          <div className="lab-controls">
            <p className="tiny quiet num" aria-live="off">
              {reading
                ? <>Reading every line at {utcStamp(at)}.</>
                : <>Drag across the chart to read every line at one moment, or focus it and use the arrow keys.</>}
            </p>
            <div className="actions">
              {reading && <button type="button" className="btn small line" onClick={() => setHead(null)}>Back to the end</button>}
              {!still && <button type="button" className="btn small line" disabled={racing} onClick={() => { setHead(0); setRun('running') }}>Run it again</button>}
            </div>
          </div>
        )}
      </div>

      {chosen && chosenWords && (
        <div className="lab-picked" aria-live="polite">
          <div>
            <h3 className="lab-change-title">{chosen.label}</h3>
            {chosenOffer === 'nothing'
              ? <p className="lab-copy small quiet">This is the plan as it stands, so there is nothing to change.</p>
              : <p className="lab-copy small quiet">Your plan would become: {chosenWords.becomes}</p>}
            {current && <p className="lab-copy small num">Over these 30 days it {against(chosen, current)}.</p>}
          </div>
          <Diff rows={chosenWords.rows} />
          <div className="lab-picked-act">
            {chosenOffer === 'change' && <div className="actions"><TryChange id={`race:${chosen.name}`} patch={chosen.patch} name={chosen.label} saving={saving} /></div>}
            {chosenOffer === 'change' && !saving.allowed && saving.locked && <p className="tiny quiet">{saving.locked}</p>}
            {chosenOffer === 'testnet' && <p className="tiny quiet">This would move the plan onto the testnet. A testnet plan can only be started from a new idea, so it cannot be tried from here.</p>}
            <Failed id={`race:${chosen.name}`} saving={saving} />
          </div>
        </div>
      )}

      <div className="lab-tablebox" role="region" aria-label="Results of each rule" tabIndex={0}>
        <table className="lab-table">
          <thead>
            <tr>
              <th scope="col">On chart</th>
              <th scope="col">Rule</th>
              <th scope="col" className="r">Result over 30 days</th>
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
              const words = describePatch(plan, line.patch)
              const sent = line.sent
              const budget = dollars(sent.allocation_usd ?? plan.amount)
              const counts = [
                typeof sent.entry_count === 'number' && plural(sent.entry_count, 'entry', 'entries'),
                typeof sent.exit_count === 'number' && plural(sent.exit_count, 'exit'),
              ].filter(Boolean).join(', ')
              // Fees and slippage are named apart, as the replay reports them, and only where a fill paid any.
              const costs = [
                Number(sent.fees) > 0 && `${usd(sent.fees)} fees`,
                Number(sent.slippage) > 0 && `${usd(sent.slippage)} slippage`,
              ].filter(Boolean).join(', ')
              // The plan's own share of the account's change, said only when it is not the whole of it.
              const share = typeof sent.account_impact_pp === 'number' && sent.account_impact_pp !== line.accountPct ? sent.account_impact_pp : null
              return (
                <tr key={line.name} data-rule={line.name} className={line.current ? 'current' : undefined}>
                  <td>
                    <label className="lab-check">
                      <input type="checkbox" checked={on && !plain} disabled={plain} onChange={(e) => show(line.name, e.target.checked)} />
                      <span className="sr">Show {line.label} on the chart</span>
                    </label>
                  </td>
                  <th scope="row">
                    {line.current ? (
                      <span className="lab-name"><Swatch tone="current" />{line.label}</span>
                    ) : (
                      <button type="button" className="lab-name" aria-pressed={tone === 'ink'} aria-label={`Highlight ${line.label}`} disabled={plain} onClick={() => pick(line.name)}>
                        <Swatch tone={tone} />{line.label}
                      </button>
                    )}
                    <span className="lab-about">
                      {line.current ? 'The rule as it stands.' : offer(plan, line.patch) === 'nothing' ? 'The same as your plan as it stands.' : words.becomes}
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
        Tick a rule to show or hide its line. Press a name to ink that line and see what it would change in your plan.
        Deepest fall is the largest drop from an earlier high, as a share of the {account} test account. Fees and slippage are estimates
        the replay has already taken off each result, so they are not to be subtracted again. Fills counts every buy and every sell;
        a signal day is a day the rule{'\u2019'}s condition was met. This is one window of {inWords(lines.length)} rules: it shows what
        happened then, not what happens next.
      </p>
    </div>
  )
}
