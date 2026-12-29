import type { Idea } from '@/api/types'
import { fieldLabel } from './ideas'

type Question = NonNullable<Idea['question']>

/** One confirmed answer on the route: a node the reader can walk back to. */
export interface RouteStep {
  /** Stable for as long as the answer stands. */
  id: string
  field: string
  /** The field in plain words, shown above the answer. */
  label: string
  answer: string
  /** The question as it was asked, with its choices. null when nobody kept it. */
  question: Question | null
}

const said = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * The confirmed answers of an idea in the order they were given.
 *
 * The server's own `steps` are the route whenever it sends them: only the ones still valid, in the
 * order of their revision. A field answered twice counts once, with its latest answer; when that
 * answer replaced an earlier one it keeps the earlier one's place and question, so a node changed
 * in place stays in place.
 *
 * A server without `steps` only sends `answers`. Then the order is the order the questions were
 * asked in this tab (`asked`), followed by any other answer in the order the server lists it, and
 * the question of a step is known only if this tab saw it. What the server read out of the words
 * (a place to run named in the sentence) is not a step the reader took, and neither is the
 * question that is open now.
 */
export function journeySteps(idea: Idea, seen: Record<string, Question> = {}, asked: readonly string[] = Object.keys(seen)): RouteStep[] {
  const open = idea.question?.field
  if (Array.isArray(idea.steps)) {
    const all = idea.steps.filter((s) => s && typeof s.field === 'string').sort((x, y) => x.revision - y.revision)
    const route: { place: number; step: RouteStep }[] = []
    for (const field of new Set(all.map((s) => s.field))) {
      if (field === open) continue
      const mine = all.filter((s) => s.field === field)
      const at = mine.findLastIndex((s) => s.valid !== false && said(s.answer) !== null)
      const current = mine[at]
      if (!current) continue
      // An answer that replaced an earlier one stays where the reader first gave it.
      let place = current.revision
      for (let i = at - 1; i >= 0 && mine[i]!.valid === false && mine[i]!.reason === 'replaced'; i--) place = mine[i]!.revision
      // The server keeps the question with the first answer; a replacement comes without it.
      const question = current.question ?? mine.findLast((s) => s.question)?.question ?? seen[field] ?? null
      route.push({ place, step: { id: current.step_id || `${field}:${current.revision}`, field, label: fieldLabel(field), answer: current.answer.trim(), question } })
    }
    return route.sort((x, y) => x.place - y.place).map((r) => r.step)
  }

  const answers = idea.answers ?? {}
  const read = idea.understood ?? {}
  const taken = (field: string) => {
    const answer = said(answers[field])
    if (!answer || field === open) return null
    const fromWords = said(read[field])
    return fromWords && fromWords.toLowerCase() === answer.toLowerCase() ? null : answer
  }
  const order = [...asked.filter((f) => f in answers), ...Object.keys(answers).filter((f) => !asked.includes(f))]
  const steps: RouteStep[] = []
  for (const field of order) {
    const answer = taken(field)
    if (answer && !steps.some((s) => s.field === field)) steps.push({ id: field, field, label: fieldLabel(field), answer, question: seen[field] ?? null })
  }
  return steps
}

/** Whether a response may replace what is on screen: never an older revision over a newer one. */
export function supersedes(next: Pick<Idea, 'idea_revision'>, shown: Pick<Idea, 'idea_revision'> | undefined): boolean {
  if (!shown || typeof next.idea_revision !== 'number' || typeof shown.idea_revision !== 'number') return true
  return next.idea_revision >= shown.idea_revision
}

// ── Where things stand on the stage ──────────────────────────────────────────

/** Space kept to the right of the frontier: the strands, then the choices at their ends. */
export const FAN = 150
export const CHOICE = 270
/** Rows of choices are this far apart. */
export const ROW = 44

export interface RouteLayout {
  /** The distance between two nodes. */
  gap: number
  /** Where each confirmed step's node is, left to right. */
  nodes: number[]
  /** Where the reader is now: the place of the open question, or the end of the route. */
  frontier: number
}

/**
 * Places the nodes along the route. The route starts one stride before the first step, so every
 * answer has its own stretch of line with its name over it, and each answered step moves the
 * frontier on by one `stride`: a short walk of about two body heights. Room is always kept to the
 * right of the frontier for the choices; when a long route would run out of width the earlier nodes
 * close up toward the left instead.
 */
export function routeLayout(width: number, steps: number, stride = 110): RouteLayout {
  const room = Math.max(120, width - FAN - CHOICE)
  const gap = Math.round(Math.max(56, Math.min(stride, room / (steps + 1))))
  const nodes = Array.from({ length: steps }, (_, i) => (i + 1) * gap)
  return { gap, nodes, frontier: (steps + 1) * gap }
}

/** The height of each row of choices, spread evenly around the route so the first screen stays balanced. */
export function fanRows(count: number, route: number, row = ROW): number[] {
  return Array.from({ length: count }, (_, i) => Math.round(route + (i - (count - 1) / 2) * row))
}

export interface StageSize {
  height: number
  /** How far down the stage the route runs. */
  route: number
  /** How far above the route the bottom of the question sits. */
  lift: number
}

/**
 * How tall the stage is and where its route runs. The route sits at about 62% of the stage, which
 * is about 250 px for a one-line question; a tall question or a long list of choices pushes the
 * route down and the stage grows, so nothing overlaps.
 */
export function stageSize(rows: number, questionHeight: number, personHeight: number): StageSize {
  // The question keeps one height above the route for up to four choices, so it does not jump from one question to the next.
  const lift = Math.max(personHeight + 14, ((Math.max(rows, 4) - 1) / 2) * ROW + 30)
  const route = Math.max(152, Math.ceil(questionHeight + 10 + lift))
  const down = Math.max(96, ((rows - 1) / 2) * ROW + 34)
  return { height: route + down, route, lift }
}

/** The person drawn for a method, from the last word of its lens ("The Pattern Hunter" is the hunter). */
export function lookFor<T extends string>(lens: string | null | undefined, looks: readonly T[], fallback: T): T {
  const word = (lens ?? '').trim().split(/\s+/).pop()?.toLowerCase() ?? ''
  return (looks as readonly string[]).includes(word) ? (word as T) : fallback
}
