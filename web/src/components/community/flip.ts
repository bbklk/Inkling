import { useLayoutEffect, useRef, type RefObject } from 'react'
import { reducedMotion } from '@/lib/motion'

interface Place { x: number; y: number }

/**
 * Cards that change places travel there. After every re-deal each element marked `data-flip`
 * inside `root` is measured once; one that has moved starts from where it was and is carried to
 * its new place on a transform, with a little weight and a little overshoot. A card that is new
 * to the table is set down. Nothing is measured or laid out while they travel.
 */
export function useFlip(root: RefObject<HTMLElement | null>, order: string): void {
  const last = useRef<Map<string, Place> | null>(null)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const base = el.getBoundingClientRect()
    const next = new Map<string, Place>()
    const moved: { node: HTMLElement; dx: number; dy: number }[] = []
    const entered: HTMLElement[] = []
    const nodes = el.querySelectorAll<HTMLElement>('[data-flip]')
    for (const node of nodes) for (const running of node.getAnimations()) if (running.id === 'deal') running.cancel()
    for (const node of nodes) {
      const r = node.getBoundingClientRect()
      const at = { x: r.left - base.left, y: r.top - base.top }
      const id = node.dataset.flip!
      next.set(id, at)
      const was = last.current?.get(id)
      if (!was) entered.push(node)
      else if (Math.abs(was.x - at.x) > 0.5 || Math.abs(was.y - at.y) > 0.5) moved.push({ node, dx: was.x - at.x, dy: was.y - at.y })
    }
    const first = last.current === null
    last.current = next
    if (first || reducedMotion()) return
    moved.forEach(({ node, dx, dy }, i) => {
      const far = Math.hypot(dx, dy)
      const turn = Math.max(-5, Math.min(5, dx / 90))
      const play = node.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) rotate(${turn}deg)`, zIndex: 2 },
          { transform: `translate(${dx * 0.28}px, ${dy * 0.28 - 10}px) rotate(${turn * 0.4}deg) scale(1.03)`, zIndex: 2, offset: 0.55 },
          { transform: 'none', zIndex: 2 },
        ],
        { duration: 440 + Math.min(360, far * 0.22), delay: Math.min(260, i * 14), easing: 'cubic-bezier(0.3, 0.7, 0.25, 1.12)', fill: 'backwards' },
      )
      play.id = 'deal'
    })
    entered.forEach((node, i) => {
      const play = node.animate(
        [{ opacity: 0, transform: 'translateY(18px) rotate(-1.5deg) scale(0.97)' }, { opacity: 1, transform: 'none' }],
        { duration: 380, delay: Math.min(300, i * 18), easing: 'cubic-bezier(0.2, 0.75, 0.1, 1)', fill: 'backwards' },
      )
      play.id = 'deal'
    })
  }, [root, order])
}
