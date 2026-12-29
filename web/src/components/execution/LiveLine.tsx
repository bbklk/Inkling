import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Fill, LastCheck, Order, UTC } from '@contract'
import { LinePath, useFrame, useLine } from '@/components/Line'
import { addTick, plotLive, stampsOf, type Tick } from '@/lib/execution'
import { usd, utcClockSeconds, utcDay, utcStamp } from '@/lib/format'
import { exactPath, noise1, segment, Spring, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'
import { shareText, StampShape } from './Stamp'

// The line the pen keeps drawing after a strategy has started. Its left part is the end of the
// replay the strategy was confirmed on; its right part is every price the server has checked
// since this screen opened, each one a point at its own time and price. A new price is reached
// by a short pencil stroke that travels to the exact point and turns to ink there; ink never
// moves afterwards, except when the whole drawing is redrawn at a new scale in one step.

/** The plot is lower in a short window, so the fill's receipt still fits under it. Read once, never per frame. */
const plotHeight = () => (typeof window !== 'undefined' && window.innerHeight < 800 ? 96 : 124)
/** How many points of the replay's end are shown. */
const TAIL = 48
/** A pause before a fill's mark lands: the pen stops for a beat. */
const BEAT_MS = 320
/** The ring round the pen: its size at rest, and drawn in while the pen holds its breath. */
const HALO = 7.5
const HALO_HELD = 4.4

export interface LiveLineProps {
  symbol: string
  /** The server's latest price check. Each new one becomes one more point. */
  check: LastCheck | null | undefined
  /** The curve of the replay the strategy was confirmed on, oldest first. */
  replay?: readonly { time: UTC; price: number }[] | null
  /** The price the rule waits for, when it waits for a price. */
  target?: number | null
  fills: readonly Fill[]
  orders?: readonly Order[]
  /** The orders (by client order id) whose fill arrived while this screen was open. */
  landing?: ReadonlySet<string>
  /** False when nothing is being checked any more (paused or finished): the pen rests. */
  live: boolean
}

export function LiveLine({ symbol, check, replay, target = null, fills, orders, landing, live }: LiveLineProps) {
  const still = useReducedMotion()
  const box = useRef<HTMLDivElement>(null)
  const tip = useRef<SVGGElement>(null)
  const halo = useRef<SVGCircleElement>(null)
  const breath = useRef(HALO)
  const [HEIGHT] = useState(plotHeight)
  const [width, setWidth] = useState(0)
  const [ticks, setTicks] = useState<readonly Tick[]>(() => addTick([], check))
  const time = check?.time
  const price = check?.price
  useEffect(() => {
    if (time === undefined || price === undefined) return
    setTicks((seen) => {
      const next = addTick(seen, { time, price })
      // An hour of checks is a few hundred points; a day left open keeps the newer half.
      return next.length > 2400 ? next.slice(next.length - 1200) : next
    })
  }, [time, price])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => setWidth(Math.round(el.clientWidth))
    read()
    const watch = new ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const past = useMemo<Tick[]>(() => {
    const first = ticks[0]?.time ?? Infinity
    return (replay ?? []).filter((p) => p.price > 0 && p.time < first).slice(-TAIL).map((p) => ({ time: p.time, price: p.price }))
  }, [replay, ticks])
  const stamps = useMemo(() => stampsOf(fills, orders), [fills, orders])
  const plot = useMemo(
    () => (width > 0 ? plotLive({ past, ticks, stamps, target, width, height: HEIGHT }) : null),
    [past, ticks, stamps, target, width],
  )

  // How many of the live points are ink. One fewer than there are means the pen is on its way to the newest.
  const n = plot?.live.length ?? 0
  const [inked, setInked] = useState(n)
  const flight = useLine({ n: 12, breath: 0, stiffness: 220, damping: 16 })
  const travel = useRef<Spring>(null)
  if (!travel.current) travel.current = new Spring(1, { stiffness: 120, damping: 22 })
  const leg = useRef<{ a: Pt; b: Pt } | null>(null)
  const flying = !still && n >= 2 && inked === n - 1

  useLayoutEffect(() => {
    if (!plot) return
    // Nothing travels on first sight, after several checks at once, or for a reader who asked for less motion:
    // everything but the newest leg is simply ink.
    const settled = still || n < 2 || inked > n ? n : Math.max(inked, n - 1)
    if (settled !== inked) { leg.current = null; setInked(settled); return }
    if (inked === n) { leg.current = null; return }
    const a = plot.live[n - 2]!
    const b = plot.live[n - 1]!
    leg.current = { a, b }
    flight.setTarget(segment(a, b, 12), { immediate: true })
    flight.grow = 0
    travel.current!.set(0)
    travel.current!.target = 1
  }, [plot, n, inked, still, flight])

  // The pen stops for a beat when a fill arrives.
  const arriving = landing?.size ?? 0
  const beat = useRef(0)
  useEffect(() => {
    if (arriving) beat.current = performance.now() + BEAT_MS + 500
  }, [arriving])

  useFrame((dt, now) => {
    const going = leg.current
    if (going) {
      // A critically damped spring: the stroke arrives at the observed price and never passes it.
      const g = Math.min(1, Math.max(0, travel.current!.step(dt)))
      flight.grow = g
      tip.current?.setAttribute('transform', `translate(${(going.a[0] + (going.b[0] - going.a[0]) * g).toFixed(2)} ${(going.a[1] + (going.b[1] - going.a[1]) * g).toFixed(2)})`)
      if (g > 0.996) {
        leg.current = null
        flight.grow = 1
        flight.toInk([going.a, going.b])
        setInked((count) => count + 1)
      }
    }
    // The pen breathes while the rule is being checked, and holds its breath for the beat of a fill.
    if (halo.current && live) {
      const wanted = performance.now() < beat.current ? HALO_HELD : HALO + 1.7 * noise1(now * 0.9, 3)
      breath.current += (wanted - breath.current) * Math.min(1, dt * 16)
      halo.current.setAttribute('r', breath.current.toFixed(2))
    }
  }, !still && (flying || live))

  const latest = ticks[ticks.length - 1]
  const start = ticks[0]?.time
  const at = plot && n > 0 ? plot.live[Math.max(0, Math.min(n, inked) - 1)]! : null
  const newest = plot?.stamps[plot.stamps.length - 1]
  const rule = plot?.rule ?? null
  const said = latest
    ? `${symbol} was at ${usd(latest.price)} when the server last checked, at ${utcClockSeconds(latest.time)}.`
    : `No price for ${symbol} has been checked yet.`

  return (
    <figure className="exec-live" data-live={live || undefined}>
      <figcaption className="exec-live-head">
        <span className="exec-live-name">{symbol}</span>
        {latest
          ? <><b className="num" data-testid="live-price">{usd(latest.price)}</b><span className="small quiet num">checked at {utcClockSeconds(latest.time)}</span></>
          : <span className="small quiet">not checked yet</span>}
      </figcaption>

      <div className="exec-live-plot" ref={box} style={{ height: HEIGHT }}>
        {plot && (
          <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-label={`${said}${rule ? ` Your line is ${usd(rule.price)}.` : ''}${stamps.length ? ` ${stamps.length} fill${stamps.length === 1 ? '' : 's'} marked.` : ''}`}>
            {rule && rule.off === null && <path className="line line-rule exec-live-rule" data-matter="ink" d={`M0 ${rule.y.toFixed(2)}H${width}`} />}
            {plot.past.length > 1 && <path className="line line-market exec-live-past" data-matter="ink" fill="none" d={exactPath(plot.past)} />}
            {plot.past.length > 1 && plot.live.length > 0 && (
              <path className="exec-live-gap" fill="none" d={exactPath([plot.past[plot.past.length - 1]!, plot.live[0]!])} />
            )}
            {inked > 1 && <path className="line line-market" data-matter="ink" fill="none" d={exactPath(plot.live.slice(0, Math.min(inked, n)))} />}
            {flying && <LinePath line={flight} ink="market" />}
            {plot.stamps.map(({ stamp, x, y }) => (
              <g key={`${stamp.key}:${stamp.parts}`} transform={`translate(${x.toFixed(2)} ${y.toFixed(2)})`}>
                <StampShape mode={stamp.mode} share={stamp.share} landing={landing?.has(stamp.key)} />
              </g>
            ))}
            {at && (
              <g ref={tip} className="exec-live-tip" transform={`translate(${at[0].toFixed(2)} ${at[1].toFixed(2)})`}>
                <circle ref={halo} className="exec-live-halo" r={HALO} />
                <circle className="exec-live-pen" r="3.4" />
              </g>
            )}
          </svg>
        )}
        {plot && rule && (
          <p
            className="exec-live-label num"
            data-off={rule.off ?? undefined}
            style={rule.off === null ? { top: Math.min(HEIGHT - 22, Math.max(0, rule.y - (rule.y > HEIGHT / 2 ? 22 : -4))) } : undefined}
          >
            Your line {usd(rule.price)}{rule.off ? `, ${rule.off} this drawing` : ''}
          </p>
        )}
        {plot && newest && (
          <p
            key={`${newest.stamp.key}:${newest.stamp.parts}`}
            className="exec-live-fill num"
            data-landing={landing?.has(newest.stamp.key) || undefined}
            data-side={newest.x > width * 0.6 ? 'left' : 'right'}
            style={{
              ...(newest.x > width * 0.6 ? { right: width - newest.x - 10 } : { left: newest.x - 10 }),
              top: newest.y + 14 + 22 <= HEIGHT ? newest.y + 14 : newest.y - 36,
            }}
          >
            {newest.stamp.mode === 'Testnet' ? 'Testnet fill' : 'Simulated fill'} at {usd(newest.stamp.price)}
            {shareText(newest.stamp.share, newest.stamp.parts) && <span className="tiny quiet"> · {shareText(newest.stamp.share, newest.stamp.parts)}</span>}
          </p>
        )}
      </div>

      <p className="exec-live-foot tiny quiet num" style={plot && past.length > 1 ? { gridTemplateColumns: `${plot.split}px minmax(0, 1fr)` } : undefined}>
        {past.length > 1 && <span>Replay, to {utcStamp(past[past.length - 1]!.time)}</span>}
        <span>
          {start === undefined
            ? 'The pen joins at the first price check'
            : `${live ? 'Live' : 'Checked'} since ${utcDay(start) === utcDay(latest!.time) ? utcClockSeconds(start) : utcStamp(start)}`}
        </span>
      </p>
    </figure>
  )
}
