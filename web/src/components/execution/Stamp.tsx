import type { Mode } from '@contract'

// The mark a fill leaves: a dot with a ring round it. The ring is dashed for a simulated fill and
// solid for one an exchange filled, and it is only as complete as the order is: an order filled
// in parts shows the part that has filled in ink over a pencil ring for the rest.

const RING = 8
const DOT = 3.2

/** An arc of the ring from the top, clockwise, covering `share` of the circle. */
function arc(share: number, r: number): string {
  const a = Math.min(0.9999, Math.max(0, share)) * Math.PI * 2
  const x = Math.sin(a) * r
  const y = -Math.cos(a) * r
  return `M0 ${-r}A${r} ${r} 0 ${a > Math.PI ? 1 : 0} 1 ${x.toFixed(3)} ${y.toFixed(3)}`
}

export interface StampShapeProps {
  mode: Mode
  /** 0 to 1: how much of the order has filled. */
  share?: number
  /** True on the one render in which it arrives: it then lands once, with weight. */
  landing?: boolean
}

/** The mark itself, drawn around the origin, for placing inside another drawing at a fill's own price. */
export function StampShape({ mode, share = 1, landing = false }: StampShapeProps) {
  const whole = share >= 1
  return (
    <g className="exec-stamp-shape" data-mode={mode} data-share={whole ? 'whole' : 'part'} data-landing={landing || undefined}>
      {/* One group for everything that lands together; its box is the whole ring, so it lands about the centre. */}
      <g className="exec-stamp-land">
        <circle className="exec-stamp-ground" r={RING} />
        {!whole && <circle className="exec-stamp-rest" r={RING} />}
        {whole ? <circle className="exec-stamp-ring" r={RING} /> : <path className="exec-stamp-ring" d={arc(share, RING)} />}
      </g>
      <circle className="exec-stamp-dot" r={DOT} />
    </g>
  )
}

/** The mark on its own, for the row a fill belongs to. It always stands next to its name in words. */
export function Stamp({ mode, share = 1, landing = false, size = 22 }: StampShapeProps & { size?: number }) {
  return (
    <svg className="exec-stamp" width={size} height={size} viewBox="-11 -11 22 22" aria-hidden="true" focusable="false">
      <StampShape mode={mode} share={share} landing={landing} />
    </svg>
  )
}

/** What the ring says, in words, for a fill that is not whole. */
export const shareText = (share: number, parts: number): string | null =>
  share >= 1 ? (parts > 1 ? `Filled in ${parts} parts` : null) : `${Math.round(share * 100)}% of the order filled so far`
