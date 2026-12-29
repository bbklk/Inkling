import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

const query = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

/** True when the reader asked the system for less motion. Every animation must have a still equivalent. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (notify) => {
      query?.addEventListener('change', notify)
      return () => query?.removeEventListener('change', notify)
    },
    () => query?.matches ?? false,
    () => false,
  )
}

export const reducedMotion = () => query?.matches ?? false

const ease = (t: number) => 1 - Math.pow(1 - t, 3)

/**
 * A number that travels to its new value instead of jumping, for figures that change because
 * the reader did something. Returns the value to show this frame. With reduced motion, or for
 * the first value, it is simply the value.
 */
export function useTween(value: number, ms = 420): number {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  const still = useReducedMotion()
  useEffect(() => {
    if (still || !Number.isFinite(value) || from.current === value) {
      from.current = value
      setShown(value)
      return
    }
    const start = performance.now()
    const a = from.current
    let frame = 0
    const step = (now: number) => {
      // A frame can be stamped a moment before the effect ran, which would start on the wrong side.
      const t = Math.min(1, Math.max(0, (now - start) / ms))
      const v = a + (value - a) * ease(t)
      from.current = v
      setShown(t === 1 ? value : v)
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value, ms, still])
  return shown
}

/** Runs `play` once when `flag` turns true after having been false: for moments such as a confirmation or a fill. */
export function useMoment(flag: boolean, play: () => void) {
  const before = useRef(flag)
  const run = useRef(play)
  run.current = play
  useEffect(() => {
    if (flag && !before.current) run.current()
    before.current = flag
  }, [flag])
}
