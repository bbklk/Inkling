/**
 * The point every curve is drawn from, and the instant, client-side estimate of a daily
 * drop rule used by the strategy replay while a number is being dragged. The server replay
 * is the source of truth: the estimate only keeps the picture moving between the first
 * pixel of a drag and the response to the released value.
 */
export interface Point { time: number; price: number }

export interface DayRange { date: string; from: number; to: number; open: number; low: number }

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
