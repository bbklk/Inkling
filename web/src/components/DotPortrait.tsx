import { useMemo } from 'react'
import { useInvestors } from '@/api/queries'
import { investorKey } from '@/lib/persona'
import { dotPath, dots } from '@/lib/portraits'
import { INVESTOR_NAMES } from '@/lib/quotes'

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

export interface PortraitName {
  /** The person's full name, or "Your own approach". */
  name: string
  /** A short form for tight places: the surname, or "You". */
  short: string
  /** The name the catalogue gives this person's method, such as "The Pattern Hunter". Absent until the catalogue has loaded. */
  lens: string | null
}

/**
 * Who a portrait shows, in words. A likeness drawn from a few dozen dots can be mistaken for
 * someone else, so wherever a portrait appears its name goes with it.
 */
export function usePortraitName(investor: string | null | undefined): PortraitName | null {
  const { data } = useInvestors()
  if (!investor) return null
  const key = investorKey(investor)
  if (!key) {
    if (investor !== 'Custom') return null
    return { name: 'Your own approach', short: 'You', lens: data?.find((i) => i.id === 'custom')?.lens ?? null }
  }
  const name = INVESTOR_NAMES[key]
  return { name, short: name.split(' ').pop() ?? name, lens: data?.find((i) => i.id === key || i.investor === name)?.lens ?? null }
}

/** The line under a portrait: the name, and the name of the method when it is known. */
export function PortraitCaption({ investor, short, className }: { investor: string | null | undefined; short?: boolean; className?: string }) {
  const who = usePortraitName(investor)
  if (!who) return null
  return (
    <span className={className ? `cmp-caption ${className}` : 'cmp-caption'}>
      <b>{short ? who.short : who.name}</b>
      {!short && who.lens && <span>{who.lens}</span>}
    </span>
  )
}
