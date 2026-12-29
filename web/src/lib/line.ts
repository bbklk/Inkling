// The living line.
//
// A line is n points. Every point is held to its place in a target shape by a spring and to its
// neighbours by tension, so a touch travels along it the way it travels along a string. Changing
// the target is how the line changes shape: there are no keyframes, the springs carry it over.
//
// Two states of matter:
//   pencil  the line is alive. It breathes, it can be plucked, it ties loops while it thinks.
//   ink     the line is a record. It sits on exact coordinates and nothing moves it.
// Pencil moves, ink holds: whatever wobbles on screen is not data.

export type Pt = readonly [number, number]

const TAU = Math.PI * 2

/** Smooth value noise in one dimension, in the range -1..1. */
export function noise1(x: number, seed = 0): number {
  const i = Math.floor(x)
  const f = x - i
  const u = f * f * (3 - 2 * f)
  const h = (k: number) => {
    const s = Math.sin((k + seed * 57.31) * 127.1) * 43758.5453
    return (s - Math.floor(s)) * 2 - 1
  }
  return h(i) * (1 - u) + h(i + 1) * u
}

/** n points spaced evenly along a polyline, so shapes with different point counts become comparable. */
export function resample(points: readonly Pt[], n: number): Pt[] {
  if (points.length === 0) return []
  if (points.length === 1) return Array.from({ length: n }, () => [points[0]![0], points[0]![1]] as Pt)
  const cum = [0]
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]))
  const total = cum[cum.length - 1]! || 1
  const out: Pt[] = []
  let j = 1
  for (let i = 0; i < n; i++) {
    const d = (i / (n - 1)) * total
    while (j < cum.length - 1 && cum[j]! < d) j++
    const span = cum[j]! - cum[j - 1]! || 1
    const t = (d - cum[j - 1]!) / span
    out.push([points[j - 1]![0] + (points[j]![0] - points[j - 1]![0]) * t, points[j - 1]![1] + (points[j]![1] - points[j - 1]![1]) * t])
  }
  return out
}

/** n points spaced evenly in x along a polyline that runs left to right: a series stays a function of time. */
export function resampleX(points: readonly Pt[], n: number): Pt[] {
  const x0 = points[0]![0]
  const x1 = points[points.length - 1]![0]
  const out: Pt[] = []
  let j = 1
  for (let i = 0; i < n; i++) {
    const x = x0 + ((x1 - x0) * i) / (n - 1)
    while (j < points.length - 1 && points[j]![0] < x) j++
    const span = points[j]![0] - points[j - 1]![0] || 1
    const t = Math.min(1, Math.max(0, (x - points[j - 1]![0]) / span))
    out.push([x, points[j - 1]![1] + (points[j]![1] - points[j - 1]![1]) * t])
  }
  return out
}

const f2 = (v: number) => v.toFixed(2)

/** An SVG path through the points: a Catmull-Rom spline written as cubic Béziers. For pencil only. */
export function smoothPath(points: readonly Pt[], tension = 0.5): string {
  const n = points.length
  if (n === 0) return ''
  if (n < 3) return exactPath(points)
  let d = `M${f2(points[0]![0])} ${f2(points[0]![1])}`
  const k = (tension / 3) * 2
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i - 1]! ?? points[i]!
    const p1 = points[i]!
    const p2 = points[i + 1]!
    const p3 = points[i + 2]! ?? p2
    d += `C${f2(p1[0] + (p2[0] - p0[0]) * k)} ${f2(p1[1] + (p2[1] - p0[1]) * k)} ${f2(p2[0] - (p3[0] - p1[0]) * k)} ${f2(p2[1] - (p3[1] - p1[1]) * k)} ${f2(p2[0])} ${f2(p2[1])}`
  }
  return d
}

/** Straight segments through the points. For ink: data is never smoothed into values that were not observed. */
export function exactPath(points: readonly Pt[]): string {
  return points.length ? 'M' + points.map((p) => `${f2(p[0])} ${f2(p[1])}`).join('L') : ''
}

/** A straight run between two points, as a shape. */
export function segment(a: Pt, b: Pt, n = 24): Pt[] {
  return Array.from({ length: n }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / (n - 1), a[1] + ((b[1] - a[1]) * i) / (n - 1)] as Pt)
}

/** An S-curve from a to b that leaves and arrives level: the shape of a strand leaving a knot. */
export function strand(a: Pt, b: Pt, n = 48, ease = 0.5): Pt[] {
  const c1: Pt = [a[0] + (b[0] - a[0]) * ease, a[1]]
  const c2: Pt = [b[0] - (b[0] - a[0]) * ease, b[1]]
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    const m = 1 - t
    out.push([
      m * m * m * a[0] + 3 * m * m * t * c1[0] + 3 * m * t * t * c2[0] + t * t * t * b[0],
      m * m * m * a[1] + 3 * m * m * t * c1[1] + 3 * m * t * t * c2[1] + t * t * t * b[1],
    ])
  }
  return out
}

export interface Loops {
  /** Where along the line the loops sit, 0..1. Move it over time and the loops travel. */
  at?: number
  count?: number
  radius?: number
  /** The share of the line the loops occupy. */
  spread?: number
  density?: number
}

/** The line while it thinks: cursive loops tied into a shape. */
export function withLoops(input: readonly Pt[], { at = 0.5, count = 3, radius = 15, spread = 0.1, density = 5 }: Loops = {}): Pt[] {
  const points = density > 1 ? resample(input, input.length * density) : input
  const n = points.length
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const s = i / (n - 1)
    const u = (s - (at - spread / 2)) / spread
    let ox = 0
    let oy = 0
    if (u > 0 && u < 1) {
      const th = u * count * TAU
      const env = Math.sin(u * Math.PI) ** 0.6
      ox = Math.sin(th) * radius * env
      oy = -(1 - Math.cos(th)) * radius * env
    }
    const a = points[Math.max(0, i - 1)]!
    const b = points[Math.min(n - 1, i + 1)]!
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const tx = (b[0] - a[0]) / len
    const ty = (b[1] - a[1]) / len
    out.push([points[i]![0] + tx * ox - ty * oy, points[i]![1] + ty * ox + tx * oy])
  }
  return out
}

/** The first fraction g (0..1) of a polyline, ending exactly where that fraction ends. */
export function cut(points: readonly Pt[], g: number): readonly Pt[] {
  if (g >= 1 || points.length < 2) return points
  if (g <= 0) return [points[0]!, points[0]!]
  const f = g * (points.length - 1)
  const i = Math.floor(f)
  const t = f - i
  const out = points.slice(0, i + 1)
  if (t > 0 && i + 1 < points.length) out.push([points[i]![0] + (points[i + 1]![0] - points[i]![0]) * t, points[i]![1] + (points[i + 1]![1] - points[i]![1]) * t])
  return out
}

/** One number on a spring, for anything that should arrive rather than be set. */
export class Spring {
  value: number
  target: number
  velocity = 0
  private k: number
  private c: number
  constructor(value = 0, { stiffness = 170, damping = 22 }: { stiffness?: number; damping?: number } = {}) {
    this.value = value
    this.target = value
    this.k = stiffness
    this.c = damping
  }
  step(dt: number): number {
    const h = Math.min(dt, 1 / 30) / 4
    for (let s = 0; s < 4; s++) {
      this.velocity += (-this.k * (this.value - this.target) - this.c * this.velocity) * h
      this.value += this.velocity * h
    }
    return this.value
  }
  /** Arrive now, without motion. */
  set(value: number): void {
    this.value = value
    this.target = value
    this.velocity = 0
  }
  get resting(): boolean {
    return Math.abs(this.value - this.target) < 0.01 && Math.abs(this.velocity) < 0.01
  }
}

export interface LineOptions {
  /** Number of points. */
  n?: number
  /** How firmly each point is held to the target: higher is a snappier change of shape. */
  stiffness?: number
  /** How quickly motion dies. */
  damping?: number
  /** How strongly a point follows its neighbours: higher and a pluck travels faster and further. */
  tension?: number
  /** How quickly small kinks are smoothed away: higher is silkier. */
  viscosity?: number
  /** Idle drift in px; 0 for none. */
  breath?: number
  /** Hold the two ends still. */
  pinned?: boolean
  /** For a reader who asked for less motion: every change arrives at once and nothing breathes, rings or loops. */
  still?: boolean
  seed?: number
}

export interface TargetOptions {
  /** Arrive at once, without motion. */
  immediate?: boolean
  /** Resample by x and not by length: for a series over time. */
  byX?: boolean
  /** Seconds for the change to travel along the line, which then unzips into its new shape. */
  over?: number
  from?: 'start' | 'end'
}

export class LivingLine {
  readonly n: number
  stiffness: number
  damping: number
  tension: number
  viscosity: number
  breath: number
  pinned: boolean
  still: boolean
  /** How much of the line is drawn, 0..1 from its start. Animate it and the line draws itself. */
  grow = 1
  /** A gesture the line makes on top of its shape as it is drawn, such as loops while thinking. */
  gesture: ((points: Pt[], time: number) => Pt[]) | null = null
  time = 0

  private seed: number
  private tx: Float32Array
  private ty: Float32Array
  private x: Float32Array
  private y: Float32Array
  private vx: Float32Array
  private vy: Float32Array
  private fromX: Float32Array
  private fromY: Float32Array
  private toX: Float32Array
  private toY: Float32Array
  private waveAt = -1
  private waveFor = 0
  private waveFrom: 'start' | 'end' = 'start'
  private inked = false
  private exact: readonly Pt[] | null = null
  private started = false

  constructor({ n = 72, stiffness = 110, damping = 3.4, tension = 400, viscosity = 10, breath = 2.2, pinned = true, still = false, seed = 1 }: LineOptions = {}) {
    this.n = n
    this.stiffness = stiffness
    this.damping = damping
    this.tension = tension
    this.viscosity = viscosity
    this.breath = breath
    this.pinned = pinned
    this.still = still
    this.seed = seed
    const a = () => new Float32Array(n)
    this.tx = a()
    this.ty = a()
    this.x = a()
    this.y = a()
    this.vx = a()
    this.vy = a()
    this.fromX = a()
    this.fromY = a()
    this.toX = a()
    this.toY = a()
  }

  /** Whether the line is a record (ink) and therefore still. */
  get ink(): boolean {
    return this.inked
  }

  /** Give the line a new shape to be. It gets there on its springs unless `immediate`. */
  setTarget(points: readonly Pt[], { immediate = false, byX = false, over = 0, from = 'start' }: TargetOptions = {}): this {
    const p = points.length === this.n ? points : byX ? resampleX(points, this.n) : resample(points, this.n)
    this.inked = false
    this.exact = null
    if (this.still) immediate = true
    if (over > 0 && this.started && !immediate) {
      for (let i = 0; i < this.n; i++) {
        this.fromX[i]! = this.tx[i]!
        this.fromY[i]! = this.ty[i]!
        this.toX[i]! = p[i]![0]
        this.toY[i]! = p[i]![1]
      }
      this.waveAt = this.time
      this.waveFor = over
      this.waveFrom = from
      return this
    }
    this.waveAt = -1
    for (let i = 0; i < this.n; i++) {
      this.tx[i]! = p[i]![0]
      this.ty[i]! = p[i]![1]
    }
    if (immediate || !this.started) {
      this.x.set(this.tx)
      this.y.set(this.ty)
      this.vx.fill(0)
      this.vy.fill(0)
      this.started = true
    }
    return this
  }

  /** A touch: the pointer catches the line, carries it a little and lets it go with the pointer's speed. Ink ignores it. */
  pluck(px: number, py: number, dx: number, dy: number, radius = 90, carry = 0.55, kick = 5): boolean {
    if (this.inked || this.still) return false
    const speed = Math.hypot(dx, dy)
    if (speed > 60) {
      dx *= 60 / speed
      dy *= 60 / speed
    }
    let hit = false
    const a = this.pinned ? 1 : 0
    for (let i = a; i < this.n - a; i++) {
      const d = Math.hypot(this.x[i]! - px, this.y[i]! - py)
      if (d < radius) {
        const f = (1 - d / radius) ** 2
        this.x[i]! += dx * f * carry
        this.y[i]! += dy * f * carry
        this.vx[i]! += dx * f * kick
        this.vy[i]! += dy * f * kick
        hit = true
      }
    }
    return hit
  }

  /** A pulse entering the line at position s (0..1): a keystroke, or a tick of live data. */
  pulse(s = 0, amplitude = 60, width = 3): void {
    if (this.inked || this.still) return
    const c = Math.round(s * (this.n - 1))
    for (let i = Math.max(1, c - width); i <= Math.min(this.n - 2, c + width); i++) {
      this.vy[i]! -= amplitude * (1 - Math.abs(i - c) / (width + 1))
    }
  }

  /** Become a record: sit on these exact points and stop. `exact` may have any number of points. */
  toInk(exact?: readonly Pt[]): void {
    this.exact = exact ?? null
    this.inked = true
    this.waveAt = -1
    this.x.set(this.tx)
    this.y.set(this.ty)
    this.vx.fill(0)
    this.vy.fill(0)
  }

  /** How far the line still is from its target, in px, at its furthest point. */
  distance(): number {
    let m = 0
    for (let i = 0; i < this.n; i++) m = Math.max(m, Math.hypot(this.x[i]! - this.tx[i]!, this.y[i]! - this.ty[i]!))
    return m
  }

  /** True while a travelling change is still on its way along the line. */
  get changing(): boolean {
    return this.waveAt >= 0
  }

  /** True when nothing is moving: ink always, pencil once it has settled on its shape. */
  get resting(): boolean {
    if (this.inked) return true
    if (this.changing) return false
    let e = 0
    for (let i = 0; i < this.n; i++) e = Math.max(e, Math.abs(this.vx[i]!) + Math.abs(this.vy[i]!))
    return e < 0.5 && this.distance() < 0.35
  }

  step(seconds: number): void {
    if (this.inked) return
    const dt = Math.min(seconds, 1 / 24)
    this.time += dt
    const { n, x, y, vx, vy, tx, ty } = this
    if (this.waveAt >= 0) {
      // A soft front travels along the line: behind it the new shape, ahead of it the old one.
      const soft = 0.3
      const reach = ((this.time - this.waveAt) / this.waveFor) * (1 + soft)
      for (let i = 0; i < n; i++) {
        const s = this.waveFrom === 'end' ? 1 - i / (n - 1) : i / (n - 1)
        let m = Math.min(1, Math.max(0, (reach - s) / soft))
        m = m * m * (3 - 2 * m)
        tx[i]! = this.fromX[i]! + (this.toX[i]! - this.fromX[i]!) * m
        ty[i]! = this.fromY[i]! + (this.toY[i]! - this.fromY[i]!) * m
      }
      if (reach >= 1 + soft) this.waveAt = -1
    }
    const sub = Math.max(1, Math.ceil(dt / (1 / 300)))
    const h = dt / sub
    const k = this.stiffness
    const c = this.damping
    const T = this.tension
    const eta = this.viscosity
    const a = this.pinned ? 1 : 0
    const b = this.pinned ? n - 1 : n
    for (let s = 0; s < sub; s++) {
      for (let i = a; i < b; i++) {
        const ox = x[i]! - tx[i]!
        const oy = y[i]! - ty[i]!
        const l = i > 0 ? i - 1 : i
        const r = i < n - 1 ? i + 1 : i
        const lapx = x[l]! - tx[l]! + (x[r]! - tx[r]!) - 2 * ox
        const lapy = y[l]! - ty[l]! + (y[r]! - ty[r]!) - 2 * oy
        vx[i]! += (-k * ox - c * vx[i]! + T * lapx + eta * (vx[l]! + vx[r]! - 2 * vx[i]!)) * h
        vy[i]! += (-k * oy - c * vy[i]! + T * lapy + eta * (vy[l]! + vy[r]! - 2 * vy[i]!)) * h
      }
      for (let i = a; i < b; i++) {
        x[i]! += vx[i]! * h
        y[i]! += vy[i]! * h
      }
    }
    if (this.pinned) {
      x[0] = tx[0]!
      y[0] = ty[0]!
      x[n - 1]! = tx[n - 1]!
      y[n - 1]! = ty[n - 1]!
    }
  }

  /** The points to draw. Pencil carries its breath and its gesture; ink is returned exactly as it was given. */
  points(): readonly Pt[] {
    if (this.inked) return cut(this.exact ?? Array.from({ length: this.n }, (_, i) => [this.tx[i]!, this.ty[i]!] as Pt), this.grow)
    let out: Pt[] = new Array(this.n)
    for (let i = 0; i < this.n; i++) {
      const edge = this.pinned ? Math.sin((i / (this.n - 1)) * Math.PI) : 1
      const w = this.breath && !this.still ? noise1(i * 0.11 + this.time * 0.22, this.seed) * this.breath * edge : 0
      out[i]! = [this.x[i]!, this.y[i]! + w]
    }
    if (this.gesture && !this.still) out = this.gesture(out, this.time)
    return cut(out, this.still ? 1 : this.grow)
  }

  /** The SVG path to draw: smooth for pencil, straight segments through the exact points for ink. */
  path(): string {
    return this.inked ? exactPath(this.points()) : smoothPath(this.points())
  }

  /** The point at position s (0..1) along the line as drawn: where a pen tip or a label rides. */
  at(s: number): Pt {
    const p = this.points()
    const f = Math.min(1, Math.max(0, s)) * (p.length - 1)
    const i = Math.min(p.length - 2, Math.floor(f))
    const t = f - i
    return [p[i]![0] + (p[i + 1]![0] - p[i]![0]) * t, p[i]![1] + (p[i + 1]![1] - p[i]![1]) * t]
  }
}

/** Run a frame function until the returned function is called. One loop per view. */
export function runFrames(frame: (dt: number, now: number) => void): () => void {
  let last = performance.now()
  let id = 0
  const tick = (now: number) => {
    const dt = Math.min((now - last) / 1000, 1 / 20)
    last = now
    frame(dt, now / 1000)
    id = requestAnimationFrame(tick)
  }
  id = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(id)
}
