const MINUS = '\u2212'

// One formatter per number of decimals: building one on every call is the costly part, and money
// is formatted on every pointer move while a number in the sentence is dragged.
const fixed = new Map<number, Intl.NumberFormat>()
function decimals(digits: number): Intl.NumberFormat {
  let f = fixed.get(digits)
  if (!f) {
    f = new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    fixed.set(digits, f)
  }
  return f
}

export function usd(value: number | string | null | undefined, digits = 2): string {
  const n = typeof value === 'string' ? Number(value) : value
  if (n === null || n === undefined || !Number.isFinite(n)) return '\u2014'
  return (n < 0 ? MINUS : '') + '$' + decimals(digits).format(Math.abs(n))
}

/**
 * An amount of money a rule names: "$50" for whole dollars, "$12.50" otherwise.
 * A rule's amount is never rounded to the dollar: halving $25 gives $12.50, not $13.
 */
export function dollars(value: number | string | null | undefined): string {
  const n = typeof value === 'string' ? Number(value) : value
  return n !== null && n !== undefined && Number.isInteger(n) ? usd(n, 0) : usd(n)
}

/** Percentage points in, "+1.25%" out. The API already speaks in points: 3 means 3%. */
export function pct(value: number | null | undefined, digits = 2, signed = true): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '\u2014'
  const rounded = Number(value.toFixed(digits))
  const sign = rounded < 0 ? MINUS : signed && rounded > 0 ? '+' : ''
  return sign + Math.abs(rounded).toFixed(digits) + '%'
}

const iso = (t: number) => new Date(t * 1000).toISOString()

/** 2026-12-29 */
export const utcDay = (t: number) => iso(t).slice(0, 10)
/** 14:32 UTC */
export const utcClock = (t: number) => iso(t).slice(11, 16) + ' UTC'
/** 14:32:07 UTC */
export const utcClockSeconds = (t: number) => iso(t).slice(11, 19) + ' UTC'
/** 2026-12-29 14:32 UTC */
export const utcStamp = (t: number) => `${utcDay(t)} ${utcClock(t)}`

export function relative(t: number, now: number): string {
  const d = Math.round(now - t)
  const a = Math.abs(d)
  const unit = a < 60 ? [a, 'second'] as const : a < 3600 ? [Math.round(a / 60), 'minute'] as const : a < 86400 ? [Math.round(a / 3600), 'hour'] as const : [Math.round(a / 86400), 'day'] as const
  const text = `${unit[0]} ${unit[1]}${unit[0] === 1 ? '' : 's'}`
  return d >= 0 ? `${text} ago` : `in ${text}`
}

export function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  if (minutes < 1440) { const h = Math.round(minutes / 60); return `${h} hour${h === 1 ? '' : 's'}` }
  const d = Math.round(minutes / 1440)
  return `${d} day${d === 1 ? '' : 's'}`
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

export function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export const nowSeconds = () => Math.floor(Date.now() / 1000)
