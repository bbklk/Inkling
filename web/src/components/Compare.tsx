import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Plan } from '@/api/types'
import { Mark } from './Mark'
import { pct, usd, utcDay, utcStamp } from '@/lib/format'
import { REPLAY_DAYS, dollars, nearestIndex, signed, spreadLabels, verdict, type Line } from '@/lib/lab'

/** Ink for the plan itself, pencil for an alternative, and two solid colours for the ones the reader picks. */
type Tone = 'current' | 'pencil' | 'ink' | 'coral'
interface Drawn { line: Line; tone: Tone }
interface Pick { name: string; tone: 'ink' | 'coral' }

const PAD_TOP = 24
const PAD_BOTTOM = 28
const LABEL_GAP = 17
const AXIS_GUTTER = 88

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

const valueAt = (line: Line, time: number) => line.points[nearestIndex(line.points, time)]?.value ?? line.start

function Swatch({ tone }: { tone: Tone }) {
  return (
    <svg className={`lab-swatch ${tone}`} width="26" height="12" viewBox="0 0 26 12" aria-hidden="true">
      <path d="M1 8 8 4l6 3 11-5" />
    </svg>
  )
}

/**
 * Several account curves on one true scale: x is linear in time, y is linear in
 * dollars, nothing is smoothed. Each line is named at its right end.
 */
function Chart({ drawn, cursor, onCursor, label }: { drawn: readonly Drawn[]; cursor: number | null; onCursor: (time: number) => void; label: string }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const dragging = useRef(false)

  const g = useMemo(() => {
    const shown = drawn.filter((d) => d.line.points.length > 1)
    const first = shown[0]
    if (!first || w < 10 || h < 10) return null
    const narrow = w < 560
    const start = first.line.start
    let t0 = Infinity
    let t1 = -Infinity
    let min = start
    let max = start
    for (const { line } of shown) {
      t0 = Math.min(t0, line.points[0]!.time)
      t1 = Math.max(t1, line.points[line.points.length - 1]!.time)
      for (const p of line.points) { if (p.value < min) min = p.value; if (p.value > max) max = p.value }
    }
    // A set of flat lines still needs a scale: one dollar, centred on them.
    const mid = (min + max) / 2
    const lo = max - min < 1 ? mid - 0.5 : min
    const hi = max - min < 1 ? mid + 0.5 : max
    const domain = { lo: lo - (hi - lo) * 0.08, hi: hi + (hi - lo) * 0.08 }
    const text = (line: Line) => (narrow ? line.label : `${line.label} ${signed(line.pnl)}`)
    const widest = Math.max(...shown.map((d) => text(d.line).length))
    // A wide chart keeps its dollar labels in a margin; a phone has no room for one, so they sit on the plot.
    const left = narrow ? 0 : AXIS_GUTTER
    const right = w - Math.min(w * 0.4, widest * (narrow ? 6.1 : 6.9) + 22)
    const x = (t: number) => left + ((t - t0) / (t1 - t0)) * (right - left)
    const y = (v: number) => PAD_TOP + ((domain.hi - v) / (domain.hi - domain.lo)) * (h - PAD_TOP - PAD_BOTTOM)
    const tInv = (px: number) => t0 + ((Math.min(right, Math.max(left, px)) - left) / (right - left)) * (t1 - t0)
    const labelY = spreadLabels(shown.map((d) => y(d.line.points[d.line.points.length - 1]!.value)), PAD_TOP + 4, h - PAD_BOTTOM, LABEL_GAP)
    const rank: Record<Tone, number> = { pencil: 0, ink: 1, coral: 2, current: 3 }
    const paths = shown.map((d, i) => {
      let path = ''
      for (let k = 0; k < d.line.points.length; k++) {
        const p = d.line.points[k]!
        path += (k ? 'L' : 'M') + x(p.time).toFixed(1) + ' ' + y(p.value).toFixed(1)
      }
      const end = d.line.points[d.line.points.length - 1]!
      return { ...d, path, endX: x(end.time), endY: y(end.value), labelY: labelY[i]!, text: text(d.line) }
    }).sort((a, b) => rank[a.tone] - rank[b.tone])
    return { paths, x, y, tInv, t0, t1, min, max, start, left, right, narrow, times: first.line.points }
  }, [drawn, w, h])

  const move = (index: number) => {
    if (!g) return
    const point = g.times[Math.min(g.times.length - 1, Math.max(0, index))]
    if (point) onCursor(point.time)
  }
  const scrub = (e: PointerEvent<SVGRectElement>) => {
    if (!g) return
    const box = ref.current!.getBoundingClientRect()
    move(nearestIndex(g.times, g.tInv(e.clientX - box.left)))
  }
  const index = g ? (cursor === null ? g.times.length - 1 : nearestIndex(g.times, cursor)) : 0
  const key = (e: KeyboardEvent<SVGRectElement>) => {
    if (!g) return
    // One press moves about a sixtieth of the window; Shift moves a single bar.
    const step = e.shiftKey ? 1 : Math.max(1, Math.round(g.times.length / 60))
    const to = { ArrowLeft: index - step, ArrowRight: index + step, PageDown: index - step * 10, PageUp: index + step * 10, Home: 0, End: g.times.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    move(to)
  }

  const at = g ? g.times[index]!.time : 0
  const headX = g && cursor !== null ? g.x(at) : null
  const startY = g ? g.y(g.start) : 0
  const far = (yy: number) => Math.abs(yy - startY) > (g?.narrow ? 30 : 24)

  return (
    <div className="lab-chart" ref={ref}>
      {g && (
        <svg viewBox={`0 0 ${w} ${h}`} role="group" aria-label={label}>
          <path className="lab-startline" d={`M${g.left} ${startY.toFixed(1)}H${g.right.toFixed(1)}`} />
          {g.paths.map((p) => (
            <path key={p.line.name} className={`lab-line ${p.tone}`} data-series={p.line.name} d={p.path} />
          ))}
          <g className="lab-axis" aria-hidden="true">
            {g.narrow ? (
              <>
                <text x={2} y={startY - 7}>{usd(g.start)}</text>
                {g.max > g.start && far(g.y(g.max)) && <text x={2} y={g.y(g.max) - 7}>{usd(g.max)}</text>}
                {g.min < g.start && far(g.y(g.min) + 22) && <text x={2} y={g.y(g.min) + 16}>{usd(g.min)}</text>}
              </>
            ) : (
              <>
                <text x={0} y={startY + 4}>{usd(g.start)}</text>
                <text x={0} y={startY + 19}>at the start</text>
                {g.max > g.start && far(g.y(g.max) - 8) && <text x={0} y={g.y(g.max) + 4}>{usd(g.max)}</text>}
                {g.min < g.start && far(g.y(g.min) - 8) && <text x={0} y={g.y(g.min) + 4}>{usd(g.min)}</text>}
              </>
            )}
            <text x={g.left + 2} y={h - 6}>{utcDay(g.t0)}</text>
            <text x={g.right} y={h - 6} textAnchor="end">{utcDay(g.t1)} UTC</text>
          </g>
          {g.paths.map((p) => (
            <g key={p.line.name} className={`lab-end ${p.tone}`} data-label={p.line.name}>
              <path d={`M${(p.endX + 3).toFixed(1)} ${p.endY.toFixed(1)}L${(p.endX + 12).toFixed(1)} ${p.labelY.toFixed(1)}`} />
              <text x={p.endX + 16} y={p.labelY + 4}>{p.text}</text>
            </g>
          ))}
          {headX !== null && (
            <g className="lab-head" aria-hidden="true">
              <line x1={headX} x2={headX} y1={PAD_TOP - 6} y2={h - PAD_BOTTOM + 4} />
              {g.paths.map((p) => (
                <circle key={p.line.name} className={p.tone} cx={headX} cy={g.y(valueAt(p.line, at))} r={3.5} />
              ))}
              <text x={headX < (g.left + g.right) / 2 ? headX + 6 : headX - 6} y={12} textAnchor={headX < (g.left + g.right) / 2 ? 'start' : 'end'}>{utcStamp(at)}</text>
            </g>
          )}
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
            aria-valuemax={g.times.length - 1}
            aria-valuenow={index}
            aria-valuetext={`${utcStamp(at)}. ${g.paths.map((p) => `${p.line.label} ${usd(valueAt(p.line, at))}`).join(', ')}`}
            onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); scrub(e) }}
            onPointerMove={(e) => { if (dragging.current) scrub(e) }}
            onPointerUp={() => { dragging.current = false }}
            onPointerCancel={() => { dragging.current = false }}
            onKeyDown={key}
          />
        </svg>
      )}
    </div>
  )
}

/** The current plan against the server's alternatives: one chart, one table, one plain verdict. */
export function Compare({ lines, plan }: { lines: readonly Line[]; plan: Plan }) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const [picks, setPicks] = useState<readonly Pick[]>([])
  const [cursor, setCursor] = useState<number | null>(null)

  const drawn = useMemo(() => {
    const toneOf = (line: Line): Tone => (line.current ? 'current' : picks.find((p) => p.name === line.name)?.tone ?? 'pencil')
    return lines.filter((l) => !hidden.has(l.name)).map((line): Drawn => ({ line, tone: toneOf(line) }))
  }, [lines, hidden, picks])

  const show = (name: string, on: boolean) => {
    setHidden((h) => { const next = new Set(h); if (on) next.delete(name); else next.add(name); return next })
    if (!on) setPicks((p) => p.filter((x) => x.name !== name))
  }
  const pick = (name: string) => {
    setPicks((p) => {
      if (p.some((x) => x.name === name)) return p.filter((x) => x.name !== name)
      // Two colours, so two highlights: a third takes over from the oldest.
      const kept = p.slice(-1)
      const tone = kept[0]?.tone === 'ink' ? 'coral' : 'ink'
      return [...kept, { name, tone }]
    })
    setHidden((h) => { if (!h.has(name)) return h; const next = new Set(h); next.delete(name); return next })
  }

  const drawable = lines.filter((l) => l.points.length > 1)
  const reference = drawable[0]
  const start = reference?.start ?? 0
  const t0 = reference?.points[0]?.time
  const t1 = reference?.points[reference.points.length - 1]?.time
  const at = cursor ?? t1 ?? 0
  const stake = dollars(plan.amount)

  return (
    <div className="lab-compare">
      <p className="lab-copy">
        Each line is the same {usd(start, 0)} of test money following one rule over the same {REPLAY_DAYS} days
        {t0 !== undefined && t1 !== undefined && <>, {utcDay(t0)} to {utcDay(t1)} UTC</>}.
        {' '}Every rule works with {stake} of it, so the lines stay close to where they started.
      </p>

      <div className="lab-figure">
        {reference ? (
          <Chart
            drawn={drawn}
            cursor={cursor}
            onCursor={setCursor}
            label={`Account value over the last ${REPLAY_DAYS} days for ${drawn.map((d) => d.line.label).join(', ') || 'no rules'}`}
          />
        ) : (
          <p className="empty">The server sent no price history for these rules, so there is nothing to draw. The results are in the table below.</p>
        )}
        {reference && (
          <div className="lab-readout">
            <p className="tiny quiet num">
              {cursor === null ? `Where each line ended, ${utcStamp(at)}.` : `At ${utcStamp(at)}.`}
              {' '}The dashed line is the {usd(start)} every rule started with. Drag across the chart to read every line at one moment, or focus it and press the left and right arrow keys.
            </p>
            {drawn.length > 0 ? (
              <ul className="lab-values num">
                {drawn.map(({ line, tone }) => {
                  const value = valueAt(line, at)
                  return (
                    <li key={line.name}>
                      <Swatch tone={tone} />
                      <span>{line.label}</span>
                      <b>{usd(value)}</b>
                      <span className={value < line.start ? 'neg' : 'quiet'}>{signed(value - line.start)}</span>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="small quiet">Every line is hidden. Tick a rule in the table to draw it again.</p>
            )}
          </div>
        )}
      </div>

      <p className="lab-verdict" aria-live="polite">{verdict(lines)}</p>
      <p className="lab-copy small quiet">
        <Mark kind="replay">Replay, not a trade.</Mark>{' '}
        One {REPLAY_DAYS}-day window, after fees and slippage. It shows what happened then, not what happens next.
      </p>

      <div className="lab-tablebox" role="region" aria-label="Results of each rule" tabIndex={0}>
        <table className="lab-table">
          <thead>
            <tr>
              <th scope="col">On chart</th>
              <th scope="col">Rule</th>
              <th scope="col" className="r">Result on {stake}</th>
              <th scope="col" className="r">Deepest loss</th>
              <th scope="col" className="r">Trades</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const tone = drawn.find((d) => d.line === line)?.tone ?? 'pencil'
              const on = !hidden.has(line.name)
              return (
                <tr key={line.name} data-rule={line.name} className={line.current ? 'current' : undefined}>
                  <td>
                    <label className="lab-check">
                      <input type="checkbox" checked={on} disabled={line.points.length < 2} onChange={(e) => show(line.name, e.target.checked)} />
                      <span className="sr">Show {line.label} on the chart</span>
                    </label>
                  </td>
                  <th scope="row">
                    {line.current ? (
                      <span className="lab-name"><Swatch tone="current" />{line.label}</span>
                    ) : (
                      <button
                        type="button"
                        className="lab-name"
                        aria-pressed={tone !== 'pencil'}
                        aria-label={`Highlight ${line.label}`}
                        disabled={line.points.length < 2}
                        onClick={() => pick(line.name)}
                      >
                        <Swatch tone={tone} />{line.label}
                      </button>
                    )}
                    {line.about && <span className="lab-about">{line.about}</span>}
                  </th>
                  <td className="r num">
                    <span className={line.pnl < 0 ? 'neg' : undefined}>{signed(line.pnl)}</span>
                    {line.stakePct !== null && <span className="lab-sub">{pct(line.stakePct)}</span>}
                  </td>
                  <td className="r num">{line.deepest > 0 ? usd(-line.deepest) : 'None'}</td>
                  <td className="r num">{line.trades}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="lab-copy tiny quiet">
        Tick a rule to show or hide its line. Press a name to highlight that line in its own colour, up to two at once.
        Deepest loss is the largest fall from an earlier high during the window. Trades counts each buy and each sell.
      </p>
    </div>
  )
}
