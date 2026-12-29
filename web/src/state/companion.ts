import { create } from 'zustand'
import { pickQuote, quotesFor, type InvestorKey, type Quote, type QuoteTopic } from '@/lib/quotes'

/** How often a saying appears by itself. */
export type Pace = 'often' | 'sometimes' | 'off'

export interface Prefs {
  pace: Pace
  /** Whether the portrait follows the pointer. */
  cursor: boolean
}

export const DEFAULT_PREFS: Prefs = { pace: 'sometimes', cursor: true }

/**
 * Milliseconds of active use before a saying: `first` after a signed-in page opens,
 * `gap` between one saying and the next. Each wait is drawn evenly from its range.
 */
export const PACES: Record<Exclude<Pace, 'off'>, { first: readonly [number, number]; gap: readonly [number, number] }> = {
  sometimes: { first: [20_000, 40_000], gap: [120_000, 240_000] },
  often: { first: [20_000, 40_000], gap: [60_000, 120_000] },
}

/** How long a saying stays, not counting time it is hovered or focused. */
export const STAY_MS = 14_000
/** A nudge is ignored when a saying appeared this recently. */
export const NUDGE_QUIET_MS = 45_000
/** How soon after a nudge its saying appears. */
export const NUDGE_DELAY_MS = 1_200

const prefsKey = (username: string) => `inkling.companion.prefs.${username}`
const seenKey = (username: string) => `inkling.companion.seen.${username}`
/** Set to '1' by tests: the first saying then comes after one second. */
const TEST_KEY = 'inkling.companion.test'

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  } catch {
    return null
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be full or switched off; the choice then lasts for this visit only.
  }
}

export function testMode(): boolean {
  try {
    return localStorage.getItem(TEST_KEY) === '1'
  } catch {
    return false
  }
}

function readPrefs(username: string): Prefs {
  const raw = read(prefsKey(username))
  if (!raw || typeof raw !== 'object') return DEFAULT_PREFS
  const saved = raw as Partial<Record<keyof Prefs, unknown>>
  return {
    pace: saved.pace === 'often' || saved.pace === 'sometimes' || saved.pace === 'off' ? saved.pace : DEFAULT_PREFS.pace,
    cursor: typeof saved.cursor === 'boolean' ? saved.cursor : DEFAULT_PREFS.cursor,
  }
}

function readSeen(username: string): string[] {
  const raw = read(seenKey(username))
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
}

export interface Ask { topic: QuoteTopic; at: number }

interface CompanionState {
  /** Whose preferences are loaded; null before sign-in. */
  username: string | null
  prefs: Prefs
  /** The saying on show. */
  quote: Quote | null
  /** When the latest saying appeared, as a `Date.now()` value; 0 when none has yet. */
  shownAt: number
  /** A saying asked for by another screen and not yet shown. */
  ask: Ask | null
  load: (username: string | null) => void
  setPrefs: (patch: Partial<Prefs>) => void
  /**
   * Shows a saying the reader has not seen: from the investor's own, or from all seven when
   * `investor` is null. Once every one has been shown the round starts again. Returns false when there is none.
   */
  say: (investor: InvestorKey | null, topic?: QuoteTopic) => boolean
  close: () => void
  request: (topic: QuoteTopic) => void
  settle: () => void
}

export const useCompanion = create<CompanionState>((set, get) => ({
  username: null,
  prefs: DEFAULT_PREFS,
  quote: null,
  shownAt: 0,
  ask: null,
  load: (username) => {
    if (username === get().username) return
    set({ username, prefs: username ? readPrefs(username) : DEFAULT_PREFS, quote: null, shownAt: 0 })
  },
  setPrefs: (patch) => {
    const { username, prefs } = get()
    const next = { ...prefs, ...patch }
    if (username) write(prefsKey(username), next)
    set(next.pace === 'off' ? { prefs: next, quote: null, ask: null } : { prefs: next })
  },
  say: (investor, topic) => {
    const { username, quote: current } = get()
    const pool = quotesFor(investor)
    let seen = username ? readSeen(username) : []
    // A full round has been shown: start over, keeping only the one on show so it cannot follow itself.
    if (pool.every((q) => seen.includes(q.id))) seen = seen.filter((id) => !pool.some((q) => q.id === id))
    const avoid = current && !seen.includes(current.id) ? [...seen, current.id] : seen
    const quote = pickQuote(investor, { topic, seen: avoid })
    if (!quote) return false
    if (username && !seen.includes(quote.id)) write(seenKey(username), [...seen, quote.id])
    set({ quote, shownAt: Date.now(), ask: null })
    return true
  },
  close: () => set({ quote: null }),
  request: (topic) => {
    const { prefs, quote, shownAt } = get()
    if (prefs.pace === 'off' || quote || (shownAt && Date.now() - shownAt < NUDGE_QUIET_MS)) return
    set({ ask: { topic, at: Date.now() } })
  },
  settle: () => set({ ask: null }),
}))
