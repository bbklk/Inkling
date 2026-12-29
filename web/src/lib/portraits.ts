/**
 * Dot portraits of the listed investors.
 *
 * Each face is an original drawing made from simple analytic shapes (ellipses, rounded
 * boxes, strokes, wedges) in a unit square: x runs 0 to 1 left to right, y runs 0 (top)
 * to 1 (bottom). A face is a tone function giving darkness 0..1 at any point; `dots`
 * samples it on a grid and returns one dot per cell, larger where the drawing is darker,
 * like a newspaper halftone. Everything here is pure, so the same name and grid always
 * give the same dots.
 */

export const PORTRAIT_KEYS = ['buffett', 'munger', 'dalio', 'soros', 'lynch', 'simons', 'wood'] as const
export type PortraitKey = (typeof PORTRAIT_KEYS)[number]

export interface Dot { x: number; y: number; r: number }
export type Tone = (x: number, y: number) => number

const FULL_NAMES: Record<PortraitKey, string> = {
  buffett: 'warren buffett',
  munger: 'charlie munger',
  dalio: 'ray dalio',
  soros: 'george soros',
  lynch: 'peter lynch',
  simons: 'jim simons',
  wood: 'cathie wood',
}

/**
 * Which face a stored investor value names: profiles hold the full name ("Jim Simons"),
 * older ones the short key ("simons"). Any other name, or none, gives null.
 */
export function portraitKeyOf(value: string | null | undefined): PortraitKey | null {
  const typed = (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  if (!typed) return null
  return PORTRAIT_KEYS.find((k) => k === typed || FULL_NAMES[k] === typed) ?? null
}

// ── Shapes: signed distances, negative inside ───────────────────────────────

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

function ellipse(x: number, y: number, cx: number, cy: number, rx: number, ry: number, rot = 0): number {
  let dx = x - cx
  let dy = y - cy
  if (rot) {
    const c = Math.cos(rot)
    const s = Math.sin(rot)
    const tx = dx * c + dy * s
    dy = -dx * s + dy * c
    dx = tx
  }
  const px = dx / rx
  const py = dy / ry
  const k = Math.hypot(px, py)
  if (k < 1e-6) return -Math.min(rx, ry)
  // First-order distance: the implicit value divided by the length of its gradient.
  return ((k - 1) * k) / Math.hypot(px / rx, py / ry)
}

function rbox(x: number, y: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(x - cx) - hw + r
  const qy = Math.abs(y - cy) - hh + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

/** A stroke of width `w` from a to b with round ends. */
function stroke(x: number, y: number, ax: number, ay: number, bx: number, by: number, w: number): number {
  const vx = bx - ax
  const vy = by - ay
  const t = clamp01(((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1))
  return Math.hypot(x - ax - vx * t, y - ay - vy * t) - w / 2
}

/** A convex polygon given as x0, y0, x1, y1, ... in either winding. */
function wedge(x: number, y: number, p: readonly number[]): number {
  const n = p.length / 2
  let area = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    area += p[2 * i]! * p[2 * j + 1]! - p[2 * j]! * p[2 * i + 1]!
  }
  const turn = area > 0 ? 1 : -1
  let d = -Infinity
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const ax = p[2 * i]!
    const ay = p[2 * i + 1]!
    const ex = p[2 * j]! - ax
    const ey = p[2 * j + 1]! - ay
    const side = (-(ex * (y - ay) - ey * (x - ax)) / Math.hypot(ex, ey)) * turn
    if (side > d) d = side
  }
  return d
}

const both = (a: number, b: number) => Math.max(a, b)
const either = (a: number, b: number) => Math.min(a, b)
const without = (a: number, b: number) => Math.max(a, -b)
/** The outline of a shape, `w` wide. */
const rim = (d: number, w: number) => Math.abs(d) - w / 2

// ── Painting: later shapes cover earlier ones ───────────────────────────────

const EDGE = 0.012
let tone = 0
/**
 * The thinnest line worth drawing, set from the grid before a face is sampled: on a coarse
 * grid the fine lines (wire frames, a mouth) are thickened so they still make a dot.
 */
let least = 0
const wt = (w: number) => (w > least ? w : least)
/** Paints tone `v` wherever the distance `d` is inside, with a soft edge. */
function put(d: number, v: number, soft = EDGE) {
  const a = clamp01(0.5 - d / soft)
  if (a > 0) tone += (v - tone) * a
}

const GROUND = 0.4
const INK = 0.96
const EYE = 0.455

const disc = (x: number, y: number) => ellipse(x, y, 0.5, 0.5, 0.492, 0.492)

/** How much larger than its drawing a face is shown, and the drawing height that sits at the centre. */
const ZOOM = 1.17
const LEVEL = 0.5

/**
 * Frames a face: a round ground of even mid-tone that the head stands against, the
 * drawing enlarged so the head nearly fills it, and nothing outside the circle.
 */
function framed(draw: (x: number, y: number, sx: number) => void): (x: number, y: number, thin: number) => number {
  return (x, y, thin) => {
    tone = 0
    least = thin / ZOOM
    const edge = disc(x, y)
    put(edge, GROUND)
    const u = 0.5 + (x - 0.5) / ZOOM
    draw(u, LEVEL + (y - 0.5) / ZOOM, 0.5 + Math.abs(u - 0.5))
    return tone * clamp01(0.5 - edge / EDGE)
  }
}

type Dress = 'tie' | 'open' | 'blazer'

/** Shoulders, neck and what is worn. `sx` is x mirrored onto the right half. */
function bust(x: number, y: number, sx: number, dress: Dress, skin: number, jacket = 0.93) {
  put(ellipse(x, y, 0.5, 1.12, 0.48, 0.33), jacket)
  if (dress === 'tie') {
    put(wedge(x, y, [0.385, 0.775, 0.615, 0.775, 0.5, 1.02]), 0.02)
    put(rbox(x, y, 0.5, 0.75, 0.078, 0.07, 0.03), skin + 0.14)
    // Collar points, then the knot and the blade.
    const point = wedge(sx, y, [0.5, 0.838, 0.575, 0.775, 0.612, 0.865])
    put(point, 0.02)
    put(rim(point, 0.008), 0.5)
    put(wedge(x, y, [0.466, 0.822, 0.534, 0.822, 0.52, 0.872, 0.48, 0.872]), 0.92)
    put(wedge(x, y, [0.48, 0.872, 0.52, 0.872, 0.55, 1.0, 0.45, 1.0]), 0.92)
  } else if (dress === 'open') {
    put(wedge(x, y, [0.37, 0.775, 0.63, 0.775, 0.5, 1.0]), 0.02)
    put(rbox(x, y, 0.5, 0.75, 0.078, 0.07, 0.03), skin + 0.14)
    put(wedge(x, y, [0.425, 0.79, 0.575, 0.79, 0.5, 0.93]), skin + 0.06)
    // Collar wings lying open.
    const wing = wedge(sx, y, [0.565, 0.775, 0.66, 0.805, 0.585, 0.905, 0.515, 0.9])
    put(wing, 0.02)
    put(rim(wing, 0.008), 0.55)
  } else {
    put(wedge(x, y, [0.36, 0.78, 0.64, 0.78, 0.5, 1.04]), 0.04)
    put(rbox(x, y, 0.5, 0.75, 0.07, 0.07, 0.03), skin + 0.14)
    put(ellipse(x, y, 0.5, 0.8, 0.085, 0.05), skin + 0.05)
  }
}

function ears(sx: number, y: number, at: number, cy: number, rx: number, ry: number, skin: number) {
  put(ellipse(sx, y, 0.5 + at, cy, rx, ry), skin + 0.04)
  put(ellipse(sx, y, 0.5 + at + rx * 0.1, cy, rx * 0.42, ry * 0.55), skin + 0.3)
}

function eyes(sx: number, y: number, at: number, rx = 0.022, ry = 0.013, cy = EYE) {
  put(ellipse(sx, y, 0.5 + at, cy, rx, ry), INK)
}

/** Round or oval lenses with a bridge and arms that run back to the ears. */
function roundSpecs(x: number, sx: number, y: number, at: number, rx: number, ry: number, width: number, reach: number, cy = EYE, v = INK) {
  const w = wt(width)
  put(rim(ellipse(sx, y, 0.5 + at, cy, rx, ry), w), v)
  put(stroke(x, y, 0.5 - at + rx, cy - 0.012, 0.5 + at - rx, cy - 0.012, w * 0.9), v)
  put(stroke(sx, y, 0.5 + at + rx, cy - 0.012, 0.5 + reach, cy - 0.024, w * 0.85), v)
}

/** Squared lenses. */
function boxSpecs(x: number, sx: number, y: number, at: number, hw: number, hh: number, r: number, width: number, reach: number, cy = EYE, v = INK) {
  const w = wt(width)
  put(rim(rbox(sx, y, 0.5 + at, cy, hw, hh, r), w), v)
  put(stroke(x, y, 0.5 - at + hw, cy - 0.012, 0.5 + at - hw, cy - 0.012, w * 0.9), v)
  put(stroke(sx, y, 0.5 + at + hw, cy - 0.014, 0.5 + reach, cy - 0.024, w * 0.85), v)
}

/** The lower part of an oval outline: a smile. Above `cut` nothing is drawn. */
function smile(x: number, y: number, cy: number, rx: number, ry: number, cut: number, w: number, v = INK) {
  put(both(rim(ellipse(x, y, 0.5, cy, rx, ry), wt(w)), cut - y), v)
}

/** The upper part of an oval outline: a mouth turned down. Below `cut` nothing is drawn. */
function frown(x: number, y: number, cy: number, rx: number, ry: number, cut: number, w: number, v = INK) {
  put(both(rim(ellipse(x, y, 0.5, cy, rx, ry), wt(w)), y - cut), v)
}

/** A facial line: a stroke that is never thinner than the grid can show. */
const line = (x: number, y: number, ax: number, ay: number, bx: number, by: number, w: number) => stroke(x, y, ax, ay, bx, by, wt(w))

function nose(x: number, y: number, cy: number, w = 0.036, v = 0.5) {
  put(ellipse(x, y, 0.5, cy, w, 0.013), v)
  put(stroke(x, y, 0.512, cy - 0.075, 0.518, cy - 0.02, 0.01), v * 0.6)
}

/** Evenly spaced lines along the level sets of `value`: one every `period`, each `w` wide. */
const stripes = (value: number, period: number, w: number) => {
  const t = value / period
  return Math.abs(t - Math.floor(t) - 0.5) * period - w / 2
}

/** Strands inside a patch of hair: arcs of ovals around one centre, drawn only where `patch` is inside. */
function strands(x: number, y: number, patch: number, cx: number, cy: number, radii: readonly number[], wide: number, w: number, v: number) {
  for (const r of radii) put(both(patch + 0.004, rim(ellipse(x, y, cx, cy, r * wide, r), w)), v)
}

// ── The seven faces ─────────────────────────────────────────────────────────

/** Round and friendly: thin white hair combed across, big glasses, dark brows above them, a wide grin. */
const buffett = framed((x, y, sx) => {
  const skin = 0.09
  bust(x, y, sx, 'tie', skin)
  ears(sx, y, 0.232, 0.48, 0.03, 0.056, skin)
  put(either(ellipse(x, y, 0.5, 0.45, 0.232, 0.262), ellipse(x, y, 0.5, 0.545, 0.224, 0.19)), skin)
  // Thin white hair: a low cap that leaves a high forehead, combed across from a parting on the left.
  const cap = ellipse(x, y, 0.5, 0.44, 0.246, 0.29)
  const forehead = ellipse(x, y, 0.53, 0.43, 0.19, 0.172)
  const hair = both(without(cap, forehead), y - 0.42)
  put(hair, 0.0)
  strands(x, y, hair, 0.33, 0.42, [0.15, 0.185, 0.22, 0.255], 1.15, 0.009, 0.42)
  // Brows ride above the frames.
  put(ellipse(sx, y, 0.604, 0.356, 0.068, 0.018, -0.14), INK)
  roundSpecs(x, sx, y, 0.102, 0.08, 0.071, 0.021, 0.232, EYE + 0.008)
  eyes(sx, y, 0.102, 0.02, 0.012, EYE + 0.008)
  nose(x, y, 0.556)
  // A wide closed grin that pushes the cheeks up.
  smile(x, y, 0.56, 0.128, 0.086, 0.608, 0.02)
  put(stroke(sx, y, 0.628, 0.585, 0.648, 0.548, 0.014), 0.6)
  put(ellipse(x, y, 0.5, 0.69, 0.04, 0.008), 0.3)
})

/** Square and heavy: bald on top, white hair at the sides, very thick glasses, a mouth turned down. */
const munger = framed((x, y, sx) => {
  const skin = 0.09
  bust(x, y, sx, 'tie', skin)
  // White hair stands out at the sides, behind the head.
  const tuft = ellipse(sx, y, 0.728, 0.4, 0.056, 0.105)
  put(tuft, 0.0)
  strands(sx, y, tuft, 0.69, 0.42, [0.07, 0.1], 0.5, 0.009, 0.45)
  ears(sx, y, 0.226, 0.505, 0.027, 0.05, skin)
  put(either(rbox(x, y, 0.5, 0.46, 0.218, 0.272, 0.115), ellipse(x, y, 0.5, 0.6, 0.212, 0.14)), skin)
  // A shine on the bare crown.
  put(ellipse(x, y, 0.445, 0.245, 0.075, 0.022, -0.2), 0.0)
  put(line(sx, y, 0.535, 0.35, 0.65, 0.358, 0.014), 0.6)
  boxSpecs(x, sx, y, 0.104, 0.087, 0.07, 0.044, 0.04, 0.218)
  eyes(sx, y, 0.102, 0.018, 0.011)
  nose(x, y, 0.566, 0.042)
  put(stroke(sx, y, 0.548, 0.575, 0.592, 0.64, 0.012), 0.5)
  frown(x, y, 0.674, 0.098, 0.03, 0.665, 0.019)
  put(stroke(sx, y, 0.596, 0.668, 0.612, 0.715, 0.014), 0.55)
})

/** A long oval: full grey hair swept back from a side parting, no glasses, level brows, half a smile, open collar. */
const dalio = framed((x, y, sx) => {
  const skin = 0.09
  bust(x, y, sx, 'open', skin, 0.9)
  ears(sx, y, 0.186, 0.49, 0.026, 0.05, skin)
  put(ellipse(x, y, 0.5, 0.47, 0.184, 0.282), skin)
  const cap = ellipse(x, y, 0.5, 0.4, 0.22, 0.288)
  const forehead = ellipse(x, y, 0.485, 0.44, 0.166, 0.178)
  const hair = both(without(cap, forehead), y - 0.445)
  put(hair, 0.74)
  // Grey: wide light strands sweeping back from the parting on the left.
  strands(x, y, hair, 0.36, 0.44, [0.175, 0.21, 0.245, 0.28, 0.315], 1.1, 0.015, 0.08)
  put(both(hair, stroke(x, y, 0.385, 0.268, 0.335, 0.15, 0.02)), 0.0)
  put(line(sx, y, 0.538, 0.398, 0.652, 0.392, 0.032), INK)
  eyes(sx, y, 0.092, 0.03, 0.014, 0.456)
  nose(x, y, 0.575)
  put(stroke(sx, y, 0.56, 0.58, 0.6, 0.655, 0.011), 0.4)
  put(line(x, y, 0.42, 0.65, 0.565, 0.646, 0.016), INK)
  put(line(x, y, 0.565, 0.646, 0.602, 0.62, 0.015), INK)
})

/** A broad forehead over a soft jaw: wispy grey hair, thin-rimmed glasses, heavy bags under the eyes, large ears. */
const soros = framed((x, y, sx) => {
  const skin = 0.09
  bust(x, y, sx, 'tie', skin)
  // Loose grey hair standing out above the ears: white, broken by dark strands.
  const tuft = ellipse(sx, y, 0.735, 0.345, 0.062, 0.125, -0.3)
  put(tuft, 0.0)
  put(both(tuft + 0.003, stroke(sx, y, 0.71, 0.45, 0.79, 0.33, 0.009)), 0.6)
  put(both(tuft + 0.003, stroke(sx, y, 0.705, 0.37, 0.77, 0.26, 0.009)), 0.6)
  ears(sx, y, 0.222, 0.495, 0.046, 0.086, skin)
  put(either(either(ellipse(x, y, 0.5, 0.4, 0.226, 0.222), ellipse(x, y, 0.5, 0.53, 0.196, 0.205)), ellipse(x, y, 0.5, 0.62, 0.192, 0.13)), skin)
  // Thin hair on top, combed back.
  const top = both(without(ellipse(x, y, 0.5, 0.4, 0.24, 0.25), ellipse(x, y, 0.5, 0.435, 0.205, 0.215)), y - 0.36)
  put(top, 0.0)
  strands(x, y, top, 0.4, 0.46, [0.235, 0.27], 1, 0.008, 0.6)
  // Brows slope down and out.
  put(line(sx, y, 0.535, 0.368, 0.66, 0.396, 0.017), 0.7)
  // Bags: heavy arcs under each eye.
  put(both(rim(ellipse(sx, y, 0.6, 0.478, 0.068, 0.062), wt(0.02)), 0.512 - y), 0.9)
  put(both(rim(ellipse(sx, y, 0.6, 0.515, 0.056, 0.05), 0.012), 0.545 - y), 0.5)
  boxSpecs(x, sx, y, 0.1, 0.08, 0.058, 0.042, 0.011, 0.21, EYE - 0.012, 0.72)
  // Heavy lids over small eyes.
  put(stroke(sx, y, 0.562, 0.43, 0.642, 0.442, 0.01), 0.8)
  eyes(sx, y, 0.1, 0.02, 0.011, 0.452)
  nose(x, y, 0.572, 0.048, 0.55)
  put(stroke(sx, y, 0.553, 0.58, 0.604, 0.66, 0.013), 0.55)
  frown(x, y, 0.676, 0.084, 0.02, 0.67, 0.016)
})

/** A narrow face under a big mop of white hair with a fringe swept across; wire glasses, a thin smile. */
const lynch = framed((x, y, sx) => {
  const skin = 0.09
  bust(x, y, sx, 'tie', skin)
  ears(sx, y, 0.166, 0.505, 0.024, 0.045, skin)
  put(ellipse(x, y, 0.5, 0.475, 0.172, 0.268), skin)
  // The mop: wide over the top and down past the temples.
  const mop = either(ellipse(x, y, 0.5, 0.29, 0.262, 0.178), ellipse(x, y, 0.5, 0.375, 0.232, 0.14))
  // The fringe falls from a parting on the left down towards the right brow.
  const drop = 0.29 + 0.3 * (x - 0.33)
  const face = both(ellipse(x, y, 0.5, 0.505, 0.148, 0.25), drop - y)
  const hair = without(mop, face)
  put(hair, 0.0)
  // Strands fan out from the parting and sweep across.
  put(both(hair + 0.008, stripes(Math.atan2(y - 0.3, x - 0.3) * 0.22, 0.062, 0.008)), 0.4)
  // Shade where the fringe overhangs the forehead.
  put(both(face, rim(drop + 0.012 - y, 0.018)), 0.66)
  put(line(sx, y, 0.545, 0.402, 0.64, 0.404, 0.012), 0.5)
  roundSpecs(x, sx, y, 0.094, 0.076, 0.066, 0.012, 0.17, EYE + 0.016, 0.78)
  eyes(sx, y, 0.094, 0.02, 0.012, EYE + 0.016)
  nose(x, y, 0.575, 0.032)
  smile(x, y, 0.608, 0.082, 0.046, 0.63, 0.015)
})

/** Bald crown, pale hair at the sides, a full white beard and moustache, bushy brows, open collar. */
const simons = framed((x, y, sx) => {
  const skin = 0.17
  bust(x, y, sx, 'open', skin, 0.86)
  const side = ellipse(sx, y, 0.716, 0.42, 0.052, 0.105)
  put(side, 0.0)
  strands(sx, y, side, 0.68, 0.44, [0.07, 0.1], 0.5, 0.009, 0.5)
  ears(sx, y, 0.206, 0.475, 0.026, 0.05, skin)
  const head = ellipse(x, y, 0.5, 0.445, 0.206, 0.26)
  put(head, skin)
  put(ellipse(x, y, 0.455, 0.235, 0.065, 0.02, -0.2), 0.02)
  // The beard: everything below the cheeks, fuller than the jaw itself.
  const beard = both(without(either(head, ellipse(x, y, 0.5, 0.64, 0.205, 0.175)), ellipse(x, y, 0.5, 0.385, 0.18, 0.192)), 0.5 - y)
  put(beard, 0.0)
  strands(x, y, both(beard, 0.61 - y), 0.5, 0.6, [0.075, 0.11, 0.145], 1.15, 0.008, 0.34)
  // Moustache over a short mouth.
  put(ellipse(x, y, 0.5, 0.59, 0.095, 0.032), 0.0)
  put(line(x, y, 0.456, 0.626, 0.544, 0.626, 0.017), INK)
  put(ellipse(sx, y, 0.598, 0.386, 0.07, 0.025, 0.14), 0.9)
  eyes(sx, y, 0.09, 0.026, 0.012, 0.452)
  put(stroke(sx, y, 0.56, 0.482, 0.628, 0.476, 0.009), 0.4)
  nose(x, y, 0.55, 0.04)
})

/** Shoulder-length straight fair hair with a fringe swept across, rectangular glasses, a broad smile, a blazer. */
const wood = framed((x, y, sx) => {
  const skin = 0.08
  const fair = 0.0
  const strand = 0.62
  // The hair falls straight from the crown to the shoulders.
  const fall = either(ellipse(x, y, 0.5, 0.375, 0.262, 0.265), rbox(x, y, 0.5, 0.64, 0.266, 0.24, 0.08))
  put(fall, fair)
  bust(x, y, sx, 'blazer', skin)
  const ends = both(rbox(sx, y, 0.705, 0.7, 0.062, 0.18, 0.05), 0.38 - y)
  put(ends, fair)
  for (const k of [0.655, 0.684, 0.713, 0.742]) put(both(fall + 0.004, both(Math.abs(sx - k - 0.12 * (y - 0.6) * (y - 0.6)) - 0.0045, 0.36 - y)), strand)
  put(ellipse(x, y, 0.5, 0.475, 0.166, 0.25), skin)
  // The hair's edge shades the cheeks.
  put(both(rim(ellipse(x, y, 0.5, 0.475, 0.166, 0.25), 0.014), 0.4 - y), 0.5)
  // The fringe sweeps from a parting on the right down across the forehead to the left.
  const cap = ellipse(x, y, 0.5, 0.375, 0.262, 0.265)
  const drop = x < 0.6 ? 0.33 + 0.34 * (0.6 - x) : 0.33 + 0.9 * (x - 0.6)
  const fringe = both(cap, y - drop)
  put(fringe, fair)
  // Strands fan out from the parting.
  put(both(fringe + 0.006, stripes(Math.atan2(y - 0.17, x - 0.6) * 0.2, 0.05, 0.008)), 0.5)
  put(both(ellipse(x, y, 0.5, 0.475, 0.166, 0.25), rim(y - drop - 0.01, 0.016)), 0.6)
  put(line(sx, y, 0.545, 0.392, 0.645, 0.388, 0.011), 0.55)
  boxSpecs(x, sx, y, 0.09, 0.072, 0.046, 0.016, 0.024, 0.166, EYE + 0.008)
  eyes(sx, y, 0.09, 0.02, 0.012, EYE + 0.008)
  nose(x, y, 0.565, 0.03, 0.42)
  // A broad smile that shows teeth.
  put(both(ellipse(x, y, 0.5, 0.588, 0.108, 0.08), 0.612 - y), INK)
  put(both(ellipse(x, y, 0.5, 0.594, 0.088, 0.05), 0.622 - y), 0.0)
  put(stroke(sx, y, 0.616, 0.61, 0.634, 0.578, 0.012), 0.5)
})

const FACES: Record<PortraitKey, (x: number, y: number, thin: number) => number> = { buffett, munger, dalio, soros, lynch, simons, wood }

// ── A first letter, for a name that is not one of the seven ─────────────────

/** Capital letters and digits on a 5 by 7 grid, one row per string, top first. */
const GLYPHS: Record<string, readonly string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
}

/** The first letter or digit of a name, upper case with accents removed; '' when it has none. */
export function initialOf(name: string | null | undefined): string {
  for (const ch of (name ?? '').trim()) {
    if (/[\p{L}\p{N}]/u.test(ch)) return ch.normalize('NFD').charAt(0).toUpperCase()
  }
  return ''
}

const ring = (x: number, y: number) => rim(ellipse(x, y, 0.5, 0.5, 0.455, 0.455), 0.05)

function letter(rows: readonly string[]): Tone {
  const cell = (c: number, r: number) => (r >= 0 && r < 7 && c >= 0 && c < 5 && rows[r]![c] === '1' ? 1 : 0)
  return (x, y) => {
    tone = 0
    put(ring(x, y), 0.5)
    // The grid is read smoothly between its squares, so the letter keeps round joins at any size.
    const u = (x - 0.3) / 0.08 - 0.5
    const v = (y - 0.22) / 0.08 - 0.5
    const c = Math.floor(u)
    const r = Math.floor(v)
    const fu = u - c
    const fv = v - r
    const mass = cell(c, r) * (1 - fu) * (1 - fv) + cell(c + 1, r) * fu * (1 - fv) + cell(c, r + 1) * (1 - fu) * fv + cell(c + 1, r + 1) * fu * fv
    put(0.42 - mass, INK, 0.3)
    return tone
  }
}

/** No investor chosen: a quiet circle with a short pencil lying across it. */
function nobody(x: number, y: number): number {
  tone = 0
  put(ring(x, y), 0.5)
  put(stroke(x, y, 0.43, 0.6, 0.63, 0.37, 0.075), 0.55)
  put(wedge(x, y, [0.345, 0.69, 0.385, 0.578, 0.458, 0.648]), INK)
  put(stroke(x, y, 0.3, 0.76, 0.52, 0.76, 0.02), 0.4)
  return tone
}

export interface PortraitOptions {
  /** The reader's own name. Its first letter stands in when the choice is "Custom". */
  reader?: string | null
  /** The spacing of the grid the tone will be sampled on, as a fraction of the square. Fine lines are kept at least about half as wide. */
  grain?: number
}

/**
 * The tone function for a stored investor value: a face for one of the seven; for
 * "Custom" the first letter of the reader's name in a circle (any other unlisted name
 * gives its own first letter); and a plain mark when nothing is chosen or no letter fits.
 */
export function toneOf(investor: string | null | undefined, options: PortraitOptions = {}): Tone {
  const key = portraitKeyOf(investor)
  if (key) {
    const face = FACES[key]
    const thin = 0.56 * (options.grain ?? 0)
    return (x, y) => face(x, y, thin)
  }
  const chosen = (investor ?? '').trim()
  if (!chosen) return nobody
  const ch = initialOf(chosen.toLowerCase() === 'custom' ? options.reader : chosen)
  return Object.hasOwn(GLYPHS, ch) ? letter(GLYPHS[ch]!) : nobody
}

/** Below this darkness a cell gets no dot at all, so white stays white. */
const FAINT = 0.035

/**
 * Portraits already worked out, by what is drawn and how finely. A face takes tens of
 * milliseconds and the same few are asked for on every page, so each is worked out once.
 */
const drawn = new Map<string, readonly Dot[]>()
const DRAWN_MOST = 96

function subjectOf(investor: string | null | undefined, options: PortraitOptions): string {
  const key = portraitKeyOf(investor)
  if (key) return `face:${key}`
  const chosen = (investor ?? '').trim()
  if (!chosen) return 'nobody'
  const ch = initialOf(chosen.toLowerCase() === 'custom' ? options.reader : chosen)
  return Object.hasOwn(GLYPHS, ch) ? `letter:${ch}` : 'nobody'
}

/**
 * Samples a portrait on an n by n grid. Each cell's darkness is averaged over the cell,
 * so a feature thinner than a cell still shows as a smaller dot. The dot's area grows
 * with darkness; the darkest dots just touch their neighbours. The same portrait at the
 * same fineness is returned as the same list, which must not be changed.
 */
export function dots(investor: string | null | undefined, n: number, options: PortraitOptions = {}): readonly Dot[] {
  const size = Math.max(4, Math.min(96, Math.round(n)))
  const name = `${subjectOf(investor, options)}@${size}`
  const known = drawn.get(name)
  if (known) return known
  const cell = 1 / size
  const paint = toneOf(investor, { ...options, grain: cell })
  const sub = size <= 32 ? 4 : 3
  const out: Dot[] = []
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let sum = 0
      for (let b = 0; b < sub; b++) {
        for (let a = 0; a < sub; a++) sum += paint((i + (a + 0.5) / sub) * cell, (j + (b + 0.5) / sub) * cell)
      }
      const t = clamp01(sum / (sub * sub))
      if (t < FAINT) continue
      out.push({ x: (i + 0.5) * cell, y: (j + 0.5) * cell, r: 0.5 * cell * Math.min(1.04, 1.1 * Math.sqrt(t)) })
    }
  }
  if (drawn.size >= DRAWN_MOST) drawn.delete(drawn.keys().next().value!)
  drawn.set(name, out)
  return out
}

/** The dots as one SVG path in a box `scale` wide, each dot a full circle. */
export function dotPath(list: readonly Dot[], scale = 1): string {
  const f = (v: number) => (v * scale).toFixed(scale >= 100 ? 2 : 4).replace(/\.?0+$/, '')
  let d = ''
  for (const p of list) {
    const r = f(p.r)
    d += `M${f(p.x - p.r)} ${f(p.y)}a${r} ${r} 0 1 0 ${f(2 * p.r)} 0a${r} ${r} 0 1 0 ${f(-2 * p.r)} 0`
  }
  return d
}
