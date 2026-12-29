import { useEffect, useMemo, useRef } from 'react'
import { smoothPath } from '@/lib/line'
import { reducedMotion } from '@/lib/motion'
import { signature, type SignatureSpec } from '@/lib/signature'

export interface SignatureProps {
  spec: SignatureSpec
  /** Pencil until the strategy is confirmed, ink after. */
  matter?: 'pencil' | 'ink'
  /**
   * Change this value to have the signature written again from its first stroke: pass a counter
   * or a timestamp at the moment that should be marked. Undefined draws it complete.
   */
  write?: number | string
  /** How long the writing takes, in ms. */
  ms?: number
  /** What a screen reader says in place of the drawing. */
  label?: string
  className?: string
}

/**
 * A strategy's signature: one stroke made from its rule and its replayed history. It is an
 * identity mark, not a chart, and is hidden from screen readers unless given a label.
 */
export function Signature({ spec, matter = 'pencil', write, ms = 1100, label, className }: SignatureProps) {
  const d = useMemo(() => smoothPath(signature(spec)), [spec])
  const path = useRef<SVGPathElement>(null)
  useEffect(() => {
    const el = path.current
    if (!el || write === undefined || reducedMotion() || typeof el.getTotalLength !== 'function') return
    const length = el.getTotalLength()
    const play = el.animate([{ strokeDasharray: `${length}`, strokeDashoffset: `${length}` }, { strokeDasharray: `${length}`, strokeDashoffset: '0' }], {
      duration: ms,
      easing: 'cubic-bezier(0.3, 0.1, 0.2, 1)',
    })
    return () => play.cancel()
  }, [write, d, ms])
  return (
    <svg className={['signature', className].filter(Boolean).join(' ')} viewBox="0 0 300 100" data-matter={matter} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path ref={path} d={d} fill="none" />
    </svg>
  )
}
