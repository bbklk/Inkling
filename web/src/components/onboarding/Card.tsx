import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useFrame } from '@/components/Line'
import { Spring, type Pt } from '@/lib/line'
import { useReducedMotion } from '@/lib/motion'
import { BEND_NAMES, FIELDS, cardStyle, dateLine, emblemPath, linePoints, type Accent, type BandStroke, type Emblem, type Said } from '@/lib/persona'
import { dotPath, type Dot } from '@/lib/portraits'
import { Figures, inkPath, place, type Box } from './LineBand'

// The card's front is one drawing, 1200 by 1500, with every colour and face of type written
// on its own elements, so the same drawing can be saved as an image exactly as it looks.

export const CARD_W = 1200
export const CARD_H = 1500
const M = 84
const FACE = 380
const INK = '#171717'
const PAPER = '#ffffff'
const LEMON = '#e7ff73'
const GRAPHITE = '#5b616b'
const PENCIL = '#8a8f98'
const CORAL = '#eb593f'
export const SERIF = '"Instrument Serif", "Iowan Old Style", "Times New Roman", serif'
export const SANS = '"Instrument Sans Variable", "Instrument Sans", system-ui, sans-serif'
/** Figures inside a serif line are set in the sans, a little smaller, so a 1 cannot be read as an l. */
const FIGURE_SCALE = 0.8
/** The size of the first idea on the card. */
const IDEA = 53

export interface CardData {
  username: string
  emblem: Emblem
  /** "alex, you’re a" and "Pattern Hunter.", as the page words them. */
  lead: string
  name: string
  /** The catalogue's id for the method, which decides the card's stroke and accent. Null with no investor. */
  id: string | null
  keywords: readonly string[]
  /** Who the portrait shows, in words, and what the catalogue calls their method. Null with no investor. */
  who: { name: string; lens: string | null } | null
  /** The portrait's dots in the unit square. Empty with no investor. */
  dots: readonly Dot[]
  /** The server's three fields, as returned. Null when they could not be loaded. */
  riskLabel: string | null
  idea: string | null
  explanation: string | null
  date: Date
  serial: string
  /** The six answers as sentences, for the back. */
  said: readonly Said[]
}

/** When each part of the card appears, in milliseconds from the start of the sequence. Left out, a part is simply there. */
export interface CardTimes {
  paper?: number
  accent?: number
  face?: number
  extras?: number
  caption?: number
  lead?: number
  name?: number
  words?: number
  details?: number
  serial?: number
  /** The line arrives by itself from the page: the card's own line stays hidden until `showBand` is called. */
  flight?: boolean
}

export interface CardHandle {
  /** The drawing of the front, for saving. */
  front: () => SVGSVGElement | null
  /** Where the line sits on the card, in the window. */
  band: () => Box | null
  showBand: () => void
}

let pen: CanvasRenderingContext2D | null | undefined
/** The width of a run of text in card units. */
function widthOf(text: string, size: number, family: string, weight = 400): number {
  if (pen === undefined) pen = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (!pen) return text.length * size * 0.45
  pen.font = `${weight} ${size}px ${family}`
  return pen.measureText(text).width
}

const FIGURES = /(\d[\d.,:]*\d|\d)/
interface Run { text: string; figure: boolean }
const runsOf = (text: string): Run[] => text.split(FIGURES).filter(Boolean).map((part) => ({ text: part, figure: /^\d/.test(part) }))
const mixedWidth = (text: string, size: number) =>
  runsOf(text).reduce((sum, run) => sum + (run.figure ? widthOf(run.text, size * FIGURE_SCALE, SANS, 400) : widthOf(run.text, size, SERIF)), 0)

/** Serif words with their figures in the sans, as the children of a text element. */
function Mixed({ text, size }: { text: string; size: number }): ReactNode {
  return runsOf(text).map((run, i) =>
    run.figure ? <tspan key={i} fontFamily={SANS} fontWeight={400} fontSize={size * FIGURE_SCALE}>{run.text}</tspan> : <tspan key={i}>{run.text}</tspan>,
  )
}

/** Breaks text into at most `most` lines no wider than `max`; what does not fit ends in an ellipsis. */
function wrap(text: string, max: number, most: number, measure: (line: string) => number): string[] {
  const broken = (room: number) => {
    const out: string[] = []
    let line = ''
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (!line || measure(next) <= room) {
        line = next
        continue
      }
      out.push(line)
      line = word
    }
    if (line) out.push(line)
    return out
  }
  let lines = broken(max)
  if (lines.length <= most) {
    // The same number of lines in the least room that holds them, so no line is left with a word or two.
    let low = 0
    let high = max
    for (let i = 0; i < 12 && lines.length > 1; i++) {
      const mid = (low + high) / 2
      if (broken(mid).length <= lines.length) high = mid
      else low = mid
    }
    if (lines.length > 1) lines = broken(high)
    return lines
  }
  let last = lines.slice(most - 1).join(' ')
  while (last.includes(' ') && measure(`${last}\u2026`) > max) last = last.slice(0, last.lastIndexOf(' '))
  return [...lines.slice(0, most - 1), `${last.replace(/[.,;:]$/, '')}\u2026`]
}

/** The largest size, up to `most`, at which a serif line fits in `room`. */
const fit = (text: string, most: number, room: number) => Math.min(most, Math.floor((room / Math.max(1, mixedWidth(text, 100))) * 100))

/** Re-measures once the faces of type have loaded, since widths taken before that are a stand-in's. */
function useType(): number {
  const [loaded, setLoaded] = useState(0)
  useEffect(() => {
    let on = true
    const fonts = document.fonts
    if (!fonts?.load) return
    Promise.all([fonts.load(`400 40px ${SERIF}`), fonts.load(`400 20px ${SANS}`), fonts.load(`600 20px ${SANS}`)]).then(
      () => on && setLoaded(1),
      () => {},
    )
    return () => {
      on = false
    }
  }, [])
  return loaded
}

interface Layout {
  face: { x: number; y: number } | null
  /** The band the line runs in, and the air inside it. */
  band: { y: number; h: number }
  lead: number
  name: { y: number; most: number }
}
const BAND_PAD = { x: 40, y: 26 }
/** How heavy the line is on the card. */
export const LINE = 6
/** The card is large, so its line is drawn from three times the points the page's line has: the same curve, finer. */
export const CARD_PER = 90

function layoutOf(hasFace: boolean, side: 'left' | 'right'): Layout {
  return hasFace
    ? { face: { x: side === 'left' ? M : CARD_W - M - FACE, y: 160 }, band: { y: 926, h: 176 }, lead: 716, name: { y: 898, most: 216 } }
    : { face: null, band: { y: 470, h: 632 }, lead: 270, name: { y: 420, most: 170 } }
}

const bandInner = (band: { y: number; h: number }): Box => ({ x: BAND_PAD.x, y: band.y + BAND_PAD.y, w: CARD_W - 2 * BAND_PAD.x, h: band.h - 2 * BAND_PAD.y })

/** The lemon shape that stands behind a portrait. */
function AccentShape({ kind, x, y }: { kind: Accent; x: number; y: number }) {
  const s = FACE
  switch (kind) {
    case 'disc': return <circle cx={x + s / 2 + 26} cy={y + s / 2 + 22} r={s / 2 + 8} fill={LEMON} />
    case 'block': return <rect x={x + 34} y={y + 34} width={s} height={s} fill={LEMON} />
    case 'grid': {
      const cell = (s - 24) / 2
      return <g fill={LEMON}>{[0, 1, 2, 3].map((i) => <rect key={i} x={x + 26 + (i % 2) * (cell + 24)} y={y + 26 + Math.floor(i / 2) * (cell + 24)} width={cell} height={cell} />)}</g>
    }
    case 'half': return <path d={`M${x - 18} ${y + s + 18}L${x + s + 18} ${y + s + 18}L${x + s + 18} ${y - 18}Z`} fill={LEMON} />
    case 'ring': return <circle cx={x + s / 2} cy={y + s / 2} r={s / 2 - 4} fill="none" stroke={LEMON} strokeWidth={46} />
    case 'bars': return <g fill={LEMON}>{[0, 1, 2, 3, 4, 5].map((i) => <rect key={i} x={x + 18 + i * 66} y={y + 20} width={34} height={s} />)}</g>
    case 'quarter': return <path d={`M${x - 14} ${y + s + 18}A${s + 32} ${s + 32} 0 0 1 ${x + s + 18} ${y - 14}L${x + s + 18} ${y + s + 18}Z`} fill={LEMON} />
    case 'frame': return <rect x={x - 6} y={y - 6} width={s + 12} height={s + 12} fill="none" stroke={LEMON} strokeWidth={30} />
    default: return null
  }
}

/** The marks a method adds to the line: all in pencil or lemon, so the line itself stays the only ink. */
function BandExtras({ stroke, points, box }: { stroke: BandStroke; points: readonly Pt[]; box: Box }) {
  const mid = box.y + box.h / 2
  const thin = { fill: 'none', stroke: PENCIL, strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  switch (stroke) {
    case 'underlined': return <path d={inkPath(points)} fill="none" stroke={LEMON} strokeWidth={38} strokeLinecap="round" strokeLinejoin="round" />
    case 'ruled': return (
      <g {...thin}>
        <path d={`M${box.x} ${mid}L${box.x + box.w} ${mid}`} strokeDasharray="14 12" />
        <path d={`M${box.x} ${mid - 16}L${box.x} ${mid + 16}M${box.x + box.w} ${mid - 16}L${box.x + box.w} ${mid + 16}`} />
      </g>
    )
    case 'measured': return (
      <g>
        {FIELDS.map((field, k) => {
          const p = points[k * CARD_PER]!
          return <path key={field} d={`M${p[0]} ${box.y - 8}L${p[0]} ${box.y + box.h + 8}`} {...thin} strokeDasharray="3 9" />
        })}
        {[...FIELDS, 'end'].map((field, k) => {
          const p = points[k * CARD_PER]!
          return <rect key={field} x={p[0] - 7} y={p[1] - 7} width={14} height={14} fill={PAPER} stroke={INK} strokeWidth={3} />
        })}
      </g>
    )
    case 'mirrored': return <path d={inkPath(points.map((p) => [p[0], 2 * mid - p[1]] as Pt))} {...thin} strokeDasharray="10 10" />
    case 'trail': return <path d={inkPath(points.map((p) => [p[0], p[1] + 24] as Pt))} fill="none" stroke={PENCIL} strokeWidth={7} strokeLinecap="round" strokeDasharray="0.1 21" />
    case 'sampled': return (
      <g>
        {points.filter((_, i) => i % (CARD_PER / 5) === CARD_PER / 10).map((p, i) => (
          <g key={i}>
            <path d={`M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${p[0].toFixed(1)} ${box.y + box.h}`} {...thin} strokeWidth={2} />
            <circle cx={p[0]} cy={p[1]} r={9} fill={PAPER} stroke={INK} strokeWidth={3} />
          </g>
        ))}
      </g>
    )
    case 'fan': {
      const lift = (amount: number) => inkPath(points.map((p) => [p[0], p[1] - amount * ((p[0] - box.x) / box.w) ** 2] as Pt))
      return <g {...thin}><path d={lift(30)} /><path d={lift(62)} strokeDasharray="10 10" /></g>
    }
    case 'retraced': return <path d={inkPath(points.map((p, i) => [p[0] + 5, p[1] + 9 + 3 * Math.sin((i * 6.3) / CARD_PER)] as Pt))} {...thin} />
    default: return null
  }
}

/** The props that give a part of the drawing its place in the sequence. */
const at = (ms: number | undefined, motion: string) => (ms === undefined ? {} : { className: motion, style: { animationDelay: `${ms}ms` } as CSSProperties })

const Front = memo(forwardRef<SVGSVGElement, { data: CardData; times: CardTimes | null; bandRef: React.Ref<SVGGElement>; faceRef: React.Ref<SVGPathElement> }>(
  function Front({ data, times, bandRef, faceRef }, ref) {
    useType()
    const style = cardStyle(data.id)
    const hasFace = !!data.who
    const layout = layoutOf(hasFace, style.side)
    const inner = bandInner(layout.band)
    const points = useMemo(() => place(linePoints(data.emblem, CARD_PER), inner), [data.emblem, inner.y, inner.h]) // eslint-disable-line react-hooks/exhaustive-deps
    const face = useMemo(() => dotPath(data.dots, FACE), [data.dots])
    const end = points[points.length - 1]!

    const room = CARD_W - 2 * M
    const nameSize = fit(data.name, layout.name.most, room)
    const leadSize = fit(data.lead, 58, room)
    const risk = data.riskLabel ? wrap(data.riskLabel, 372, 2, (line) => widthOf(line, 40, SANS, 600)) : []
    const idea = data.idea ? wrap(`\u201c${data.idea}\u201d`, 612, 3, (line) => mixedWidth(line, IDEA)) : []
    // The words beside the portrait stand on whichever side the portrait leaves free.
    const wordsX = layout.face && style.side === 'left' ? M + FACE + 64 : M
    const wordsY = (layout.face?.y ?? 0) + FACE

    return (
      <svg ref={ref} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${CARD_W} ${CARD_H}`} role="group" aria-label="Your card, front">
        <rect width={CARD_W} height={CARD_H} fill={PAPER} />
        <text x={M} y={118} fontFamily={SERIF} fontSize={62} fill={INK} letterSpacing="-1">inkling</text>
        <g {...at(times?.serial, 'm-stamp')}>
          <text x={CARD_W - M} y={112} textAnchor="end" fontFamily={SANS} fontSize={26} fontWeight={500} fill={GRAPHITE} letterSpacing="1.5" data-part="serial">{data.serial}</text>
        </g>

        {layout.face && (
          <>
            <g {...at(times?.accent, 'm-stamp')}><AccentShape kind={style.accent} x={layout.face.x} y={layout.face.y} /></g>
            <g transform={`translate(${layout.face.x} ${layout.face.y})`} aria-hidden="true">
              <path ref={faceRef} className={times?.face === undefined ? undefined : 'onb-unseen'} d={face} fill={INK} />
            </g>
            <g data-part="caption" {...at(times?.caption, 'onb-c-rise')}>
              <text x={layout.face.x} y={layout.face.y + FACE + 50} fontFamily={SANS} fontSize={31} fontWeight={600} fill={INK}>{data.who!.name}</text>
              {data.who!.lens && <text x={layout.face.x} y={layout.face.y + FACE + 96} fontFamily={SERIF} fontSize={42} fill={INK}>{data.who!.lens}</text>}
            </g>
            {data.keywords.length > 0 && (
              <g {...at(times?.words, 'onb-c-rise')}>
                <text x={wordsX} y={wordsY - 162} fontFamily={SANS} fontSize={23} fill={GRAPHITE}>In a few words</text>
                {data.keywords.map((word, i) => <text key={word} x={wordsX} y={wordsY - 106 + i * 50} fontFamily={SANS} fontSize={36} fontWeight={500} fill={INK}>{word}</text>)}
              </g>
            )}
          </>
        )}

        <g {...at(times?.lead, 'onb-c-rise')}>
          <text x={M} y={layout.lead} fontFamily={SERIF} fontSize={leadSize} fill={INK} data-part="lead"><Mixed text={data.lead} size={leadSize} /></text>
        </g>
        <g {...at(times?.name, 'onb-c-write')}>
          <text x={M - nameSize * 0.03} y={layout.name.y} fontFamily={SERIF} fontSize={nameSize} fill={INK} letterSpacing={-nameSize * 0.03} data-part="name"><Mixed text={data.name} size={nameSize} /></text>
        </g>

        <g {...at(times?.extras, 'onb-c-rise')}><BandExtras stroke={style.stroke} points={points} box={inner} /></g>
        <g ref={bandRef} className={times?.flight ? 'onb-unseen' : undefined} role="img" aria-label="Your line, an emblem drawn from your name and answers. It is not price data.">
          <path d={inkPath(points)} fill="none" stroke={INK} strokeWidth={LINE} strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={end[0]} cy={end[1]} r={12} fill={INK} />
        </g>

        <g {...at(times?.details, 'onb-c-rise')}>
          <text x={M} y={1138} fontFamily={SANS} fontSize={21} fill={GRAPHITE}>Your line. An emblem drawn from your name and your answers, not price data.</text>
          {data.riskLabel && (
            <>
              <path d={`M${M} 1190l14 16l14 -16`} fill="none" stroke={CORAL} strokeWidth={4.5} strokeLinecap="round" strokeLinejoin="round" />
              <text x={M + 42} y={1206} fontFamily={SANS} fontSize={23} fill={GRAPHITE}>When prices fall</text>
              {risk.map((line, i) => <text key={i} x={M} y={1266 + i * 48} fontFamily={SANS} fontSize={40} fontWeight={600} fill={INK}>{line}</text>)}
            </>
          )}
          {data.idea && (
            <>
              <text x={504} y={1206} fontFamily={SANS} fontSize={23} fill={GRAPHITE}>A first idea</text>
              {idea.map((line, i) => <text key={i} x={504} y={1268 + i * 58} fontFamily={SERIF} fontSize={IDEA} fill={INK} letterSpacing="-0.5"><Mixed text={line} size={IDEA} /></text>)}
            </>
          )}
          <text x={M} y={1446} fontFamily={SANS} fontSize={22} fontWeight={500} fill={INK}>Drawn {dateLine(data.date)}</text>
          <text x={CARD_W - M} y={1446} textAnchor="end" fontFamily={SANS} fontSize={22} fill={GRAPHITE}>A profile from six answers, not a prediction.</text>
        </g>
      </svg>
    )
  },
))

/** How long the dots of the portrait take to gather, and how far outside its square they start (as a share of its width). */
const GATHER_MS = 1160
const FLIGHT_MS = 600
const REACH = 0.55

/** The portrait's dots in flight: they start scattered around their places and settle, the middle first. */
function Gather({ dots, box, after, onDone }: { dots: readonly Dot[]; box: { x: number; y: number }; after: number; onDone: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const done = useRef(onDone)
  done.current = onDone
  const margin = FACE * REACH
  const side = FACE + 2 * margin
  useEffect(() => {
    const el = canvas.current
    const ink = el?.getContext('2d')
    if (!el || !ink) return
    const shown = el.getBoundingClientRect().width
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    el.width = el.height = Math.max(1, Math.round(shown * ratio))
    const k = el.width / side
    ink.fillStyle = INK
    // The same scatter every time: each dot's start depends only on its place in the list.
    const chance = (n: number) => { const v = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v) }
    const flock = dots.map((dot, i) => {
      const angle = chance(i) * Math.PI * 2
      const far = FACE * (0.16 + (REACH - 0.16) * chance(i + 0.37))
      const x = margin + dot.x * FACE
      const y = margin + dot.y * FACE
      return {
        x, y, r: dot.r * FACE,
        fromX: x + Math.cos(angle) * far,
        fromY: y + Math.sin(angle) * far,
        wait: (GATHER_MS - FLIGHT_MS) * (0.75 * Math.min(1, Math.hypot(dot.x - 0.5, dot.y - 0.46) / 0.72) + 0.25 * chance(i + 0.71)),
      }
    })
    let frame = 0
    let began: number | null = null
    const tick = (time: number) => {
      began ??= time
      const t = time - began - after
      ink.clearRect(0, 0, el.width, el.height)
      if (t >= GATHER_MS) {
        done.current()
        return
      }
      if (t >= 0) {
        const arriving = Math.min(1, t / 160)
        for (const dot of flock) {
          const p = Math.min(1, Math.max(0, (t - dot.wait) / FLIGHT_MS))
          const eased = 1 - (1 - p) ** 3
          ink.globalAlpha = arriving * (0.4 + 0.6 * eased)
          ink.beginPath()
          ink.arc((dot.fromX + (dot.x - dot.fromX) * eased) * k, (dot.fromY + (dot.y - dot.fromY) * eased) * k, dot.r * (0.6 + 0.4 * eased) * k, 0, Math.PI * 2)
          ink.fill()
        }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [dots, after, margin, side])
  const pct = (v: number, of: number) => `${(v / of) * 100}%`
  return (
    <canvas
      ref={canvas} className="onb-card-gather" aria-hidden="true"
      style={{ left: pct(box.x - margin, CARD_W), top: pct(box.y - margin, CARD_H), width: pct(side, CARD_W), height: pct(side, CARD_H) }}
    />
  )
}

const TILT = { x: 7, y: 10 }
const possessive = (name: string) => `${name}\u2019${/s$/i.test(name) ? '' : 's'}`

interface Props {
  data: CardData
  /** The sequence under way, if one is. While it runs the card does not answer the pointer. */
  times: CardTimes | null
  flipped: boolean
  onFlip: (flipped: boolean) => void
}

/**
 * The reader's card as an object. While the pointer is on it, it leans toward the pointer on a
 * spring, and its shadow moves with it; a click, a sideways drag or a key turns it over. Left
 * alone it is still. The front is the drawing that can be saved; the back carries the six answers as six bends.
 */
export const Card = forwardRef<CardHandle, Props>(function Card({ data, times, flipped, onFlip }, ref) {
  const still = useReducedMotion()
  const wrap = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const shadow = useRef<HTMLDivElement>(null)
  const front = useRef<SVGSVGElement>(null)
  const band = useRef<SVGGElement>(null)
  const face = useRef<SVGPathElement>(null)
  const style = cardStyle(data.id)
  const layout = layoutOf(!!data.who, style.side)
  const playing = !!times
  const lively = !playing && !still

  useImperativeHandle(ref, () => ({
    front: () => front.current,
    band: () => {
      const r = front.current?.getBoundingClientRect()
      if (!r || !r.width) return null
      const k = r.width / CARD_W
      const inner = bandInner(layout.band)
      return { x: r.left + inner.x * k, y: r.top + inner.y * k, w: inner.w * k, h: inner.h * k }
    },
    showBand: () => band.current?.classList.remove('onb-unseen'),
  }), [layout.band.y, layout.band.h]) // eslint-disable-line react-hooks/exhaustive-deps

  // Everything the hand moves is on a spring. Nothing is written to the page once they have all come to rest.
  const springs = useRef({
    rx: new Spring(0, { stiffness: 140, damping: 16 }),
    ry: new Spring(0, { stiffness: 140, damping: 16 }),
    turn: new Spring(flipped ? 180 : 0, { stiffness: 90, damping: 13 }),
    lift: new Spring(0, { stiffness: 200, damping: 20 }),
  })
  const dirty = useRef(true)
  const press = useRef<{ x: number; id: number; base: number; moved: boolean } | null>(null)

  const write = () => {
    const s = springs.current
    if (body.current) {
      body.current.style.transform = `translate3d(0,${(-10 * s.lift.value).toFixed(2)}px,0) scale(${(1 + 0.02 * s.lift.value).toFixed(4)}) rotateX(${s.rx.value.toFixed(3)}deg) rotateY(${(s.ry.value + s.turn.value).toFixed(3)}deg)`
    }
    if (shadow.current) {
      const edge = Math.abs(Math.cos((s.turn.value * Math.PI) / 180))
      shadow.current.style.transform = `translate3d(${(9 + 9 * s.lift.value - s.ry.value * 0.8).toFixed(2)}px,${(11 + 13 * s.lift.value + s.rx.value * 0.8).toFixed(2)}px,0) scaleX(${(0.04 + 0.96 * edge).toFixed(4)})`
    }
  }

  useFrame((dt) => {
    const s = springs.current
    let moving = dirty.current
    for (const spring of Object.values(s)) {
      if (still) spring.set(spring.target)
      else if (!spring.resting) {
        spring.step(dt)
        moving = true
      }
    }
    if (!moving) return
    dirty.current = false
    write()
  })

  useEffect(() => {
    const s = springs.current
    // A drag may have left the card a whole turn or more round: come to rest on the nearest face that is the right one.
    const turns = Math.round(s.turn.value / 180)
    const near = (turns % 2 !== 0) === flipped ? turns : turns + (s.turn.value / 180 > turns ? 1 : -1)
    s.turn.target = near * 180
    dirty.current = true
  }, [flipped])
  useEffect(() => {
    const s = springs.current
    if (!lively) for (const spring of [s.rx, s.ry, s.lift]) spring.target = 0
    dirty.current = true
  }, [lively])

  // The card leans toward the pointer only while the pointer is on it; when it leaves, the card comes back level and is still.
  useEffect(() => {
    if (!lively) return
    const move = (e: PointerEvent) => {
      const r = wrap.current?.getBoundingClientRect()
      if (!r) return
      const s = springs.current
      const u = (e.clientX - (r.left + r.width / 2)) / (r.width / 2)
      const v = (e.clientY - (r.top + r.height / 2)) / (r.height / 2)
      const on = !!press.current || (Math.abs(u) <= 1 && Math.abs(v) <= 1)
      const cu = on ? Math.max(-1, Math.min(1, u)) : 0
      const cv = on ? Math.max(-1, Math.min(1, v)) : 0
      s.ry.target = cu * TILT.y
      s.rx.target = -cv * TILT.x
      s.lift.target = press.current ? 1 : on ? 0.45 : 0
    }
    window.addEventListener('pointermove', move, { passive: true })
    return () => window.removeEventListener('pointermove', move)
  }, [lively])

  const interactive = (target: EventTarget) => target instanceof Element && !!target.closest('a, button')
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (playing || e.button !== 0 || interactive(e.target)) return
    press.current = { x: e.clientX, id: e.pointerId, base: springs.current.turn.target, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (!still) springs.current.lift.target = 1
  }
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    const dx = e.clientX - p.x
    if (Math.abs(dx) > 6) p.moved = true
    if (!p.moved || still) return
    // The card turns with the hand: its own width of travel is half a turn.
    const turn = springs.current.turn
    const angle = p.base + Math.max(-1, Math.min(1, dx / e.currentTarget.getBoundingClientRect().width)) * 180
    turn.value = angle
    turn.target = angle
    turn.velocity = 0
    dirty.current = true
  }
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current
    if (!p || p.id !== e.pointerId) return
    press.current = null
    const s = springs.current
    s.lift.target = 0
    if (!p.moved) {
      onFlip(!flipped)
      return
    }
    const swung = s.turn.value - p.base
    const turned = Math.abs(swung) > 55
    s.turn.target = p.base + (turned ? Math.sign(swung) * 180 : 0)
    dirty.current = true
    if (turned) onFlip(!flipped)
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || playing || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    onFlip(!flipped)
  }

  const pct = (v: number, of: number) => `${(v / of) * 100}%`
  const gathering = times?.face !== undefined && data.dots.length > 0 && !!layout.face
  const bandFrom = pct(layout.band.y + layout.band.h / 2, CARD_H)
  const unfold = times?.paper === undefined ? undefined : ({ animationDelay: `${times.paper}ms`, '--onb-fold': bandFrom } as CSSProperties)

  return (
    <div
      ref={wrap} className="onb-card-wrap" data-playing={playing || undefined}
      tabIndex={0} role="group" aria-label={`${possessive(data.username)} card, showing its ${flipped ? 'back' : 'front'}. Press Enter to turn it over.`}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey}
    >
      <div ref={shadow} className={`onb-card-shadow${unfold ? ' onb-c-rise' : ''}`} style={unfold && { animationDelay: `${(times?.paper ?? 0) + 260}ms` }} aria-hidden="true" />
      <div ref={body} className="onb-card">
        <div className={`onb-card-face front${unfold ? ' onb-c-unfold' : ''}`} style={unfold} inert={flipped}>
          <Front ref={front} data={data} times={times} bandRef={band} faceRef={face} />
        </div>
        <div className="onb-card-face back" inert={!flipped}>
          <div className="onb-back">
            <p className="onb-back-top"><span>inkling</span><span className="num">{data.serial}</span></p>
            <h2><Figures text={possessive(data.username)} /> line, bend by bend</h2>
            <ol className="onb-back-bends">
              {data.said.map((s, k) => {
                const x = 10 + (k / FIELDS.length) * (CARD_W - 20)
                return (
                  <li key={s.field} data-answered={s.answered}>
                    <svg viewBox={`${x.toFixed(1)} 0 ${((CARD_W - 20) / FIELDS.length).toFixed(1)} 110`} aria-hidden="true">
                      <path d={emblemPath([data.emblem[k]!], CARD_W, 110, 10, s.answered)} />
                    </svg>
                    <div>
                      <b>{BEND_NAMES[s.field]}</b>
                      <span>{s.answered ? <Figures text={`${s.before}${s.text}${s.after}`} /> : 'Not answered. The line runs straight here.'}</span>
                    </div>
                  </li>
                )
              })}
            </ol>
            {data.explanation && (
              <p className="onb-back-why">
                {data.riskLabel && <b>When prices fall: {data.riskLabel}. </b>}
                {data.explanation}
              </p>
            )}
            <p className="onb-back-foot">
              <span className="num">{data.serial}</span> is the day this card was drawn, in UTC, and four characters made from your name and your six answers. It is not an edition number.
            </p>
          </div>
        </div>
        {gathering && (
          <Gather dots={data.dots} box={layout.face!} after={times!.face!} onDone={() => { if (face.current) face.current.style.visibility = 'visible' }} />
        )}
      </div>
    </div>
  )
})
