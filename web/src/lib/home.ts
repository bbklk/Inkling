import type { Idea, Strategy } from '@/api/types'
import { questionParts, strategiesFor } from '@/lib/ideas'
import { planText } from '@/lib/plan'
import { modeName, statusView } from '@/lib/status'

// The home page's own reading of what the server sent: what sits where on the reader's line, and
// which of it is the one thing to go back into. Nothing here is invented: every word, status,
// count and time comes from the ideas and strategies in the answer to /api/me/home.

type Pt = readonly [number, number]

/**
 * How far a mark has come.
 *   open     a thought not started yet: an idea still being asked about, or one whose drafts wait (pencil)
 *   running  a strategy the server is working on now (ink)
 *   stopped  a strategy that was started and is paused or over (ink)
 */
export type MarkState = 'open' | 'running' | 'stopped'

export interface LineMark {
  key: string
  /** An idea still being asked about, an idea whose drafts have not been started, or one strategy. */
  kind: 'idea' | 'drafts' | 'strategy'
  /** Where the mark leads. */
  to: string
  /** The reader's own words for an idea; the rule as a sentence for a strategy. */
  title: string
  /** The status in words. A strategy also says where it runs, since none of it is real money. */
  status: string
  state: MarkState
  matter: 'pencil' | 'ink'
  /** When it was written, in UTC seconds; null when the server did not say. */
  written: number | null
  /** What a screen reader hears for the link. */
  name: string
}

/** The one thing to go back into, as the top of the page offers it. It is always one of the pencil marks. */
export interface Current {
  /** The mark on the line that is this same thing. */
  key: string
  to: string
  /** The reader's own sentence. */
  words: string
  /** "an idea", "a draft" or "drafts": what the salutation says is open. */
  what: string
  /** What it is waiting for. */
  note: string
  written: number | null
  action: string
}

/** The most marks the line carries before only the latest are shown. */
export const MAX_MARKS = 16

const DRAFT = new Set(['READY', 'AWAITING_CONFIRMATION'])

const stamp = (t: number) => `${new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
/** A sentence without its last full stop, so it can be given one wherever it lands. */
const bare = (text: string) => text.trim().replace(/[.。]+$/, '')
const when = (written: number | null) => (written ? ` Written ${stamp(written)}.` : '')
/** A long idea is cut short in a link's name, so the name can still be heard in one breath. The page shows it in full. */
const NAME_WORDS = 140
const short = (text: string) => (text.length > NAME_WORDS ? `${text.slice(0, NAME_WORDS - 1).trimEnd()}\u2026` : bare(text))

export const ideaStatus = (idea: Pick<Idea, 'question'>) => (idea.question ? 'Waiting for your answer' : 'Ready for strategies')

export function markState(status: string, mode: Strategy['plan']['mode']): MarkState {
  if (DRAFT.has(status)) return 'open'
  return statusView(status, mode).running ? 'running' : 'stopped'
}

/** A draft in one line: where it would run, that it is not running, and its rule. */
const draftNote = (s: Strategy) => `A draft for ${modeName[s.plan.mode] ?? s.plan.mode}, not running: ${planText(s.plan)}`

interface Entry { mark: LineMark; current: Current | null; order: number }

/**
 * What sits on the reader's line, oldest first, and the one thing to go back into.
 *
 * A mark is a thought, not every proposal made for it: an idea still being asked about is one
 * pencil mark, an idea whose drafts were never started is one pencil mark however many drafts it
 * has, and every strategy that was started is an ink mark of its own. A draft with no idea of
 * this reader behind it (one taken from elsewhere) is a pencil mark too. Past `limit` only the
 * latest marks are kept, and `total` still says how many there are.
 *
 * The current thing is the most recent pencil mark: the latest idea or draft not started yet.
 */
export function homeLine(ideas: Idea[], strategies: Strategy[], limit = MAX_MARKS): { marks: LineMark[]; total: number; current: Current | null } {
  const entries: Entry[] = []
  const owned = new Set<string>()

  ideas.forEach((idea) => {
    const own = strategiesFor(idea, ideas, strategies)
    own.forEach((s) => owned.add(s.strategy_id))
    if (own.some((s) => !DRAFT.has(s.status))) return // its started strategies stand for it below
    const written = idea.created_at ?? null
    const key = `idea-${idea.idea_id}`
    const said = `Idea: \u201C${short(idea.text)}\u201D.`
    if (own.length === 0) {
      const status = ideaStatus(idea)
      const to = `/idea/${idea.idea_id}`
      entries.push({
        order: 0,
        mark: { key, kind: 'idea', to, title: idea.text, status, state: 'open', matter: 'pencil', written, name: `${said} ${status}.${when(written)}` },
        current: {
          key, to, words: idea.text, what: 'an idea', written, action: 'Continue this idea',
          note: idea.question ? `Waiting for your answer: ${questionParts(idea.question.question).ask}` : 'Ready for strategies.',
        },
      })
      return
    }
    // Drafts only. One draft, or the one draft the reader went on to change, is the way back;
    // otherwise the idea's own page, where its drafts are set side by side.
    const worked = own.filter((s) => s.version > 1)
    const one = own.length === 1 ? own[0]! : worked.length === 1 ? worked[0]! : null
    const status = own.length === 1 ? 'Draft, not started' : `${own.length} drafts, none started`
    const to = one ? `/strategy/${one.strategy_id}` : `/idea/${idea.idea_id}`
    entries.push({
      order: 0,
      mark: { key, kind: 'drafts', to, title: idea.text, status, state: 'open', matter: 'pencil', written, name: `${said} ${status}.${when(written)}` },
      current: one
        ? { key, to, words: idea.text, what: 'a draft', written, action: 'Open this draft', note: draftNote(one) }
        : { key, to, words: idea.text, what: 'drafts', written, action: 'Compare the drafts', note: `${own.length} drafts to compare. None is running.` },
    })
  })

  strategies.forEach((s, i) => {
    const state = markState(s.status, s.plan.mode)
    if (state === 'open' && owned.has(s.strategy_id)) return // one of an idea's drafts: the idea's mark stands for it
    const label = statusView(s.status, s.plan.mode).label
    const runs = modeName[s.plan.mode] ?? s.plan.mode
    const status = `${bare(label)} \u00b7 ${runs}`
    const title = planText(s.plan)
    const written = s.created_at ?? null
    const key = `strategy-${s.strategy_id}`
    const to = `/strategy/${s.strategy_id}`
    entries.push({
      order: i + 1,
      mark: { key, kind: 'strategy', to, title, status, state, matter: state === 'open' ? 'pencil' : 'ink', written, name: `Strategy: ${bare(title)}. ${bare(label)}. ${runs}.${when(written)}` },
      current: state === 'open'
        ? { key, to, words: s.original_idea, what: 'a draft', written, action: 'Open this draft', note: draftNote(s) }
        : null,
    })
  })

  // Oldest first. What has no time keeps the server's order, after everything that has one.
  entries.sort((a, b) => (a.mark.written ?? Infinity) - (b.mark.written ?? Infinity) || a.order - b.order || (a.mark.key < b.mark.key ? -1 : 1))
  const dated = entries.filter((e) => e.current && e.mark.written !== null)
  const current = (dated.length ? dated : entries.filter((e) => e.current)).at(-1)?.current ?? null
  return { marks: entries.slice(-Math.max(0, limit)).map((e) => e.mark), total: entries.length, current }
}

/** Where the marks stop and the open end of the line begins: the last stretch is kept for today. */
export const MARKS_FROM = 0.03
export const MARKS_TO = 0.9

/**
 * Where `n` marks sit along the line, as shares of its length: evenly, in their order, never on
 * the far end, which belongs to today. The spacing says only "before" and "after", not how long.
 */
export function markPlaces(n: number): number[] {
  return Array.from({ length: Math.max(0, n) }, (_, i) => MARKS_FROM + ((MARKS_TO - MARKS_FROM) * (i + 0.5)) / n)
}

/** The points of a line, given in the unit square, placed in a box. */
export function place(unit: readonly Pt[], box: { x: number; y: number; w: number; h: number }): Pt[] {
  return unit.map((p) => [box.x + p[0] * box.w, box.y + p[1] * box.h] as Pt)
}

/** The point a share `f` (0..1) of the way along a list of points, counted by point and not by length. */
export function along(points: readonly Pt[], f: number): Pt {
  if (points.length === 0) return [0, 0]
  if (points.length === 1) return points[0]!
  const at = Math.min(1, Math.max(0, f)) * (points.length - 1)
  const i = Math.min(points.length - 2, Math.floor(at))
  const t = at - i
  const a = points[i]!
  const b = points[i + 1]!
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/** What the caption says about the marks. Counts are the server's. */
export function marksLine(shown: number, total: number): string {
  if (total === 0) return 'Your ideas will sit on it, oldest first. The far end is today.'
  return `Your ideas sit on it, oldest first. The far end is today.${shown < total ? ` Showing the latest ${shown} of ${total}.` : ''}`
}
