import { useMemo } from 'react'
import { dotPath, dots } from '@/lib/portraits'

export interface DotPortraitProps {
  /** The stored investor value: a listed investor's name, "Custom", or nothing. */
  investor: string | null | undefined
  /** The reader's username; its first letter is drawn when the choice is "Custom". */
  reader?: string | null
  /** Width and height in CSS pixels. */
  size: number
  /** Dots across. Left out, it follows the size: about one dot every two pixels when small, three when large. */
  grid?: number
  /** An accessible name. Left out, the portrait is decoration and hidden from screen readers. */
  label?: string
  className?: string
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** The number of dots across that suits a portrait `size` pixels wide. */
export const gridFor = (size: number): number =>
  size <= 72 ? clamp(Math.round(size / 2), 18, 30) : clamp(Math.round(size / 3.3), 30, 56)

/** A portrait made only of ink dots on a clear ground, sharp at any size. */
export function DotPortrait({ investor, reader, size, grid, label, className }: DotPortraitProps) {
  const across = grid ?? gridFor(size)
  const d = useMemo(() => dotPath(dots(investor, across, { reader }), 100), [investor, reader, across])
  return (
    <svg
      className={className ? `cmp-portrait ${className}` : 'cmp-portrait'}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <path d={d} fill="currentColor" />
    </svg>
  )
}
