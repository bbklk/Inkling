/**
 * A small drawn person who walks a line.
 *
 * The figure is a rig of a few joints worked out from one number: how far along the line the
 * person has come. Feet are planted at fixed places on the line and stay there while the body
 * passes over them, so nothing slides however the position is driven. The body stays upright on a
 * slope and each foot rests on the line where it actually is.
 *
 * It is decoration with manners: an adult in natural proportions, in black line, who walks a short
 * way, stops, looks, reads or agrees. It never stands on data: the line it walks is a route, not a
 * price.
 *
 * No drawing happens here. `pose` returns points; `figurePaths` turns them into path data.
 */
import type { Pt } from './line'

/** Where the line is, `s` pixels along it. */
export type Ground = (s: number) => Pt

export type Outfit = 'coat' | 'jacket' | 'long' | 'cardigan'
export type Hair = 'crop' | 'bob' | 'bun' | 'cap'
export type Carry = 'none' | 'satchel' | 'scarf'

/** What tells one person from another at this size: the outline of the clothes and what they carry. */
export interface Look {
  outfit: Outfit
  hair: Hair
  carry: Carry
  /** Build, around 1: slighter or broader through the body. */
  build: number
  /** How long the step is for this person, around 1. */
  stride: number
}

export const LOOKS = {
  reader: { outfit: 'coat', hair: 'crop', carry: 'none', build: 1, stride: 1 },
  owner: { outfit: 'long', hair: 'crop', carry: 'none', build: 1.08, stride: 0.92 },
  hunter: { outfit: 'jacket', hair: 'crop', carry: 'satchel', build: 0.94, stride: 1.06 },
  skeptic: { outfit: 'coat', hair: 'bob', carry: 'scarf', build: 0.96, stride: 1 },
  architect: { outfit: 'cardigan', hair: 'bun', carry: 'none', build: 1, stride: 0.96 },
  contrarian: { outfit: 'jacket', hair: 'cap', carry: 'none', build: 1.04, stride: 1.08 },
  explorer: { outfit: 'cardigan', hair: 'bob', carry: 'satchel', build: 0.98, stride: 1.02 },
  futurist: { outfit: 'long', hair: 'bun', carry: 'scarf', build: 0.95, stride: 1.04 },
} as const satisfies Record<string, Look>

export type LookName = keyof typeof LOOKS

/** The look that goes with each investor's method, by the short key the pages use for the investor. */
const LOOK_OF_INVESTOR: Record<string, LookName> = {
  buffett: 'owner', munger: 'skeptic', dalio: 'architect', soros: 'contrarian', lynch: 'explorer', simons: 'hunter', wood: 'futurist',
}

/** How the person is dressed for a chosen investor; with none chosen, or one of the reader's own, as the reader. */
export const lookOfInvestor = (key: string | null | undefined): LookName => (key && LOOK_OF_INVESTOR[key]) || 'reader'

/** Proportions as parts of the whole height, for an adult of about seven and a half heads. */
const P = {
  head: 0.062, // radius
  neck: 0.034,
  torso: 0.3,
  thigh: 0.245,
  shin: 0.238,
  ankle: 0.018,
  foot: 0.07,
  upperArm: 0.168,
  foreArm: 0.15,
  /** One full cycle, two steps, as a part of the height. */
  cycle: 0.72,
  /** The part of a cycle a foot spends on the ground. Over a half means both feet are down in between. */
  stance: 0.62,
  /** How far ahead of the body a foot lands, as a part of the ground it covers while planted. */
  lead: 0.42,
  lift: 0.052,
} as const

export interface FigureState {
  /** Where the body is, in pixels along the line. */
  s: number
  /** Standing height in pixels. */
  height: number
  /** Lengthens the step, around 1. Left out, it is 1. */
  reach?: number
  /** 1 walking, 0 standing still; in between while starting and stopping. */
  gait: number
  /** 1 facing the way `s` grows, -1 the other way; values in between while turning. */
  facing: number
  /** Shifts the walk so that a stop lands with one foot under the body and the other passing it. */
  phase: number
  /** Seconds, for breathing and waiting. */
  time: number
  /** How much of each stance is in the pose, each 0 to 1. */
  look: number
  read: number
  agree: number
  wait: number
  /** Which way the head turns while looking: 1 ahead, -1 back over the shoulder, 0 toward the viewer. */
  gaze: number
}

export interface Leg { hip: Pt; knee: Pt; ankle: Pt; toe: Pt }
export interface Arm { shoulder: Pt; elbow: Pt; hand: Pt }

export interface Pose {
  height: number
  facing: number
  hip: Pt
  chest: Pt
  shoulder: Pt
  neck: Pt
  head: Pt
  headRadius: number
  /** Which way the face points, as an angle from straight ahead: positive is down. */
  nod: number
  /** 1 ahead, -1 behind, 0 toward the viewer. */
  gaze: number
  near: { leg: Leg; arm: Arm }
  far: { leg: Leg; arm: Arm }
  /** A sheet held in both hands, when reading. Corners in order, or null. */
  sheet: Pt[] | null
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const mix = (a: Pt, b: Pt, t: number): Pt => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)]
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)
const smooth = (t: number) => t * t * (3 - 2 * t)
const frac = (x: number) => x - Math.floor(x)

/** A point at `length` from `from`, turned `angle` from straight down; positive angles swing forward. */
function hang(from: Pt, length: number, angle: number, facing: number): Pt {
  return [from[0] + Math.sin(angle) * length * facing, from[1] + Math.cos(angle) * length]
}

/**
 * The middle joint of a two-part limb between `root` and `end`. When `end` is out of reach it is
 * pulled in along the same direction, which is what lifts a heel at the end of a step. `bend` is
 * the side the joint goes to: 1 forward of the limb, -1 behind it.
 */
export function reach(root: Pt, end: Pt, a: number, b: number, bend: number): { mid: Pt; end: Pt } {
  let dx = end[0] - root[0]
  let dy = end[1] - root[1]
  let d = Math.hypot(dx, dy)
  if (d < 1e-6) { dx = 0; dy = 1; d = 1e-6 }
  const most = (a + b) * 0.999
  const least = Math.abs(a - b) + 1e-3
  const use = Math.min(most, Math.max(least, d))
  const ux = dx / d
  const uy = dy / d
  const to: Pt = [root[0] + ux * use, root[1] + uy * use]
  const along = (a * a - b * b + use * use) / (2 * use)
  const off = Math.sqrt(Math.max(0, a * a - along * along))
  // Perpendicular that points forward (toward +x when bend is 1) for a limb hanging down.
  const px = uy * bend
  const py = -ux * bend
  return { mid: [root[0] + ux * along + px * off, root[1] + uy * along + py * off], end: to }
}

/** Where one foot is on the line and how far it is off the ground, for a body at `s`. */
export function footfall(s: number, cycle: number, offset: number): { at: number; lift: number; planted: boolean } {
  const u = s / cycle - offset
  const k = Math.floor(u)
  const c = u - k
  const landed = (n: number) => (n + offset) * cycle + P.stance * cycle * P.lead
  if (c < P.stance) return { at: landed(k), lift: 0, planted: true }
  const t = (c - P.stance) / (1 - P.stance)
  return { at: landed(k) + cycle * smooth(t), lift: Math.sin(Math.PI * t) ** 0.85, planted: false }
}

/**
 * The phase that makes a walk ending at `s` stop mid-step: one foot under the body and the other
 * passing beside it, which only has to be set down.
 */
export function landingPhase(s: number, height: number, stride = 1): number {
  const cycle = P.cycle * height * stride
  // Under the body is a little past the middle of the planted part of a cycle.
  const under = P.stance * P.lead
  return frac(s / cycle - under)
}

export function pose(state: FigureState, ground: Ground, look: Look = LOOKS.reader): Pose {
  const H = state.height
  const f = state.facing
  const g = clamp01(state.gait)
  const cycle = P.cycle * H * look.stride * (state.reach ?? 1)
  const thigh = P.thigh * H
  const shin = P.shin * H
  const here = ground(state.s)

  // Feet. Walking places them by the cycle; standing puts them side by side under the body.
  const dir = f >= 0 ? 1 : -1
  const sWalk = state.s * dir
  const walkGround: Ground = (a) => ground(a * dir)
  const feet = [0, 0.5].map((offset, index) => {
    const step = footfall(sWalk, cycle, state.phase + offset)
    const standAt = sWalk + (index === 0 ? 0.03 : -0.035) * H
    const at = lerp(standAt, step.at, g)
    const on = walkGround(at)
    return { on, lift: step.lift * g * P.lift * H, planted: step.planted || g < 0.5, at }
  })

  // The body rides a little lower when both feet are down and rises over the planted one.
  const u = sWalk / cycle - state.phase
  const rise = Math.cos(4 * Math.PI * (u - P.stance * P.lead))
  const breath = Math.sin(state.time * 1.6) * 0.006 * H * (1 - g) * state.wait
  const sway = Math.sin(state.time * 1.9) * 0.012 * H * state.wait * (1 - g)
  const legLength = thigh + shin
  const hipHeight = legLength * lerp(0.985, 0.962 + 0.022 * rise, g) + P.ankle * H
  const hip: Pt = [here[0] + sway * dir, here[1] - hipHeight]

  const legs = feet.map((foot, index): Leg => {
    const ankleWanted: Pt = [foot.on[0], foot.on[1] - P.ankle * H - foot.lift]
    // The planted knee stays soft while waiting, as weight shifts onto the other leg.
    const soften = index === 1 ? state.wait * (1 - g) * 0.012 * H : 0
    const { mid, end } = reach([hip[0], hip[1] + soften], ankleWanted, thigh, shin, dir)
    // The toe stays on the line while the heel is on the ground or peeling off it; in the air it points a little down.
    const flat: Pt = [foot.on[0] + P.foot * H * dir, walkGround(foot.at + P.foot * H)[1] - foot.lift * 0.6]
    const pulled = Math.hypot(end[0] - ankleWanted[0], end[1] - ankleWanted[1])
    const toe: Pt = pulled > 0.2 ? [foot.on[0] + P.foot * H * dir, walkGround(foot.at + P.foot * H)[1]] : flat
    return { hip: [hip[0], hip[1] + soften], knee: mid, ankle: end, toe }
  })

  // The body: a slight lean into the walk, a lean back to look, a small bow to read.
  const lean = (0.055 * g + 0.05 * state.read - 0.03 * state.look * state.gaze) * dir
  const torso = P.torso * H
  const shoulder: Pt = [hip[0] + Math.sin(lean) * torso, hip[1] - Math.cos(lean) * torso + breath]
  const chest = mix(hip, shoulder, 0.72)
  const nod = 0.5 * state.read + 0.16 * state.agree * Math.sin(Math.min(1, state.agree) * Math.PI) - 0.12 * state.look
  const neck: Pt = [shoulder[0] + Math.sin(lean) * P.neck * H, shoulder[1] - P.neck * H]
  const headLean = lean + nod * 0.25 * dir
  const head: Pt = [neck[0] + Math.sin(headLean) * P.head * H + nod * 0.012 * H * dir, neck[1] - P.head * H * 0.92]

  // Arms swing against the legs; reading brings both hands up in front; agreeing raises the near hand.
  const upper = P.upperArm * H
  const fore = P.foreArm * H
  // The near arm is furthest back as the near foot lands, and the other way round.
  const swing = Math.cos(2 * Math.PI * u) * 0.4 * g
  const arms = [1, -1].map((side, index): Arm => {
    const root: Pt = [shoulder[0] - lean * 0.01 * H, shoulder[1] + 0.012 * H]
    let upperAngle = -swing * side + 0.04
    let elbowBend = 0.22 + 0.2 * g + Math.max(0, -swing * side) * 0.5
    // Reading: elbows by the ribs, forearms raised.
    upperAngle = lerp(upperAngle, 0.12 + index * 0.1, state.read)
    elbowBend = lerp(elbowBend, 1.85, state.read)
    if (index === 0) {
      // Agreeing: the near hand comes up, as when marking a tick.
      const up = Math.sin(clamp01(state.agree) * Math.PI)
      upperAngle = lerp(upperAngle, 0.95, up)
      elbowBend = lerp(elbowBend, 1.7, up)
      // Looking: the near hand rests at the hip.
      upperAngle = lerp(upperAngle, -0.28, state.look * 0.8)
      elbowBend = lerp(elbowBend, 0.75, state.look * 0.8)
    }
    const elbow = hang(root, upper, upperAngle, dir)
    const hand = hang(elbow, fore, upperAngle + elbowBend, dir)
    return { shoulder: root, elbow, hand }
  })

  // The sheet rests in the near hand and leans back toward the face.
  let sheet: Pt[] | null = null
  if (state.read > 0.35) {
    const hand = arms[0]!.hand
    const w = 0.035 * H
    const h = 0.125 * H
    const base: Pt = [hand[0] + 0.004 * H * dir, hand[1] + 0.012 * H]
    const top: Pt = [base[0] + 0.03 * H * dir, base[1] - h]
    sheet = [base, [base[0] + w * dir, base[1] + 0.006 * H], [top[0] + w * dir, top[1] + 0.006 * H], top]
  }

  return {
    height: H,
    facing: f,
    hip,
    chest,
    shoulder,
    neck,
    head,
    headRadius: P.head * H,
    nod,
    gaze: lerp(1, state.gaze, clamp01(state.look)),
    near: { leg: legs[0]!, arm: arms[0]! },
    far: { leg: legs[1]!, arm: arms[1]! },
    sheet,
  }
}

const n = (v: number) => (Math.round(v * 10) / 10).toString()
const at = (p: Pt) => `${n(p[0])} ${n(p[1])}`
const poly = (...points: Pt[]) => 'M' + points.map(at).join('L')

export interface FigurePaths {
  /** Open strokes drawn behind the body: the far arm and both legs. */
  behind: string
  /** The clothes, a closed shape filled with paper so the line behind does not show through. */
  body: string
  /** Open strokes in front of the body: the near arm and what is carried. */
  front: string
  /** The head as a circle: centre and radius. */
  head: { cx: number; cy: number; r: number }
  /** The hair, a closed shape filled with ink. */
  hair: string
  /** The sheet being read, a closed shape, or an empty string. */
  sheet: string
}

/** Path data for a pose. `facing` between -1 and 1 narrows the figure as it turns. */
export function figurePaths(p: Pose, look: Look = LOOKS.reader): FigurePaths {
  const H = p.height
  const dir = p.facing >= 0 ? 1 : -1
  // Turning: everything closes toward the body's own vertical, then opens the other way.
  const turn = Math.min(1, Math.abs(p.facing))
  const axis = p.hip[0]
  const t = (q: Pt): Pt => [axis + (q[0] - axis) * turn, q[1]]

  const leg = (l: Leg) => poly(t(l.hip), t(l.knee), t(l.ankle), t(l.toe))
  const arm = (a: Arm) => poly(t(a.shoulder), t(a.elbow), t(a.hand))

  // Clothes, from the back of the neck down the back to the hem and up the front.
  const depth = 0.06 * H * look.build
  const hemDrop = { coat: 0.17, jacket: 0.035, long: 0.3, cardigan: 0.1 }[look.outfit] * H
  const flare = { coat: 1.45, jacket: 1.05, long: 1.75, cardigan: 1.25 }[look.outfit]
  const spine = (k: number): Pt => mix(p.shoulder, p.hip, k)
  const back = (k: number, wide = 1): Pt => { const c = spine(k); return [c[0] - depth * wide * dir, c[1]] }
  const front = (k: number, wide = 1): Pt => { const c = spine(k); return [c[0] + depth * wide * dir, c[1]] }
  const hemBack: Pt = [p.hip[0] - depth * flare * dir, p.hip[1] + hemDrop]
  const hemFront: Pt = [p.hip[0] + depth * flare * dir * (look.outfit === 'long' ? 0.9 : 1), p.hip[1] + hemDrop]
  const collarBack: Pt = [p.shoulder[0] - depth * 0.55 * dir, p.shoulder[1] - 0.012 * H]
  const collarFront: Pt = [p.shoulder[0] + depth * 0.7 * dir, p.shoulder[1] + 0.004 * H]
  const body =
    `M${at(t(collarBack))}` +
    `Q${at(t(back(0.1, 1.15)))} ${at(t(back(0.45, 1)))}` +
    `L${at(t(back(1, 1.05)))}L${at(t(hemBack))}L${at(t(hemFront))}L${at(t(front(1, 1)))}` +
    `Q${at(t(front(0.3, 1.25)))} ${at(t(collarFront))}Z`

  let front_ = arm(p.near.arm)
  if (look.carry === 'satchel') {
    const strapTop = t(collarFront)
    const bag: Pt = [p.hip[0] - depth * 1.5 * dir, p.hip[1] + 0.01 * H]
    const b = t(bag)
    const w = 0.07 * H * turn
    const h = 0.075 * H
    front_ += `M${at(strapTop)}L${n(b[0])} ${n(b[1] - h * 0.4)}` +
      `M${n(b[0] - w / 2)} ${n(b[1] - h * 0.4)}h${n(w)}v${n(h)}h${n(-w)}Z`
  }
  if (look.carry === 'scarf') {
    const c = t([p.neck[0] - depth * 0.5 * dir, p.neck[1] + 0.02 * H])
    const fly = 0.1 * H * turn
    front_ += `M${at(c)}q${n(-fly * 0.5 * dir)} ${n(0.035 * H)} ${n(-fly * dir)} ${n(0.02 * H)}` +
      `M${at(c)}q${n(-fly * 0.3 * dir)} ${n(0.07 * H)} ${n(-fly * 0.7 * dir)} ${n(0.085 * H)}`
  }

  // Hair sits on the side of the head away from the face. Toward the viewer it is a cap on top.
  const r = p.headRadius
  const c = t(p.head)
  const away = -p.gaze * dir
  const a0 = -Math.PI / 2 + away * 0.15 + p.nod * dir * 0.5 // top of the head
  const spread = { crop: 1.15, bob: 1.5, bun: 1.1, cap: 0.95 }[look.hair]
  const from = a0 - spread * (away >= 0 ? 0.55 : 1.25) * (0.6 + 0.4 * Math.abs(away))
  const to = a0 + spread * (away >= 0 ? 1.25 : 0.55) * (0.6 + 0.4 * Math.abs(away))
  const rim = (angle: number, k = 1.04): Pt => [c[0] + Math.cos(angle) * r * k * (0.35 + 0.65 * turn), c[1] + Math.sin(angle) * r * k]
  let hair = `M${at(rim(from))}A${n(r * 1.04)} ${n(r * 1.04)} 0 0 1 ${at(rim(to))}Q${at([c[0] + Math.cos(a0) * r * 0.25, c[1] + Math.sin(a0) * r * 0.1])} ${at(rim(from))}Z`
  if (look.hair === 'bun') {
    const b = rim(a0 + away * 0.95, 1.22)
    const br = r * 0.36
    hair += `M${n(b[0] + br)} ${n(b[1])}a${n(br)} ${n(br)} 0 1 0 ${n(-2 * br)} 0a${n(br)} ${n(br)} 0 1 0 ${n(2 * br)} 0Z`
  }
  if (look.hair === 'bob') {
    const low = rim(a0 + away * 2.05, 1.12)
    hair += `M${at(rim(to))}L${at(low)}L${at([c[0] + away * r * 0.25 * turn, c[1] + r * 0.35])}Z`
  }
  if (look.hair === 'cap') {
    const brimFrom = rim(a0 - away * 1.05, 1.02)
    const brimTo: Pt = [brimFrom[0] - away * r * 0.95 * turn, brimFrom[1] + r * 0.12]
    hair += `M${at(brimFrom)}L${at(brimTo)}L${n(brimTo[0])} ${n(brimTo[1] + r * 0.16)}L${n(brimFrom[0])} ${n(brimFrom[1] + r * 0.2)}Z`
  }

  return {
    behind: arm(p.far.arm) + leg(p.far.leg) + leg(p.near.leg),
    body,
    front: front_,
    head: { cx: c[0], cy: c[1], r },
    hair,
    sheet: p.sheet ? poly(...p.sheet.map(t)) + 'Z' : '',
  }
}

// ── Getting from one place to another ───────────────────────────────────────

export interface WalkerOptions {
  height?: number
  look?: Look
  /** Where the person starts, in pixels along the line. */
  at?: number
  /** True for a reader who asked for less motion: the person is simply wherever they should be. */
  still?: boolean
}

export type Stance = 'stand' | 'wait' | 'look' | 'read'

/**
 * Moves a figure along its line over time. Told where to be, it turns, walks there at a walking
 * pace (quicker for a long way), and stops with its feet together. Told how to stand, it eases
 * into that. It can always be put straight where it should be with `settle`.
 */
export class Walker {
  readonly height: number
  readonly look: Look
  still: boolean
  s: number
  target: number
  speed = 0
  /** The pace of the walk under way, set when it starts so that it does not sag on the way. */
  private pace = 0
  /** A longer step for a longer way, so the legs do not have to hurry as much. */
  private reachOut = 1
  private gait = 0
  private facing = 1
  private wantFacing = 1
  private phase = 0
  private time = 0
  private stance: Stance = 'stand'
  private weights = { look: 0, read: 0, wait: 0 }
  private agree = 0
  private agreeing = false
  private gaze = 1
  private wantGaze = 1
  private arrived = true
  /** Called once each time the person reaches where they were sent. */
  onArrive: (() => void) | null = null

  constructor({ height = 56, look = LOOKS.reader, at = 0, still = false }: WalkerOptions = {}) {
    this.height = height
    this.look = look
    this.s = at
    this.target = at
    this.still = still
  }

  /**
   * Send the person to a place on the line. With `leap`, a way longer than that many of their own
   * heights is not walked: they are simply there, because a long walk is a wait.
   */
  goTo(s: number, leap?: number): void {
    if (Math.abs(s - this.target) < 0.5) return
    this.target = s
    this.arrived = false
    if (this.still || (leap !== undefined && Math.abs(s - this.s) > leap * this.height)) { this.settle(); return }
    const way = s >= this.s ? 1 : -1
    this.wantFacing = way
    // A walking pace for a short way; brisker, with a longer step, for a long one, so nobody waits for the walk.
    const H = this.height
    const far = Math.abs(s - this.s) / H
    const most = 2.8 + 1.4 * Math.min(1, Math.max(0, (far - 6) / 6))
    this.pace = H * Math.min(most, Math.max(1.4, far / 1.1))
    this.reachOut = Math.min(1.3, Math.max(1, this.pace / (1.7 * H)))
    this.phase = landingPhase(s * way, H, this.look.stride * this.reachOut)
  }

  /** How to stand once still. `gaze` is 1 to look ahead, -1 back, 0 out at the viewer. */
  stand(stance: Stance, gaze = 1): void {
    this.stance = stance
    this.wantGaze = gaze
  }

  /** A small agreement: the near hand comes up and goes down again, once. */
  agreeOnce(): void {
    if (this.still) return
    this.agree = 0
    this.agreeing = true
  }

  /** Face one way without walking. */
  face(way: 1 | -1): void { this.wantFacing = way }

  /** The way they face, or are turning to face: 1 the way `s` grows, -1 the other. */
  get way(): 1 | -1 { return this.wantFacing >= 0 ? 1 : -1 }

  /** Be there now, standing as asked, with no motion in between. */
  settle(): void {
    this.s = this.target
    this.speed = 0
    this.gait = 0
    this.facing = this.wantFacing
    this.gaze = this.wantGaze
    this.weights = { look: this.stance === 'look' ? 1 : 0, read: this.stance === 'read' ? 1 : 0, wait: this.stance === 'wait' ? 1 : 0 }
    this.agree = 0
    this.agreeing = false
    if (!this.arrived) { this.arrived = true; this.onArrive?.() }
  }

  get moving(): boolean { return !this.arrived }

  /** True when nothing about the person is changing, so nothing needs to be drawn again. Waiting is not rest. */
  get resting(): boolean {
    if (!this.arrived || this.agreeing || this.stance === 'wait') return false
    if (this.gait > 0.002 || this.facing !== this.wantFacing || Math.abs(this.gaze - this.wantGaze) > 0.004) return false
    const w = this.weights
    return Math.abs(w.look - (this.stance === 'look' ? 1 : 0)) < 0.004 && Math.abs(w.read - (this.stance === 'read' ? 1 : 0)) < 0.004 && w.wait < 0.004
  }

  step(dt: number): void {
    if (this.still) { this.settle(); return }
    const h = Math.min(dt, 1 / 20)
    this.time += h
    const H = this.height
    const left = this.target - this.s
    const far = Math.abs(left)

    // Turn first, quickly, then walk.
    const turning = this.facing !== this.wantFacing
    if (turning) {
      const rate = 9 * h
      this.facing = this.wantFacing > this.facing ? Math.min(this.wantFacing, this.facing + rate) : Math.max(this.wantFacing, this.facing - rate)
    }

    if (far > 0.4 && Math.abs(this.facing) > 0.55 && Math.sign(this.facing) === Math.sign(left || 1)) {
      const slowing = Math.min(1, far / (H * 0.3))
      const want = this.pace * (0.25 + 0.75 * slowing)
      this.speed += (want - this.speed) * Math.min(1, h * 9)
      const move = Math.min(far, this.speed * h)
      this.s += Math.sign(left) * move
      this.gait += (Math.min(1, far / (H * 0.18)) - this.gait) * Math.min(1, h * 12)
    } else {
      this.speed += (0 - this.speed) * Math.min(1, h * 12)
      this.gait += (0 - this.gait) * Math.min(1, h * 10)
      if (far <= 0.4 && !this.arrived) {
        this.s = this.target
        this.arrived = true
        this.onArrive?.()
      }
    }

    // Stances ease in only when still.
    const stillness = 1 - Math.min(1, this.gait * 2)
    for (const key of ['look', 'read', 'wait'] as const) {
      const want = this.stance === key ? stillness : 0
      this.weights[key] += (want - this.weights[key]) * Math.min(1, h * 6)
    }
    this.gaze += (this.wantGaze - this.gaze) * Math.min(1, h * 7)
    if (this.agreeing) {
      this.agree += h / 0.7
      if (this.agree >= 1) { this.agree = 0; this.agreeing = false }
    }
  }

  state(): FigureState {
    return {
      s: this.s,
      height: this.height,
      reach: this.reachOut,
      gait: this.gait,
      facing: this.facing,
      phase: this.phase,
      time: this.time,
      look: this.weights.look,
      read: this.weights.read,
      wait: this.weights.wait,
      agree: this.agree,
      gaze: this.gaze,
    }
  }
}

/** Turns a list of points into a ground: `s` pixels along it, held at the ends. */
export function groundFrom(points: () => readonly Pt[]): Ground {
  return (s) => {
    const pts = points()
    if (pts.length === 0) return [0, 0]
    if (s <= 0 || pts.length === 1) {
      const a = pts[0]!
      const b = pts[1] ?? a
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      return [a[0] + ((b[0] - a[0]) / d) * s, a[1] + ((b[1] - a[1]) / d) * s]
    }
    let run = 0
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!
      const b = pts[i]!
      const d = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (run + d >= s) {
        const k = d === 0 ? 0 : (s - run) / d
        return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
      }
      run += d
    }
    const a = pts[pts.length - 2]!
    const b = pts[pts.length - 1]!
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const over = s - run
    return [b[0] + ((b[0] - a[0]) / d) * over, b[1] + ((b[1] - a[1]) / d) * over]
  }
}
