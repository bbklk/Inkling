import { flushSync } from 'react-dom'

interface Transition { finished: Promise<void>; ready: Promise<void>; updateCallbackDone: Promise<void> }
type Starter = (update: () => void | Promise<void>) => Transition

// Frames are paused while the browser waits for the new screen, so this waits on a timer.
const shortly = () => new Promise<void>((resolve) => setTimeout(resolve, 16))

/**
 * Runs a navigation or state change inside a browser view transition, so an element that
 * carries the same `view-transition-name` before and after travels between its two places.
 * `ready` says when the new screen has drawn the element (lazy pages need a moment); the
 * browser holds the old picture until then, for at most `limit` milliseconds.
 * Without the browser feature, or when the reader asks for less motion, the change just happens.
 */
export function withTransition(update: () => void, ready?: () => boolean, limit = 500): void {
  const start = (document as Document & { startViewTransition?: Starter }).startViewTransition
  if (!start || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update()
    return
  }
  const transition = start.call(document, async () => {
    flushSync(update)
    const deadline = performance.now() + limit
    while (ready && !ready() && performance.now() < deadline) await shortly()
  })
  // A skipped transition (two elements sharing a name, a hidden tab) still applied the change.
  for (const settled of [transition.finished, transition.ready, transition.updateCallbackDone]) settled?.catch(() => {})
}
