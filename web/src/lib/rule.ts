/**
 * Instant, client-side estimates used while a number is being dragged.
 * The server replay is the source of truth: these only keep the picture moving
 * between the first pixel of a drag and the response to the released value.
 */
export interface Point { time: number; price: number }

export interface DayRange { date: string; from: number; to: number; open: number; low: number }

const DAY = 86400

/** Splits a series into UTC days. `open` is the price just before the day starts when known. */
export function utcDays(points: readonly Point[], opens?: Readonly<Record<string, number>>): DayRange[] {
  const days: DayRange[] = []
  let current: DayRange | null = null
  points.forEach((p, i) => {
    const date = new Date(p.time * 1000).toISOString().slice(0, 10)
    if (!current || current.date !== date) {
      const previous = points[i - 1]
      current = { date, from: i, to: i, open: opens?.[date] ?? previous?.price ?? p.price, low: p.price }
      days.push(current)
    }
    current.to = i
    if (p.price < current.low) current.low = p.price
  })
  return days
}

export interface DayHit { date: string; index: number; time: number; price: number; level: number }

/** One hit per UTC day: the first point at or below `open × (1 − drop%)`. */
export function dropHits(points: readonly Point[], days: readonly DayRange[], dropPct: number): DayHit[] {
  const hits: DayHit[] = []
  for (const d of days) {
    const level = d.open * (1 - dropPct / 100)
    if (d.low > level) continue
    for (let i = d.from; i <= d.to; i++) {
      const p = points[i]!
      if (p.price <= level) { hits.push({ date: d.date, index: i, time: p.time, price: p.price, level }); break }
    }
  }
  return hits
}

/** Largest fall from the open inside each day, in percentage points. Sorted copy answers "how many days at x%" in O(log n). */
export function dayDrops(days: readonly DayRange[]): number[] {
  return days.map((d) => (1 - d.low / d.open) * 100)
}

export interface RunningHit { index: number; time: number; price: number }

/**
 * Welcome-page rule on a short window: buy each time the price closes `drop%`
 * under its highest close since the previous buy. Returns the stepped rule line too.
 */
export function runningDrop(points: readonly Point[], dropPct: number, amount: number) {
  const hits: RunningHit[] = []
  const line: number[] = []
  let peak = points[0]?.price ?? 0
  let units = 0
  let spent = 0
  let worst = 0
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!
    const level = peak * (1 - dropPct / 100)
    line.push(level)
    if (p.price <= level) {
      units += amount / p.price
      spent += amount
      hits.push({ index: i, time: p.time, price: p.price })
      peak = p.price
    } else if (p.price > peak) peak = p.price
    if (spent > 0) worst = Math.min(worst, ((units * p.price - spent) / spent) * 100)
  }
  const first = points[0]?.price ?? 0
  const last = points[points.length - 1]?.price ?? 0
  const value = units * last
  return {
    hits,
    line,
    spent,
    value,
    average: units > 0 ? spent / units : 0,
    returnPct: spent > 0 ? (value / spent - 1) * 100 : 0,
    worstPct: worst,
    holdPct: first > 0 ? (last / first - 1) * 100 : 0,
  }
}

export const spanDays = (points: readonly Point[]) =>
  points.length < 2 ? 0 : (points[points.length - 1]!.time - points[0]!.time) / DAY
